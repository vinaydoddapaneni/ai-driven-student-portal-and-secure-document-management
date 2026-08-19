import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../lib/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });

export const db = new DatabaseSync(config.dbFile);

db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

/** Run a statement with named/positional params. */
export const run = (sql, ...params) => db.prepare(sql).run(...params);
/** First row or undefined. */
export const get = (sql, ...params) => db.prepare(sql).get(...params);
/** All rows. */
export const all = (sql, ...params) => db.prepare(sql).all(...params);

/** Execute fn inside a transaction, rolling back on throw. */
export function tx(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** JSON helpers - SQLite has no native JSON column type here. */
export const toJson = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
export const fromJson = (v, fallback = null) => {
  if (v === null || v === undefined || v === '') return fallback;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
};
