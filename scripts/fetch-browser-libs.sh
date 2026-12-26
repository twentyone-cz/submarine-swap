#!/usr/bin/env bash
# Knihovny pro Chromium z Playwrightu na stroji, kde nejsou v systému. Balíčky ověřuje apt, rozbalí se jen sem.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$PWD/.cache/browser-libs
mkdir -p "$out/deb" "$out/apt/lists/partial" "$out/apt/archives/partial" && cd "$out/deb"
# Vlastní čerstvý seznam balíčků, systémový může být zastaralý a měnit ho smí jen root.
apt=(-o "Dir::State::lists=$out/apt/lists" -o "Dir::Cache=$out/apt" -o Debug::NoLocking=1 -o APT::Sandbox::User=)
apt-get "${apt[@]}" -qq update
have() { apt-cache "${apt[@]}" show "$1" > /dev/null 2>&1; }
pick() { for name in "$@"; do if have "$name"; then echo "$name"; return; fi; done; echo "chybí balíček: $1" >&2; return 1; }
apt-get "${apt[@]}" -qq download libnspr4 libnss3 libxdamage1 libxkbcommon0 libxi6 "$(pick libatk1.0-0t64 libatk1.0-0)" "$(pick libatk-bridge2.0-0t64 libatk-bridge2.0-0)" \
  "$(pick libatspi2.0-0t64 libatspi2.0-0)" "$(pick libasound2t64 libasound2)" > /dev/null
for deb in *.deb; do dpkg-deb -x "$deb" "$out/root"; done
find "$out/root" -name '*.so*' -exec cp -Pn {} "$out/" \;
rm -r "$out/deb" "$out/root" "$out/apt"
