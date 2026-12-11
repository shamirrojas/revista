// Gestión editorial: envíos, asignación de evaluadores, decisiones, usuarios, números y ajustes.
import { html, layout, htmlResponse, redirect, flash, badge, fmtDate, hasRole, saveFile, logEvent, UserError, notFound, forbidden, fullName,
  hashPassword, randomHex, STATUS, RECOMMENDATION, DECISION, REVIEW_STATUS } from './lib.js';
import { requireUser, validEmail } from './auth.js';
import { loadSubmission, filesTable, reviewBlock } from './author.js';
import { publishArticle } from './markup.js';

const clean = v => String(v ?? '').trim();
export function requireEditor(ctx) {
  const r = requireUser(ctx); if (r) return r;
  if (!hasRole(ctx.user, 'editor')) return forbidden(ctx);
  return null;
}
const editorNav = (active) => html`<div class="tabs">
  ${[['/editor', 'Envíos'], ['/editor/usuarios', 'Usuarios'], ['/editor/numeros', 'Números'], ['/editor/ajustes', 'Ajustes de la revista']]
    .map(([h, t]) => html`<a href="${h}" class="${active === h ? 'on' : ''}">${t}</a>`)}</div>`;

export async function list(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const st = ctx.url.searchParams.get('estado') || 'activos';
  const where = st === 'activos' ? `s.status NOT IN ('rechazado','publicado')` : st === 'todos' ? '1=1' : 's.status = ?';
  const stmt = ctx.db.prepare(
    `SELECT s.*,
       (SELECT COUNT(*) FROM review_assignments a WHERE a.submission_id = s.id AND a.round = s.round AND a.status NOT IN ('declinada','cancelada')) AS assigned,
       (SELECT COUNT(*) FROM review_assignments a WHERE a.submission_id = s.id AND a.round = s.round AND a.status = 'completada') AS done,
       (SELECT COUNT(*) FROM review_assignments a WHERE a.submission_id = s.id AND a.round = s.round AND a.status IN ('invitado','aceptada') AND a.due_date < date('now')) AS late
     FROM submissions s WHERE ${where} ORDER BY s.updated_at DESC LIMIT 300`);
  const { results } = await (where.includes('?') ? stmt.bind(st) : stmt).all();
  const { results: counts } = await ctx.db.prepare('SELECT status, COUNT(*) AS n FROM submissions GROUP BY status').all();
  const c = Object.fromEntries(counts.map(x => [x.status, x.n]));
  const tabs = [['activos', 'Activos'], ...Object.entries(STATUS), ['todos', 'Todos']];
  return htmlResponse(layout(ctx, 'Panel editorial', html`
  <h1>Panel editorial</h1>
  ${editorNav('/editor')}
  <div class="grid" style="margin-bottom:16px">
    <div class="card"><div class="muted small">Nuevos o corregidos por revisar</div><div style="font-size:1.8rem">${c.enviado || 0}</div></div>
    <div class="card"><div class="muted small">En evaluación</div><div style="font-size:1.8rem">${c.en_revision || 0}</div></div>
    <div class="card"><div class="muted small">Esperando correcciones del autor</div><div style="font-size:1.8rem">${c.requiere_cambios || 0}</div></div>
    <div class="card"><div class="muted small">Aceptados y en marcaje</div><div style="font-size:1.8rem">${(c.aceptado || 0) + (c.en_marcaje || 0)}</div></div>
  </div>
  <div class="tabs">${tabs.map(([k, t]) => html`<a href="/editor?estado=${k}" class="${st === k ? 'on' : ''}">${t}${c[k] ? ` (${c[k]})` : ''}</a>`)}</div>
  ${results.length ? html`<table><thead><tr><th>#</th><th>Título</th><th>Autores</th><th>Estado</th><th>Ronda</th><th>Evaluaciones</th><th>Actualizado</th></tr></thead><tbody>
  ${results.map(s => { const au = JSON.parse(s.authors_json || '[]'); return html`<tr>
    <td>${s.id}</td><td><a href="/editor/envio/${s.id}">${s.title}</a><div class="small muted">${s.section}</div></td>
    <td class="small">${au.map(a => a.surname).join(', ')}</td><td>${badge(s.status)}</td><td>${s.round}</td>
    <td class="small">${s.assigned ? `${s.done}/${s.assigned}` : '-'}${s.late ? html` <span class="badge st-rechazado">${s.late} vencida(s)</span>` : ''}</td>
    <td class="small">${fmtDate(s.updated_at)}</td></tr>`; })}
  </tbody></table>` : html`<p class="card muted">No hay envíos en esta vista.</p>`}`));
}

export async function view(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  const db = ctx.db;
  const [{ results: files }, { results: assigns }, { results: decisions }, { results: events }, { results: issues }] = await Promise.all([
    db.prepare(`SELECT * FROM files WHERE submission_id = ? AND kind != 'imagen_marcaje' ORDER BY round DESC, created_at DESC`).bind(s.id).all(),
    db.prepare(`SELECT a.*, u.name, u.surname, u.email FROM review_assignments a JOIN users u ON u.id = a.reviewer_id WHERE a.submission_id = ? ORDER BY a.round DESC, a.id`).bind(s.id).all(),
    db.prepare(`SELECT d.*, u.name, u.surname FROM decisions d JOIN users u ON u.id = d.editor_id WHERE d.submission_id = ? ORDER BY d.created_at DESC`).bind(s.id).all(),
    db.prepare(`SELECT e.*, u.name, u.surname FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.submission_id = ? ORDER BY e.created_at DESC, e.id DESC`).bind(s.id).all(),
    db.prepare(`SELECT * FROM issues ORDER BY year DESC, volume DESC, number DESC`).all(),
  ]);
  // Candidatos: usuarios con rol evaluador, sin incluir a los autores del envío.
  const authorEmails = new Set(s.authors.map(a => a.email).filter(Boolean));
  const { results: reviewers } = await db.prepare(
    `SELECT u.id, u.name, u.surname, u.email, u.affiliation, u.expertise,
       (SELECT COUNT(*) FROM review_assignments a WHERE a.reviewer_id = u.id AND a.status IN ('invitado','aceptada')) AS load
     FROM users u WHERE u.active = 1 AND (',' || u.roles || ',') LIKE '%,evaluador,%' ORDER BY u.surname`).all();
  const already = new Set(assigns.filter(a => a.round === s.round && !['declinada', 'cancelada'].includes(a.status)).map(a => a.reviewer_id));
  const candidates = reviewers.filter(u => !authorEmails.has(u.email) && u.id !== s.submitter_id && !already.has(u.id));
  const due = new Date(Date.now() + (+ctx.settings.review_days || 21) * 864e5).toISOString().slice(0, 10);
  const current = assigns.filter(a => a.round === s.round);
  const previous = assigns.filter(a => a.round !== s.round);
  const canMarkup = ['aceptado', 'en_marcaje', 'publicado'].includes(s.status);
  const recCount = current.filter(a => a.status === 'completada').reduce((m, a) => (m[a.recommendation] = (m[a.recommendation] || 0) + 1, m), {});

  return htmlResponse(layout(ctx, s.title, html`
  ${editorNav('/editor')}
  <h1>${s.title}</h1>
  <p>${badge(s.status)} · Envío #${s.id} · Ronda ${s.round} · Recibido ${fmtDate(s.received_at)}${s.accepted_at ? ` · Aceptado ${fmtDate(s.accepted_at)}` : ''}</p>
  ${canMarkup ? html`<p><a class="btn" href="/editor/marcaje/${s.id}">Abrir marcaje JATS</a> ${s.status === 'publicado' ? html`<a class="btn sec" href="/articulo/${s.id}">Ver publicado</a>` : ''}</p>` : ''}

  <h2>Evaluadores de la ronda ${s.round}</h2>
  ${current.length ? html`<table><thead><tr><th>Evaluador</th><th>Estado</th><th>Límite</th><th>Recomendación</th><th></th></tr></thead><tbody>
    ${current.map(a => html`<tr><td>${a.name} ${a.surname}<div class="small muted">${a.email}</div></td><td>${REVIEW_STATUS[a.status]}</td>
      <td>${a.due_date || ''}${['invitado', 'aceptada'].includes(a.status) && a.due_date < new Date().toISOString().slice(0, 10) ? html` <span class="badge st-rechazado">vencida</span>` : ''}</td>
      <td>${RECOMMENDATION[a.recommendation] || ''}</td>
      <td>${['invitado', 'aceptada'].includes(a.status) ? html`<form method="post" action="/editor/envio/${s.id}/cancelar/${a.id}" class="inline"><button class="link">Cancelar</button></form>` : ''}</td></tr>`)}
  </tbody></table>` : html`<p class="muted">Aún no hay evaluadores asignados en esta ronda.</p>`}
  ${!['rechazado', 'publicado', 'aceptado', 'en_marcaje'].includes(s.status) ? html`
  <form method="post" action="/editor/envio/${s.id}/asignar" class="card">
    <div class="row">
      <div style="flex:3"><label>Asignar evaluador</label><select name="reviewer_id" required><option value="">Elige un evaluador</option>
        ${candidates.map(u => html`<option value="${u.id}">${u.surname}, ${u.name} · ${u.expertise || 'sin áreas'} · ${u.load} activa(s)</option>`)}</select></div>
      <div><label>Fecha límite</label><input type="date" name="due_date" value="${due}" required></div>
      <div style="flex:0"><button>Asignar</button></div>
    </div>
    <p class="small muted">No aparecen los autores del envío ni quien ya está asignado. Para invitar a alguien nuevo, crea su cuenta en <a href="/editor/usuarios">Usuarios</a> con rol de evaluador.</p>
  </form>` : ''}
  ${current.filter(a => a.status === 'completada').map(a => reviewBlock(a, `${a.name} ${a.surname}`, { forEditor: true }))}

  ${!['rechazado', 'publicado', 'en_marcaje'].includes(s.status) ? html`
  <h2>Decisión editorial</h2>
  ${Object.keys(recCount).length ? html`<p class="small">Resumen de recomendaciones: ${Object.entries(recCount).map(([k, n]) => `${RECOMMENDATION[k]}: ${n}`).join(' · ')}</p>` : ''}
  <form method="post" action="/editor/envio/${s.id}/decision" class="card">
    <label>Decisión</label><select name="decision" required>
      ${Object.entries(DECISION).map(([k, t]) => html`<option value="${k}">${t}</option>`)}</select>
    <label>Mensaje para el autor <span class="hint">(lo verá en su panel junto con los comentarios de los evaluadores)</span></label>
    <textarea name="message"></textarea>
    <p><button>Registrar decisión</button></p>
  </form>` : ''}

  <h2>Número de publicación</h2>
  <form method="post" action="/editor/envio/${s.id}/numero" class="card row">
    <div><select name="issue_id"><option value="">Sin asignar</option>${issues.map(i => html`<option value="${i.id}" ${s.issue_id === i.id ? 'selected' : ''}>Vol. ${i.volume}, núm. ${i.number} (${i.year})${i.published ? ' · publicado' : ''}</option>`)}</select></div>
    <div style="flex:0"><button class="sec">Guardar</button></div>
  </form>

  <h2>Metadatos del envío</h2>
  <div class="card"><dl class="kv">
    <dt>Sección</dt><dd>${s.section}</dd><dt>Idioma</dt><dd>${s.language}</dd>
    <dt>Título en inglés</dt><dd>${s.title_en}</dd>
    <dt>Autores</dt><dd>${s.authors.map(a => html`<div>${a.given} ${a.surname}${a.corresp ? ' (correspondencia)' : ''} · ${a.affiliation || ''} ${a.country ? `(${a.country})` : ''} · ${a.email || ''} ${a.orcid ? `· ORCID ${a.orcid}` : ''}</div>`)}</dd>
    <dt>Palabras clave</dt><dd>${s.keywords}</dd><dt>Keywords</dt><dd>${s.keywords_en}</dd>
    <dt>Resumen</dt><dd style="white-space:pre-wrap">${s.abstract}</dd>
    <dt>Abstract</dt><dd style="white-space:pre-wrap">${s.abstract_en}</dd>
    <dt>Carta al editor</dt><dd style="white-space:pre-wrap">${s.cover_letter}</dd>
  </dl></div>

  <h2>Archivos</h2>${filesTable(files)}
  <form method="post" action="/editor/envio/${s.id}/archivo" enctype="multipart/form-data" class="card row">
    <div><label>Subir archivo</label><input type="file" name="file" required></div>
    <div><label>Tipo</label><select name="kind"><option value="fuente_marcaje">Fuente para marcaje (versión final)</option><option value="manuscrito_anonimo">Manuscrito anónimo (corregido por el editor)</option></select></div>
    <div style="flex:0"><button class="sec">Subir</button></div>
  </form>

  ${previous.length ? html`<h2>Rondas anteriores</h2>${previous.filter(a => a.status === 'completada').map(a => reviewBlock(a, `Ronda ${a.round} · ${a.name} ${a.surname}`, { forEditor: true }))}` : ''}

  <h2>Historial</h2>
  <ul class="timeline card">
    ${decisions.map(d => html`<li><strong>Decisión: ${DECISION[d.decision]}</strong> (ronda ${d.round}) por ${d.name} ${d.surname} · ${fmtDate(d.created_at)}</li>`)}
    ${events.map(e => html`<li>${e.action}${e.detail ? html` <span class="muted">· ${e.detail}</span>` : ''} <span class="small muted">· ${e.name ? `${e.name} ${e.surname} · ` : ''}${fmtDate(e.created_at)}</span></li>`)}
  </ul>`));
}

export async function assign(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  const f = await ctx.request.formData();
  const rid = +f.get('reviewer_id');
  const u = await ctx.db.prepare('SELECT * FROM users WHERE id = ?').bind(rid).first();
  if (!u) throw new UserError('Evaluador no encontrado.');
  if (u.id === s.submitter_id || s.authors.some(a => a.email && a.email === u.email)) throw new UserError('No puedes asignar a un autor del manuscrito como evaluador.');
  const dup = await ctx.db.prepare(`SELECT id FROM review_assignments WHERE submission_id=? AND reviewer_id=? AND round=? AND status NOT IN ('declinada','cancelada')`).bind(s.id, rid, s.round).first();
  if (dup) throw new UserError('Ese evaluador ya está asignado en esta ronda.');
  const due = /^\d{4}-\d{2}-\d{2}$/.test(f.get('due_date')) ? f.get('due_date') : null;
  await ctx.db.prepare('INSERT INTO review_assignments (submission_id, reviewer_id, round, due_date) VALUES (?, ?, ?, ?)').bind(s.id, rid, s.round, due).run();
  if (s.status === 'enviado') await ctx.db.prepare(`UPDATE submissions SET status='en_revision' WHERE id=?`).bind(s.id).run();
  await ctx.db.prepare(`UPDATE submissions SET updated_at=datetime('now'), editor_id=COALESCE(editor_id, ?) WHERE id=?`).bind(ctx.user.id, s.id).run();
  await logEvent(ctx.db, s.id, ctx.user.id, 'Evaluador asignado', `${u.name} ${u.surname} · ronda ${s.round} · límite ${due || 'sin fecha'}`);
  return flash(`/editor/envio/${s.id}`, `${u.name} ${u.surname} quedó asignado. Verá la invitación en su panel.`);
}

export async function cancelAssignment(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const a = await ctx.db.prepare('SELECT * FROM review_assignments WHERE id = ? AND submission_id = ?').bind(+ctx.params.aid, +ctx.params.id).first();
  if (!a) return notFound(ctx);
  await ctx.db.prepare(`UPDATE review_assignments SET status='cancelada' WHERE id=?`).bind(a.id).run();
  await logEvent(ctx.db, a.submission_id, ctx.user.id, 'Asignación cancelada', `Asignación #${a.id}`);
  return flash(`/editor/envio/${a.submission_id}`, 'Asignación cancelada.');
}

export async function decide(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  const f = await ctx.request.formData();
  const d = f.get('decision');
  if (!DECISION[d]) throw new UserError('Decisión no válida.');
  const status = { enviar_revision: 'en_revision', cambios_menores: 'requiere_cambios', cambios_mayores: 'requiere_cambios', aceptar: 'aceptado', rechazar: 'rechazado' }[d];
  await ctx.db.prepare('INSERT INTO decisions (submission_id, round, editor_id, decision, message) VALUES (?, ?, ?, ?, ?)').bind(s.id, s.round, ctx.user.id, d, clean(f.get('message'))).run();
  await ctx.db.prepare(`UPDATE submissions SET status=?, updated_at=datetime('now'), accepted_at = CASE WHEN ? = 'aceptado' THEN datetime('now') ELSE accepted_at END, editor_id=COALESCE(editor_id, ?) WHERE id=?`)
    .bind(status, status, ctx.user.id, s.id).run();
  if (['aceptar', 'rechazar'].includes(d)) {
    await ctx.db.prepare(`UPDATE review_assignments SET status='cancelada' WHERE submission_id=? AND status IN ('invitado','aceptada')`).bind(s.id).run();
  }
  await logEvent(ctx.db, s.id, ctx.user.id, `Decisión editorial: ${DECISION[d]}`, `Ronda ${s.round}`);
  return flash(`/editor/envio/${s.id}`, `Decisión registrada: ${DECISION[d]}.`);
}

export async function setIssue(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const f = await ctx.request.formData();
  const iid = f.get('issue_id') ? +f.get('issue_id') : null;
  await ctx.db.prepare(`UPDATE submissions SET issue_id=?, updated_at=datetime('now') WHERE id=?`).bind(iid, +ctx.params.id).run();
  return flash(`/editor/envio/${ctx.params.id}`, 'Número actualizado.');
}

export async function uploadFile(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  const f = await ctx.request.formData();
  const kind = ['fuente_marcaje', 'manuscrito_anonimo'].includes(f.get('kind')) ? f.get('kind') : 'fuente_marcaje';
  await saveFile(ctx.env, { submissionId: s.id, kind, round: s.round, file: f.get('file'), userId: ctx.user.id });
  await logEvent(ctx.db, s.id, ctx.user.id, 'Archivo subido por el editor', kind);
  return flash(`/editor/envio/${s.id}`, 'Archivo subido.');
}

// ---------- Usuarios ----------
const ROLES = ['autor', 'evaluador', 'editor', 'admin'];
export async function users(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const q = clean(ctx.url.searchParams.get('q'));
  const stmt = q
    ? ctx.db.prepare(`SELECT * FROM users WHERE name LIKE ?1 OR surname LIKE ?1 OR email LIKE ?1 OR expertise LIKE ?1 ORDER BY surname LIMIT 200`).bind(`%${q}%`)
    : ctx.db.prepare(`SELECT * FROM users ORDER BY created_at DESC LIMIT 200`);
  const { results } = await stmt.all();
  const temp = ctx.url.searchParams.get('temp');
  const isAdmin = hasRole(ctx.user, 'admin') && ctx.user.roleList.includes('admin');
  return htmlResponse(layout(ctx, 'Usuarios', html`
  <h1>Usuarios</h1>${editorNav('/editor/usuarios')}
  ${temp ? html`<div class="flash">Contraseña temporal: <code>${temp}</code>. Compártela con la persona; podrá cambiarla en su perfil. No se volverá a mostrar.</div>` : ''}
  <form class="row" method="get"><div><input type="text" name="q" value="${q}" placeholder="Buscar por nombre, correo o especialidad"></div><div style="flex:0"><button class="sec">Buscar</button></div></form>
  <table style="margin-top:12px"><thead><tr><th>Nombre</th><th>Institución / especialidad</th><th>Roles</th><th></th></tr></thead><tbody>
  ${results.map(u => html`<tr><td>${u.surname}, ${u.name}<div class="small muted">${u.email}</div>${u.active ? '' : html`<span class="badge st-rechazado">inactivo</span>`}</td>
    <td class="small">${u.affiliation}<div class="muted">${u.expertise}</div></td>
    <td><form method="post" action="/editor/usuarios/${u.id}" class="small">
      ${ROLES.map(rl => html`<label style="display:inline;font-weight:normal;margin-right:8px"><input type="checkbox" name="roles" value="${rl}" ${u.roles.split(',').includes(rl) ? 'checked' : ''} ${(rl === 'admin' || rl === 'editor') && !isAdmin ? 'disabled' : ''}> ${rl}</label>`)}
      <label style="display:inline;font-weight:normal"><input type="checkbox" name="active" value="1" ${u.active ? 'checked' : ''}> activo</label>
      <label style="display:inline;font-weight:normal;margin-left:8px"><input type="checkbox" name="reset" value="1"> nueva contraseña</label>
      <button class="sec" style="padding:3px 10px;margin-left:6px">Guardar</button></form></td><td></td></tr>`)}
  </tbody></table>
  <h2>Crear cuenta</h2>
  <form method="post" action="/editor/usuarios" class="card">
    <div class="row"><div><label>Nombre(s)</label><input type="text" name="name" required></div><div><label>Apellido(s)</label><input type="text" name="surname" required></div><div><label>Correo</label><input type="email" name="email" required></div></div>
    <div class="row"><div><label>Institución</label><input type="text" name="affiliation"></div><div><label>Especialidad</label><input type="text" name="expertise"></div>
    <div><label>Rol</label><select name="role"><option value="evaluador">Evaluador</option><option value="autor">Autor</option>${isAdmin ? html`<option value="editor">Editor</option>` : ''}</select></div></div>
    <p><button>Crear cuenta con contraseña temporal</button></p>
  </form>`));
}

export async function createUser(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const f = await ctx.request.formData();
  const email = clean(f.get('email')).toLowerCase();
  if (!validEmail(email)) throw new UserError('Correo no válido.');
  if (await ctx.db.prepare('SELECT id FROM users WHERE email=?').bind(email).first()) throw new UserError('Ya existe una cuenta con ese correo.');
  let role = f.get('role');
  if (role === 'editor' && !ctx.user.roleList.includes('admin')) role = 'evaluador';
  const roles = role === 'editor' ? 'autor,evaluador,editor' : role === 'evaluador' ? 'autor,evaluador' : 'autor';
  const temp = randomHex(5);
  const salt = randomHex(16);
  await ctx.db.prepare('INSERT INTO users (email, name, surname, password_hash, salt, roles, affiliation, expertise) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(email, clean(f.get('name')), clean(f.get('surname')), await hashPassword(temp, salt), salt, roles, clean(f.get('affiliation')), clean(f.get('expertise'))).run();
  return redirect(`/editor/usuarios?q=${encodeURIComponent(email)}&temp=${temp}`);
}

export async function updateUser(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const f = await ctx.request.formData();
  const u = await ctx.db.prepare('SELECT * FROM users WHERE id=?').bind(+ctx.params.id).first();
  if (!u) return notFound(ctx);
  const isAdmin = ctx.user.roleList.includes('admin');
  let roles = f.getAll('roles').filter(x => ROLES.includes(x));
  if (!isAdmin) {
    // Un editor sin rol admin no puede dar ni quitar roles de editor/admin.
    const keep = u.roles.split(',').filter(x => x === 'editor' || x === 'admin');
    roles = [...new Set([...roles.filter(x => x !== 'editor' && x !== 'admin'), ...keep])];
  }
  if (u.id === ctx.user.id && isAdmin && !roles.includes('admin')) throw new UserError('No puedes quitarte el rol de administrador a ti mismo.');
  if (!roles.length) roles = ['autor'];
  await ctx.db.prepare('UPDATE users SET roles=?, active=? WHERE id=?').bind(roles.join(','), f.get('active') ? 1 : 0, u.id).run();
  if (!f.get('active')) await ctx.db.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run();
  if (f.get('reset')) {
    const temp = randomHex(5), salt = randomHex(16);
    await ctx.db.prepare('UPDATE users SET password_hash=?, salt=? WHERE id=?').bind(await hashPassword(temp, salt), salt, u.id).run();
    await ctx.db.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run();
    return redirect(`/editor/usuarios?q=${encodeURIComponent(u.email)}&temp=${temp}`);
  }
  return flash(`/editor/usuarios?q=${encodeURIComponent(u.email)}`, 'Usuario actualizado.');
}

// ---------- Números ----------
export async function issues(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const { results } = await ctx.db.prepare(`SELECT i.*, (SELECT COUNT(*) FROM submissions s WHERE s.issue_id = i.id) AS n FROM issues i ORDER BY year DESC, volume DESC, number DESC`).all();
  const y = new Date().getFullYear();
  return htmlResponse(layout(ctx, 'Números', html`
  <h1>Números</h1>${editorNav('/editor/numeros')}
  ${results.length ? html`<table><thead><tr><th>Número</th><th>Título</th><th>Artículos</th><th>Estado</th></tr></thead><tbody>
    ${results.map(i => html`<tr><td><a href="/editor/numero/${i.id}">Vol. ${i.volume}, núm. ${i.number} (${i.year})</a></td><td>${i.title}</td><td>${i.n}</td><td>${i.published ? `Publicado ${fmtDate(i.published_at)}` : 'En preparación'}</td></tr>`)}
  </tbody></table>` : html`<p class="muted">Aún no hay números.</p>`}
  <h2>Crear número</h2>
  <form method="post" class="card"><div class="row">
    <div><label>Volumen</label><input type="number" name="volume" required min="1" value="1"></div>
    <div><label>Número</label><input type="number" name="number" required min="1" value="1"></div>
    <div><label>Año</label><input type="number" name="year" required value="${y}"></div>
    <div style="flex:2"><label>Título (opcional)</label><input type="text" name="title"></div></div>
    <label>Presentación</label><textarea name="description"></textarea>
    <p><button>Crear número</button></p></form>`));
}

export async function createIssue(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const f = await ctx.request.formData();
  const i = await ctx.db.prepare('INSERT INTO issues (volume, number, year, title, description) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .bind(+f.get('volume') || 1, +f.get('number') || 1, +f.get('year') || new Date().getFullYear(), clean(f.get('title')), clean(f.get('description'))).first();
  return flash(`/editor/numero/${i.id}`, 'Número creado. Asigna artículos desde cada envío aceptado.');
}

export async function issue(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const i = await ctx.db.prepare('SELECT * FROM issues WHERE id=?').bind(+ctx.params.id).first();
  if (!i) return notFound(ctx);
  const { results: arts } = await ctx.db.prepare(
    `SELECT s.*, m.submission_id AS has_markup, m.data_json FROM submissions s LEFT JOIN markup m ON m.submission_id = s.id WHERE s.issue_id = ? ORDER BY s.section, s.id`
  ).bind(i.id).all();
  const ready = arts.filter(a => a.has_markup && ['aceptado', 'en_marcaje', 'publicado'].includes(a.status));
  return htmlResponse(layout(ctx, `Vol. ${i.volume}, núm. ${i.number}`, html`
  ${editorNav('/editor/numeros')}
  <h1>Vol. ${i.volume}, núm. ${i.number} (${i.year})</h1>
  <p>${i.published ? html`<span class="badge st-publicado">Publicado ${fmtDate(i.published_at)}</span> <a href="/numero/${i.id}">Ver en el sitio</a>` : html`<span class="badge">En preparación</span>`}</p>
  <h2>Artículos</h2>
  ${arts.length ? html`<table><thead><tr><th>Artículo</th><th>Sección</th><th>Estado</th><th>Marcaje</th><th>Páginas</th></tr></thead><tbody>
    ${arts.map(a => { const d = a.data_json ? JSON.parse(a.data_json) : {}; return html`<tr><td><a href="/editor/envio/${a.id}">${a.title}</a></td><td class="small">${a.section}</td><td>${badge(a.status)}</td>
      <td>${a.has_markup ? html`<a href="/editor/marcaje/${a.id}">Listo</a>` : ['aceptado', 'en_marcaje'].includes(a.status) ? html`<a href="/editor/marcaje/${a.id}">Pendiente</a>` : '-'}</td><td>${d.fpage ? `${d.fpage}-${d.lpage || ''}` : d.elocation || ''}</td></tr>`; })}
  </tbody></table>` : html`<p class="muted">Asigna artículos a este número desde la página de cada envío aceptado.</p>`}
  ${!i.published ? html`<form method="post" action="/editor/numero/${i.id}/publicar" class="card">
    <p>Al publicar, los ${ready.length} artículo(s) con marcaje pasan a estado <strong>Publicado</strong> y aparecen en el sitio público con su HTML, PDF y XML JATS.${arts.length > ready.length ? ` ${arts.length - ready.length} artículo(s) sin marcaje no se publicarán.` : ''}</p>
    <label>Fecha de publicación</label><input type="date" name="date" value="${new Date().toISOString().slice(0, 10)}" style="max-width:200px">
    <p><button ${ready.length ? '' : 'disabled'}>Publicar número</button></p></form>` : ''}
  <h2>Datos del número</h2>
  <form method="post" class="card"><div class="row">
    <div><label>Volumen</label><input type="number" name="volume" value="${i.volume}"></div>
    <div><label>Número</label><input type="number" name="number" value="${i.number}"></div>
    <div><label>Año</label><input type="number" name="year" value="${i.year}"></div>
    <div style="flex:2"><label>Título</label><input type="text" name="title" value="${i.title}"></div></div>
    <label>Presentación</label><textarea name="description">${i.description}</textarea>
    <p><button class="sec">Guardar</button></p></form>`));
}

export async function updateIssue(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const f = await ctx.request.formData();
  await ctx.db.prepare('UPDATE issues SET volume=?, number=?, year=?, title=?, description=? WHERE id=?')
    .bind(+f.get('volume'), +f.get('number'), +f.get('year'), clean(f.get('title')), clean(f.get('description')), +ctx.params.id).run();
  return flash(`/editor/numero/${ctx.params.id}`, 'Número actualizado.');
}

export async function publishIssue(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const i = await ctx.db.prepare('SELECT * FROM issues WHERE id=?').bind(+ctx.params.id).first();
  if (!i) return notFound(ctx);
  const f = await ctx.request.formData();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(f.get('date')) ? f.get('date') : new Date().toISOString().slice(0, 10);
  const { results: arts } = await ctx.db.prepare(
    `SELECT s.id FROM submissions s JOIN markup m ON m.submission_id = s.id WHERE s.issue_id = ? AND s.status IN ('aceptado','en_marcaje','publicado')`
  ).bind(i.id).all();
  if (!arts.length) throw new UserError('No hay artículos con marcaje en este número.');
  await ctx.db.prepare('UPDATE issues SET published=1, published_at=? WHERE id=?').bind(date, i.id).run();
  for (const a of arts) await publishArticle(ctx, a.id, date, { ...i, published: 1 });
  return flash(`/editor/numero/${i.id}`, `Número publicado con ${arts.length} artículo(s).`);
}

// ---------- Ajustes ----------
const SETTINGS = [
  ['journal_title', 'Nombre de la revista'], ['journal_abbrev', 'Abreviatura'], ['issn_print', 'ISSN impreso'], ['issn_online', 'ISSN en línea'],
  ['publisher', 'Institución editora'], ['doi_prefix', 'Prefijo DOI (por ejemplo 10.12345)'], ['license_url', 'URL de la licencia'],
  ['license_text', 'Texto de la licencia', 1], ['about', 'Acerca de la revista (enfoque, alcance, política de acceso abierto)', 1],
  ['guidelines', 'Directrices para autores', 1], ['review_days', 'Días para entregar una evaluación'],
];
export async function settingsForm(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = ctx.settings;
  return htmlResponse(layout(ctx, 'Ajustes', html`
  <h1>Ajustes de la revista</h1>${editorNav('/editor/ajustes')}
  <form method="post" class="card">
    ${SETTINGS.map(([k, t, long]) => html`<label>${t}</label>${long ? html`<textarea name="${k}" style="min-height:${k === 'license_text' ? 70 : 180}px">${s[k] || ''}</textarea>` : html`<input type="text" name="${k}" value="${s[k] || ''}">`}`)}
    <p><button>Guardar</button></p>
  </form>`));
}
export async function saveSettings(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const f = await ctx.request.formData();
  const stmts = SETTINGS.map(([k]) => ctx.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, clean(f.get(k))));
  await ctx.db.batch(stmts);
  return flash('/editor/ajustes', 'Ajustes guardados.');
}
