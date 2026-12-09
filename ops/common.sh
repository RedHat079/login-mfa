# Funciones comunes de los scripts de ops/. Se carga con:  . "$(dirname "$0")/common.sh"
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

die() { echo "ERROR: $*" >&2; exit 1; }
info() { echo "• $*"; }

# Lee VARIABLE del entorno o, si no está, de .env (sin ejecutar nada del archivo).
env_get() {
  local name="$1" value="${!1:-}"
  if [ -z "$value" ] && [ -f .env ]; then value="$(sed -n "s/^${name}=//p" .env | tail -n1 | sed -e 's/^"//' -e 's/"$//')"; fi
  printf '%s' "$value"
}

PGUSER_ADMIN="$(env_get POSTGRES_USER)"
PGDB="$(env_get POSTGRES_DB)"
[ -n "$PGUSER_ADMIN" ] && [ -n "$PGDB" ] || die "Faltan POSTGRES_USER y POSTGRES_DB (en .env o en el entorno)"

BACKUP_DIR="$(env_get BACKUP_DIR)"; BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"
BACKUP_KEEP="$(env_get BACKUP_KEEP)"; BACKUP_KEEP="${BACKUP_KEEP:-14}"
BACKUP_ENV_FILE="${BACKUP_ENV_FILE:-$ROOT/.env}"

# psql/pg_restore/pg_dump se ejecutan DENTRO del contenedor de la base de datos (misma versión que el servidor).
db_exec() { docker compose exec -T db "$@"; }
sql_admin() { db_exec psql -U "$PGUSER_ADMIN" -d "${2:-$PGDB}" -v ON_ERROR_STOP=1 -Atc "$1"; }

# Las copias SIEMPRE van cifradas: sin clave pública GPG no se hace ninguna.
require_recipient() {
  RECIPIENT="$(env_get BACKUP_GPG_RECIPIENT)"
  [ -n "$RECIPIENT" ] || die "Falta BACKUP_GPG_RECIPIENT (huella de la clave PÚBLICA GPG con que se cifran las copias). Ver README."
  gpg --batch --list-keys "$RECIPIENT" >/dev/null 2>&1 || die "La clave GPG '$RECIPIENT' no está en este equipo (gpg --import clave-publica.asc)"
}

verify_checksum() {
  local file="$1"
  [ -f "$file" ] || die "No existe $file"
  [ -f "$file.sha256" ] || die "Falta $file.sha256: no se puede comprobar la integridad. No se restaura."
  (cd "$(dirname "$file")" && sha256sum --check --status "$(basename "$file").sha256") || die "La suma de verificación NO coincide: la copia está dañada o fue alterada. No se restaura."
}
