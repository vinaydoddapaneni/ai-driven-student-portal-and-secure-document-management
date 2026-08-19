import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';

const TYPES = [
  ['transcript', 'Transcript'],
  ['semester_marksheet', 'Semester marksheet'],
  ['passport', 'Passport / ID'],
  ['sop', 'Statement of purpose'],
  ['lor', 'Letter of recommendation'],
  ['other', 'Other'],
];

const kb = (n) => (n > 1024 * 1024 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Phase 2 - uploads go straight into the student's isolated folder. */
export default function Documents() {
  const [docs, setDocs] = useState([]);
  const [docType, setDocType] = useState('transcript');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [over, setOver] = useState(false);
  const fileRef = useRef();

  const load = async () => {
    try {
      const data = await api.get('/documents');
      setDocs(data.documents);
    } catch (err) {
      setMsg({ type: 'err', text: err.message });
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const send = async (files) => {
    if (!files?.length) return;
    setBusy(true); setMsg(null);
    try {
      const fd = new FormData();
      fd.append('docType', docType);
      for (const f of files) fd.append('files', f);
      const res = await api.upload('/documents/upload', fd);
      setMsg({ type: 'ok', text: `${res.documents.length} file(s) saved to your private folder.` });
      load();
    } catch (err) {
      setMsg({ type: 'err', text: err.message });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const remove = async (id) => {
    if (!confirm('Delete this document?')) return;
    try { await api.del(`/documents/${id}`); load(); }
    catch (err) { setMsg({ type: 'err', text: err.message }); }
  };

  const grouped = docs.reduce((acc, d) => {
    (acc[d.docType] ||= []).push(d);
    return acc;
  }, {});

  return (
    <div className="page narrow">
      <h1>Documents</h1>
      <p className="sub">
        Every file goes directly into your own isolated folder that was created
        automatically when you registered. Nothing is written to a shared drive, and
        only you and your assigned counselor can open these files.
      </p>

      {msg && <div className={`notice ${msg.type}`}>{msg.text}</div>}

      <div className="card">
        <h2>Upload</h2>
        <div className="field">
          <label>Document type</label>
          <select value={docType} onChange={(e) => setDocType(e.target.value)}>
            {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>

        <div
          className={`drop ${over ? 'over' : ''}`}
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); send(e.dataTransfer.files); }}
        >
          <div style={{ fontSize: 30, marginBottom: 8 }}>📄</div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>
            {busy ? 'Uploading…' : 'Drop files here or click to browse'}
          </div>
          <div className="hint">PDF, PNG, JPG or Word · up to 20 MB each · max 5 at a time</div>
          <input
            ref={fileRef} type="file" multiple hidden
            accept=".pdf,.png,.jpg,.jpeg,.doc,.docx"
            onChange={(e) => send(e.target.files)}
          />
        </div>
      </div>

      <div className="card">
        <div className="between" style={{ marginBottom: 14 }}>
          <h2 style={{ margin: 0 }}>Your files</h2>
          <span className="chip">{docs.length} stored</span>
        </div>

        {loading ? (
          <div className="spinner" />
        ) : docs.length === 0 ? (
          <p className="muted" style={{ fontSize: 14 }}>
            No documents yet. Transcripts and semester marksheets help your counselor
            verify your profile faster.
          </p>
        ) : (
          Object.entries(grouped).map(([type, items]) => (
            <div key={type} style={{ marginBottom: 18 }}>
              <h3 className="muted" style={{ textTransform: 'uppercase', fontSize: 11.5, letterSpacing: '0.06em' }}>
                {TYPES.find(([v]) => v === type)?.[1] || type}
              </h3>
              {items.map((d) => (
                <div className="doc" key={d.id}>
                  <div className="ico">📎</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="n">{d.originalName}</div>
                    <div className="m">
                      {kb(d.sizeBytes)} · uploaded {new Date(d.uploadedAt + 'Z').toLocaleDateString()} ·
                      sha256 {d.checksum?.slice(0, 10)}…
                    </div>
                  </div>
                  <a className="btn ghost sm" href={d.downloadUrl} target="_blank" rel="noreferrer">
                    View
                  </a>
                  <button className="btn danger sm" onClick={() => remove(d.id)}>Delete</button>
                </div>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
