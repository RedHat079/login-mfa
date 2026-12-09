#!/usr/bin/env bash
# SIMULACRO de restauración: una copia que nunca se ha restaurado no es una copia, es una esperanza.
#
#   ops/restore-drill.sh <db-....dump.gpg> [env-....gpg]
#
# Restaura la copia en una base desechable y comprueba que (1) se restaura, (2) tiene el esquema esperado y
# (3) la clave de la copia de secretos ABRE los secretos TOTP de esa base. Después la borra. No toca producción.
# Úsalo tras cada cambio importante y, como mínimo, una vez al mes.
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

[ $# -ge 1 ] && [ $# -le 2 ] || die "Uso: ops/restore-drill.sh <copia-db.gpg> [copia-secretos.gpg]"
dbfile="$1"; secretsfile="${2:-}"
scratch="restore_drill_$(date +%s)"
work="$(mktemp -d -p "$([ -d /dev/shm ] && echo /dev/shm || echo /tmp)")"
failed=0

cleanup() {
  rm -rf "$work"
  sql_admin "DROP DATABASE IF EXISTS \"$scratch\"" postgres >/dev/null 2>&1 || true
}
trap cleanup EXIT

"$ROOT/ops/restore.sh" "$dbfile" "$scratch"

# 2. Esquema: la última migración de la copia, frente a la del código.
in_copy="$(sql_admin "SELECT migration_name FROM _prisma_migrations ORDER BY finished_at DESC, migration_name DESC LIMIT 1" "$scratch")"
in_repo="$(ls backend/prisma/migrations | grep -E '^[0-9]' | sort | tail -n1)"
info "Última migración en la copia: $in_copy"
if [ "$in_copy" = "$in_repo" ]; then info "Coincide con el código."; else info "AVISO: el código tiene $in_repo (la copia es anterior; 'migrate' aplicará lo que falte)."; fi
users="$(sql_admin 'SELECT count(*) FROM "User"' "$scratch")"
info "Usuarios en la copia: $users"

# 3. Clave ↔ copia.
if [ -n "$secretsfile" ]; then
  verify_checksum "$secretsfile"
  gpg --batch --quiet --decrypt "$secretsfile" > "$work/env" || die "No se pudo descifrar la copia de secretos"
  keyfile="$work/env"
  info "Clave tomada de la copia de secretos."
else
  keyfile="$ROOT/.env"
  info "AVISO: sin copia de secretos, se usa la clave del .env actual (no prueba que la copia de secretos sirva)."
fi
MFA_ENCRYPTION_KEY="$(sed -n 's/^MFA_ENCRYPTION_KEY=//p' "$keyfile" | tail -n1 | sed -e 's/^"//' -e 's/"$//')"
[ -n "$MFA_ENCRYPTION_KEY" ] || die "La copia de secretos no contiene MFA_ENCRYPTION_KEY"
export MFA_ENCRYPTION_KEY
export DATABASE_URL="postgresql://${PGUSER_ADMIN}:$(env_get POSTGRES_PASSWORD)@db:5432/${scratch}?schema=public"
# Las variables se pasan "sin valor" (-e NOMBRE): no aparecen en la lista de procesos.
if docker compose run --rm --no-deps -T -e MFA_ENCRYPTION_KEY -e DATABASE_URL backend node dist/cli/check-secrets.js; then :; else failed=1; fi

if [ "$failed" = 0 ]; then echo "SIMULACRO SUPERADO: la copia se restaura y su clave abre sus secretos."; else echo "SIMULACRO FALLIDO: no se puede confiar en esta copia." >&2; exit 1; fi
