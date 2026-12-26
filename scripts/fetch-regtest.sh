#!/usr/bin/env bash
# Stáhne bitcoind a LND pro testy na regtestu do .cache/regtest a ověří jejich SHA-256.
# Verze i otisky jsou připnuté tady; při změně verze je ber z podepsaného manifestu projektu.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=.cache/regtest
BTC=${BTC_VERSION:-32.1}
LND=${LND_VERSION:-v0.22.0-beta}
mkdir -p "$DIR/dl" "$DIR/btc" "$DIR/lnd"

btc() {
  local f="bitcoin-$BTC-x86_64-linux-gnu.tar.gz"
  [ -x "$DIR/btc/bin/bitcoind" ] && return
  curl -fsSL -m 280 -o "$DIR/dl/$f" "https://bitcoincore.org/bin/bitcoin-core-$BTC/$f"
  curl -fsSL -m 60 -o "$DIR/dl/btc.sums" "https://bitcoincore.org/bin/bitcoin-core-$BTC/SHA256SUMS"
  (cd "$DIR/dl" && grep " $f\$" btc.sums | sha256sum -c -)
  tar -xzf "$DIR/dl/$f" -C "$DIR/btc" --strip-components=1 "bitcoin-$BTC/bin/bitcoind" "bitcoin-$BTC/bin/bitcoin-cli"
  rm "$DIR/dl/$f"
}
lnd() {
  local n="lnd-linux-amd64-$LND" u="https://github.com/lightningnetwork/lnd/releases/download/$LND"
  [ -x "$DIR/lnd/lnd" ] && return
  curl -fsSL -m 280 -o "$DIR/dl/$n.tar.gz" "$u/$n.tar.gz"
  curl -fsSL -m 60 -o "$DIR/dl/lnd.sums" "$u/manifest-$LND.txt"
  (cd "$DIR/dl" && grep " $n.tar.gz\$" lnd.sums | sha256sum -c -)
  tar -xzf "$DIR/dl/$n.tar.gz" -C "$DIR/lnd" --strip-components=1
  rm "$DIR/dl/$n.tar.gz"
}
btc & a=$!
lnd & b=$!
wait $a; wait $b
"$DIR/btc/bin/bitcoind" --version | head -1
"$DIR/lnd/lnd" --version
