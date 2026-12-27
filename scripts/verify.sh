#!/usr/bin/env bash
# Ověří stažené vydání: podpis pod otisky, klíčem z repozitáře, a když je ve složce i balíček, tak i jeho otisk.
#   bash scripts/verify.sh složka-se-staženými-soubory
set -euo pipefail
dir=$(realpath "${1:?chybí složka s vydáním}")
ssh-keygen -Y verify -f "$(dirname "$0")/../docs/vydani.pub" -I swap21 -n swap21 -s "$dir/SHA256SUMS.sig" < "$dir/SHA256SUMS"
sed -n 's/^# //p' "$dir/SHA256SUMS"
[ -e "$dir/klient.tar.gz" ] || exit 0
grep -qx "# klient.tar.gz $(sha256sum < "$dir/klient.tar.gz" | cut -d' ' -f1)" "$dir/SHA256SUMS" || { echo "klient.tar.gz NESOUHLASÍ s podepsaným otiskem" >&2; exit 1; }
echo "klient.tar.gz souhlasí"
