#!/usr/bin/env bash
# Autotest de las copias de seguridad: crea una clave GPG DESECHABLE y comprueba, de punta a punta, que
#   - sin clave pública no se hace ninguna copia (nunca en claro),
#   - la copia sale cifrada y con su suma,
#   - el simulacro de restauración pasa con la clave correcta y FALLA con una incorrecta,
#   - una copia alterada no se restaura, y la restauración no pisa datos,
#   - la retención conserva solo las últimas.
# No toca producción: usa una carpeta y bases temporales. Repetible (lo ejecuto tras cada cambio en ops/).
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

T="$(mktemp -d)"
export GNUPGHOME="$T/gnupg"; mkdir -m 700 "$GNUPGHOME"
export BACKUP_DIR="$T/backups"
pass=0; fail=0
ok() { echo "  ✔ $1"; pass=$((pass + 1)); }
bad() { echo "  ✘ $1"; fail=$((fail + 1)); }
expect_fail() { local name="$1"; shift; if "$@" >"$T/out" 2>&1; then bad "$name (debía fallar)"; else ok "$name"; fi; }
expect_ok() { local name="$1"; shift; if "$@" >"$T/out" 2>&1; then ok "$name"; else bad "$name"; sed 's/^/      /' "$T/out" | tail -8; fi; }
cleanup() {
  gpgconf --kill all 2>/dev/null || true
  rm -rf "$T"
  for d in selftest_nunca selftest_dr; do sql_admin "DROP DATABASE IF EXISTS $d" postgres >/dev/null 2>&1 || true; done # por si un script roto las creó
}
trap cleanup EXIT

echo "Clave GPG desechable..."
gpg --batch --quiet --passphrase '' --quick-generate-key 'selftest <selftest@invalid>' default default never
FPR="$(gpg --batch --list-keys --with-colons | awk -F: '/^fpr/{print $10; exit}')"

echo "1. Rechazos"
expect_fail "sin BACKUP_GPG_RECIPIENT no se hace copia" env BACKUP_GPG_RECIPIENT= bash ops/backup.sh db
expect_fail "con una clave que no está en este equipo no se hace copia" env BACKUP_GPG_RECIPIENT=nadie@invalid bash ops/backup.sh db
[ -z "$(find "$BACKUP_DIR" -type f 2>/dev/null)" ] && ok "y no quedó ningún archivo (ni en claro)" || bad "quedaron archivos tras un rechazo"

echo "2. Copia"
export BACKUP_GPG_RECIPIENT="$FPR"
expect_ok "backup.sh all" bash ops/backup.sh all
DBF="$(find "$BACKUP_DIR/db" -name '*.dump.gpg' | head -1)"
SEF="$(find "$BACKUP_DIR/secrets" -name 'env-*.gpg' | head -1)"
[ -f "$DBF.sha256" ] && [ -f "$SEF.sha256" ] && ok "cada copia tiene su suma SHA-256" || bad "faltan sumas"
[ "$(stat -c %a "$DBF")" = 600 ] && [ "$(stat -c %a "$BACKUP_DIR")" = 700 ] && ok "permisos 600 en archivos y 700 en carpetas" || bad "permisos demasiado abiertos"
! grep -qa PGDMP "$DBF" && ok "el archivo NO es un volcado en claro" || bad "la copia parece estar en claro"
! grep -qa "$(env_get POSTGRES_PASSWORD)" "$SEF" && ok "la copia de secretos no contiene la contraseña en claro" || bad "secretos en claro"

echo "3. Simulacro de restauración"
expect_ok "con la clave correcta se supera" bash ops/restore-drill.sh "$DBF" "$SEF"
grep -q "SIMULACRO SUPERADO" "$T/out" && ok "el resultado lo dice" || bad "no dice SUPERADO"
grep -qE "OK: la clave abre los [0-9]+ secretos" "$T/out" && ok "y comprobó secretos TOTP reales (no una base vacía)" || bad "no verificó ningún secreto TOTP (¿la base no tiene cuentas con MFA?)"
# Copia de secretos con una clave equivocada: el simulacro DEBE fallar.
sed 's|^MFA_ENCRYPTION_KEY=.*|MFA_ENCRYPTION_KEY='"$(openssl rand -base64 32)"'|' .env > "$T/env-mala"
BACKUP_ENV_FILE="$T/env-mala" BACKUP_TS=20000101T000000Z bash ops/backup.sh secrets >/dev/null
BAD="$BACKUP_DIR/secrets/env-20000101T000000Z.gpg"
expect_fail "con una clave que no corresponde, el simulacro FALLA" bash ops/restore-drill.sh "$DBF" "$BAD"
grep -q "NO abre" "$T/out" && ok "y explica por qué" || bad "no explica el fallo"

echo "4. Integridad y seguridad de la restauración"
cp "$DBF" "$T/alterada.dump.gpg"; cp "$DBF.sha256" "$T/alterada.dump.gpg.sha256"
sed -i "s/  .*/  alterada.dump.gpg/" "$T/alterada.dump.gpg.sha256"
printf '\x00' | dd of="$T/alterada.dump.gpg" bs=1 seek=200 conv=notrunc 2>/dev/null
expect_fail "una copia alterada (un byte) no se restaura" bash ops/restore.sh "$T/alterada.dump.gpg" selftest_nunca
grep -q "NO coincide" "$T/out" && ok "detectada por la suma" || bad "no la detectó la suma"
cp "$DBF" "$T/sinsuma.dump.gpg"
expect_fail "sin archivo de suma no se restaura" bash ops/restore.sh "$T/sinsuma.dump.gpg" selftest_nunca
expect_fail "no pisa una base que ya tiene datos ('$PGDB')" bash ops/restore.sh "$DBF" "$PGDB"
grep -q "no pisa datos" "$T/out" && ok "con el motivo" || bad "sin motivo"
expect_fail "nombres de base peligrosos se rechazan" bash ops/restore.sh "$DBF" 'x"; DROP DATABASE y; --'
[ -z "$(sql_admin "SELECT 1 FROM pg_database WHERE datname = 'selftest_nunca'" postgres)" ] && ok "no quedó ninguna base huérfana" || bad "quedó una base huérfana"

echo "5. Retención (BACKUP_KEEP=2)"
export BACKUP_KEEP=2
for n in 1 2 3 4; do BACKUP_TS="2001010${n}T000000Z" bash ops/backup.sh secrets >/dev/null; done
left="$(find "$BACKUP_DIR/secrets" -name '*.gpg' | wc -l)"
[ "$left" = 2 ] && ok "quedan solo las 2 más recientes" || bad "quedan $left copias"
[ -f "$BACKUP_DIR/secrets/env-20010104T000000Z.gpg" ] && [ ! -f "$BACKUP_DIR/secrets/env-20010101T000000Z.gpg.sha256" ] && ok "se conserva la más reciente y se borran las viejas con su suma" || bad "retención incorrecta"
expect_fail "BACKUP_KEEP menor que 2 se rechaza (nunca borrar la última copia)" env BACKUP_KEEP=1 bash ops/backup.sh secrets

echo "6. Recuperación ante un desastre (restaurar y reaplicar roles, migraciones y permisos)"
expect_ok "restaura en una base vacía nueva" bash ops/restore.sh "$DBF" selftest_dr
APP_PW="$(env_get APP_DB_PASSWORD)"
expect_ok "db-init reasigna las tablas al migrador" docker compose run --rm -T -e PGDATABASE=selftest_dr db-init
expect_ok "migrate (como migrador) no encuentra nada pendiente" docker compose run --rm -T -e "DATABASE_URL=postgresql://loginmfa_migrator:$(env_get MIGRATOR_DB_PASSWORD)@db:5432/selftest_dr?schema=public" migrate
expect_ok "db-grants da sus permisos a la app" docker compose run --rm -T -e PGDATABASE=selftest_dr db-grants
[ "$(sql_admin "SELECT string_agg(DISTINCT tableowner, ',') FROM pg_tables WHERE schemaname = 'public'" selftest_dr)" = "loginmfa_migrator" ] && ok "todas las tablas son del migrador" || bad "el dueño de las tablas no es el migrador"
[ "$(sql_admin "SELECT has_table_privilege('loginmfa_app', '\"User\"', 'SELECT') AND NOT has_table_privilege('loginmfa_app', '\"AuditEvent\"', 'DELETE')" selftest_dr)" = t ] && ok "la app lee usuarios y NO puede borrar auditoría" || bad "permisos de la app incorrectos tras restaurar"
users_app="$(docker compose exec -T -e PGPASSWORD="$APP_PW" db psql -h 127.0.0.1 -U loginmfa_app -d selftest_dr -Atc 'SELECT count(*) FROM "User"' 2>&1 || true)"
[[ "$users_app" =~ ^[0-9]+$ ]] && ok "la app entra con su rol y ve $users_app usuarios restaurados" || bad "la app no pudo leer la base restaurada: $users_app"

echo; echo "Resultado: $pass correctas, $fail con fallo."
[ "$fail" = 0 ]
