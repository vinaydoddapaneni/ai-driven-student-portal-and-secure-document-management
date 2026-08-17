import crypto from 'node:crypto';
import { config } from './config.js';

// AES-256-GCM at rest for OAuth tokens. The key is stretched from the
// configured secret so operators can supply any passphrase length.
const KEY = crypto.createHash('sha256').update(config.encryptionKey).digest();

export function encrypt(plain) {
  if (plain === null || plain === undefined) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decrypt(payload) {
  if (!payload) return null;
  try {
    const [iv, tag, data] = payload.split('.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
export const randomId = (prefix = '') =>
  `${prefix}${prefix ? '_' : ''}${crypto.randomBytes(12).toString('hex')}`;
