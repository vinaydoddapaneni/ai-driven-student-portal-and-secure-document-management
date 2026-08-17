import { run } from '../db/index.js';
import { randomId } from './crypto.js';

/** Append-only audit trail. Never throws into the request path. */
export function audit(req, action, entity = null, entityId = null, detail = null) {
  try {
    run(
      `INSERT INTO audit_log (id, actor_id, actor_email, action, entity, entity_id, detail, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      randomId('aud'),
      req?.user?.id ?? null,
      req?.user?.email ?? null,
      action,
      entity,
      entityId,
      detail ? JSON.stringify(detail) : null,
      req?.ip ?? null
    );
  } catch (err) {
    console.error('[audit] failed to record', action, err.message);
  }
}
