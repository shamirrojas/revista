// Registro, inicio de sesión y perfil.
import { html, layout, htmlResponse, redirect, flash, hashPassword, randomHex, safeEqual, createSession, clearCookie, sessionToken, UserError, esc } from './lib.js';

const clean = v => String(v ?? '').trim();
export function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
export function validOrcid(o) { return !o || /^(https?:\/\/orcid\.org\/)?\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(o); }

function profileFields(u = {}, { withPassword = true, reviewerBox = true } = {}) {
  return html`
  <div class="row">
    <div><label>Nombre(s)</label><input type="text" name="name" required value="${u.name || ''}"></div>
    <div><label>Apellido(s)</label><input type="text" name="surname" required value="${u.surname || ''}"></div>
  </div>
  ${withPassword ? html`<div class="row">
    <div><label>Correo electrónico</label><input type="email" name="email" required value="${u.email || ''}"></div>
    <div><label>Contraseña <span class="hint">(mínimo 8 caracteres)</span></label><input type="password" name="password" minlength="8" required></div>
  </div>` : ''}
  <div class="row">
    <div><label>Institución de adscripción</label><input type="text" name="affiliation" value="${u.affiliation || ''}"></div>
    <div><label>País</label><input type="text" name="country" value="${u.country || ''}"></div>
    <div><label>ORCID <span class="hint">0000-0000-0000-0000</span></label><input type="text" name="orcid" value="${u.orcid || ''}"></div>
  </div>
  ${reviewerBox ? html`<label><input type="checkbox" name="reviewer" value="1" ${u.roleList?.includes('evaluador') ? 'checked' : ''}> Quiero colaborar como evaluador(a) de la revista</label>
  <label>Áreas de especialidad <span class="hint">(si deseas evaluar; separadas por comas)</span></label><input type="text" name="expertise" value="${u.expertise || ''}">` : ''}`;
}

export async function registerForm(ctx) {
  if (ctx.user) return redirect('/panel');
  return htmlResponse(layout(ctx, 'Registro', html`
  <h1>Crear cuenta</h1>
  <form method="post" class="card" style="max-width:760px">
    ${profileFields()}
    <p><button>Crear cuenta</button></p>
    <p class="small muted">¿Ya tienes cuenta? <a href="/entrar">Entra aquí</a>.</p>
  </form>`));
}

export async function register(ctx) {
  const f = await ctx.request.formData();
  const email = clean(f.get('email')).toLowerCase();
  const password = String(f.get('password') || '');
  const name = clean(f.get('name')), surname = clean(f.get('surname'));
  if (!name || !surname) throw new UserError('Escribe tu nombre y apellidos.');
  if (!validEmail(email)) throw new UserError('El correo no es válido.');
  if (password.length < 8) throw new UserError('La contraseña debe tener al menos 8 caracteres.');
  const orcid = clean(f.get('orcid'));
  if (!validOrcid(orcid)) throw new UserError('El ORCID debe tener el formato 0000-0000-0000-0000.');
  const exists = await ctx.db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (exists) throw new UserError('Ya existe una cuenta con ese correo.');

  // La primera cuenta de la plataforma queda como administradora y editora.
  const count = await ctx.db.prepare('SELECT COUNT(*) AS n FROM users').first();
  let roles = ['autor'];
  if (f.get('reviewer')) roles.push('evaluador');
  if (count.n === 0) roles = ['autor', 'evaluador', 'editor', 'admin'];

  const salt = randomHex(16);
  const hash = await hashPassword(password, salt);
  const r = await ctx.db.prepare(
    `INSERT INTO users (email, name, surname, password_hash, salt, roles, affiliation, country, orcid, expertise)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).bind(email, name, surname, hash, salt, roles.join(','), clean(f.get('affiliation')), clean(f.get('country')), orcid, clean(f.get('expertise'))).first();
  const cookie = await createSession(ctx.db, r.id);
  const msg = count.n === 0 ? 'Cuenta creada. Eres la primera cuenta, así que tienes rol de editor y administrador.' : 'Cuenta creada.';
  return redirect('/panel?m=' + encodeURIComponent(msg), { 'set-cookie': cookie });
}

export async function loginForm(ctx, error = '') {
  if (ctx.user) return redirect('/panel');
  const next = ctx.url.searchParams.get('next') || '';
  return htmlResponse(layout(ctx, 'Entrar', html`
  <h1>Entrar</h1>
  ${error ? html`<div class="error">${error}</div>` : ''}
  <form method="post" class="card" style="max-width:420px">
    <input type="hidden" name="next" value="${next}">
    <label>Correo electrónico</label><input type="email" name="email" required autofocus>
    <label>Contraseña</label><input type="password" name="password" required>
    <p><button>Entrar</button></p>
    <p class="small muted">¿No tienes cuenta? <a href="/registro">Regístrate</a>. Si olvidaste tu contraseña, pide al equipo editorial que la restablezca.</p>
  </form>`), error ? 401 : 200);
}

export async function login(ctx) {
  const f = await ctx.request.formData();
  const email = clean(f.get('email')).toLowerCase();
  const u = await ctx.db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').bind(email).first();
  const hash = u ? await hashPassword(String(f.get('password') || ''), u.salt) : await hashPassword('x', '00');
  if (!u || !safeEqual(hash, u.password_hash)) return loginForm(ctx, 'Correo o contraseña incorrectos.');
  const cookie = await createSession(ctx.db, u.id);
  const next = String(f.get('next') || '');
  return redirect(next.startsWith('/') && !next.startsWith('//') ? next : '/panel', { 'set-cookie': cookie });
}

export async function logout(ctx) {
  const t = sessionToken(ctx.request);
  if (t) await ctx.db.prepare('DELETE FROM sessions WHERE token = ?').bind(t).run();
  return redirect('/', { 'set-cookie': clearCookie() });
}

export function requireUser(ctx) {
  if (!ctx.user) return redirect('/entrar?next=' + encodeURIComponent(ctx.url.pathname + ctx.url.search));
  return null;
}

export async function profileForm(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const u = ctx.user;
  return htmlResponse(layout(ctx, 'Mi perfil', html`
  <h1>Mi perfil</h1>
  <form method="post" class="card" style="max-width:760px">
    <p class="muted">Correo: ${u.email} · Roles: ${u.roleList.join(', ')}</p>
    ${profileFields(u, { withPassword: false })}
    <h2>Cambiar contraseña</h2>
    <div class="row">
      <div><label>Contraseña actual</label><input type="password" name="current"></div>
      <div><label>Nueva contraseña</label><input type="password" name="newpass" minlength="8"></div>
    </div>
    <p><button>Guardar</button></p>
  </form>`));
}

export async function profile(ctx) {
  const r = requireUser(ctx); if (r) return r;
  const f = await ctx.request.formData();
  const u = ctx.user;
  const orcid = clean(f.get('orcid'));
  if (!validOrcid(orcid)) throw new UserError('El ORCID debe tener el formato 0000-0000-0000-0000.');
  const roles = new Set(u.roleList);
  if (f.get('reviewer')) roles.add('evaluador'); else if (!roles.has('editor') && !roles.has('admin')) roles.delete('evaluador');
  await ctx.db.prepare('UPDATE users SET name=?, surname=?, affiliation=?, country=?, orcid=?, expertise=?, roles=? WHERE id=?')
    .bind(clean(f.get('name')) || u.name, clean(f.get('surname')) || u.surname, clean(f.get('affiliation')), clean(f.get('country')), orcid, clean(f.get('expertise')), [...roles].join(','), u.id).run();
  const newpass = String(f.get('newpass') || '');
  if (newpass) {
    if (newpass.length < 8) throw new UserError('La nueva contraseña debe tener al menos 8 caracteres.');
    const cur = await hashPassword(String(f.get('current') || ''), u.salt);
    if (!safeEqual(cur, u.password_hash)) throw new UserError('La contraseña actual no es correcta.');
    const salt = randomHex(16);
    await ctx.db.prepare('UPDATE users SET password_hash=?, salt=? WHERE id=?').bind(await hashPassword(newpass, salt), salt, u.id).run();
  }
  return flash('/perfil', 'Perfil actualizado.');
}
