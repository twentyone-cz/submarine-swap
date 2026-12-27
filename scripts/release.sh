#!/usr/bin/env bash
# Připraví podepsané vydání klienta do .cache/vydani/<verze>. Nic nikam neposílá.
#   bash scripts/release.sh v1.0.0 ~/.ssh/klíč-k-vydáním
# Klíč se vytvoří jednou a na webový server nepatří:   ssh-keygen -t ed25519 -C swap21 -f ~/.ssh/klíč-k-vydáním
# Jeho veřejná část musí být v docs/vydani.pub, podle ní se vydání ověřuje:
#   echo "swap21 namespaces=\"swap21\" $(cut -d' ' -f1,2 ~/.ssh/klíč-k-vydáním.pub)" > docs/vydani.pub
set -euo pipefail
name=${1:?chybí verze, třeba v1.0.0} key=$(realpath "${2:?chybí cesta ke klíči}")
cd "$(dirname "$0")/.."
[[ $name =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "verze má tvar v1.0.0" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "ve složce jsou neuložené změny, vydání musí odpovídat commitu" >&2; exit 1; }
[ -f docs/vydani.pub ] || { echo "chybí docs/vydani.pub, viz začátek skriptu" >&2; exit 1; }
out=.cache/vydani/$name
[ ! -e "$out" ] || { echo "$out už existuje" >&2; exit 1; }

sums=$(bash scripts/reproduce.sh | tail -n +2)
pnpm install --frozen-lockfile --ignore-scripts --silent
pnpm -s build > /dev/null
diff <(echo "$sums") <(node scripts/manifest.mjs) || { echo "tahle složka dala jiné soubory než čisté sestavení" >&2; exit 1; }

mkdir -p "$out"
echo "$sums" > "$out/SHA256SUMS"
ssh-keygen -q -Y sign -n swap21 -f "$key" "$out/SHA256SUMS"
bash scripts/verify.sh "$out"
# Stejný commit dá stejný archiv: pevné pořadí, čas i vlastník.
tar --sort=name --mtime="@$(git log -1 --format=%ct)" --owner=0 --group=0 --numeric-owner --transform='s,^dist,klient,' -cf - dist scripts/serve.mjs | gzip -n > "$out/klient.tar.gz"
echo "Připraveno v $out z commitu $(git rev-parse --short HEAD). Zveřejní se takhle:"
echo "  gh release create $name $out/* --target $(git rev-parse HEAD) --title $name"
