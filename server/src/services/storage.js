import fs from 'node:fs';
import path from 'node:path';
import { config } from '../lib/config.js';
import { sha256, randomId } from '../lib/crypto.js';

/**
 * Phase 2 - Automated cloud drive provisioning.
 *
 * On registration a background job creates ONE isolated folder per
 * student. Every upload is direct-saved inside that folder, so files
 * can never land in a shared root or be mis-sorted by hand.
 *
 * Two drivers:
 *   local  - filesystem sandbox (default, used in dev/CI)
 *   gdrive - Google Drive via the student's OAuth token
 */

const SUBFOLDERS = ['transcripts', 'semester-marksheets', 'identity', 'essays', 'other'];

const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'student';

/** Guard against path traversal escaping the student's own folder. */
function safeJoin(root, ...parts) {
  const target = path.resolve(root, ...parts);
  const base = path.resolve(root);
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw Object.assign(new Error('Path traversal blocked'), { status: 400 });
  }
  return target;
}

/**
 * Create the student's isolated folder. Idempotent.
 * @returns {Promise<{folderId:string, folderUrl:string, driver:string}>}
 */
export async function provisionStudentFolder({ profileId, email, fullName, accessToken }) {
  if (config.storage.driver === 'gdrive' && accessToken) {
    return provisionDriveFolder({ profileId, email, fullName, accessToken });
  }
  const folderId = `${slug(fullName || email)}-${profileId.slice(-8)}`;
  const dir = safeJoin(config.storage.localRoot, folderId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const sub of SUBFOLDERS) fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(dir, '.folder-meta.json'),
    JSON.stringify(
      { profileId, owner: email, createdAt: new Date().toISOString(), isolated: true },
      null,
      2
    ),
    { mode: 0o600 }
  );
  return { folderId, folderUrl: `/api/documents/folder/${profileId}`, driver: 'local' };
}

async function provisionDriveFolder({ profileId, email, fullName, accessToken }) {
  const res = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,webViewLink', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `${fullName || email} - ${profileId.slice(-6)}`,
      mimeType: 'application/vnd.google-apps.folder',
      ...(config.storage.driveParentFolderId
        ? { parents: [config.storage.driveParentFolderId] }
        : {}),
    }),
  });
  if (!res.ok) throw new Error(`Drive folder creation failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return { folderId: data.id, folderUrl: data.webViewLink, driver: 'gdrive' };
}

/** Direct-save an uploaded buffer into the student's folder. */
export async function saveDocument({ folderId, docType, originalName, buffer, mimeType, accessToken }) {
  const bucket = mapBucket(docType);
  const checksum = sha256(buffer);
  const safeName = `${Date.now()}-${randomId().slice(0, 6)}-${path
    .basename(originalName)
    .replace(/[^\w.\- ]+/g, '_')}`;

  if (config.storage.driver === 'gdrive' && accessToken) {
    const fileId = await uploadToDrive({ folderId, safeName, buffer, mimeType, accessToken });
    return { storageKey: `${folderId}/${safeName}`, driveFileId: fileId, checksum };
  }

  const dir = safeJoin(config.storage.localRoot, folderId, bucket);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(safeJoin(dir, safeName), buffer, { mode: 0o600 });
  return { storageKey: path.join(folderId, bucket, safeName), driveFileId: null, checksum };
}

async function uploadToDrive({ folderId, safeName, buffer, mimeType, accessToken }) {
  const boundary = 'sp' + randomId();
  const meta = JSON.stringify({ name: safeName, parents: [folderId] });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Type: ${mimeType || 'application/octet-stream'}\r\n\r\n`),
    buffer,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  if (!res.ok) throw new Error(`Drive upload failed: ${res.status} ${await res.text()}`);
  return (await res.json()).id;
}

/** Read a stored file back (local driver only). */
export function readDocument(storageKey) {
  const abs = safeJoin(config.storage.localRoot, storageKey);
  if (!fs.existsSync(abs)) throw Object.assign(new Error('File not found'), { status: 404 });
  return fs.readFileSync(abs);
}

export function deleteDocument(storageKey) {
  const abs = safeJoin(config.storage.localRoot, storageKey);
  if (fs.existsSync(abs)) fs.unlinkSync(abs);
}

function mapBucket(docType) {
  switch (docType) {
    case 'transcript':
      return 'transcripts';
    case 'semester_marksheet':
      return 'semester-marksheets';
    case 'passport':
      return 'identity';
    case 'sop':
    case 'lor':
      return 'essays';
    default:
      return 'other';
  }
}

export const DOC_TYPES = [
  'transcript',
  'semester_marksheet',
  'passport',
  'sop',
  'lor',
  'other',
];
