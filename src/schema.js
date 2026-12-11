// Crea las tablas la primera vez que el Worker atiende una petición.
// Así la plataforma funciona aunque nadie ejecute schema.sql a mano.
import schemaSql from '../schema.sql';

let ready = false;

export function splitStatements(sql) {
  return sql
    .split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
    .split(';').map(s => s.trim()).filter(Boolean);
}

export async function ensureSchema(db) {
  if (ready) return;
  const t = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'`).first();
  if (!t) await db.batch(splitStatements(schemaSql).map(s => db.prepare(s)));
  ready = true;
}
