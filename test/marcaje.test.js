import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocx } from '../src/docx.js';
import { buildJats, parseBody } from '../src/jats.js';

const docx = readFileSync(new URL('./fixtures/manuscrito.docx', import.meta.url));

test('importa Word: título, resumen, secciones, tabla, figura, lista y referencias', () => {
  const r = parseDocx(docx);
  assert.match(r.title, /laboratorios virtuales/);
  assert.match(r.abstract, /laboratorio virtual/);
  assert.equal(r.keywords, 'laboratorio virtual; metodología; educación superior');
  assert.equal(r.references.length, 2);
  assert.deepEqual(r.images, ['image1.png']);
  const blocks = parseBody(r.body);
  assert.deepEqual(blocks.filter(b => b.type === 'heading').map(b => b.text), ['Introducción', 'Método', 'Participantes', 'Resultados']);
  const table = blocks.find(b => b.type === 'table');
  assert.equal(table.label, 'Tabla 1');
  assert.equal(table.rows.length, 3);
  assert.equal(table.note, 'Elaboración propia.');
  assert.ok(blocks.some(b => b.type === 'list' && b.items.length === 2));
  assert.ok(blocks.some(b => b.type === 'figure' && b.caption === 'Distribución de puntajes'));
  assert.match(r.body, /\*metodología\*/);
  assert.match(r.body, /R\^2\^/);
});

test('genera JATS con secciones anidadas y elementos SciELO', () => {
  const r = parseDocx(docx);
  const xml = buildJats({ ...r, references: r.references.join('\n'), language: 'es', section: 'Artículo de investigación',
    authors: [{ given: 'Ana', surname: 'Pérez', affiliation: 'Universidad X', country: 'México', orcid: '0000-0002-1825-0097', email: 'a@x.mx', corresp: true }],
    doi: '10.1234/x.1', fpage: '1', lpage: '9', published: '2026-12-10' },
  { settings: { journal_title: 'Revista <Prueba> & Co', license_url: 'https://creativecommons.org/licenses/by/4.0/', license_text: 'CC BY' }, issue: { volume: 1, number: 2, year: 2026 }, submissionId: 7 });
  assert.match(xml, /<journal-title>Revista &lt;Prueba&gt; &amp; Co<\/journal-title>/);
  assert.match(xml, /<sec id="sec2" sec-type="methods">\s*<title>Método<\/title>\s*<sec id="sec3">/);
  assert.match(xml, /<country country="MX">/);
  assert.match(xml, /<contrib-id contrib-id-type="orcid">https:\/\/orcid.org\/0000-0002-1825-0097/);
  assert.match(xml, /<table-wrap id="t1">/);
  assert.match(xml, /<fig id="f1">/);
  assert.match(xml, /<ref id="B2">/);
  assert.match(xml, /<italic>metodología<\/italic>/);
  assert.match(xml, /<volume>1<\/volume>\s*<issue>2<\/issue>/);
});
