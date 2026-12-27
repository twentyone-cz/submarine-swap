#!/usr/bin/env bash
# Podepsané vydání klienta. Skript sám nic neposílá a soukromý klíč nikdy nepotřebuje.
#   bash scripts/release.sh prepare v1.0.0            sestaví klienta a otisky k podpisu do .cache/vydani/v1.0.0
#   bash scripts/release.sh finish v1.0.0 podpis.sig  ověří, že podpis patří právě k tomuhle sestavení
#
# Soubor k podpisu sestaví GitHub (.github/workflows/vydani.yml) a uloží ho jako rozepsané vydání. Podepíše se jinde, na
# počítači s klíčem:   ssh-keygen -Y sign -n swap21 -f swap21.pub SHA256SUMS
# „finish“ podpis zkouší proti vlastnímu, zdejšímu sestavení. Když projde, vyšlo na obou místech bajt po bajtu totéž.
set -euo pipefail
what=${1:-} name=${2:-} signature=${3:-}
[[ $what == prepare || ( $what == finish && -f $signature ) ]] || { sed -n '2,4s/^# \{0,1\}//p' "$0" >&2; exit 1; }
[[ $name =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "verze má tvar v1.0.0" >&2; exit 1; }
[ -z "$signature" ] || signature=$(realpath "$signature")
cd "$(dirname "$0")/.."
[ -z "$(git status --porcelain)" ] || { echo "ve složce jsou neuložené změny, vydání musí odpovídat commitu" >&2; exit 1; }
out=.cache/vydani/$name commit=$(git rev-parse HEAD)

rm -rf "$out"
sums=$(bash scripts/reproduce.sh | tail -n +2)
pnpm install --frozen-lockfile --ignore-scripts --silent
pnpm -s build > /dev/null
diff <(echo "$sums") <(node scripts/manifest.mjs) || { echo "tahle složka dala jiné soubory než čisté sestavení" >&2; exit 1; }
mkdir -p "$out"
# Stejný commit dá stejný archiv i na jiném počítači: pevné pořadí, čas, vlastník i práva.
tar --format=ustar --sort=name --mtime="@$(git log -1 --format=%ct)" --owner=0 --group=0 --numeric-owner --mode='u+rw,go+r,go-w,a+X' \
  --transform='s,^dist,klient,' -cf - dist scripts/serve.mjs | gzip -n > "$out/klient.tar.gz"
{
  echo "# Submarine Swap 21 $name"
  echo "# commit $commit"
  echo "# klient.tar.gz $(sha256sum < "$out/klient.tar.gz" | cut -d' ' -f1)"
  echo "$sums"
} > "$out/SHA256SUMS"

if [ "$what" = prepare ]; then
  echo "K podpisu je $out/SHA256SUMS, jeho otisk je $(sha256sum < "$out/SHA256SUMS" | cut -d' ' -f1)"
  exit
fi
tr -d '\r' < "$signature" > "$out/SHA256SUMS.sig" # z Windows mívá jiné konce řádků
bash scripts/verify.sh "$out"
echo "Podpis patří k commitu ${commit:0:7}. Zveřejní se takhle:"
echo "  gh release upload $name $out/SHA256SUMS.sig && gh release edit $name --draft=false --latest"
