#!/usr/bin/env bash
# Ověří podpis pod otisky vydání klíčem z repozitáře.   bash scripts/verify.sh složka-se-SHA256SUMS
set -euo pipefail
dir=$(realpath "${1:?chybí složka s vydáním}")
ssh-keygen -Y verify -f "$(dirname "$0")/../docs/vydani.pub" -I swap21 -n swap21 -s "$dir/SHA256SUMS.sig" < "$dir/SHA256SUMS"
