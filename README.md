# Plataforma editorial para revista científica

Sistema de gestión editorial tipo OJS, en español, sobre Cloudflare Workers + D1 + R2. Cubre el ciclo completo de un artículo: envío del autor, evaluación doble ciego por pares, decisión editorial con rondas de corrección, marcaje en XML JATS y publicación en el sitio público de la revista.

## Roles

| Rol | Qué hace |
|---|---|
| Autor | Se registra, envía el manuscrito (versión anónima obligatoria y versión completa opcional) con metadatos y autores, consulta el estado, lee los dictámenes sin saber quién evaluó y sube versiones corregidas. |
| Evaluador | Acepta o declina invitaciones, descarga el manuscrito con nombre de archivo anónimo, califica 7 criterios (1 a 5), emite recomendación y deja comentarios para el autor y comentarios confidenciales para el editor. |
| Editor | Ve todos los envíos por estado, asigna evaluadores con fecha límite (la lista excluye a los autores del envío), registra decisiones, crea números, hace el marcaje y publica. También crea cuentas de evaluadores con contraseña temporal. |
| Admin | Lo mismo que el editor y además puede dar o quitar el rol de editor. |

La primera cuenta que se registra queda como editor y administrador.

## Flujo de estados

```
enviado -> en_revision -> requiere_cambios -> (autor sube corrección, ronda + 1) -> enviado -> ...
                       -> aceptado -> en_marcaje -> publicado
                       -> rechazado
```

## Doble ciego

- El evaluador solo ve título, resumen, palabras clave y sección. Nunca recibe nombres ni afiliaciones.
- Los archivos se descargan con nombre neutro (`manuscrito-12-ronda2.docx`) y el evaluador no puede acceder al manuscrito completo.
- El autor ve los dictámenes como "Evaluador A" y "Evaluador B", sin los comentarios confidenciales.
- El editor no puede asignar como evaluador a un autor del propio envío.

## Marcaje JATS

1. Con el artículo aceptado, el editor abre **Marcaje JATS** e importa el Word (.docx) del envío o sube la versión final.
2. El importador detecta: título, resumen, palabras clave, secciones (por estilos Título 1, 2, 3 o por párrafos cortos en negrita), cursivas, negritas, superíndices, listas, tablas con su título y nota, figuras con su pie (las imágenes se extraen del Word) y la lista de referencias.
3. El editor corrige el resultado en un formulario con metadatos, autores (ORCID, afiliación, país, correspondencia), cuerpo en texto marcado y referencias.
4. Una revisión de calidad avisa lo que falta: DOI, páginas, abstract y keywords en inglés, ORCID, afiliaciones, figuras sin imagen, tablas con columnas desiguales.
5. Salidas: XML JATS 1.1 con `specific-use="sps-1.9"` (SciELO PS), vista HTML con metadatos `citation_*` para Google Scholar y vista para PDF.

Sintaxis del cuerpo:

```
# Sección
## Subsección
Párrafo con **negrita**, *cursiva*, ^superíndice^ y ~subíndice~.

- elemento de lista

Tabla: Tabla 1. Título
| Variable | M | DE |
| Edad | 21.4 | 2.3 |
Nota: Elaboración propia.

![Figura 1. Título de la figura](image1.png)
```

## Instalación y despliegue

El despliegue sale de GitHub. Cada `push` a `main` corre las pruebas y, si pasan, publica el Worker con GitHub Actions (`.github/workflows/deploy.yml`). El script `scripts/deploy.sh` crea la base D1 `revista-db` y el bucket R2 `revista-archivos` si no existen, escribe el ID de la base en `wrangler.toml`, aplica `schema.sql` (es idempotente) y ejecuta `wrangler deploy`.

Configuración única:

1. En Cloudflare, activa R2 una vez (menú R2 > Comenzar). Es gratis hasta 10 GB.
2. Crea un token en *My Profile > API Tokens > Create Token* con la plantilla **Edit Cloudflare Workers** y agrega el permiso **Account > D1 > Edit**. Limítalo a tu cuenta.
3. Copia tu *Account ID* (aparece en la página de Workers & Pages, a la derecha).
4. En GitHub, en *Settings > Secrets and variables > Actions*, crea dos secretos: `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID`.
5. En la pestaña *Actions*, abre "Probar y desplegar en Cloudflare" y pulsa *Run workflow* (o haz cualquier push a `main`).

La URL queda como `https://revista.<tu-subdominio>.workers.dev`. Entra a `/registro` y crea tu cuenta: la primera será la administradora. Luego configura nombre, ISSN, prefijo DOI, licencia y directrices en **Editorial > Ajustes de la revista**. Para usar un dominio propio, agrégalo en el Worker (*Settings > Domains & Routes*).

Desarrollo local:

```bash
npm run db:local
npm run dev        # http://localhost:8787
npm test           # pruebas del importador de Word y del generador JATS
```

## Límites de esta versión

- **Correo**: la plataforma no envía correos todavía. Autores y evaluadores ven sus pendientes en su panel. Las contraseñas temporales se comparten a mano.
- **PDF**: se genera desde la vista de impresión del navegador (botón "Guardar como PDF"), con encabezado, márgenes y saltos de página cuidados. No es una galerada maquetada en InDesign.
- **Referencias**: se marcan como `mixed-citation`. SciELO también pide `element-citation` (autor, año, fuente, volumen por separado); eso queda para una siguiente fase.
- **Ecuaciones y notas al pie** del Word no se importan; hay que agregarlas a mano.
- No hay OAI-PMH ni depósito automático en Crossref.
