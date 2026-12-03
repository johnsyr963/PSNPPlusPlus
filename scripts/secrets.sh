#!/usr/bin/env bash
# PSNP++ - Secrets
# ================
#
# The real env files never go in git. This repo is public, so their encrypted
# copies stay out of it too: secrets/ is gitignored, and the copy kept on the
# PC (npm run sync:pc) is the backup. Only the age key opens them; it lives at
# ~/.config/age/keys.txt (outside the repo) and a copy belongs in the password
# manager.
#
#   npm run secrets:seal   encrypt the env files into secrets/*.age
#   npm run secrets:open   decrypt secrets/*.age back to their places
#
# Author:  Trippixn
# Website: trippixn.com/psnppp
# Server:  discord.gg/syria

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEY="${PSNPPP_AGE_KEY:-$HOME/.config/age/keys.txt}"
RECIPIENTS="$ROOT/secrets/recipients.txt"

# plain file in the repo  ->  encrypted copy in secrets/
FILES=(
  "sidecar/.env:secrets/sidecar.env.age"
  "sidecar/deploy/alert.env:secrets/alert.env.age"
  "scripts/deploy.env:secrets/deploy.env.age"
)

cd "$ROOT"
case "${1:-}" in
  seal)
    mkdir -p secrets
    # The recipient is derived from the key on first use, so a fresh clone
    # needs nothing but the key.
    if [[ ! -f "$RECIPIENTS" ]]; then
      [[ -f "$KEY" ]] || { echo "no age key at $KEY and no $RECIPIENTS" >&2; exit 1; }
      age-keygen -y "$KEY" > "$RECIPIENTS"
    fi
    for pair in "${FILES[@]}"; do
      src="${pair%%:*}" dst="${pair##*:}"
      if [[ -f "$src" ]]; then
        age -R "$RECIPIENTS" -o "$dst" "$src"
        echo "sealed  $src -> $dst"
      else
        echo "skipped $src (missing)"
      fi
    done
    ;;
  open)
    [[ -f "$KEY" ]] || { echo "no age key at $KEY" >&2; exit 1; }
    for pair in "${FILES[@]}"; do
      src="${pair%%:*}" dst="${pair##*:}"
      [[ -f "$dst" ]] || continue
      age -d -i "$KEY" -o "$src" "$dst" 2>/dev/null
      chmod 600 "$src"
      echo "opened  $dst -> $src"
    done
    ;;
  *)
    echo "usage: $0 seal|open" >&2; exit 1
    ;;
esac
