#!/usr/bin/env bash
# Sestaví klienta dvakrát, pokaždé v jiné čisté složce, a ověří, že vyšel bajt po bajtu stejně.
set -euo pipefail
cd "$(dirname "$0")/.."
one=$(mktemp -d) two=$(mktemp -d -p /var/tmp another-place-XXXX)
trap 'rm -rf "$one" "$two"' EXIT
build() {
  cp -r package.json pnpm-lock.yaml tsconfig.json vite.config.ts src scripts "$1/"
  (cd "$1" && pnpm install --frozen-lockfile --ignore-scripts --silent && TZ=$2 LANG=$3 pnpm --silent build > /dev/null && node scripts/manifest.mjs > sums)
}
build "$one" UTC C & a=$!
build "$two" Asia/Tokyo cs_CZ.UTF-8 & b=$!
wait $a; wait $b
diff "$one/sums" "$two/sums" && echo "obě sestavení jsou stejná" && cat "$one/sums"
