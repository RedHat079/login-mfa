#!/usr/bin/env bash
# Copia de seguridad CIFRADA de la base de datos y de las claves/secretos.
#
#   ops/backup.sh [db|secrets|all]      (por defecto: all)
#
# - La base se vuelca con el rol de SOLO LECTURA (loginmfa_backup), en una instantánea consistente (pg_dump).
# - Todo sale cifrado con la clave PÚBLICA GPG de BACKUP_GPG_RECIPIENT: este servidor puede crear copias pero
#   NO leerlas. La clave privada se guarda aparte (fuera de línea).
# - La base y las claves van en ARCHIVOS SEPARADOS: guárdalos en sitios distintos. La base sin MFA_ENCRYPTION_KEY
#   no sirve (nadie podría generar códigos) y la clave sin la base tampoco.
# - Cada archivo lleva su suma SHA-256; se conservan las últimas BACKUP_KEEP copias de cada tipo.
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

what="${1:-all}"
case "$what" in db | secrets | all) ;; *) die "Uso: ops/backup.sh [db|secrets|all]" ;; esac
require_recipient
[[ "$BACKUP_KEEP" =~ ^[0-9]+$ ]] && [ "$BACKUP_KEEP" -ge 2 ] || die "BACKUP_KEEP debe ser un número >= 2"
ts="${BACKUP_TS:-$(date -u +%Y%m%dT%H%M%SZ)}"

encrypt() { gpg --batch --yes --quiet --trust-model always --recipient "$RECIPIENT" --encrypt --output "$1"; }

finish() { # finish <archivo parcial> <archivo final>
  [ -s "$1" ] || { rm -f "$1"; die "La copia salió vacía; se descartó"; }
  mv "$1" "$2"
  (cd "$(dirname "$2")" && sha256sum "$(basename "$2")" > "$(basename "$2").sha256")
  info "$(basename "$2")  ($(du -h "$2" | cut -f1))"
}

prune() { # prune <carpeta>  → deja solo las últimas BACKUP_KEEP
  local dir="$1" n=0 f
  while IFS= read -r f; do
    n=$((n + 1))
    if [ "$n" -gt "$BACKUP_KEEP" ]; then rm -f -- "$f" "$f.sha256"; info "retención: se eliminó $(basename "$f")"; fi
  done < <(find "$dir" -maxdepth 1 -name '*.gpg' -type f | sort -r)
}

if [ "$what" = db ] || [ "$what" = all ]; then
  mkdir -p "$BACKUP_DIR/db"; chmod 700 "$BACKUP_DIR" "$BACKUP_DIR/db"
  out="$BACKUP_DIR/db/db-$ts.dump.gpg"
  [ ! -e "$out" ] || die "Ya existe $out"
  info "Volcando la base '$PGDB' (rol de solo lectura)..."
  # El rol de copias entra por el socket local del contenedor (sin contraseña). pipefail detecta si pg_dump falla.
  trap 'rm -f "$out.partial"' EXIT
  db_exec pg_dump -U loginmfa_backup -d "$PGDB" --format=custom --no-owner --no-acl | encrypt "$out.partial"
  finish "$out.partial" "$out"
  prune "$BACKUP_DIR/db"
fi

if [ "$what" = secrets ] || [ "$what" = all ]; then
  [ -f "$BACKUP_ENV_FILE" ] || die "No existe $BACKUP_ENV_FILE"
  mkdir -p "$BACKUP_DIR/secrets"; chmod 700 "$BACKUP_DIR" "$BACKUP_DIR/secrets"
  out="$BACKUP_DIR/secrets/env-$ts.gpg"
  [ ! -e "$out" ] || die "Ya existe $out"
  info "Cifrando claves y secretos ($(basename "$BACKUP_ENV_FILE"))..."
  encrypt "$out.partial" < "$BACKUP_ENV_FILE"
  finish "$out.partial" "$out"
  prune "$BACKUP_DIR/secrets"
fi
info "Listo. Recuerda copiar $BACKUP_DIR fuera de esta máquina (y la base y las claves a sitios distintos)."
