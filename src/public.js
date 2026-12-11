// Sitio público: portada, números, artículos (HTML, PDF y XML JATS).
import { html, raw, esc, layout, htmlResponse, notFound, hasRole, fmtDate, CSS } from './lib.js';
import { buildJats, parseBody, bodyHtml, ih, splitList, splitRefs, apaCitation, normalizeOrcid } from './jats.js';

const paras = s => String(s || '').split(/\n\s*\n|\n/).map(x => x.trim()).filter(Boolean);
const issueLabel = i => `Vol. ${i.volume}, núm. ${i.number} (${i.year})${i.title ? ` · ${i.title}` : ''}`;

async function articlesOf(ctx, issueId) {
  const { results } = await ctx.db.prepare(
    `SELECT s.id, s.section, m.data_json FROM submissions s JOIN markup m ON m.submission_id = s.id
     WHERE s.issue_id = ? AND s.status = 'publicado'`
  ).bind(issueId).all();
  return results.map(r => ({ id: r.id, section: r.section, data: JSON.parse(r.data_json) }))
    .sort((a, b) => (parseInt(a.data.fpage) || 0) - (parseInt(b.data.fpage) || 0) || a.id - b.id);
}

function toc(arts) {
  const sections = [...new Set(arts.map(a => a.data.section || a.section))];
  return sections.map(sec => html`<h2>${sec}</h2><div class="art-list">
    ${arts.filter(a => (a.data.section || a.section) === sec).map(a => html`<div class="item">
      <h3><a href="/articulo/${a.id}">${raw(ih(a.data.title))}</a></h3>
      <div class="muted small">${a.data.authors.map(x => `${x.given} ${x.surname}`).join(', ')}${a.data.fpage ? ` · pp. ${a.data.fpage}-${a.data.lpage}` : ''}</div>
      <div class="small"><a href="/articulo/${a.id}">HTML</a> · <a href="/articulo/${a.id}/pdf">PDF</a> · <a href="/articulo/${a.id}/xml">XML JATS</a></div>
    </div>`)}</div>`);
}

export async function home(ctx) {
  const s = ctx.settings;
  const cur = await ctx.db.prepare('SELECT * FROM issues WHERE published = 1 ORDER BY published_at DESC, id DESC LIMIT 1').first();
  const arts = cur ? await articlesOf(ctx, cur.id) : [];
  return htmlResponse(layout(ctx, 'Inicio', html`
  <div class="card" style="padding:28px">
    <h1 style="margin-top:0">${s.journal_title}</h1>
    <div style="white-space:pre-wrap">${s.about}</div>
    <p style="margin-bottom:0"><a class="btn" href="${ctx.user ? '/envio/nuevo' : '/registro'}">Enviar un artículo</a> <a class="btn sec" href="/envios">Directrices para autores</a></p>
  </div>
  ${cur ? html`<h2 style="font-family:Georgia,serif;font-weight:normal;font-size:1.5rem">Número actual: ${issueLabel(cur)}</h2>
    ${cur.description ? html`<p style="white-space:pre-wrap">${cur.description}</p>` : ''}${toc(arts)}` : html`<p class="muted">Todavía no hay números publicados.</p>`}`));
}

export async function issues(ctx) {
  const { results } = await ctx.db.prepare('SELECT * FROM issues WHERE published = 1 ORDER BY year DESC, volume DESC, number DESC').all();
  return htmlResponse(layout(ctx, 'Números', html`<h1>Números publicados</h1>
  ${results.length ? html`<div class="art-list">${results.map(i => html`<div class="item"><h3><a href="/numero/${i.id}">${issueLabel(i)}</a></h3><div class="small muted">Publicado ${fmtDate(i.published_at)}</div></div>`)}</div>` : html`<p class="muted">Todavía no hay números publicados.</p>`}`));
}

export async function issue(ctx) {
  const i = await ctx.db.prepare('SELECT * FROM issues WHERE id = ?').bind(+ctx.params.id).first();
  if (!i || (!i.published && !hasRole(ctx.user, 'editor'))) return notFound(ctx);
  const arts = await articlesOf(ctx, i.id);
  return htmlResponse(layout(ctx, issueLabel(i), html`<h1>${issueLabel(i)}</h1>
    <p class="muted">Publicado ${fmtDate(i.published_at)}</p>${i.description ? html`<p style="white-space:pre-wrap">${i.description}</p>` : ''}${toc(arts)}`));
}

async function loadPublished(ctx) {
  const s = await ctx.db.prepare('SELECT * FROM submissions WHERE id = ?').bind(+ctx.params.id).first();
  if (!s) return null;
  const isEditor = hasRole(ctx.user, 'editor');
  if (s.status !== 'publicado' && !isEditor) return null;
  const m = await ctx.db.prepare('SELECT * FROM markup WHERE submission_id = ?').bind(s.id).first();
  if (!m) return null;
  const issue = s.issue_id ? await ctx.db.prepare('SELECT * FROM issues WHERE id = ?').bind(s.issue_id).first() : null;
  return { s, data: JSON.parse(m.data_json), xml: m.jats_xml, issue };
}

export async function article(ctx) {
  const a = await loadPublished(ctx);
  if (!a) return notFound(ctx);
  return renderArticle(ctx, a.s, a.data, a.issue, { preview: a.s.status !== 'publicado' });
}
export async function articlePrint(ctx) {
  const a = await loadPublished(ctx);
  if (!a) return notFound(ctx);
  return renderArticle(ctx, a.s, a.data, a.issue, { print: true, preview: a.s.status !== 'publicado' });
}
export async function articleXml(ctx) {
  const a = await loadPublished(ctx);
  if (!a) return notFound(ctx);
  const xml = a.xml || buildJats(a.data, { settings: ctx.settings, issue: a.issue, submissionId: a.s.id });
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
}
export async function articleImage(ctx) {
  const s = await ctx.db.prepare('SELECT id, status FROM submissions WHERE id = ?').bind(+ctx.params.id).first();
  if (!s || (s.status !== 'publicado' && !hasRole(ctx.user, 'editor'))) return notFound(ctx);
  const name = ctx.params.name.replace(/[\/\\]/g, '');
  const obj = await ctx.env.FILES.get(`marcaje/${s.id}/${name}`);
  if (!obj) return notFound(ctx);
  return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType || 'application/octet-stream', 'cache-control': 'public, max-age=3600' } });
}

export async function about(ctx) {
  return htmlResponse(layout(ctx, 'Acerca de', html`<h1>Acerca de la revista</h1><div class="card" style="white-space:pre-wrap">${ctx.settings.about}</div>
  <dl class="kv card">${ctx.settings.issn_online ? html`<dt>ISSN en línea</dt><dd>${ctx.settings.issn_online}</dd>` : ''}${ctx.settings.issn_print ? html`<dt>ISSN impreso</dt><dd>${ctx.settings.issn_print}</dd>` : ''}<dt>Editorial</dt><dd>${ctx.settings.publisher}</dd><dt>Licencia</dt><dd>${ctx.settings.license_text}</dd><dt>Evaluación</dt><dd>Pares académicos, modalidad doble ciego</dd></dl>`));
}
export async function guidelines(ctx) {
  return htmlResponse(layout(ctx, 'Envíos', html`<h1>Directrices para autores</h1><div class="card" style="white-space:pre-wrap">${ctx.settings.guidelines}</div>
  <p><a class="btn" href="${ctx.user ? '/envio/nuevo' : '/registro'}">Enviar un artículo</a></p>`));
}

const ARTICLE_CSS = `
.article{background:#fff;border:1px solid var(--line);border-radius:8px;padding:36px 44px;font-family:Georgia,"Times New Roman",serif;font-size:1.05rem;line-height:1.65}
.article h1{font-size:1.9rem;line-height:1.25;margin:.3em 0}
.article .subtitle{font-size:1.2rem;color:var(--muted);margin-top:-.3em}
.article .trans{font-style:italic;color:var(--muted)}
.article h2{font-size:1.3rem;margin-top:1.8em} .article h3{font-size:1.12rem} .article h4{font-size:1rem;font-style:italic}
.article .authors{font-family:system-ui,sans-serif;font-size:.95rem;margin:14px 0}
.article .affs{font-family:system-ui,sans-serif;font-size:.82rem;color:var(--muted)}
.article .abstract{background:#f6f8fb;border-left:3px solid var(--acc);padding:12px 18px;margin:18px 0;font-size:.97rem}
.article .kw{font-size:.92rem}
.article figure{margin:24px 0;text-align:center} .article figure img{max-width:100%;height:auto}
.article figcaption,.article .tcap{font-family:system-ui,sans-serif;font-size:.9rem;text-align:left;margin-bottom:8px}
.article .note{font-family:system-ui,sans-serif;font-size:.82rem;color:var(--muted);text-align:left}
.article .tscroll{overflow-x:auto} .article table{font-family:system-ui,sans-serif;font-size:.86rem;border-top:2px solid #333;border-bottom:2px solid #333}
.article thead th{border-bottom:1px solid #333;color:var(--ink);text-transform:none;letter-spacing:0;font-size:.86rem}
.article td,.article th{border:0;padding:5px 8px}
.article .refs p{padding-left:2em;text-indent:-2em;margin:.35em 0;font-size:.93rem;overflow-wrap:anywhere}
.article .meta{font-family:system-ui,sans-serif;font-size:.85rem;color:var(--muted);border-top:1px solid var(--line);padding-top:10px;margin-top:20px}
.article .cite{font-family:system-ui,sans-serif;font-size:.88rem;background:#f6f8fb;padding:10px 14px;border-radius:6px}
.orcid{font-size:.75rem;text-decoration:none;background:#a6ce39;color:#fff;border-radius:3px;padding:0 4px;margin-left:3px}
.preview-bar{background:#fff4d6;border:1px solid #f0d58a;padding:8px 14px;border-radius:6px;margin-bottom:14px;font-family:system-ui,sans-serif}
.downloads{display:flex;gap:10px;flex-wrap:wrap;margin:10px 0 0}
`;
const PRINT_CSS = `
@page{size:letter;margin:2.2cm 2cm 2.4cm;@bottom-center{content:counter(page)}}
body{background:#fff} .article{border:0;padding:0;font-size:11pt;line-height:1.45}
.article h1{font-size:18pt} .article h2{font-size:13pt;break-after:avoid} .article h3{break-after:avoid}
.article figure,.article .table-wrap{break-inside:avoid}
.article .abstract{background:none;border:0;border-top:1px solid #999;border-bottom:1px solid #999;padding:8px 0}
.runhead{font-family:system-ui,sans-serif;font-size:8.5pt;color:#555;border-bottom:1px solid #999;padding-bottom:4px;margin-bottom:18px;display:flex;justify-content:space-between}
.noprint{position:sticky;top:0;background:#1f4e79;color:#fff;padding:10px 16px;font-family:system-ui,sans-serif;display:flex;gap:12px;align-items:center;justify-content:space-between}
.noprint button{background:#fff;color:#1f4e79}
@media print{.noprint,.preview-bar{display:none}}
.pwrap{max-width:780px;margin:0 auto;padding:24px}
`;

export function renderArticle(ctx, s, data, issue, { preview = false, print = false } = {}) {
  const st = ctx.settings;
  const blocks = parseBody(data.body);
  const authors = data.authors || [];
  const affs = [];
  const affIdx = authors.map(a => {
    if (!a.affiliation) return null;
    const k = `${a.affiliation}|${a.country}`;
    let i = affs.findIndex(x => x.k === k);
    if (i < 0) { affs.push({ k, text: [a.affiliation, a.country].filter(Boolean).join(', ') }); i = affs.length - 1; }
    return i + 1;
  });
  const kw = splitList(data.keywords), kwEn = splitList(data.keywords_en);
  const refs = splitRefs(data.references);
  const lang = data.language || 'es';
  const en = lang === 'en';
  const doi = (data.doi || '').replace(/^https?:\/\/(dx\.)?doi\.org\//, '');
  const cite = apaCitation(data, st, issue);
  const imgBase = `/articulo/${s.id}/img/`;
  const plainTitle = data.title.replace(/[*^~]/g, '');
  const origin = ctx.url.origin;

  const meta = [
    ['citation_title', plainTitle], ['citation_journal_title', st.journal_title], ['citation_publisher', st.publisher],
    ['citation_issn', st.issn_online || st.issn_print], ['citation_language', lang],
    ...authors.flatMap(a => [['citation_author', `${a.surname}, ${a.given}`], ...(a.affiliation ? [['citation_author_institution', a.affiliation]] : []), ...(a.orcid ? [['citation_author_orcid', normalizeOrcid(a.orcid)]] : [])]),
    ['citation_publication_date', (data.published || '').replace(/-/g, '/')], ['citation_volume', issue?.volume], ['citation_issue', issue?.number],
    ['citation_firstpage', data.fpage], ['citation_lastpage', data.lpage], ['citation_doi', doi],
    ['citation_abstract_html_url', `${origin}/articulo/${s.id}`], ['citation_pdf_url', `${origin}/articulo/${s.id}/pdf`],
    ...kw.map(k => ['citation_keywords', k]),
    ['DC.title', plainTitle], ['DC.identifier', doi ? `https://doi.org/${doi}` : ''], ['DC.rights', st.license_url],
  ].filter(([, v]) => v !== undefined && v !== null && String(v) !== '');
  const head = raw(meta.map(([n, v]) => `<meta name="${n}" content="${esc(v)}">`).join('\n') + `\n<style>${ARTICLE_CSS}${print ? PRINT_CSS : ''}</style>`);

  const article = html`<article class="article" lang="${lang}">
    ${print ? html`<div class="runhead"><span>${st.journal_title}${issue ? `, ${issue.volume}(${issue.number}), ${issue.year}` : ''}${data.fpage ? `, pp. ${data.fpage}-${data.lpage}` : ''}</span><span>${st.issn_online ? `ISSN ${st.issn_online}` : ''}</span></div>` : ''}
    <div class="small muted" style="font-family:system-ui,sans-serif">${data.section}${issue ? ` · ${issueLabel(issue)}` : ''}</div>
    <h1>${raw(ih(data.title))}</h1>
    ${data.subtitle ? html`<p class="subtitle">${raw(ih(data.subtitle))}</p>` : ''}
    ${data.title_en ? html`<p class="trans">${raw(ih(data.title_en))}</p>` : ''}
    <div class="authors">${authors.map((a, i) => html`<span>${a.given} ${a.surname}${affIdx[i] ? html`<sup>${affIdx[i]}</sup>` : ''}${a.corresp && a.email ? html`<sup>*</sup>` : ''}${a.orcid ? html`<a class="orcid" href="${normalizeOrcid(a.orcid)}" title="ORCID">iD</a>` : ''}</span>${i < authors.length - 1 ? ', ' : ''}`)}</div>
    <div class="affs">${affs.map((a, i) => html`<div><sup>${i + 1}</sup> ${a.text}</div>`)}
      ${authors.filter(a => a.corresp && a.email).map(a => html`<div><sup>*</sup> ${en ? 'Correspondence' : 'Correspondencia'}: ${a.email}</div>`)}</div>
    ${!print ? html`<div class="downloads small" style="font-family:system-ui,sans-serif"><a class="btn sec" href="${preview ? `/editor/marcaje/${s.id}/vista?pdf=1` : `/articulo/${s.id}/pdf`}">PDF</a><a class="btn sec" href="${preview ? `/editor/marcaje/${s.id}/jats.xml` : `/articulo/${s.id}/xml`}">XML JATS</a></div>` : ''}
    ${data.abstract ? html`<section class="abstract"><strong>${en ? 'Abstract' : 'Resumen'}</strong>${paras(data.abstract).map(p => html`<p>${raw(ih(p))}</p>`)}
      ${kw.length ? html`<p class="kw"><strong>${en ? 'Keywords' : 'Palabras clave'}:</strong> ${kw.join('; ')}</p>` : ''}</section>` : ''}
    ${data.abstract_en ? html`<section class="abstract" lang="${en ? 'es' : 'en'}"><strong>${en ? 'Resumen' : 'Abstract'}</strong>${paras(data.abstract_en).map(p => html`<p>${raw(ih(p))}</p>`)}
      ${kwEn.length ? html`<p class="kw"><strong>${en ? 'Palabras clave' : 'Keywords'}:</strong> ${kwEn.join('; ')}</p>` : ''}</section>` : ''}
    ${raw(bodyHtml(blocks, imgBase))}
    ${data.acknowledgments ? html`<h2>${en ? 'Acknowledgments' : 'Agradecimientos'}</h2>${paras(data.acknowledgments).map(p => html`<p>${raw(ih(p))}</p>`)}` : ''}
    ${data.funding ? html`<h2>${en ? 'Funding' : 'Financiamiento'}</h2><p>${raw(ih(data.funding))}</p>` : ''}
    ${data.conflicts ? html`<h2>${en ? 'Conflict of interest' : 'Conflicto de intereses'}</h2><p>${raw(ih(data.conflicts))}</p>` : ''}
    ${refs.length ? html`<h2>${en ? 'References' : 'Referencias'}</h2><div class="refs">${refs.map(r => html`<p>${raw(ih(r))}</p>`)}</div>` : ''}
    <div class="meta">
      ${data.received ? `${en ? 'Received' : 'Recibido'}: ${data.received}` : ''}${data.accepted ? ` · ${en ? 'Accepted' : 'Aceptado'}: ${data.accepted}` : ''}${data.published ? ` · ${en ? 'Published' : 'Publicado'}: ${data.published}` : ''}
      ${doi ? html`<div>DOI: <a href="https://doi.org/${doi}">https://doi.org/${doi}</a></div>` : ''}
      <div>${st.license_text}</div>
    </div>
    <h2 style="font-family:system-ui,sans-serif;font-size:1rem">${en ? 'How to cite' : 'Cómo citar'}</h2>
    <div class="cite">${raw(ih(cite))}</div>
  </article>`;

  if (print) {
    return htmlResponse(html`<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>${plainTitle}</title>${head}<style>${raw(CSS)}</style></head><body>
      <div class="noprint"><span>Versión para imprimir o guardar como PDF</span><button onclick="window.print()">Guardar como PDF</button></div>
      <div class="pwrap">${preview ? html`<div class="preview-bar">Vista previa. Aún no está publicado.</div>` : ''}${article}</div></body></html>`);
  }
  return htmlResponse(layout(ctx, plainTitle, html`${preview ? html`<div class="preview-bar">Vista previa del marcaje. Aún no está publicado. <a href="/editor/marcaje/${s.id}">Volver al marcaje</a></div>` : ''}${article}`, { head }));
}
