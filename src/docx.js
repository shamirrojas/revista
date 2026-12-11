// Conversión de Word (.docx) al formato de marcaje de la plataforma.
// El resultado es un objeto con metadatos detectados y el cuerpo en texto marcado:
//   # Sección / ## Subsección, párrafos separados por línea en blanco,
//   **negrita**, *cursiva*, ^superíndice^, tablas con | y figuras con ![pie](archivo).
import { unzipSync, strFromU8 } from 'fflate';

const decodeXml = s => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');

// Divide un fragmento XML en sus elementos hijos <w:p> y <w:tbl> de primer nivel.
function topLevelBlocks(xml) {
  const re = /<(\/?)w:(p|tbl)(?=[\s>\/])([^>]*?)(\/?)>/g;
  const blocks = [];
  let depth = 0, start = -1, kind = null, m;
  while ((m = re.exec(xml))) {
    const closing = m[1] === '/', selfClose = m[4] === '/';
    if (!closing) {
      if (depth === 0) { start = m.index; kind = m[2]; }
      if (selfClose) { if (depth === 0) blocks.push({ kind, xml: m[0] }); continue; }
      depth++;
    } else {
      depth--;
      if (depth === 0) blocks.push({ kind, xml: xml.slice(start, re.lastIndex) });
    }
  }
  return blocks;
}

const isOn = (rpr, tag) => {
  const m = rpr.match(new RegExp(`<w:${tag}(?:\\s+w:val="([^"]*)")?\\s*/>`));
  return !!m && !/^(0|false|none)$/i.test(m[1] || '');
};

function paragraphInfo(pxml, rels) {
  const ppr = (pxml.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/) || [])[1] || '';
  const style = (ppr.match(/<w:pStyle w:val="([^"]+)"/) || [])[1] || '';
  const outline = ppr.match(/<w:outlineLvl w:val="(\d)"/);
  const isList = /<w:numPr>/.test(ppr) || /^(List|Lista|Prrafodelista)/i.test(style);
  let level = 0, isTitle = false;
  const hm = style.match(/^(?:heading|ttulo|titulo|título|berschrift)\s*(\d)$/i);
  if (hm) level = +hm[1];
  else if (/^(Title|Ttulo|Titulo|Puesto)$/i.test(style)) isTitle = true;
  else if (outline) level = +outline[1] + 1;

  // Recorre runs e imágenes en orden.
  const parts = [];
  const images = [];
  const runRe = /<w:r[\s>][\s\S]*?<\/w:r>|<w:hyperlink[\s\S]*?<\/w:hyperlink>/g;
  let rm;
  const runs = [];
  while ((rm = runRe.exec(pxml))) {
    if (rm[0].startsWith('<w:hyperlink')) {
      const inner = rm[0].match(/<w:r[\s>][\s\S]*?<\/w:r>/g) || [];
      runs.push(...inner);
    } else runs.push(rm[0]);
  }
  let allBold = true, anyText = false;
  for (const r of runs) {
    const rpr = (r.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/) || [])[1] || '';
    const bold = isOn(rpr, 'b'), italic = isOn(rpr, 'i');
    const va = (rpr.match(/<w:vertAlign w:val="(\w+)"/) || [])[1];
    let text = '';
    const tRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<w:noBreakHyphen\/>/g;
    let tm;
    while ((tm = tRe.exec(r))) {
      if (tm[1] !== undefined) text += decodeXml(tm[1]);
      else if (tm[0] === '<w:noBreakHyphen/>') text += '-';
      else text += ' ';
    }
    const blip = r.match(/<a:blip[^>]*r:embed="([^"]+)"/);
    if (blip && rels[blip[1]]) {
      images.push(rels[blip[1]]);
      parts.push({ image: rels[blip[1]] });
    }
    if (text) {
      if (text.trim()) { anyText = true; if (!bold) allBold = false; }
      parts.push({ text, bold, italic, sup: va === 'superscript', sub: va === 'subscript' });
    }
  }
  // Une runs contiguos con el mismo formato y aplica marcas.
  let out = '';
  let cur = null;
  const flush = () => {
    if (!cur) return;
    let t = cur.text.replace(/[*^]/g, m => '\\' + m);
    const lead = t.match(/^\s*/)[0], trail = t.match(/\s*$/)[0];
    let core = t.trim();
    if (core) {
      if (cur.sup) core = `^${core}^`;
      if (cur.sub) core = `~${core}~`;
      if (cur.italic) core = `*${core}*`;
      if (cur.bold) core = `**${core}**`;
    }
    out += lead + core + (core ? trail : '');
    cur = null;
  };
  for (const p of parts) {
    if (p.image) { flush(); continue; }
    if (cur && cur.bold === p.bold && cur.italic === p.italic && cur.sup === p.sup && cur.sub === p.sub) cur.text += p.text;
    else { flush(); cur = { ...p }; }
  }
  flush();
  const plain = out.replace(/\*\*|\*|\^|~/g, '').replace(/\\([*^])/g, '$1').replace(/\s+/g, ' ').trim();
  return { style, level, isTitle, isList, text: out.replace(/\s+/g, ' ').trim(), plain, images, allBold: anyText && allBold };
}

function tableRows(txml, rels) {
  const rows = [];
  const rowRe = /<w:tr[\s>][\s\S]*?<\/w:tr>/g;
  let r;
  while ((r = rowRe.exec(txml))) {
    const cells = [];
    const cellRe = /<w:tc>[\s\S]*?<\/w:tc>/g;
    let c;
    while ((c = cellRe.exec(r[0]))) {
      const paras = topLevelBlocks(c[0].replace(/^<w:tc>|<\/w:tc>$/g, ''))
        .filter(b => b.kind === 'p').map(b => paragraphInfo(b.xml, rels).text).filter(Boolean);
      cells.push(paras.join(' ').replace(/\|/g, '/'));
    }
    rows.push(cells);
  }
  return rows;
}

const FRONT = {
  abstract: /^(resumen)\s*[:.]?\s*/i,
  abstract_en: /^(abstract)\s*[:.]?\s*/i,
  keywords: /^(palabras\s+clave|descriptores)\s*[:.]?\s*/i,
  keywords_en: /^(key\s*words|keywords)\s*[:.]?\s*/i,
};
const REFS = /^(referencias(\s+bibliogr[aá]ficas)?|bibliograf[ií]a|references|literatura\s+citada|obras\s+citadas)\s*[:.]?$/i;

export function parseDocx(bytes) {
  const zip = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const docXml = zip['word/document.xml'];
  if (!docXml) throw new Error('El archivo no parece un documento de Word (.docx) válido.');
  const xml = strFromU8(docXml);
  const relsXml = zip['word/_rels/document.xml.rels'] ? strFromU8(zip['word/_rels/document.xml.rels']) : '';
  const rels = {};
  for (const m of relsXml.matchAll(/<Relationship\s[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"/g)) {
    if (/^media\//.test(m[2])) rels[m[1]] = m[2].replace(/^media\//, '');
  }
  const media = {};
  for (const name of Object.keys(zip)) {
    if (name.startsWith('word/media/')) media[name.slice(11)] = zip[name];
  }

  const body = (xml.match(/<w:body>([\s\S]*)<\/w:body>/) || [])[1] || '';
  const blocks = topLevelBlocks(body);
  const items = blocks.map(b => b.kind === 'tbl' ? { table: tableRows(b.xml, rels) } : paragraphInfo(b.xml, rels));

  const usesHeadingStyles = items.some(i => i.level > 0);
  const result = { title: '', abstract: '', abstract_en: '', keywords: '', keywords_en: '', references: [], images: [] };
  const out = [];
  let mode = 'body';           // body | refs | abstract | abstract_en
  let pendingCaption = null;

  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    if (it.table) {
      if (mode === 'refs') mode = 'body';
      const lines = [];
      if (pendingCaption) { lines.push(`Tabla: ${pendingCaption}`); pendingCaption = null; }
      for (const row of it.table) lines.push('| ' + row.join(' | ') + ' |');
      const next = items[idx + 1];
      if (next && !next.table && /^(nota|fuente)\s*[:.]/i.test(next.plain)) { lines.push(`Nota: ${next.text.replace(/^\**\s*nota\s*[:.]\s*\**\s*/i, '')}`); idx++; }
      out.push(lines.join('\n'));
      continue;
    }
    if (it.images.length) {
      for (const img of it.images) {
        let caption = pendingCaption || '';
        pendingCaption = null;
        const next = items[idx + 1];
        if (!caption && next && !next.table && /^(figura|gr[aá]fic[oa]|imagen|ilustraci[oó]n|fig\.)\s*\d+/i.test(next.plain)) { caption = next.text; idx++; }
        result.images.push(img);
        out.push(`![${caption}](${img})`);
      }
      if (it.plain) out.push(it.text);
      continue;
    }
    if (!it.plain) continue;

    if (!result.title && (it.isTitle || (out.length === 0 && !result.abstract && it.level === 1 && !FRONT.abstract.test(it.plain)))) {
      result.title = it.plain;
      continue;
    }

    const looksHeading = it.level > 0 || (!usesHeadingStyles && it.allBold && it.plain.length < 90 && !/[.:;,]$/.test(it.plain));
    const heading = looksHeading ? it.plain.replace(/^\d+(\.\d+)*\.?\s+/, m => m) : null;

    // Bloques de metadatos (resumen, palabras clave).
    let matched = false;
    for (const [field, re] of Object.entries(FRONT)) {
      if (re.test(it.plain) && (looksHeading || it.plain.replace(re, '').length > 0) && out.length < 3) {
        const rest = it.plain.replace(re, '').trim();
        if (field.startsWith('keywords')) { result[field] = rest; mode = 'body'; }
        else { result[field] = rest; mode = field; }
        matched = true;
        break;
      }
    }
    if (matched) continue;

    if (looksHeading && REFS.test(it.plain.replace(/^\d+\.?\s*/, ''))) { mode = 'refs'; continue; }
    if (mode === 'refs') {
      if (looksHeading && it.level > 0) { mode = 'body'; }
      else { result.references.push(it.plain); continue; }
    }
    if ((mode === 'abstract' || mode === 'abstract_en')) {
      if (looksHeading) mode = 'body';
      else { result[mode] += (result[mode] ? '\n\n' : '') + it.plain; continue; }
    }

    if (looksHeading) {
      const lvl = Math.min(Math.max(it.level || 1, 1), 3);
      out.push(`${'#'.repeat(lvl)} ${heading}`);
      continue;
    }
    // Pie de tabla o figura que precede al objeto.
    if (/^(tabla|cuadro)\s*\d+/i.test(it.plain) && items[idx + 1]?.table) { pendingCaption = it.text; continue; }
    if (/^(figura|gr[aá]fic[oa]|imagen)\s*\d+/i.test(it.plain) && items[idx + 1]?.images?.length) { pendingCaption = it.text; continue; }
    out.push(it.isList ? `- ${it.text}` : it.text);
  }

  // Une elementos de lista contiguos en un solo bloque.
  const merged = [];
  for (const b of out) {
    if (b.startsWith('- ') && merged.length && merged[merged.length - 1].startsWith('- ')) merged[merged.length - 1] += '\n' + b;
    else merged.push(b);
  }
  result.body = merged.join('\n\n');
  result.media = media;
  return result;
}
