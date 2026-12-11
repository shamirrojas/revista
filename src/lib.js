// Utilidades compartidas: HTML, respuestas, sesiones, contraseñas y archivos.

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Etiqueta de plantilla: escapa los valores interpolados salvo los marcados con raw().
export function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += render(values[i]);
  });
  return new Raw(out);
}
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export function raw(s) { return new Raw(String(s ?? '')); }
function render(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

export const STATUS = {
  enviado: 'Enviado',
  en_revision: 'En evaluación',
  requiere_cambios: 'Requiere cambios',
  aceptado: 'Aceptado',
  rechazado: 'Rechazado',
  en_marcaje: 'En marcaje',
  publicado: 'Publicado',
};
export const RECOMMENDATION = {
  aceptar: 'Aceptar',
  cambios_menores: 'Aceptar con cambios menores',
  cambios_mayores: 'Cambios mayores y nueva evaluación',
  rechazar: 'Rechazar',
};
export const DECISION = {
  enviar_revision: 'Enviar a evaluación',
  cambios_menores: 'Solicitar cambios menores',
  cambios_mayores: 'Solicitar cambios mayores',
  aceptar: 'Aceptar',
  rechazar: 'Rechazar',
};
export const REVIEW_STATUS = {
  invitado: 'Invitación pendiente',
  aceptada: 'En curso',
  declinada: 'Declinada',
  completada: 'Completada',
  cancelada: 'Cancelada',
};
export const CRITERIA = [
  ['originalidad', 'Originalidad y aporte al campo'],
  ['pertinencia', 'Pertinencia para la revista'],
  ['metodologia', 'Rigor metodológico'],
  ['resultados', 'Claridad y solidez de los resultados'],
  ['discusion', 'Discusión y conclusiones'],
  ['redaccion', 'Redacción y estructura'],
  ['referencias', 'Actualidad y pertinencia de las referencias'],
];

export function badge(status) {
  return html`<span class="badge st-${status}">${STATUS[status] || status}</span>`;
}

export function fmtDate(s) {
  if (!s) return '';
  const d = new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
  if (isNaN(d)) return s;
  return d.toLocaleDateString('es-MX', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function htmlResponse(body, status = 200, headers = {}) {
  return new Response(String(body), {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });
}
export function redirect(location, headers = {}) {
  return new Response(null, { status: 303, headers: { location, ...headers } });
}
export function notFound(ctx) {
  return htmlResponse(layout(ctx, 'No encontrado', html`<h1>Página no encontrada</h1><p><a href="/">Volver al inicio</a></p>`), 404);
}
export function forbidden(ctx) {
  return htmlResponse(layout(ctx, 'Sin acceso', html`<h1>No tienes acceso a esta página</h1><p><a href="/panel">Ir a tu panel</a></p>`), 403);
}

// ---------- Settings ----------
export async function getSettings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  const s = {};
  for (const r of results) s[r.key] = r.value;
  return s;
}

// ---------- Contraseñas (PBKDF2) ----------
function toHex(buf) { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join(''); }
export function randomHex(n = 32) { return toHex(crypto.getRandomValues(new Uint8Array(n))); }

export async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return toHex(bits);
}
export function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---------- Sesiones ----------
const COOKIE = 'rev_sesion';
export async function createSession(db, userId) {
  const token = randomHex(32);
  const expires = new Date(Date.now() + 14 * 864e5).toISOString();
  await db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').bind(token, userId, expires).run();
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${14 * 86400}`;
}
export function clearCookie() { return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`; }
export function sessionToken(request) {
  const c = request.headers.get('cookie') || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
  return m ? m[1] : null;
}
export async function currentUser(db, request) {
  const token = sessionToken(request);
  if (!token) return null;
  const u = await db.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`
  ).bind(token, new Date().toISOString()).first();
  if (!u) return null;
  u.roleList = u.roles.split(',').map(r => r.trim()).filter(Boolean);
  return u;
}
export function hasRole(user, ...roles) {
  if (!user) return false;
  if (user.roleList.includes('admin')) return true;
  return roles.some(r => user.roleList.includes(r));
}
export function fullName(u) { return [u?.name, u?.surname].filter(Boolean).join(' '); }

// ---------- Archivos ----------
export const MAX_FILE = 20 * 1024 * 1024;
const ALLOWED = /\.(docx|doc|pdf|odt|rtf|txt|xlsx|csv|png|jpe?g|gif|tif?f|zip)$/i;

export async function saveFile(env, { submissionId, kind, round, file, userId }) {
  if (!file || typeof file === 'string' || !file.size) return null;
  if (file.size > MAX_FILE) throw new UserError('El archivo supera el límite de 20 MB.');
  if (!ALLOWED.test(file.name)) throw new UserError('Formato de archivo no permitido. Usa Word, PDF, ODT o imágenes.');
  const key = `envios/${submissionId}/${kind}/${Date.now()}-${randomHex(4)}-${file.name.replace(/[^\w.\-]+/g, '_')}`;
  await env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type || 'application/octet-stream' } });
  const r = await env.DB.prepare(
    `INSERT INTO files (submission_id, kind, round, r2_key, filename, mime, size, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).bind(submissionId, kind, round, key, file.name, file.type || 'application/octet-stream', file.size, userId).first();
  return r.id;
}

export class UserError extends Error {}

export async function logEvent(db, submissionId, userId, action, detail = '') {
  await db.prepare('INSERT INTO events (submission_id, user_id, action, detail) VALUES (?, ?, ?, ?)')
    .bind(submissionId, userId, action, detail).run();
}

export function flash(url, msg) {
  return redirect(url + (url.includes('?') ? '&' : '?') + 'm=' + encodeURIComponent(msg));
}

// ---------- Diseño ----------
export function layout(ctx, title, body, opts = {}) {
  const u = ctx.user;
  const s = ctx.settings || {};
  const msg = ctx.url?.searchParams.get('m');
  const nav = [];
  nav.push(html`<a href="/">Inicio</a><a href="/numeros">Números</a><a href="/acerca">Acerca de</a><a href="/envios">Envíos</a>`);
  if (u) {
    nav.push(html`<a href="/panel">Mi panel</a>`);
    if (hasRole(u, 'editor')) nav.push(html`<a href="/editor">Editorial</a>`);
    nav.push(html`<a href="/perfil">${u.name}</a><form method="post" action="/salir" class="inline"><button class="link">Salir</button></form>`);
  } else {
    nav.push(html`<a href="/entrar">Entrar</a><a href="/registro">Registrarse</a>`);
  }
  return html`<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${s.journal_title || 'Revista'}</title>
${opts.head || ''}
<style>${raw(CSS)}</style></head>
<body>
<header class="top"><div class="wrap">
<a class="brand" href="/">${s.journal_title || 'Revista'}</a>
<nav>${nav}</nav></div></header>
<main class="wrap">
${msg ? html`<div class="flash">${msg}</div>` : ''}
${body}
</main>
<footer class="wrap foot">${s.journal_title || ''}${s.issn_online ? html` · ISSN en línea ${s.issn_online}` : ''}${s.issn_print ? html` · ISSN impreso ${s.issn_print}` : ''} · ${s.publisher || ''}</footer>
</body></html>`;
}

export const CSS = `
:root{--ink:#1d2430;--muted:#5d6676;--line:#dde2ea;--bg:#f6f7f9;--acc:#1f4e79;--acc2:#e9f0f7;--ok:#1e7b46;--warn:#9a6700;--bad:#b42318}
*{box-sizing:border-box}
body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
a{color:var(--acc)}
.wrap{max-width:1080px;margin:0 auto;padding:0 20px}
header.top{background:#fff;border-bottom:1px solid var(--line)}
header.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding-top:12px;padding-bottom:12px}
.brand{font-family:Georgia,serif;font-size:1.35rem;font-weight:bold;text-decoration:none;color:var(--ink)}
nav{display:flex;gap:14px;flex-wrap:wrap;align-items:center}
nav a{text-decoration:none;color:var(--muted)} nav a:hover{color:var(--acc)}
main{padding-top:24px;padding-bottom:40px;min-height:70vh}
h1{font-family:Georgia,serif;font-weight:normal;font-size:1.8rem;margin:.2em 0 .6em}
h2{font-size:1.2rem;margin:1.6em 0 .6em}
.card{background:#fff;border:1px solid var(--line);border-radius:8px;padding:18px 20px;margin-bottom:16px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
table{width:100%;border-collapse:collapse;background:#fff}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top;font-size:.95rem}
th{font-size:.8rem;text-transform:uppercase;letter-spacing:.03em;color:var(--muted)}
label{display:block;font-weight:600;margin:12px 0 4px;font-size:.92rem}
.hint{font-weight:normal;color:var(--muted);font-size:.85rem}
input[type=text],input[type=email],input[type=password],input[type=number],input[type=date],input[type=url],select,textarea{width:100%;padding:8px 10px;border:1px solid #c5ccd6;border-radius:6px;font:inherit;background:#fff}
textarea{min-height:110px}
textarea.code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.88rem;min-height:420px}
button,.btn{display:inline-block;background:var(--acc);color:#fff;border:0;border-radius:6px;padding:9px 16px;font:inherit;cursor:pointer;text-decoration:none}
button.sec,.btn.sec{background:#fff;color:var(--acc);border:1px solid var(--acc)}
button.danger{background:var(--bad)}
button.link{background:none;color:var(--muted);padding:0;border:0}
form.inline{display:inline}
.row{display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end}.row>*{flex:1;min-width:160px}
.muted{color:var(--muted)}.small{font-size:.86rem}
.flash{background:#e8f5ec;border:1px solid #b5dcc2;padding:10px 14px;border-radius:6px;margin-bottom:16px}
.error{background:#fdecea;border:1px solid #f3b8b2;padding:10px 14px;border-radius:6px;margin-bottom:16px}
.badge{display:inline-block;padding:2px 9px;border-radius:20px;font-size:.78rem;background:#eceff3;white-space:nowrap}
.st-enviado{background:#e9f0f7;color:#1f4e79}.st-en_revision{background:#fff4d6;color:var(--warn)}
.st-requiere_cambios{background:#fde9d7;color:#9a3d00}.st-aceptado{background:#e3f4ea;color:var(--ok)}
.st-rechazado{background:#fdecea;color:var(--bad)}.st-en_marcaje{background:#efe8fb;color:#5b3a9a}.st-publicado{background:#1e7b46;color:#fff}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px}.tabs a{padding:6px 12px;border-radius:20px;background:#fff;border:1px solid var(--line);text-decoration:none;font-size:.9rem}
.tabs a.on{background:var(--acc);color:#fff;border-color:var(--acc)}
.foot{color:var(--muted);font-size:.85rem;padding:24px 20px;border-top:1px solid var(--line)}
.art-list .item{padding:14px 0;border-bottom:1px solid var(--line)}
.art-list .item h3{margin:0 0 4px;font-family:Georgia,serif;font-weight:normal;font-size:1.15rem}
.kv{display:grid;grid-template-columns:170px 1fr;gap:4px 14px}.kv dt{color:var(--muted)}.kv dd{margin:0}
.timeline{list-style:none;padding:0;margin:0}.timeline li{padding:6px 0;border-bottom:1px dashed var(--line);font-size:.9rem}
.scores td{text-align:center}.scores td:first-child{text-align:left}
pre.xml{background:#0f1720;color:#d6e2f0;padding:14px;border-radius:8px;overflow:auto;font-size:.8rem;max-height:520px}
`;
