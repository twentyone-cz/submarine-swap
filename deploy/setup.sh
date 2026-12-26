#!/bin/bash
# Příprava serveru, spouští ji deploy.sh přes ssh jako root. Dá se pouštět opakovaně, hotové kroky přeskočí.
set -euo pipefail
NODE=22.24.0
NODE_SHA=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2

if [ "$(/opt/node22/bin/node --version 2>/dev/null)" != "v$NODE" ]; then
  work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
  curl -fsS -m 300 -o "$work/node.tar.xz" "https://nodejs.org/dist/v$NODE/node-v$NODE-linux-x64.tar.xz"
  echo "$NODE_SHA  $work/node.tar.xz" | sha256sum -c --quiet
  tar -xJf "$work/node.tar.xz" -C "$work" "node-v$NODE-linux-x64/bin/node" "node-v$NODE-linux-x64/LICENSE"
  install -D -m 755 "$work/node-v$NODE-linux-x64/bin/node" /opt/node22/bin/node.new
  install -m 644 "$work/node-v$NODE-linux-x64/LICENSE" /opt/node22/LICENSE
  mv /opt/node22/bin/node.new /opt/node22/bin/node
fi
id swap21 >/dev/null 2>&1 || useradd --system --home-dir /var/lib/swap21 --no-create-home --shell /usr/sbin/nologin swap21
install -d -m 755 /srv/swap21 /srv/swap21/releases
if [ ! -e /etc/swap21.env ]; then
  install -m 600 /dev/null /etc/swap21.env
  cat > /etc/swap21.env <<'ENV'
DATABASE=/var/lib/swap21/swap.db
CHAIN=https://mempool.jednadvacet.org/api
# Adresa, na které server čeká na nginx
HOST=127.0.0.1
PORT=3021
BEHIND_PROXY=1
# Jen klíč pro příjem (Invoice/read key), nikdy admin key. Po doplnění: systemctl restart swap21
LNBITS_URL=
LNBITS_INVOICE_KEY=
ENV
fi
