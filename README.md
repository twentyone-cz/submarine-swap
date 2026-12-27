# Submarine Swap 21

Atomická výměna **Lightning ↔ on-chain** přímo mezi dvěma lidmi. Běží na [swap.twentyone.cz](https://swap.twentyone.cz).

- **Server jen páruje.** Peníze ani klíče nikdy nedrží. BTC leží v zámku na bitcoinovém řetězci a Lightning faktura se platí
  přímo protistraně.
- **Buď proběhne celá, nebo nikdo o svou částku nepřijde.** Zámek otevře doklad o zaplacení faktury, podpis obou stran, nebo
  po 2196 blocích ten, kdo do něj BTC poslal.
- **Prohlížeč si všechno ověřuje sám:** adresu zámku, fakturu i důkaz z bloku. Zprávy mezi stranami jsou šifrované a server je
  nepřečte.
- **Funguje i bez nás.** Se zálohou jde výměnu dokončit nebo vzít BTC zpět přes veřejné průzkumníky, i kdyby zmizel celý web:
  [docs/OBNOVA.md](docs/OBNOVA.md).
- **Poplatek** je 0,21 % celkem. Platí ho jedna strana, nebo oba napůl.

Jak to celé funguje, komu a v čem se musí věřit a co ještě chybí, popisuje [docs/NAVRH.md](docs/NAVRH.md).

> **Služba je nová.** Začni malou částkou a vždycky si ulož zálohu, kterou ti stránka nabídne.

## Ověř si, co ti web posílá

Klient je složka statických souborů a ze stejného kódu vyjde vždy bajt po bajtu stejně. Porovnat ho s webem může kdokoli:

```bash
pnpm install --frozen-lockfile
pnpm build
node scripts/manifest.mjs https://swap.twentyone.cz
```

Každý řádek má začínat „souhlasí“. Když na webu zrovna běží jiná verze než ta v repozitáři, lišit se bude. Kontrola odhalí
změnu pro všechny, ne podvrh poslaný jedinému člověku.

Vydání na GitHubu jsou podepsaná klíčem, který na webovém serveru ani na GitHubu není. Stáhni z vydání všechny soubory do jedné
složky a ověř je:

```bash
bash scripts/verify.sh ~/Downloads/v1.0.0
node scripts/manifest.mjs https://swap.twentyone.cz ~/Downloads/v1.0.0/SHA256SUMS   # posílá web totéž?
```

## Vývoj

Potřebuješ Node 22 a pnpm.

```bash
pnpm install
pnpm typecheck && pnpm test
pnpm regtest:fetch    # jednou: stáhne bitcoind a LND a ověří otisky
pnpm test:regtest     # jádro proti skutečným uzlům na regtestu
pnpm test:e2e         # dva prohlížeče proti celé službě
```

## Vlastní provoz

Server je jeden proces v Node bez sestavování, data má v SQLite. Potřebuje LNbits (stačí klíč pro příjem) na poplatek a zdroj
řetězce: instanci mempool, nebo electrs. Nastavení popisuje [.env.example](.env.example), nasazení na server se systemd dělá
`deploy/deploy.sh`. Adresa služby je v `src/config/mainnet.ts`.

## Bezpečnostní chyby

Chybu, která by někoho mohla připravit o peníze, prosím nepiš do veřejných issues. Nahlas ji soukromě přes
**Security → Report a vulnerability**.

## Licence

Copyright (C) 2026 twentyone.cz

Kód je pod [GNU AGPL verze 3](LICENSE). Smíš ho používat, upravovat i šířit. Kdo ho šíří nebo na něm provozuje službu
s vlastními úpravami, musí je lidem, kteří ji používají, zpřístupnit pod stejnou licencí.

Písmo Barlow Semi Condensed je pod SIL OFL 1.1, text je v `src/web/public/fonts/OFL.txt`.
