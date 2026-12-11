// Evaluación doble ciego: el evaluador ve solo datos anónimos del manuscrito.
import { html, layout, htmlResponse, flash, fmtDate, saveFile, logEvent, UserError, notFound, forbidden, RECOMMENDATION, REVIEW_STATUS, CRITERIA } from './lib.js';
import { requireUser, } from './auth.js';
import { filesTable } from './author.js';

const clean = v => String(v ?? '').trim();

async function load(ctx) {
  const a = await ctx.db.prepare('SELECT * FROM review_assignments WHERE id = ?').bind(+ctx.params.id).first();
  if (!a || a.reviewer_id !== ctx.user.id) return null;
  a.sub = await ctx.db.prepare('SELECT id, title, title_en, abstract, keywords, section, language, status, round FROM submissions WHERE id = ?').bind(a.submission_id).first();
  return a;
}

export async function view(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const a = await load(ctx);
  if (!a) return forbidden(ctx);
  const s = a.sub;
  let files = [];
  if (['aceptada', 'completada'].includes(a.status)) {
    // Solo la versión anónima vigente en la ronda asignada y la carta de respuesta.
    files = (await ctx.db.prepare(
      `SELECT * FROM files WHERE submission_id = ? AND (
         (kind = 'manuscrito_anonimo' AND round <= ?) OR (kind IN ('version_corregida','carta_respuesta') AND round <= ?)
       ) ORDER BY round DESC, created_at DESC`
    ).bind(s.id, a.round, a.round).all()).results;
  }
  const scores = JSON.parse(a.scores_json || '{}');
  const readonly = a.status === 'completada';
  return htmlResponse(layout(ctx, 'Evaluación', html`
  <p class="small"><a href="/panel">Mi panel</a></p>
  <h1>Evaluación de manuscrito</h1>
  <p>${REVIEW_STATUS[a.status]} · Ronda ${a.round} · Fecha límite: <strong>${a.due_date || 'sin fecha'}</strong></p>
  <div class="card">
    <h2 style="margin-top:0">${s.title}</h2>
    <dl class="kv"><dt>Sección</dt><dd>${s.section}</dd><dt>Palabras clave</dt><dd>${s.keywords}</dd><dt>Resumen</dt><dd style="white-space:pre-wrap">${s.abstract}</dd></dl>
  </div>
  ${a.status === 'invitado' ? html`<div class="card">
    <p>El equipo editorial te invita a evaluar este manuscrito en modalidad doble ciego. Si aceptas, tendrás acceso al archivo anónimo.</p>
    <form method="post" action="/revision/${a.id}/responder" class="inline"><input type="hidden" name="r" value="aceptar"><button>Acepto evaluar</button></form>
    <form method="post" action="/revision/${a.id}/responder" class="inline"><input type="hidden" name="r" value="declinar"><button class="sec">Declinar</button></form>
  </div>` : ''}
  ${['declinada', 'cancelada'].includes(a.status) ? html`<p class="card muted">Esta invitación ya no está activa.</p>` : ''}
  ${files.length ? html`<h2>Archivos del manuscrito</h2>${filesTable(files, { anonymizeNames: true, subId: s.id })}` : ''}
  ${['aceptada', 'completada'].includes(a.status) ? html`
  <h2>Formulario de evaluación</h2>
  <form method="post" action="/revision/${a.id}/enviar" enctype="multipart/form-data" class="card">
    <p class="small muted">Califica cada criterio de 1 (deficiente) a 5 (excelente).</p>
    <table class="scores"><thead><tr><th>Criterio</th>${[1, 2, 3, 4, 5].map(n => html`<th style="text-align:center">${n}</th>`)}</tr></thead><tbody>
    ${CRITERIA.map(([k, t]) => html`<tr><td>${t}</td>${[1, 2, 3, 4, 5].map(n => html`<td><input type="radio" name="s_${k}" value="${n}" ${+scores[k] === n ? 'checked' : ''} ${readonly ? 'disabled' : 'required'}></td>`)}</tr>`)}
    </tbody></table>
    <label>Recomendación</label>
    <select name="recommendation" required ${readonly ? 'disabled' : ''}><option value="">Elige una opción</option>
      ${Object.entries(RECOMMENDATION).map(([k, t]) => html`<option value="${k}" ${a.recommendation === k ? 'selected' : ''}>${t}</option>`)}</select>
    <label>Comentarios para el autor <span class="hint">(se envían al autor sin tu nombre; no incluyas datos que te identifiquen)</span></label>
    <textarea name="comments_author" required ${readonly ? 'readonly' : ''} style="min-height:220px">${a.comments_author}</textarea>
    <label>Comentarios confidenciales para el editor <span class="hint">(el autor no los ve)</span></label>
    <textarea name="comments_editor" ${readonly ? 'readonly' : ''}>${a.comments_editor}</textarea>
    ${readonly ? html`<p class="muted">Entregaste esta evaluación el ${fmtDate(a.completed_at)}. Gracias.</p>` : html`
    <label>Archivo con anotaciones <span class="hint">(opcional; elimina tu nombre de las propiedades del archivo)</span></label><input type="file" name="file">
    <p><button>Enviar evaluación</button></p>`}
  </form>` : ''}
  `));
}

export async function respond(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const a = await load(ctx);
  if (!a) return forbidden(ctx);
  if (a.status !== 'invitado') throw new UserError('Ya respondiste esta invitación.');
  const f = await ctx.request.formData();
  const accept = f.get('r') === 'aceptar';
  await ctx.db.prepare('UPDATE review_assignments SET status = ? WHERE id = ?').bind(accept ? 'aceptada' : 'declinada', a.id).run();
  await logEvent(ctx.db, a.submission_id, ctx.user.id, accept ? 'Evaluador aceptó la invitación' : 'Evaluador declinó la invitación', `Asignación #${a.id}`);
  return flash(`/revision/${a.id}`, accept ? 'Gracias. Ya puedes descargar el manuscrito.' : 'Registramos que declinaste la invitación.');
}

export async function submit(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const a = await load(ctx);
  if (!a) return forbidden(ctx);
  if (a.status !== 'aceptada') throw new UserError('Esta evaluación no está abierta.');
  const f = await ctx.request.formData();
  const scores = {};
  for (const [k] of CRITERIA) {
    const v = +f.get('s_' + k);
    if (!(v >= 1 && v <= 5)) throw new UserError('Califica todos los criterios.');
    scores[k] = v;
  }
  const rec = f.get('recommendation');
  if (!RECOMMENDATION[rec]) throw new UserError('Elige una recomendación.');
  const ca = clean(f.get('comments_author'));
  if (ca.length < 30) throw new UserError('Escribe comentarios para el autor (al menos unas líneas).');
  const fileId = await saveFile(ctx.env, { submissionId: a.submission_id, kind: 'adjunto_revision', round: a.round, file: f.get('file'), userId: ctx.user.id });
  await ctx.db.prepare(
    `UPDATE review_assignments SET status='completada', recommendation=?, scores_json=?, comments_author=?, comments_editor=?, file_id=?, completed_at=datetime('now') WHERE id=?`
  ).bind(rec, JSON.stringify(scores), ca, clean(f.get('comments_editor')), fileId, a.id).run();
  await logEvent(ctx.db, a.submission_id, ctx.user.id, 'Evaluación entregada', `${RECOMMENDATION[rec]} (asignación #${a.id})`);
  const pending = await ctx.db.prepare(`SELECT COUNT(*) AS n FROM review_assignments WHERE submission_id = ? AND round = ? AND status IN ('invitado','aceptada')`).bind(a.submission_id, a.round).first();
  if (pending.n === 0) await logEvent(ctx.db, a.submission_id, null, 'Todas las evaluaciones de la ronda están completas', `Ronda ${a.round}`);
  await ctx.db.prepare(`UPDATE submissions SET updated_at = datetime('now') WHERE id = ?`).bind(a.submission_id).run();
  return flash(`/revision/${a.id}`, 'Evaluación enviada. Gracias por tu trabajo.');
}
