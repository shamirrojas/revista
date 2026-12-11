#!/usr/bin/env bash
# Despliegue a Cloudflare: crea D1 y R2 si no existen, aplica el esquema y publica el Worker.
# Requiere CLOUDFLARE_API_TOKEN y CLOUDFLARE_ACCOUNT_ID en el entorno.
set -euo pipefail
DB_NAME="revista-db"
BUCKET="revista-archivos"
W="npx wrangler"

find_db_id() {
  $W d1 list --json 2>/dev/null | node -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const i=s.indexOf("[");const list=i>=0?JSON.parse(s.slice(i)):[];
      const db=list.find(x=>x.name===process.argv[1]);process.stdout.write(db?db.uuid:"");});' "$DB_NAME"
}

DB_ID="$(find_db_id)"
if [ -z "$DB_ID" ]; then
  echo "Creando base de datos D1 $DB_NAME"
  $W d1 create "$DB_NAME" >/dev/null
  DB_ID="$(find_db_id)"
fi
[ -n "$DB_ID" ] || { echo "No se pudo obtener el ID de la base D1"; exit 1; }
echo "D1 $DB_NAME: $DB_ID"
sed -i "s/^database_id = .*/database_id = \"$DB_ID\"/" wrangler.toml

echo "Verificando bucket R2 $BUCKET"
if ! out="$($W r2 bucket create "$BUCKET" 2>&1)"; then
  if echo "$out" | grep -qiE "already exists|10004"; then echo "El bucket ya existe"; else echo "$out"; exit 1; fi
fi

echo "Aplicando esquema (idempotente)"
$W d1 execute "$DB_NAME" --remote --file=schema.sql

echo "Publicando Worker"
$W deploy
