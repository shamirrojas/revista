// Punto de entrada del Worker: enrutador y verificación básica de peticiones.
import { currentUser, getSettings, htmlResponse, layout, html, notFound, UserError } from './lib.js';
import * as pub from './public.js';
import * as auth from './auth.js';
import * as author from './author.js';
import * as reviewer from './reviewer.js';
import * as editor from './editor.js';
import * as markup from './markup.js';
import { ensureSchema } from './schema.js';

const routes = [
  ['GET', '/', pub.home],
  ['GET', '/numeros', pub.issues],
  ['GET', '/numero/:id', pub.issue],
  ['GET', '/articulo/:id', pub.article],
  ['GET', '/articulo/:id/pdf', pub.articlePrint],
  ['GET', '/articulo/:id/xml', pub.articleXml],
  ['GET', '/articulo/:id/img/:name', pub.articleImage],
  ['GET', '/acerca', pub.about],
  ['GET', '/envios', pub.guidelines],

  ['GET', '/registro', auth.registerForm],
  ['POST', '/registro', auth.register],
  ['GET', '/entrar', auth.loginForm],
  ['POST', '/entrar', auth.login],
  ['POST', '/salir', auth.logout],
  ['GET', '/perfil', auth.profileForm],
  ['POST', '/perfil', auth.profile],

  ['GET', '/panel', author.dashboard],
  ['GET', '/envio/nuevo', author.newForm],
  ['POST', '/envio/nuevo', author.create],
  ['GET', '/envio/:id', author.view],
  ['POST', '/envio/:id/correccion', author.resubmit],
  ['GET', '/archivo/:id', author.download],

  ['GET', '/revision/:id', reviewer.view],
  ['POST', '/revision/:id/responder', reviewer.respond],
  ['POST', '/revision/:id/enviar', reviewer.submit],

  ['GET', '/editor', editor.list],
  ['GET', '/editor/envio/:id', editor.view],
  ['POST', '/editor/envio/:id/asignar', editor.assign],
  ['POST', '/editor/envio/:id/cancelar/:aid', editor.cancelAssignment],
  ['POST', '/editor/envio/:id/decision', editor.decide],
  ['POST', '/editor/envio/:id/numero', editor.setIssue],
  ['POST', '/editor/envio/:id/archivo', editor.uploadFile],
  ['GET', '/editor/usuarios', editor.users],
  ['POST', '/editor/usuarios', editor.createUser],
  ['POST', '/editor/usuarios/:id', editor.updateUser],
  ['GET', '/editor/numeros', editor.issues],
  ['POST', '/editor/numeros', editor.createIssue],
  ['GET', '/editor/numero/:id', editor.issue],
  ['POST', '/editor/numero/:id', editor.updateIssue],
  ['POST', '/editor/numero/:id/publicar', editor.publishIssue],
  ['GET', '/editor/ajustes', editor.settingsForm],
  ['POST', '/editor/ajustes', editor.saveSettings],

  ['GET', '/editor/marcaje/:id', markup.form],
  ['POST', '/editor/marcaje/:id', markup.save],
  ['POST', '/editor/marcaje/:id/importar', markup.importDocx],
  ['POST', '/editor/marcaje/:id/imagen', markup.uploadImage],
  ['GET', '/editor/marcaje/:id/vista', markup.preview],
  ['GET', '/editor/marcaje/:id/jats.xml', markup.downloadXml],
].map(([method, path, handler]) => {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  return { method, re, keys, handler };
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ctx = { env, request, url, db: env.DB, params: {} };
    try {
      await ensureSchema(env.DB);
      ctx.settings = await getSettings(env.DB);
      ctx.user = await currentUser(env.DB, request);

      if (request.method === 'POST') {
        // Protección CSRF: el formulario debe venir del mismo sitio.
        const origin = request.headers.get('origin');
        const site = request.headers.get('sec-fetch-site');
        if ((origin && origin !== url.origin) || (site && !['same-origin', 'none'].includes(site))) {
          return htmlResponse('Petición rechazada (origen distinto).', 403);
        }
      }
      for (const r of routes) {
        if (r.method !== request.method && !(request.method === 'HEAD' && r.method === 'GET')) continue;
        const m = url.pathname.match(r.re);
        if (!m) continue;
        r.keys.forEach((k, i) => { ctx.params[k] = decodeURIComponent(m[i + 1]); });
        return await r.handler(ctx);
      }
      return notFound(ctx);
    } catch (err) {
      if (err instanceof UserError) {
        return htmlResponse(layout(ctx, 'Error', html`<div class="error">${err.message}</div><p><a href="javascript:history.back()">Volver</a></p>`), 400);
      }
      console.error(err);
      return htmlResponse(layout(ctx, 'Error', html`<h1>Ocurrió un error</h1><p class="muted">${err.message}</p><p>Si la base de datos está vacía, ejecuta <code>npm run db:local</code> o <code>npm run db:remote</code>.</p>`), 500);
    }
  },
};
