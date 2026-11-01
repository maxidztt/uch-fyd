#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
key_dir="$repo_root/.dev-keys"

if [[ -f "$key_dir/private.pem" && -f "$key_dir/public.pem" ]]; then
  printf 'Ya existen claves en %s; se conservaron.\n' "$key_dir"
  exit 0
fi
if [[ -e "$key_dir/private.pem" || -e "$key_dir/public.pem" ]]; then
  printf 'Ya hay claves en %s; no se sobrescribieron.\n' "$key_dir" >&2
  exit 1
fi

mkdir -p "$key_dir"
chmod 700 "$key_dir"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$key_dir/private.pem"
openssl pkey -in "$key_dir/private.pem" -pubout -out "$key_dir/public.pem"
chmod 600 "$key_dir/private.pem"
chmod 644 "$key_dir/public.pem"
printf 'Claves de desarrollo creadas en %s\n' "$key_dir"
