/**
 * All calls are same-origin relative URLs ("/api/...") so the Vite dev
 * server proxies them to the API. The browser never talks to localhost
 * directly - important because the browser is not inside the sandbox.
 */
async function req(method, path, body, isForm = false) {
  const opts = { method, credentials: 'include', headers: {} };
  if (body !== undefined) {
    if (isForm) opts.body = body;
    else {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
  }
  const res = await fetch(`/api${path}`, opts);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const msg = data?.error || `Request failed (${res.status})`;
    const detail = data?.issues?.map((i) => `${i.field}: ${i.message}`).join(', ');
    throw new Error(detail ? `${msg} - ${detail}` : msg);
  }
  return data;
}

export const api = {
  get: (p) => req('GET', p),
  post: (p, b) => req('POST', p, b),
  put: (p, b) => req('PUT', p, b),
  del: (p) => req('DELETE', p),
  upload: (p, formData) => req('POST', p, formData, true),
};
