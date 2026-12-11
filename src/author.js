// Panel personal, envío de manuscritos, seguimiento y descarga de archivos.
import { html, raw, layout, htmlResponse, redirect, flash, badge, fmtDate, hasRole, saveFile, logEvent, UserError, notFound, forbidden, fullName,
  STATUS, RECOMMENDATION, DECISION, REVIEW_STATUS, CRITERIA } from './lib.js';
import { requireUser, validEmail, validOrcid } from './auth.js';

export const SECTIONS = ['Artículo de investigación', 'Artículo de revisión', 'Ensayo', 'Reporte de caso', 'Reseña', 'Editorial'];
const clean = v => String(v ?? '').trim();

export async function dashboard(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const u = ctx.user;
  const { results: subs } = await ctx.db.prepare('SELECT * FROM submissions WHERE submitter_id = ? ORDER BY updated_at DESC').bind(u.id).all();
  let reviews = [];
  if (hasRole(u, 'evaluador') || u.roleList.includes('evaluador')) {
    reviews = (await ctx.db.prepare(
      `SELECT a.*, s.title FROM review_assignments a JOIN submissions s ON s.id = a.submission_id
       WHERE a.reviewer_id = ? AND a.status IN ('invitado','aceptada','completada') ORDER BY a.status = 'completada', a.due_date`
    ).bind(u.id).all()).results;
  }
  const pendingRev = reviews.filter(a => a.status !== 'completada');
  const actionNeeded = subs.filter(s => s.status === 'requiere_cambios');
  return htmlResponse(layout(ctx, 'Mi panel', html`
  <h1>Hola, ${u.name}</h1>
  ${actionNeeded.length ? html`<div class="error">Tienes ${actionNeeded.length} envío(s) con cambios solicitados. Revisa los dictámenes y sube la versión corregida.</div>` : ''}
  ${pendingRev.length ? html`<div class="flash">Tienes ${pendingRev.length} evaluación(es) pendiente(s).</div>` : ''}
  <div class="row" style="align-items:center"><h2 style="margin:0">Mis envíos</h2><div style="text-align:right"><a class="btn" href="/envio/nuevo">Nuevo envío</a></div></div>
  ${subs.length ? html`<table><thead><tr><th>#</th><th>Título</th><th>Estado</th><th>Ronda</th><th>Actualizado</th></tr></thead><tbody>
    ${subs.map(s => html`<tr><td>${s.id}</td><td><a href="/envio/${s.id}">${s.title}</a></td><td>${badge(s.status)}</td><td>${s.round}</td><td>${fmtDate(s.updated_at)}</td></tr>`)}
  </tbody></table>` : html`<p class="card muted">Aún no tienes envíos. Lee las <a href="/envios">directrices</a> y crea tu primer envío.</p>`}
  ${reviews.length ? html`<h2>Mis evaluaciones</h2><table><thead><tr><th>Manuscrito</th><th>Ronda</th><th>Estado</th><th>Fecha límite</th></tr></thead><tbody>
    ${reviews.map(a => html`<tr><td><a href="/revision/${a.id}">${a.title}</a></td><td>${a.round}</td><td>${REVIEW_STATUS[a.status]}</td><td>${a.due_date || ''}</td></tr>`)}
  </tbody></table>` : ''}
  ${hasRole(u, 'editor') ? html`<h2>Gestión editorial</h2><p><a class="btn sec" href="/editor">Ir al panel editorial</a></p>` : ''}
  `));
}

export function authorRow(a = {}, i = 0) {
  return html`<div class="card author-row" style="background:#fbfcfd">
    <div class="row">
      <div><label>Nombre(s)</label><input type="text" name="a_given" value="${a.given || ''}" required></div>
      <div><label>Apellido(s)</label><input type="text" name="a_surname" value="${a.surname || ''}" required></div>
      <div><label>Correo</label><input type="email" name="a_email" value="${a.email || ''}"></div>
    </div>
    <div class="row">
      <div><label>Institución</label><input type="text" name="a_affiliation" value="${a.affiliation || ''}"></div>
      <div><label>País</label><input type="text" name="a_country" value="${a.country || ''}"></div>
      <div><label>ORCID</label><input type="text" name="a_orcid" value="${a.orcid || ''}" placeholder="0000-0000-0000-0000"></div>
    </div>
    <label style="font-weight:normal"><input type="radio" name="corresp" value="${i}" ${a.corresp ? 'checked' : ''}> Autor(a) de correspondencia</label>
  </div>`;
}

export async function newForm(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const u = ctx.user;
  const me = { given: u.name, surname: u.surname, email: u.email, affiliation: u.affiliation, country: u.country, orcid: u.orcid, corresp: true };
  return htmlResponse(layout(ctx, 'Nuevo envío', html`
  <h1>Nuevo envío</h1>
  <form method="post" enctype="multipart/form-data">
  <div class="card">
    <h2 style="margin-top:0">1. Lista de comprobación</h2>
    <label style="font-weight:normal"><input type="checkbox" required> El manuscrito es original, no se ha publicado y no está en evaluación en otra revista.</label>
    <label style="font-weight:normal"><input type="checkbox" required> La versión anónima no incluye nombres, afiliaciones, agradecimientos ni autocitas que identifiquen a los autores.</label>
    <label style="font-weight:normal"><input type="checkbox" required> El texto sigue las <a href="/envios" target="_blank">directrices para autores</a>.</label>
  </div>
  <div class="card">
    <h2 style="margin-top:0">2. Datos del artículo</h2>
    <div class="row">
      <div><label>Sección</label><select name="section">${SECTIONS.map(s => html`<option>${s}</option>`)}</select></div>
      <div><label>Idioma del manuscrito</label><select name="language"><option value="es">Español</option><option value="en">Inglés</option><option value="pt">Portugués</option></select></div>
    </div>
    <label>Título</label><input type="text" name="title" required>
    <label>Título en inglés</label><input type="text" name="title_en">
    <label>Resumen <span class="hint">(150 a 250 palabras)</span></label><textarea name="abstract" required></textarea>
    <label>Resumen en inglés (abstract)</label><textarea name="abstract_en"></textarea>
    <div class="row">
      <div><label>Palabras clave <span class="hint">(separadas por punto y coma)</span></label><input type="text" name="keywords" required></div>
      <div><label>Palabras clave en inglés</label><input type="text" name="keywords_en"></div>
    </div>
  </div>
  <div class="card">
    <h2 style="margin-top:0">3. Autores</h2>
    <p class="small muted">Estos datos solo los ve el equipo editorial. Los evaluadores no los ven.</p>
    <div id="authors">${authorRow(me, 0)}</div>
    <button type="button" class="sec" onclick="addAuthor()">Agregar autor(a)</button>
  </div>
  <div class="card">
    <h2 style="margin-top:0">4. Archivos</h2>
    <label>Manuscrito anónimo <span class="hint">(obligatorio; Word .docx preferido; máximo 20 MB)</span></label><input type="file" name="anon" required accept=".docx,.doc,.odt,.pdf,.rtf">
    <label>Manuscrito completo con datos de autores <span class="hint">(opcional)</span></label><input type="file" name="full" accept=".docx,.doc,.odt,.pdf,.rtf">
    <label>Carta de presentación o comentarios al editor</label><textarea name="cover_letter"></textarea>
  </div>
  <p><button>Enviar manuscrito</button></p>
  </form>
  <template id="tpl">${authorRow({}, '__I__')}</template>
  <script>
  function addAuthor(){const box=document.getElementById('authors');const n=box.querySelectorAll('.author-row').length;
  box.insertAdjacentHTML('beforeend',document.getElementById('tpl').innerHTML.replace('__I__',n));}
  </script>`));
}

export function readAuthors(f) {
  const g = k => f.getAll(k).map(clean);
  const given = g('a_given'), surname = g('a_surname'), email = g('a_email'), aff = g('a_affiliation'), country = g('a_country'), orcid = g('a_orcid');
  const corresp = +(f.get('corresp') ?? 0);
  const authors = given.map((_, i) => ({ given: given[i], surname: surname[i], email: (email[i] || '').toLowerCase(), affiliation: aff[i], country: country[i], orcid: orcid[i], corresp: i === corresp }))
    .filter(a => a.given || a.surname);
  if (!authors.length) throw new UserError('Agrega al menos un autor.');
  for (const a of authors) {
    if (a.email && !validEmail(a.email)) throw new UserError(`El correo de ${a.given} ${a.surname} no es válido.`);
    if (!validOrcid(a.orcid)) throw new UserError(`El ORCID de ${a.given} ${a.surname} no tiene el formato correcto.`);
  }
  return authors;
}

export async function create(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const f = await ctx.request.formData();
  const authors = readAuthors(f);
  const title = clean(f.get('title')), abstract = clean(f.get('abstract'));
  if (!title || !abstract) throw new UserError('El título y el resumen son obligatorios.');
  const anon = f.get('anon');
  if (!anon || typeof anon === 'string' || !anon.size) throw new UserError('Sube el manuscrito anónimo.');
  const section = SECTIONS.includes(f.get('section')) ? f.get('section') : SECTIONS[0];
  const lang = ['es', 'en', 'pt'].includes(f.get('language')) ? f.get('language') : 'es';
  const s = await ctx.db.prepare(
    `INSERT INTO submissions (submitter_id, section, language, title, title_en, abstract, abstract_en, keywords, keywords_en, authors_json, cover_letter)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).bind(ctx.user.id, section, lang, title, clean(f.get('title_en')), abstract, clean(f.get('abstract_en')), clean(f.get('keywords')), clean(f.get('keywords_en')), JSON.stringify(authors), clean(f.get('cover_letter'))).first();
  try {
    await saveFile(ctx.env, { submissionId: s.id, kind: 'manuscrito_anonimo', round: 1, file: anon, userId: ctx.user.id });
    await saveFile(ctx.env, { submissionId: s.id, kind: 'manuscrito_completo', round: 1, file: f.get('full'), userId: ctx.user.id });
  } catch (e) {
    await ctx.db.prepare('DELETE FROM files WHERE submission_id = ?').bind(s.id).run();
    await ctx.db.prepare('DELETE FROM submissions WHERE id = ?').bind(s.id).run();
    throw e;
  }
  await logEvent(ctx.db, s.id, ctx.user.id, 'Envío recibido', `Sección: ${section}`);
  return flash(`/envio/${s.id}`, 'Tu manuscrito se envió correctamente. El equipo editorial hará una revisión preliminar.');
}

export async function loadSubmission(ctx, id) {
  const s = await ctx.db.prepare('SELECT * FROM submissions WHERE id = ?').bind(+id).first();
  if (s) s.authors = JSON.parse(s.authors_json || '[]');
  return s;
}

export function filesTable(files, { anonymizeNames = false, subId } = {}) {
  if (!files.length) return html`<p class="muted small">Sin archivos.</p>`;
  const KIND = { manuscrito_anonimo: 'Manuscrito anónimo', manuscrito_completo: 'Manuscrito completo', version_corregida: 'Versión corregida', carta_respuesta: 'Carta de respuesta a evaluadores', adjunto_revision: 'Archivo del evaluador', fuente_marcaje: 'Fuente para marcaje', imagen_marcaje: 'Imagen de marcaje' };
  return html`<table><thead><tr><th>Archivo</th><th>Tipo</th><th>Ronda</th><th>Fecha</th></tr></thead><tbody>
  ${files.map(f => html`<tr><td><a href="/archivo/${f.id}">${anonymizeNames ? `manuscrito-${subId}-ronda${f.round}.${f.filename.split('.').pop()}` : f.filename}</a> <span class="small muted">${Math.ceil(f.size / 1024)} KB</span></td><td>${KIND[f.kind] || f.kind}</td><td>${f.round}</td><td>${fmtDate(f.created_at)}</td></tr>`)}
  </tbody></table>`;
}

export function reviewBlock(a, label, { forEditor = false } = {}) {
  const scores = JSON.parse(a.scores_json || '{}');
  return html`<div class="card">
    <h3 style="margin-top:0">${label} · ${RECOMMENDATION[a.recommendation] || ''}</h3>
    ${forEditor && Object.keys(scores).length ? html`<table class="scores small"><tbody>${CRITERIA.map(([k, t]) => html`<tr><td>${t}</td><td>${scores[k] || '-'} / 5</td></tr>`)}</tbody></table>` : ''}
    <p><strong>Comentarios para el autor</strong></p><div style="white-space:pre-wrap">${a.comments_author}</div>
    ${forEditor && a.comments_editor ? html`<p><strong>Comentarios confidenciales para el editor</strong></p><div style="white-space:pre-wrap">${a.comments_editor}</div>` : ''}
    ${a.file_id ? html`<p><a href="/archivo/${a.file_id}">Archivo adjunto del evaluador</a></p>` : ''}
    <p class="small muted">Entregada el ${fmtDate(a.completed_at)}</p>
  </div>`;
}

export async function view(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  if (s.submitter_id !== ctx.user.id) {
    if (hasRole(ctx.user, 'editor')) return redirect(`/editor/envio/${s.id}`);
    return forbidden(ctx);
  }
  const { results: files } = await ctx.db.prepare(`SELECT * FROM files WHERE submission_id = ? AND kind IN ('manuscrito_anonimo','manuscrito_completo','version_corregida','carta_respuesta') ORDER BY created_at`).bind(s.id).all();
  const { results: reviews } = await ctx.db.prepare(`SELECT * FROM review_assignments WHERE submission_id = ? AND status = 'completada' ORDER BY round, id`).bind(s.id).all();
  const { results: decisions } = await ctx.db.prepare(`SELECT * FROM decisions WHERE submission_id = ? AND decision != 'enviar_revision' ORDER BY created_at`).bind(s.id).all();
  const rounds = [...new Set([...reviews.map(x => x.round), ...decisions.map(x => x.round)])].sort((a, b) => b - a);
  return htmlResponse(layout(ctx, s.title, html`
  <p class="small"><a href="/panel">Mi panel</a></p>
  <h1>${s.title}</h1>
  <p>${badge(s.status)} · Ronda ${s.round} · Recibido el ${fmtDate(s.received_at)}</p>
  ${s.status === 'requiere_cambios' ? html`<div class="card" style="border-color:#e8b27d">
    <h2 style="margin-top:0">Sube tu versión corregida</h2>
    <p>Atiende los comentarios de los evaluadores. Sube la versión corregida <strong>anónima</strong> y una carta que explique cómo atendiste cada comentario.</p>
    <form method="post" action="/envio/${s.id}/correccion" enctype="multipart/form-data">
      <label>Versión corregida anónima</label><input type="file" name="version" required accept=".docx,.doc,.odt,.pdf,.rtf">
      <label>Carta de respuesta a evaluadores</label><input type="file" name="carta" accept=".docx,.doc,.odt,.pdf,.rtf">
      <label>Comentarios al editor</label><textarea name="comentario"></textarea>
      <p><button>Enviar versión corregida</button></p>
    </form></div>` : ''}
  ${rounds.map(rd => html`<h2>Ronda ${rd}</h2>
    ${decisions.filter(d => d.round === rd).map(d => html`<div class="card"><strong>Decisión editorial: ${DECISION[d.decision]}</strong> <span class="small muted">${fmtDate(d.created_at)}</span><div style="white-space:pre-wrap;margin-top:8px">${d.message}</div></div>`)}
    ${reviews.filter(a => a.round === rd).map((a, i) => reviewBlock(a, `Evaluador ${String.fromCharCode(65 + i)}`))}`)}
  <h2>Datos del envío</h2>
  <div class="card"><dl class="kv">
    <dt>Sección</dt><dd>${s.section}</dd>
    <dt>Autores</dt><dd>${s.authors.map(a => `${a.given} ${a.surname}`).join('; ')}</dd>
    <dt>Palabras clave</dt><dd>${s.keywords}</dd>
    <dt>Resumen</dt><dd style="white-space:pre-wrap">${s.abstract}</dd>
  </dl></div>
  <h2>Archivos</h2>${filesTable(files)}
  ${s.status === 'publicado' ? html`<p><a class="btn" href="/articulo/${s.id}">Ver artículo publicado</a></p>` : ''}
  `));
}

export async function resubmit(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s || s.submitter_id !== ctx.user.id) return forbidden(ctx);
  if (s.status !== 'requiere_cambios') throw new UserError('Este envío no tiene cambios pendientes.');
  const f = await ctx.request.formData();
  const round = s.round + 1;
  const v = f.get('version');
  if (!v || typeof v === 'string' || !v.size) throw new UserError('Sube la versión corregida.');
  await saveFile(ctx.env, { submissionId: s.id, kind: 'version_corregida', round, file: v, userId: ctx.user.id });
  await saveFile(ctx.env, { submissionId: s.id, kind: 'carta_respuesta', round, file: f.get('carta'), userId: ctx.user.id });
  await ctx.db.prepare(`UPDATE submissions SET status='enviado', round=?, updated_at=datetime('now') WHERE id=?`).bind(round, s.id).run();
  await logEvent(ctx.db, s.id, ctx.user.id, `Versión corregida recibida (ronda ${round})`, clean(f.get('comentario')));
  return flash(`/envio/${s.id}`, 'Recibimos tu versión corregida.');
}

// Descarga con control de acceso por rol.
export async function download(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const file = await ctx.db.prepare('SELECT * FROM files WHERE id = ?').bind(+ctx.params.id).first();
  if (!file) return notFound(ctx);
  const s = await ctx.db.prepare('SELECT id, submitter_id FROM submissions WHERE id = ?').bind(file.submission_id).first();
  const u = ctx.user;
  let allowed = false, anonymize = false;
  if (hasRole(u, 'editor')) allowed = true;
  else if (s.submitter_id === u.id) {
    if (['manuscrito_anonimo', 'manuscrito_completo', 'version_corregida', 'carta_respuesta'].includes(file.kind)) allowed = true;
    if (file.kind === 'adjunto_revision') {
      allowed = !!(await ctx.db.prepare(`SELECT id FROM review_assignments WHERE file_id = ? AND status = 'completada'`).bind(file.id).first());
    }
  } else {
    const a = await ctx.db.prepare(`SELECT * FROM review_assignments WHERE submission_id = ? AND reviewer_id = ? AND status IN ('aceptada','completada')`).bind(s.id, u.id).first();
    if (a) {
      if (['manuscrito_anonimo', 'version_corregida', 'carta_respuesta'].includes(file.kind)) { allowed = true; anonymize = true; }
      if (file.kind === 'adjunto_revision' && a.file_id === file.id) allowed = true;
    }
  }
  if (!allowed) return forbidden(ctx);
  const obj = await ctx.env.FILES.get(file.r2_key);
  if (!obj) return notFound(ctx);
  const ext = file.filename.split('.').pop();
  const name = anonymize ? `${file.kind === 'carta_respuesta' ? 'carta' : 'manuscrito'}-${s.id}-ronda${file.round}.${ext}` : file.filename;
  return new Response(obj.body, {
    headers: {
      'content-type': file.mime || 'application/octet-stream',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      'x-content-type-options': 'nosniff',
    },
  });
}
