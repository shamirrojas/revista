// Marcaje del artículo aceptado: importación desde Word, edición estructurada y generación de JATS.
import { html, raw, layout, htmlResponse, flash, logEvent, UserError, notFound, randomHex, MAX_FILE } from './lib.js';
import { requireEditor } from './editor.js';
import { loadSubmission, readAuthors, SECTIONS, authorRow as authorRowHtml } from './author.js';
import { parseDocx } from './docx.js';
import { buildJats, emptyMarkup, parseBody, splitRefs } from './jats.js';
import { renderArticle } from './public.js';

const clean = v => String(v ?? '').trim();
const day = s => (s || '').slice(0, 10);

export async function loadMarkup(ctx, s) {
  const row = await ctx.db.prepare('SELECT * FROM markup WHERE submission_id = ?').bind(s.id).first();
  if (row) return { data: { ...emptyMarkup(), ...JSON.parse(row.data_json) }, row };
  const data = {
    ...emptyMarkup(),
    section: s.section, language: s.language,
    title: s.title, title_en: s.title_en, abstract: s.abstract, abstract_en: s.abstract_en,
    keywords: s.keywords, keywords_en: s.keywords_en,
    authors: s.authors, received: day(s.received_at), accepted: day(s.accepted_at),
  };
  return { data, row: null };
}

async function getIssue(ctx, s) {
  return s.issue_id ? await ctx.db.prepare('SELECT * FROM issues WHERE id = ?').bind(s.issue_id).first() : null;
}

async function store(ctx, s, data) {
  const issue = await getIssue(ctx, s);
  const xml = buildJats(data, { settings: ctx.settings, issue, submissionId: s.id });
  await ctx.db.prepare(
    `INSERT INTO markup (submission_id, data_json, jats_xml, updated_at) VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(submission_id) DO UPDATE SET data_json = excluded.data_json, jats_xml = excluded.jats_xml, updated_at = excluded.updated_at`
  ).bind(s.id, JSON.stringify(data), xml).run();
  if (s.status === 'aceptado') {
    await ctx.db.prepare(`UPDATE submissions SET status='en_marcaje', updated_at=datetime('now') WHERE id=?`).bind(s.id).run();
    await logEvent(ctx.db, s.id, ctx.user.id, 'Inicio del marcaje');
  }
  return xml;
}

export function checks(data) {
  const w = [];
  const blocks = parseBody(data.body);
  if (!data.title) w.push('Falta el título.');
  if (!data.abstract) w.push('Falta el resumen.');
  if (!data.title_en) w.push('Falta el título en inglés (SciELO y Redalyc lo piden).');
  if (!data.abstract_en) w.push('Falta el abstract en inglés.');
  if (!data.keywords_en) w.push('Faltan las keywords en inglés.');
  if (!data.doi) w.push('Falta el DOI.');
  if (!data.fpage && !data.elocation) w.push('Faltan las páginas o el identificador electrónico (elocation).');
  if (!data.authors.length) w.push('No hay autores.');
  data.authors.forEach(a => { if (!a.orcid) w.push(`${a.given} ${a.surname} no tiene ORCID.`); if (!a.affiliation) w.push(`${a.given} ${a.surname} no tiene afiliación.`); });
  if (!data.authors.some(a => a.corresp && a.email)) w.push('Marca un autor de correspondencia con correo.');
  if (!blocks.some(b => b.type === 'heading')) w.push('El cuerpo no tiene secciones (# Introducción, # Método...).');
  if (!splitRefs(data.references).length) w.push('No hay referencias.');
  for (const b of blocks) if (b.type === 'figure' && !data.images.includes(b.src)) w.push(`La figura "${b.label}" usa la imagen ${b.src}, que no se ha subido.`);
  for (const b of blocks) if (b.type === 'table' && new Set(b.rows.map(r => r.length)).size > 1) w.push(`${b.label}: las filas no tienen el mismo número de columnas.`);
  return w;
}

const SYNTAX = `Sintaxis del cuerpo:
# Sección          ## Subsección          ### Tercer nivel
Párrafos separados por una línea en blanco.
**negrita**   *cursiva*   ^superíndice^   ~subíndice~
- elemento de lista       1. lista numerada
Tabla (sin líneas en blanco dentro; la primera fila es el encabezado):
Tabla: Tabla 1. Título de la tabla
| Variable | M | DE |
| Edad | 21.4 | 2.3 |
Nota: Elaboración propia.
Figura:
![Figura 1. Título de la figura](image1.png)
Nota: Fuente de la figura.`;

export async function form(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  if (!['aceptado', 'en_marcaje', 'publicado'].includes(s.status)) throw new UserError('El marcaje solo está disponible para artículos aceptados.');
  const { data, row } = await loadMarkup(ctx, s);
  const { results: docs } = await ctx.db.prepare(`SELECT * FROM files WHERE submission_id = ? AND lower(filename) LIKE '%.docx' AND kind IN ('fuente_marcaje','version_corregida','manuscrito_completo','manuscrito_anonimo') ORDER BY kind = 'fuente_marcaje' DESC, round DESC, created_at DESC`).bind(s.id).all();
  const warnings = row ? checks(data) : [];
  const doiHint = ctx.settings.doi_prefix ? `${ctx.settings.doi_prefix}/${(ctx.settings.journal_abbrev || 'rev').toLowerCase().replace(/[^a-z0-9]+/g, '')}.${new Date().getFullYear()}.${s.id}` : '';
  return htmlResponse(layout(ctx, 'Marcaje', html`
  <p class="small"><a href="/editor/envio/${s.id}">Volver al envío</a></p>
  <h1>Marcaje JATS</h1>
  <p class="muted">${s.title}</p>
  <div class="card">
    <h2 style="margin-top:0">1. Importar desde Word</h2>
    <p class="small muted">La importación reemplaza el cuerpo, las referencias y las imágenes. Detecta títulos de sección por estilo (Título 1, 2, 3) o por párrafos cortos en negrita, tablas, figuras con su pie, listas, cursivas y la sección de referencias. Revisa el resultado antes de publicar.</p>
    <form method="post" action="/editor/marcaje/${s.id}/importar" enctype="multipart/form-data">
      <div class="row">
        <div><label>Archivo del envío</label><select name="file_id"><option value="">Subir otro archivo</option>${docs.map(d => html`<option value="${d.id}">${d.filename} (ronda ${d.round}, ${d.kind.replace(/_/g, ' ')})</option>`)}</select></div>
        <div><label>O sube un .docx</label><input type="file" name="docx" accept=".docx"></div>
        <div style="flex:0"><button class="sec">Importar</button></div>
      </div>
    </form>
  </div>

  ${row ? html`<div class="card">
    <strong>Salidas:</strong> <a href="/editor/marcaje/${s.id}/vista" target="_blank">Vista HTML</a> · <a href="/editor/marcaje/${s.id}/vista?pdf=1" target="_blank">Vista para PDF</a> · <a href="/editor/marcaje/${s.id}/jats.xml">Descargar XML JATS</a>
    ${warnings.length ? html`<div class="error" style="margin-top:12px"><strong>Revisión de calidad (${warnings.length}):</strong><ul style="margin:6px 0 0">${warnings.map(w => html`<li>${w}</li>`)}</ul></div>` : html`<div class="flash" style="margin-top:12px">Sin observaciones. El marcaje tiene todos los elementos que revisa la plataforma.</div>`}
  </div>` : ''}

  <form method="post" action="/editor/marcaje/${s.id}">
  <div class="card">
    <h2 style="margin-top:0">2. Metadatos</h2>
    <div class="row">
      <div><label>Sección</label><select name="section">${SECTIONS.map(x => html`<option ${x === data.section ? 'selected' : ''}>${x}</option>`)}</select></div>
      <div><label>Idioma</label><select name="language">${[['es', 'Español'], ['en', 'Inglés'], ['pt', 'Portugués']].map(([k, t]) => html`<option value="${k}" ${k === data.language ? 'selected' : ''}>${t}</option>`)}</select></div>
      <div><label>DOI</label><input type="text" name="doi" value="${data.doi}" placeholder="${doiHint}"></div>
    </div>
    <label>Título</label><input type="text" name="title" value="${data.title}">
    <label>Subtítulo</label><input type="text" name="subtitle" value="${data.subtitle}">
    <label>Título traducido</label><input type="text" name="title_en" value="${data.title_en}">
    <label>Resumen</label><textarea name="abstract">${data.abstract}</textarea>
    <label>Resumen traducido</label><textarea name="abstract_en">${data.abstract_en}</textarea>
    <div class="row"><div><label>Palabras clave <span class="hint">(separadas por ;)</span></label><input type="text" name="keywords" value="${data.keywords}"></div><div><label>Palabras clave traducidas</label><input type="text" name="keywords_en" value="${data.keywords_en}"></div></div>
    <div class="row">
      <div><label>Recibido</label><input type="date" name="received" value="${data.received}"></div>
      <div><label>Aceptado</label><input type="date" name="accepted" value="${data.accepted}"></div>
      <div><label>Página inicial</label><input type="text" name="fpage" value="${data.fpage}"></div>
      <div><label>Página final</label><input type="text" name="lpage" value="${data.lpage}"></div>
      <div><label>Elocation <span class="hint">(si no hay páginas)</span></label><input type="text" name="elocation" value="${data.elocation}"></div>
    </div>
  </div>
  <div class="card">
    <h2 style="margin-top:0">3. Autores</h2>
    <div id="authors">${data.authors.map((a, i) => authorRowHtml(a, i))}</div>
    <button type="button" class="sec" onclick="addAuthor()">Agregar autor(a)</button>
  </div>
  <div class="card">
    <h2 style="margin-top:0">4. Cuerpo del artículo</h2>
    <details><summary class="small">Ver sintaxis</summary><pre class="small" style="white-space:pre-wrap;background:#f3f5f8;padding:10px;border-radius:6px">${SYNTAX}</pre></details>
    <textarea name="body" class="code">${data.body}</textarea>
  </div>
  <div class="card">
    <h2 style="margin-top:0">5. Referencias</h2>
    <p class="small muted">Una referencia por línea, en el estilo de la revista (APA 7). Las URL y DOI se enlazan solos.</p>
    <textarea name="references" class="code" style="min-height:260px">${data.references}</textarea>
  </div>
  <div class="card">
    <h2 style="margin-top:0">6. Notas finales</h2>
    <label>Agradecimientos</label><textarea name="acknowledgments" style="min-height:70px">${data.acknowledgments}</textarea>
    <label>Financiamiento</label><textarea name="funding" style="min-height:70px">${data.funding}</textarea>
    <label>Conflicto de intereses</label><textarea name="conflicts" style="min-height:70px">${data.conflicts}</textarea>
  </div>
  <p><button>Guardar y generar JATS</button></p>
  </form>

  <div class="card">
    <h2 style="margin-top:0">7. Imágenes</h2>
    ${data.images.length ? html`<p>${data.images.map(n => html`<a href="/articulo/${s.id}/img/${encodeURIComponent(n)}" target="_blank">${n}</a> `)}</p>` : html`<p class="muted small">Sin imágenes.</p>`}
    <form method="post" action="/editor/marcaje/${s.id}/imagen" enctype="multipart/form-data" class="row">
      <div><input type="file" name="image" accept=".png,.jpg,.jpeg,.gif,.tif,.tiff" required></div><div style="flex:0"><button class="sec">Subir imagen</button></div>
    </form>
    <p class="small muted">Usa el nombre del archivo en el cuerpo: ![Figura 1. Título](nombre.png). Para SciELO conviene subir figuras en PNG o TIFF de 300 dpi.</p>
  </div>
  <template id="tpl">${authorRowHtml({}, '__I__')}</template>
  <script>function addAuthor(){const b=document.getElementById('authors');const n=b.querySelectorAll('.author-row').length;b.insertAdjacentHTML('beforeend',document.getElementById('tpl').innerHTML.replace('__I__',n));}</script>
  `));
}

export async function save(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  const f = await ctx.request.formData();
  const { data } = await loadMarkup(ctx, s);
  for (const k of ['title', 'subtitle', 'title_en', 'abstract', 'abstract_en', 'keywords', 'keywords_en', 'doi', 'fpage', 'lpage', 'elocation', 'received', 'accepted', 'acknowledgments', 'funding', 'conflicts']) data[k] = clean(f.get(k));
  data.body = String(f.get('body') || '').replace(/\r\n?/g, '\n').trim();
  data.references = String(f.get('references') || '').replace(/\r\n?/g, '\n').trim();
  data.section = SECTIONS.includes(f.get('section')) ? f.get('section') : data.section;
  data.language = ['es', 'en', 'pt'].includes(f.get('language')) ? f.get('language') : 'es';
  data.authors = readAuthors(f);
  await store(ctx, s, data);
  return flash(`/editor/marcaje/${s.id}`, 'Marcaje guardado y XML JATS generado.');
}

export async function importDocx(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  const f = await ctx.request.formData();
  let bytes;
  const up = f.get('docx');
  if (up && typeof up !== 'string' && up.size) {
    if (up.size > MAX_FILE) throw new UserError('El archivo supera 20 MB.');
    bytes = new Uint8Array(await up.arrayBuffer());
  } else if (f.get('file_id')) {
    const file = await ctx.db.prepare('SELECT * FROM files WHERE id = ? AND submission_id = ?').bind(+f.get('file_id'), s.id).first();
    if (!file) throw new UserError('Archivo no encontrado.');
    const obj = await ctx.env.FILES.get(file.r2_key);
    bytes = new Uint8Array(await obj.arrayBuffer());
  } else throw new UserError('Elige un archivo del envío o sube un .docx.');

  let parsed;
  try { parsed = parseDocx(bytes); } catch (e) { throw new UserError('No se pudo leer el Word: ' + e.message); }
  const { data } = await loadMarkup(ctx, s);
  data.body = parsed.body;
  data.references = parsed.references.join('\n');
  if (!data.title && parsed.title) data.title = parsed.title;
  if (!data.abstract && parsed.abstract) data.abstract = parsed.abstract;
  if (!data.abstract_en && parsed.abstract_en) data.abstract_en = parsed.abstract_en;
  if (!data.keywords && parsed.keywords) data.keywords = parsed.keywords;
  if (!data.keywords_en && parsed.keywords_en) data.keywords_en = parsed.keywords_en;
  data.images = [];
  for (const name of parsed.images) {
    const bytesImg = parsed.media[name];
    if (!bytesImg) continue;
    await ctx.env.FILES.put(`marcaje/${s.id}/${name}`, bytesImg, { httpMetadata: { contentType: mimeOf(name) } });
    data.images.push(name);
  }
  await store(ctx, s, data);
  await logEvent(ctx.db, s.id, ctx.user.id, 'Marcaje importado desde Word', `${parseBody(data.body).length} bloques, ${parsed.references.length} referencias, ${data.images.length} imágenes`);
  return flash(`/editor/marcaje/${s.id}`, `Importado: ${parseBody(data.body).filter(b => b.type === 'heading').length} secciones, ${parsed.references.length} referencias y ${data.images.length} imágenes. Revisa el resultado.`);
}

export function mimeOf(name) {
  const ext = name.split('.').pop().toLowerCase();
  return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', tif: 'image/tiff', tiff: 'image/tiff', emf: 'image/emf', wmf: 'image/wmf', svg: 'image/svg+xml' }[ext] || 'application/octet-stream';
}

export async function uploadImage(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  const f = await ctx.request.formData();
  const img = f.get('image');
  if (!img || typeof img === 'string' || !img.size) throw new UserError('Elige una imagen.');
  if (!/\.(png|jpe?g|gif|tiff?)$/i.test(img.name)) throw new UserError('Formato de imagen no permitido.');
  const name = img.name.replace(/[^\w.\-]+/g, '_');
  await ctx.env.FILES.put(`marcaje/${s.id}/${name}`, img.stream(), { httpMetadata: { contentType: mimeOf(name) } });
  const { data } = await loadMarkup(ctx, s);
  if (!data.images.includes(name)) data.images.push(name);
  await store(ctx, s, data);
  return flash(`/editor/marcaje/${s.id}`, `Imagen ${name} subida.`);
}

export async function preview(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  const { data } = await loadMarkup(ctx, s);
  const issue = await getIssue(ctx, s);
  return renderArticle(ctx, s, data, issue, { preview: true, print: ctx.url.searchParams.get('pdf') === '1' });
}

export async function downloadXml(ctx) {
  const r = requireEditor(ctx); if (r) return r;
  const s = await loadSubmission(ctx, ctx.params.id);
  if (!s) return notFound(ctx);
  const { data } = await loadMarkup(ctx, s);
  const xml = buildJats(data, { settings: ctx.settings, issue: await getIssue(ctx, s), submissionId: s.id });
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'content-disposition': `attachment; filename="articulo-${s.id}.xml"` } });
}

export async function publishArticle(ctx, id, date, issue) {
  const s = await loadSubmission(ctx, id);
  const { data } = await loadMarkup(ctx, s);
  if (!data.published) data.published = date;
  const xml = buildJats(data, { settings: ctx.settings, issue, submissionId: s.id });
  await ctx.db.prepare(`UPDATE markup SET data_json=?, jats_xml=?, updated_at=datetime('now') WHERE submission_id=?`).bind(JSON.stringify(data), xml, s.id).run();
  await ctx.db.prepare(`UPDATE submissions SET status='publicado', published_at=?, updated_at=datetime('now') WHERE id=?`).bind(data.published, s.id).run();
  await logEvent(ctx.db, s.id, ctx.user.id, 'Artículo publicado', `Vol. ${issue.volume}, núm. ${issue.number}`);
}
