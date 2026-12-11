// Marcaje: del texto marcado de la plataforma a JATS 1.1 (SciELO PS) y a HTML.
import { esc } from './lib.js';

const COUNTRIES = {
  'méxico': 'MX', 'mexico': 'MX', 'argentina': 'AR', 'bolivia': 'BO', 'brasil': 'BR', 'brazil': 'BR', 'chile': 'CL',
  'colombia': 'CO', 'costa rica': 'CR', 'cuba': 'CU', 'ecuador': 'EC', 'el salvador': 'SV', 'españa': 'ES', 'spain': 'ES',
  'guatemala': 'GT', 'honduras': 'HN', 'nicaragua': 'NI', 'panamá': 'PA', 'panama': 'PA', 'paraguay': 'PY', 'perú': 'PE',
  'peru': 'PE', 'portugal': 'PT', 'puerto rico': 'PR', 'república dominicana': 'DO', 'uruguay': 'UY', 'venezuela': 'VE',
  'estados unidos': 'US', 'united states': 'US', 'canadá': 'CA', 'canada': 'CA', 'francia': 'FR', 'alemania': 'DE',
  'italia': 'IT', 'reino unido': 'GB',
};
export const countryCode = c => COUNTRIES[(c || '').trim().toLowerCase()] || ((c || '').trim().length === 2 ? c.trim().toUpperCase() : '');

export function emptyMarkup() {
  return {
    section: 'Artículo de investigación', language: 'es',
    title: '', subtitle: '', title_en: '',
    abstract: '', abstract_en: '', keywords: '', keywords_en: '',
    authors: [], body: '', references: '',
    acknowledgments: '', funding: '', conflicts: '',
    doi: '', fpage: '', lpage: '', elocation: '',
    received: '', accepted: '', published: '',
    images: [],
  };
}

// ---------- Análisis del cuerpo ----------
export function parseBody(text) {
  const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  const out = [];
  let tableN = 0, figN = 0;
  for (const b of blocks) {
    const lines = b.split('\n').map(l => l.trim());
    const h = b.match(/^(#{1,3})\s+(.+)$/);
    if (h && lines.length === 1) { out.push({ type: 'heading', level: h[1].length, text: h[2] }); continue; }
    const fig = lines[0].match(/^!\[(.*)\]\(([^)]+)\)$/);
    if (fig) {
      figN++;
      const note = lines.slice(1).find(l => /^nota\s*:/i.test(l));
      out.push({ type: 'figure', n: figN, ...splitCaption(fig[1], 'Figura', figN), src: fig[2], note: note ? note.replace(/^nota\s*:\s*/i, '') : '' });
      continue;
    }
    if (lines.some(l => l.startsWith('|'))) {
      tableN++;
      const capLine = lines.find(l => /^tabla\s*:/i.test(l));
      const noteLine = lines.find(l => /^nota\s*:/i.test(l));
      const rows = lines.filter(l => l.startsWith('|'))
        .filter(l => !/^\|[\s:\-|]+\|$/.test(l))
        .map(l => l.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim()));
      out.push({ type: 'table', n: tableN, ...splitCaption(capLine ? capLine.replace(/^tabla\s*:\s*/i, '') : '', 'Tabla', tableN), rows, note: noteLine ? noteLine.replace(/^nota\s*:\s*/i, '') : '' });
      continue;
    }
    if (lines.every(l => /^[-•]\s+/.test(l))) { out.push({ type: 'list', items: lines.map(l => l.replace(/^[-•]\s+/, '')) }); continue; }
    if (lines.every(l => /^\d+[.)]\s+/.test(l))) { out.push({ type: 'list', ordered: true, items: lines.map(l => l.replace(/^\d+[.)]\s+/, '')) }); continue; }
    out.push({ type: 'p', text: lines.join(' ') });
  }
  return out;
}

function splitCaption(caption, word, n) {
  const c = (caption || '').trim();
  const m = c.replace(/\*/g, '').match(new RegExp(`^((?:${word}|Cuadro|Gráfico|Gráfica|Fig\\.)\\s*\\d+)\\s*[.:\\-–]?\\s*(.*)$`, 'i'));
  if (m) return { label: m[1], caption: m[2] };
  return { label: `${word} ${n}`, caption: c };
}

export function splitList(s) {
  return String(s || '').split(/[;,]\s*|\n/).map(x => x.trim().replace(/\.$/, '')).filter(Boolean);
}
export function splitRefs(s) {
  return String(s || '').replace(/\r\n?/g, '\n').split('\n').map(x => x.trim()).filter(Boolean);
}
const paras = s => String(s || '').replace(/\r\n?/g, '\n').split(/\n\s*\n|\n/).map(x => x.trim()).filter(Boolean);

// ---------- Marcas en línea ----------
const URL_RE = /\b(https?:\/\/[^\s<>"]+[^\s<>".,;:)])/g;
function inline(text, t) {
  let s = esc(text);
  s = s.replace(/\\\*/g, '\u0001').replace(/\\\^/g, '\u0002');
  s = s.replace(/\*\*(.+?)\*\*/g, `${t.b[0]}$1${t.b[1]}`)
       .replace(/\*(.+?)\*/g, `${t.i[0]}$1${t.i[1]}`)
       .replace(/\^(.+?)\^/g, `${t.sup[0]}$1${t.sup[1]}`)
       .replace(/~(.+?)~/g, `${t.sub[0]}$1${t.sub[1]}`)
       .replace(URL_RE, t.link);
  return s.replace(/\u0001/g, '*').replace(/\u0002/g, '^');
}
const XML_T = { b: ['<bold>', '</bold>'], i: ['<italic>', '</italic>'], sup: ['<sup>', '</sup>'], sub: ['<sub>', '</sub>'], link: '<ext-link ext-link-type="uri" xlink:href="$1">$1</ext-link>' };
const HTML_T = { b: ['<strong>', '</strong>'], i: ['<em>', '</em>'], sup: ['<sup>', '</sup>'], sub: ['<sub>', '</sub>'], link: '<a href="$1">$1</a>' };
export const ix = s => inline(s, XML_T);
export const ih = s => inline(s, HTML_T);

// ---------- Autores y afiliaciones ----------
function affiliations(authors) {
  const affs = [];
  const authorAff = authors.map(a => {
    const key = `${(a.affiliation || '').trim()}|${(a.country || '').trim()}`;
    if (!a.affiliation) return null;
    let i = affs.findIndex(x => x.key === key);
    if (i < 0) { affs.push({ key, affiliation: a.affiliation.trim(), country: (a.country || '').trim() }); i = affs.length - 1; }
    return i + 1;
  });
  return { affs, authorAff };
}

function dateParts(s) {
  const m = String(s || '').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  return m ? { y: m[1], m: m[2], d: m[3] } : null;
}
function jatsDate(tag, attrs, s) {
  const p = dateParts(s);
  if (!p) return '';
  return `<${tag}${attrs}>${p.d ? `<day>${p.d}</day>` : ''}${p.m ? `<month>${p.m}</month>` : ''}<year>${p.y}</year></${tag}>`;
}

// ---------- JATS ----------
export function buildJats(data, ctx) {
  const { settings: s = {}, issue = null } = ctx;
  const lang = data.language || 'es';
  const enLang = lang === 'en' ? 'es' : 'en';
  const authors = data.authors || [];
  const { affs, authorAff } = affiliations(authors);
  const corresp = authors.findIndex(a => a.corresp && a.email);
  const kw = splitList(data.keywords), kwEn = splitList(data.keywords_en);
  const refs = splitRefs(data.references);
  const blocks = parseBody(data.body);
  const I = '  ';

  const contribs = authors.map((a, i) => [
    `${I.repeat(4)}<contrib contrib-type="author">`,
    a.orcid ? `${I.repeat(5)}<contrib-id contrib-id-type="orcid">${esc(normalizeOrcid(a.orcid))}</contrib-id>` : '',
    `${I.repeat(5)}<name><surname>${esc(a.surname)}</surname><given-names>${esc(a.given)}</given-names></name>`,
    authorAff[i] ? `${I.repeat(5)}<xref ref-type="aff" rid="aff${authorAff[i]}"><sup>${authorAff[i]}</sup></xref>` : '',
    i === corresp ? `${I.repeat(5)}<xref ref-type="corresp" rid="c1"><sup>*</sup></xref>` : '',
    `${I.repeat(4)}</contrib>`,
  ].filter(Boolean).join('\n')).join('\n');

  const affXml = affs.map((a, i) => {
    const cc = countryCode(a.country);
    return `${I.repeat(3)}<aff id="aff${i + 1}"><label>${i + 1}</label><institution content-type="original">${esc(a.affiliation)}${a.country ? ', ' + esc(a.country) : ''}</institution><institution content-type="orgname">${esc(a.affiliation.split(',')[0])}</institution>${a.country ? `<country${cc ? ` country="${cc}"` : ''}>${esc(a.country)}</country>` : ''}</aff>`;
  }).join('\n');

  const doi = (data.doi || '').replace(/^https?:\/\/(dx\.)?doi\.org\//, '');
  const pub = data.published || '';

  const bodyXml = jatsBody(blocks);
  const refXml = refs.map((r, i) => `${I.repeat(3)}<ref id="B${i + 1}"><mixed-citation>${ix(r)}</mixed-citation></ref>`).join('\n');

  const front = [
    `${I}<front>`,
    `${I.repeat(2)}<journal-meta>`,
    `${I.repeat(3)}<journal-id journal-id-type="publisher-id">${esc(s.journal_abbrev || s.journal_title || '')}</journal-id>`,
    `${I.repeat(3)}<journal-title-group>`,
    `${I.repeat(4)}<journal-title>${esc(s.journal_title || '')}</journal-title>`,
    s.journal_abbrev ? `${I.repeat(4)}<abbrev-journal-title abbrev-type="publisher">${esc(s.journal_abbrev)}</abbrev-journal-title>` : '',
    `${I.repeat(3)}</journal-title-group>`,
    s.issn_print ? `${I.repeat(3)}<issn pub-type="ppub">${esc(s.issn_print)}</issn>` : '',
    s.issn_online ? `${I.repeat(3)}<issn pub-type="epub">${esc(s.issn_online)}</issn>` : '',
    `${I.repeat(3)}<publisher><publisher-name>${esc(s.publisher || '')}</publisher-name></publisher>`,
    `${I.repeat(2)}</journal-meta>`,
    `${I.repeat(2)}<article-meta>`,
    doi ? `${I.repeat(3)}<article-id pub-id-type="doi">${esc(doi)}</article-id>` : '',
    ctx.submissionId ? `${I.repeat(3)}<article-id pub-id-type="publisher-id">${ctx.submissionId}</article-id>` : '',
    `${I.repeat(3)}<article-categories><subj-group subj-group-type="heading"><subject>${esc(data.section || '')}</subject></subj-group></article-categories>`,
    `${I.repeat(3)}<title-group>`,
    `${I.repeat(4)}<article-title>${ix(data.title)}</article-title>`,
    data.subtitle ? `${I.repeat(4)}<subtitle>${ix(data.subtitle)}</subtitle>` : '',
    data.title_en ? `${I.repeat(4)}<trans-title-group xml:lang="${enLang}"><trans-title>${ix(data.title_en)}</trans-title></trans-title-group>` : '',
    `${I.repeat(3)}</title-group>`,
    `${I.repeat(3)}<contrib-group>`,
    contribs,
    `${I.repeat(3)}</contrib-group>`,
    affXml,
    corresp >= 0 ? `${I.repeat(3)}<author-notes><corresp id="c1"><label>*</label>${lang === 'en' ? 'Correspondence' : 'Correspondencia'}: <email>${esc(authors[corresp].email)}</email></corresp></author-notes>` : '',
    pub ? `${I.repeat(3)}${jatsDate('pub-date', ' publication-format="electronic" date-type="pub"', pub)}` : '',
    issue ? `${I.repeat(3)}<pub-date publication-format="electronic" date-type="collection"><year>${issue.year}</year></pub-date>` : '',
    issue ? `${I.repeat(3)}<volume>${issue.volume}</volume>\n${I.repeat(3)}<issue>${issue.number}</issue>` : '',
    data.fpage ? `${I.repeat(3)}<fpage>${esc(data.fpage)}</fpage>` : '',
    data.lpage ? `${I.repeat(3)}<lpage>${esc(data.lpage)}</lpage>` : '',
    !data.fpage && data.elocation ? `${I.repeat(3)}<elocation-id>${esc(data.elocation)}</elocation-id>` : '',
    (data.received || data.accepted) ? `${I.repeat(3)}<history>${jatsDate('date', ' date-type="received"', data.received)}${jatsDate('date', ' date-type="accepted"', data.accepted)}</history>` : '',
    `${I.repeat(3)}<permissions><license license-type="open-access" xlink:href="${esc(s.license_url || '')}" xml:lang="${lang}"><license-p>${esc(s.license_text || '')}</license-p></license></permissions>`,
    data.abstract ? `${I.repeat(3)}<abstract><title>${lang === 'en' ? 'Abstract' : 'Resumen'}</title>${paras(data.abstract).map(p => `<p>${ix(p)}</p>`).join('')}</abstract>` : '',
    data.abstract_en ? `${I.repeat(3)}<trans-abstract xml:lang="${enLang}"><title>${enLang === 'en' ? 'Abstract' : 'Resumen'}</title>${paras(data.abstract_en).map(p => `<p>${ix(p)}</p>`).join('')}</trans-abstract>` : '',
    kw.length ? `${I.repeat(3)}<kwd-group xml:lang="${lang}"><title>${lang === 'en' ? 'Keywords' : 'Palabras clave'}</title>${kw.map(k => `<kwd>${ix(k)}</kwd>`).join('')}</kwd-group>` : '',
    kwEn.length ? `${I.repeat(3)}<kwd-group xml:lang="${enLang}"><title>${enLang === 'en' ? 'Keywords' : 'Palabras clave'}</title>${kwEn.map(k => `<kwd>${ix(k)}</kwd>`).join('')}</kwd-group>` : '',
    data.funding ? `${I.repeat(3)}<funding-group><funding-statement>${ix(data.funding)}</funding-statement></funding-group>` : '',
    `${I.repeat(2)}</article-meta>`,
    `${I}</front>`,
  ].filter(Boolean).join('\n');

  const back = [
    `${I}<back>`,
    data.acknowledgments ? `${I.repeat(2)}<ack><title>${lang === 'en' ? 'Acknowledgments' : 'Agradecimientos'}</title>${paras(data.acknowledgments).map(p => `<p>${ix(p)}</p>`).join('')}</ack>` : '',
    data.conflicts ? `${I.repeat(2)}<fn-group><fn fn-type="conflict"><p>${ix(data.conflicts)}</p></fn></fn-group>` : '',
    refs.length ? `${I.repeat(2)}<ref-list>\n${I.repeat(3)}<title>${lang === 'en' ? 'References' : 'Referencias'}</title>\n${refXml}\n${I.repeat(2)}</ref-list>` : '',
    `${I}</back>`,
  ].filter(Boolean).join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE article PUBLIC "-//NLM//DTD JATS (Z39.96) Journal Publishing DTD v1.1 20151215//EN" "https://jats.nlm.nih.gov/publishing/1.1/JATS-journalpublishing1.dtd">
<article xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:mml="http://www.w3.org/1998/Math/MathML" article-type="${articleType(data.section)}" dtd-version="1.1" specific-use="sps-1.9" xml:lang="${lang}">
${front}
  <body>
${bodyXml}
  </body>
${back}
</article>
`;
}

function articleType(section) {
  const s = (section || '').toLowerCase();
  if (s.includes('revisión') || s.includes('revision')) return 'review-article';
  if (s.includes('reseña')) return 'book-review';
  if (s.includes('editorial')) return 'editorial';
  if (s.includes('caso')) return 'case-report';
  if (s.includes('ensayo')) return 'article-commentary';
  return 'research-article';
}

function jatsBody(blocks) {
  const out = [];
  const stack = [];          // niveles de <sec> abiertos
  let secN = 0;
  const ind = () => '    ' + '  '.repeat(stack.length);
  for (const b of blocks) {
    if (b.type === 'heading') {
      while (stack.length && stack[stack.length - 1] >= b.level) { stack.pop(); out.push(ind() + '</sec>'); }
      secN++;
      const t = b.text.replace(/\*/g, '').toLowerCase();
      const secType = /introducci|introduction/.test(t) ? ' sec-type="intro"'
        : /m[eé]todo|methods|metodolog/.test(t) ? ' sec-type="methods"'
        : /resultados\s+y\s+discusi|results\s+and\s+discussion/.test(t) ? ' sec-type="results|discussion"'
        : /resultado|results/.test(t) ? ' sec-type="results"'
        : /discusi|discussion/.test(t) ? ' sec-type="discussion"'
        : /conclusi|conclusion/.test(t) ? ' sec-type="conclusions"' : '';
      out.push(`${ind()}<sec id="sec${secN}"${stack.length === 0 ? secType : ''}>`);
      stack.push(b.level);
      out.push(`${ind()}<title>${ix(b.text)}</title>`);
    } else if (b.type === 'p') {
      out.push(`${ind()}<p>${ix(b.text)}</p>`);
    } else if (b.type === 'list') {
      out.push(`${ind()}<list list-type="${b.ordered ? 'order' : 'bullet'}">${b.items.map(i => `<list-item><p>${ix(i)}</p></list-item>`).join('')}</list>`);
    } else if (b.type === 'figure') {
      out.push(`${ind()}<fig id="f${b.n}"><label>${esc(b.label)}</label>${b.caption ? `<caption><title>${ix(b.caption)}</title></caption>` : ''}<graphic xlink:href="${esc(b.src)}"/>${b.note ? `<attrib>${ix(b.note)}</attrib>` : ''}</fig>`);
    } else if (b.type === 'table') {
      const [head, ...rows] = b.rows;
      out.push(`${ind()}<table-wrap id="t${b.n}"><label>${esc(b.label)}</label>${b.caption ? `<caption><title>${ix(b.caption)}</title></caption>` : ''}<table frame="hsides" rules="groups">` +
        (head ? `<thead><tr>${head.map(c => `<th>${ix(c)}</th>`).join('')}</tr></thead>` : '') +
        `<tbody>${rows.map(r => `<tr>${r.map(c => `<td>${ix(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>` +
        (b.note ? `<table-wrap-foot><fn id="TFN${b.n}"><p>${ix(b.note)}</p></fn></table-wrap-foot>` : '') + `</table-wrap>`);
    }
  }
  while (stack.length) { stack.pop(); out.push(ind() + '</sec>'); }
  return out.join('\n');
}

export function normalizeOrcid(o) {
  const id = String(o || '').replace(/^https?:\/\/orcid\.org\//, '').trim();
  return id ? `https://orcid.org/${id}` : '';
}

// ---------- HTML ----------
export function bodyHtml(blocks, imgBase) {
  let secN = 0;
  return blocks.map(b => {
    if (b.type === 'heading') { secN++; return `<h${b.level + 1} id="sec${secN}">${ih(b.text)}</h${b.level + 1}>`; }
    if (b.type === 'p') return `<p>${ih(b.text)}</p>`;
    if (b.type === 'list') { const t = b.ordered ? 'ol' : 'ul'; return `<${t}>${b.items.map(i => `<li>${ih(i)}</li>`).join('')}</${t}>`; }
    if (b.type === 'figure') return `<figure id="f${b.n}"><figcaption><strong>${esc(b.label)}.</strong> ${ih(b.caption)}</figcaption><img src="${imgBase}${encodeURIComponent(b.src)}" alt="${esc(b.label)}">${b.note ? `<p class="note">${ih(b.note)}</p>` : ''}</figure>`;
    if (b.type === 'table') {
      const [head, ...rows] = b.rows;
      return `<div class="table-wrap" id="t${b.n}"><p class="tcap"><strong>${esc(b.label)}.</strong> ${ih(b.caption)}</p><div class="tscroll"><table>${head ? `<thead><tr>${head.map(c => `<th>${ih(c)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.map(r => `<tr>${r.map(c => `<td>${ih(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${b.note ? `<p class="note">${ih(b.note)}</p>` : ''}</div>`;
    }
    return '';
  }).join('\n');
}

export function apaCitation(data, settings, issue) {
  const authors = (data.authors || []).map(a => {
    const initials = String(a.given || '').split(/[\s-]+/).filter(Boolean).map(n => n[0].toUpperCase() + '.').join(' ');
    return `${a.surname}, ${initials}`.trim();
  });
  let who = '';
  if (authors.length === 1) who = authors[0];
  else if (authors.length === 2) who = `${authors[0]} y ${authors[1]}`;
  else if (authors.length > 2 && authors.length <= 20) who = authors.slice(0, -1).join(', ') + ' y ' + authors[authors.length - 1];
  else if (authors.length > 20) who = authors.slice(0, 19).join(', ') + ', ... ' + authors[authors.length - 1];
  const year = (data.published || '').slice(0, 4) || issue?.year || 's. f.';
  const vol = issue ? `, *${issue.volume}*(${issue.number})` : '';
  const pages = data.fpage ? `, ${data.fpage}${data.lpage ? '-' + data.lpage : ''}` : data.elocation ? `, ${data.elocation}` : '';
  const doi = data.doi ? ` https://doi.org/${data.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//, '')}` : '';
  return `${who} (${year}). ${data.title.replace(/\*/g, '')}. *${settings.journal_title}*${vol}${pages}.${doi}`;
}
