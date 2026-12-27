# Jak dokončit výměnu, když web nefunguje

K výměně stačí tvoje záloha (soubor `swap21-….json`) a tahle stránka puštěná na tvém počítači. Náš server ani doména k tomu
nejsou potřeba, řetězec se čte z veřejných průzkumníků.

**Zálohu nikomu neposílej, ani protistraně, ani nám.** Kdo ji má, může tě o BTC připravit. Nikdo z nás si o ni nikdy neřekne.

## Nejdřív zkus web

Otevři [swap.twentyone.cz](https://swap.twentyone.cz) a dole vyber **Obnovit ze zálohy**. Když se stránka načte, ale nemůže přečíst
řetězec, nabídne tlačítko **Použít veřejné průzkumníky**. Potom nic z dalšího postupu nepotřebuješ.

## Když se web vůbec nenačte

Potřebuješ počítač a [Node.js](https://nodejs.org) 22 nebo novější.

**Z hotového vydání.** Jestli jsou na [stránce s vydáními](https://github.com/twentyone-cz/submarine-swap/releases) soubory, stáhni
`klient.tar.gz` a v terminálu ve složce, kam se uložil, spusť:

```bash
tar -xzf klient.tar.gz
node scripts/serve.mjs klient
```

Jestli balíček opravdu pochází od nás, se dá předem ověřit podle podpisu, postup je v [README](../README.md).

**Ze zdrojového kódu.** Vyjde úplně stejná stránka, jen si ji sestavíš:

```bash
git clone https://github.com/twentyone-cz/submarine-swap.git
cd submarine-swap
npx --yes pnpm@10.33.2 install --frozen-lockfile --ignore-scripts
npx --yes pnpm@10.33.2 build
node scripts/serve.mjs
```

Potom:

1. Otevři v prohlížeči `http://localhost:8021`. Terminál nech běžet.
2. Dole na stránce vyber **Obnovit ze zálohy** a otevři svůj soubor.
3. Stránka napíše, že se server neozývá. Za chvíli nabídne **Použít veřejné průzkumníky**, klepni na to. Průzkumníky uvidí tvoji
   IP adresu a adresu zámku.
4. Pokračuj podle toho, na které straně jsi.

### Máš BTC v zámku a chceš je zpátky

Vzít si je můžeš až od bloku, který ti stránka ukázala při zamykání, tedy asi 15 dní po potvrzení. Do té doby čekej. Potom otevři
zálohu znovu a zvol **Vrátit BTC na moji adresu**. Udělej to, jen když ti Lightning platba nepřišla.

### Faktura je zaplacená a chceš BTC ze zámku

Nečekej, lhůta běží: stránka ukazuje blok, před kterým se výběr musí potvrdit. Najdi v peněžence u odeslané platby doklad
(preimage, 64 znaků), vlož ho a zvol **Vybrat BTC**. Stránku nech otevřenou, dokud se transakce nepotvrdí. Fakturu podruhé neplať.

## Ať na to nemusíš spoléhat narychlo

U větší částky si stránku stáhni předem a zkus ji pustit, dokud všechno funguje. Rozdělanou výměnu ale neměj otevřenou na dvou
místech naráz: každé okno by vědělo jen o tom, co se stalo v něm.
