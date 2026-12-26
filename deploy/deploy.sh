#!/bin/bash
# Nasazení na swap.twentyone.cz: zkontroluje, sestaví, nahraje jako nové vydání, přepne a ověří. Když nové vydání
# nenaběhne, vrátí předchozí.   bash deploy/deploy.sh uživatel@server
# Server jde zapsat i natrvalo do deploy/local.env (DEPLOY_TO=uživatel@server), ten se do gitu nedává.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f deploy/local.env ] && . deploy/local.env
host=${1:-${DEPLOY_TO:?chybí server, viz začátek skriptu}}
name=$(date -u +%Y%m%d-%H%M%S)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT

pnpm install --frozen-lockfile --ignore-scripts --silent
pnpm -s typecheck
pnpm -s test
pnpm -s build
mkdir "$work/app"
cp -r src dist package.json pnpm-lock.yaml "$work/app/"
rm -r "$work/app/src/web"
(cd "$work/app" && pnpm install --prod --frozen-lockfile --ignore-scripts --silent --config.node-linker=hoisted)
tar -C "$work/app" --owner=0 --group=0 -czf "$work/app.tgz" .

ssh "$host" 'sudo bash -s' < deploy/setup.sh
ssh "$host" 'sudo tee /etc/systemd/system/swap21.service >/dev/null && sudo systemctl daemon-reload' < deploy/swap21.service
ssh "$host" "sudo install -d /srv/swap21/releases/$name && sudo tar -xz --no-same-owner -C /srv/swap21/releases/$name" < "$work/app.tgz"
ssh "$host" "sudo bash -s $name" <<'REMOTE'
set -euo pipefail
cd /srv/swap21
before=$(readlink current || true)
switch() { ln -sfn "$1" current.new && mv -T current.new current && systemctl restart swap21; }
address=$(. /etc/swap21.env; echo "http://$HOST:$PORT")
works() { for _ in $(seq 20); do curl -fsS -m 2 -o /dev/null "$address/" 2>/dev/null && return 0; sleep .5; done; return 1; }
switch "releases/$1"
if ! works; then
  journalctl -u swap21 -n 20 --no-pager -o cat >&2
  if [ -n "$before" ]; then switch "$before"; echo "vydání $1 nenaběhlo, běží zpět $before" >&2; else systemctl stop swap21; fi
  exit 1
fi
systemctl enable --quiet swap21
ls -1d releases/* | sort | head -n -3 | xargs -r rm -r
echo "běží vydání $1, nové výměny: $(curl -fsS -m 15 "$address/api/status")"
REMOTE
