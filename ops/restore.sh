#!/usr/bin/env bash
# Restaura una copia de la base de datos en una base NUEVA (o en la vacía de una instalación nueva).
#
#   ops/restore.sh <db-AAAA....dump.gpg> <nombre_de_base>
#
# - Comprueba primero la suma SHA-256: una copia dañada o alterada no se restaura.
# - NUNCA pisa datos: si la base destino ya tiene tablas, se niega.
# - Descifra al vuelo (necesita tu clave GPG PRIVADA): el contenido sin cifrar no toca el disco.
# - Tras restaurar en la base de producción, ejecuta "docker compose up -d" para reaplicar roles y permisos.
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

[ $# -eq 2 ] || die "Uso: ops/restore.sh <copia.dump.gpg> <nombre_de_base>"
file="$1"; target="$2"
[[ "$target" =~ ^[a-z][a-z0-9_]{0,62}$ ]] || die "Nombre de base no válido (minúsculas, números y _)"
verify_checksum "$file"

exists="$(sql_admin "SELECT 1 FROM pg_database WHERE datname = '$target'" postgres)"
created=0
if [ -n "$exists" ]; then
  tables="$(sql_admin "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'" "$target")"
  [ "$tables" = 0 ] || die "La base '$target' ya tiene $tables tablas: este script no pisa datos. Restaura en una base nueva."
else
  sql_admin "CREATE DATABASE \"$target\"" postgres >/dev/null
  created=1
fi

info "Restaurando en '$target'..."
if ! gpg --batch --quiet --decrypt "$file" | db_exec pg_restore -U "$PGUSER_ADMIN" -d "$target" --no-owner --no-acl --exit-on-error; then
  [ "$created" = 1 ] && sql_admin "DROP DATABASE IF EXISTS \"$target\"" postgres >/dev/null
  die "La restauración falló (¿clave privada incorrecta? ¿copia dañada?). Se descartó la base '$target'."
fi
info "Restaurada. Tablas: $(sql_admin "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'" "$target")"
