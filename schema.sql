-- Esquema de la plataforma editorial
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  surname TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  roles TEXT NOT NULL DEFAULT 'autor',      -- lista separada por comas: autor,evaluador,editor,admin
  affiliation TEXT DEFAULT '',
  country TEXT DEFAULT '',
  orcid TEXT DEFAULT '',
  expertise TEXT DEFAULT '',                -- áreas de especialidad (para elegir evaluadores)
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submitter_id INTEGER NOT NULL REFERENCES users(id),
  section TEXT NOT NULL DEFAULT 'Artículo de investigación',
  language TEXT NOT NULL DEFAULT 'es',
  title TEXT NOT NULL,
  title_en TEXT DEFAULT '',
  abstract TEXT NOT NULL,
  abstract_en TEXT DEFAULT '',
  keywords TEXT DEFAULT '',
  keywords_en TEXT DEFAULT '',
  authors_json TEXT NOT NULL DEFAULT '[]',
  cover_letter TEXT DEFAULT '',
  -- enviado | en_revision | requiere_cambios | aceptado | rechazado | en_marcaje | publicado
  status TEXT NOT NULL DEFAULT 'enviado',
  round INTEGER NOT NULL DEFAULT 1,
  editor_id INTEGER REFERENCES users(id),
  issue_id INTEGER REFERENCES issues(id),
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at TEXT,
  published_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES submissions(id),
  -- manuscrito_anonimo | manuscrito_completo | version_corregida | carta_respuesta | adjunto_revision | fuente_marcaje | imagen_marcaje
  kind TEXT NOT NULL,
  round INTEGER NOT NULL DEFAULT 1,
  r2_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS review_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES submissions(id),
  reviewer_id INTEGER NOT NULL REFERENCES users(id),
  round INTEGER NOT NULL DEFAULT 1,
  -- invitado | aceptada | declinada | completada | cancelada
  status TEXT NOT NULL DEFAULT 'invitado',
  due_date TEXT,
  recommendation TEXT,                      -- aceptar | cambios_menores | cambios_mayores | rechazar
  scores_json TEXT DEFAULT '{}',
  comments_author TEXT DEFAULT '',
  comments_editor TEXT DEFAULT '',
  file_id INTEGER REFERENCES files(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES submissions(id),
  round INTEGER NOT NULL,
  editor_id INTEGER NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL,                   -- enviar_revision | cambios_menores | cambios_mayores | aceptar | rechazar
  message TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES submissions(id),
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  detail TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  volume INTEGER NOT NULL,
  number INTEGER NOT NULL,
  year INTEGER NOT NULL,
  title TEXT DEFAULT '',
  description TEXT DEFAULT '',
  published INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS markup (
  submission_id INTEGER PRIMARY KEY REFERENCES submissions(id),
  data_json TEXT NOT NULL,
  jats_xml TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sub_status ON submissions(status);
CREATE INDEX IF NOT EXISTS idx_sub_submitter ON submissions(submitter_id);
CREATE INDEX IF NOT EXISTS idx_rev_reviewer ON review_assignments(reviewer_id);
CREATE INDEX IF NOT EXISTS idx_rev_sub ON review_assignments(submission_id);
CREATE INDEX IF NOT EXISTS idx_files_sub ON files(submission_id);
CREATE INDEX IF NOT EXISTS idx_events_sub ON events(submission_id);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('journal_title', 'Revista Científica'),
  ('journal_abbrev', 'Rev. Cient.'),
  ('issn_print', ''),
  ('issn_online', ''),
  ('publisher', 'Institución editora'),
  ('doi_prefix', ''),
  ('license_url', 'https://creativecommons.org/licenses/by/4.0/'),
  ('license_text', 'Este artículo se publica bajo una licencia Creative Commons Atribución 4.0 Internacional (CC BY 4.0).'),
  ('about', 'Revista arbitrada de acceso abierto. Los artículos se evalúan por pares en modalidad doble ciego.'),
  ('guidelines', 'Envía tu manuscrito en formato Word (.docx). Sube una versión anónima, sin nombres de autores, afiliaciones ni agradecimientos, para la evaluación doble ciego.'),
  ('review_days', '21');
