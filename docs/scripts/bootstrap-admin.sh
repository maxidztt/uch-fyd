#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"

read -r -p 'Nombre del administrador: ' BOOTSTRAP_ADMIN_NAME
read -r -p 'Correo del administrador: ' BOOTSTRAP_ADMIN_EMAIL
while true; do
  read -r -s -p 'Contraseña (mínimo 12 caracteres): ' BOOTSTRAP_ADMIN_PASSWORD
  printf '\n'
  if [[ "${#BOOTSTRAP_ADMIN_PASSWORD}" -lt 12 ]]; then
    printf 'La contraseña debe tener al menos 12 caracteres. Probá de nuevo.\n' >&2
    continue
  fi
  read -r -s -p 'Repetí la contraseña: ' password_confirmation
  printf '\n'
  if [[ "$BOOTSTRAP_ADMIN_PASSWORD" != "$password_confirmation" ]]; then
    printf 'Las contraseñas no coinciden. Probá de nuevo.\n' >&2
    continue
  fi
  break
done

export BOOTSTRAP_ADMIN_NAME BOOTSTRAP_ADMIN_EMAIL BOOTSTRAP_ADMIN_PASSWORD
mise exec -- npm run bootstrap:admin
unset BOOTSTRAP_ADMIN_NAME BOOTSTRAP_ADMIN_EMAIL BOOTSTRAP_ADMIN_PASSWORD
