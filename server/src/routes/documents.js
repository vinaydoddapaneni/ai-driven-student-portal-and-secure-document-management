import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { get, run, all } from '../db/index.js';
import { config } from '../lib/config.js';
import { randomId, decrypt } from '../lib/crypto.js';
import { requireAuth, requireRole } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { saveDocument, readDocument, deleteDocument, provisionStudentFolder, DOC_TYPES } from '../services/storage.js';

export const documentsRouter = express.Router();
documentsRouter.use(requireAuth);

// Files are held in memory only long enough to checksum and write them
// into the student's isolated folder - never to a shared temp dir.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.storage.maxUploadMb * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    if (!config.storage.allowedMime.includes(file.mimetype)) {
      return cb(Object.assign(new Error(`File type ${file.mimetype} is not permitted`), { status: 400 }));
    }
    cb(null, true);
  },
});

/** Upload one or more documents into the student's own folder. */
documentsRouter.post('/upload', upload.array('files', 5), async (req, res, next) => {
  try {
    const { docType, label } = z
      .object({ docType: z.enum(DOC_TYPES).default('other'), label: z.string().max(120).optional() })
      .parse(req.body);

    const profile = await resolveTargetProfile(req);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    if (!req.files?.length) return res.status(400).json({ error: 'No files were uploaded' });

    // Lazily provision if the background job has not landed yet.
    let folderId = profile.drive_folder_id;
    if (!folderId) {
      const owner = get('SELECT * FROM users WHERE id = ?', profile.user_id);
      const prov = await provisionStudentFolder({
        profileId: profile.id,
        email: owner.email,
        fullName: owner.full_name,
        accessToken: accessTokenFor(profile.user_id),
      });
      folderId = prov.folderId;
      run(
        `UPDATE student_profiles SET drive_folder_id=?, drive_folder_url=?, updated_at=datetime('now') WHERE id=?`,
        prov.folderId,
        prov.folderUrl,
        profile.id
      );
    }

    const saved = [];
    for (const file of req.files) {
      const { storageKey, driveFileId, checksum } = await saveDocument({
        folderId,
        docType,
        originalName: file.originalname,
        buffer: file.buffer,
        mimeType: file.mimetype,
        accessToken: accessTokenFor(profile.user_id),
      });
      const id = randomId('doc');
      run(
        `INSERT INTO documents
           (id, profile_id, doc_type, label, original_name, storage_key, drive_file_id, mime_type, size_bytes, checksum_sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        profile.id,
        docType,
        label ?? null,
        file.originalname,
        storageKey,
        driveFileId,
        file.mimetype,
        file.size,
        checksum
      );
      saved.push(serialiseDoc(get('SELECT * FROM documents WHERE id=?', id)));
      audit(req, 'document.uploaded', 'document', id, { docType, size: file.size });
    }

    res.status(201).json({ documents: saved, folderId });
  } catch (err) {
    next(err);
  }
});

/** List documents. Students see only their own. */
documentsRouter.get('/', async (req, res, next) => {
  try {
    const profile = await resolveTargetProfile(req);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    const docs = all('SELECT * FROM documents WHERE profile_id=? ORDER BY uploaded_at DESC', profile.id);
    res.json({ documents: docs.map(serialiseDoc), folderUrl: profile.drive_folder_url });
  } catch (err) {
    next(err);
  }
});

/** Download a single document (owner or staff only). */
documentsRouter.get('/:id/download', (req, res, next) => {
  try {
    const doc = get('SELECT * FROM documents WHERE id=?', req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const profile = get('SELECT * FROM student_profiles WHERE id=?', doc.profile_id);
    if (!canAccess(req.user, profile)) return res.status(403).json({ error: 'Insufficient permissions' });

    const buf = readDocument(doc.storage_key);
    audit(req, 'document.downloaded', 'document', doc.id);
    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(doc.original_name)}"`);
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

documentsRouter.delete('/:id', (req, res, next) => {
  try {
    const doc = get('SELECT * FROM documents WHERE id=?', req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const profile = get('SELECT * FROM student_profiles WHERE id=?', doc.profile_id);
    if (!canAccess(req.user, profile)) return res.status(403).json({ error: 'Insufficient permissions' });
    deleteDocument(doc.storage_key);
    run('DELETE FROM documents WHERE id=?', doc.id);
    audit(req, 'document.deleted', 'document', doc.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Staff view of a student's folder contents. */
documentsRouter.get('/folder/:profileId', requireRole('counselor', 'admin'), (req, res) => {
  const profile = get('SELECT * FROM student_profiles WHERE id=?', req.params.profileId);
  if (!profile) return res.status(404).json({ error: 'Profile not found' });
  const docs = all('SELECT * FROM documents WHERE profile_id=? ORDER BY doc_type, uploaded_at DESC', profile.id);
  res.json({ folderId: profile.drive_folder_id, documents: docs.map(serialiseDoc) });
});

// ---------------------------------------------------------------

function canAccess(user, profile) {
  if (!profile) return false;
  if (user.role === 'counselor' || user.role === 'admin') return true;
  return profile.user_id === user.id;
}

async function resolveTargetProfile(req) {
  const requested = req.query.profileId || req.body?.profileId;
  if (requested && (req.user.role === 'counselor' || req.user.role === 'admin')) {
    return get('SELECT * FROM student_profiles WHERE id=?', requested);
  }
  return get('SELECT * FROM student_profiles WHERE user_id=?', req.user.id);
}

function accessTokenFor(userId) {
  const row = get('SELECT access_token_enc FROM oauth_tokens WHERE user_id=?', userId);
  return row ? decrypt(row.access_token_enc) : null;
}

const serialiseDoc = (d) => ({
  id: d.id,
  docType: d.doc_type,
  label: d.label,
  originalName: d.original_name,
  mimeType: d.mime_type,
  sizeBytes: d.size_bytes,
  checksum: d.checksum_sha256,
  uploadedAt: d.uploaded_at,
  downloadUrl: `/api/documents/${d.id}/download`,
});
