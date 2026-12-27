# Swap Lightning ↔ on-chain mezi dvěma lidmi

Server jen páruje. Nedrží peníze ze swapů, nemá vlastní Lightning uzel ani klíč, kterým by šlo cokoli utratit.

## Průběh

Anna má on-chain a chce Lightning, Bob naopak. Oběma stačí běžná peněženka.

0. Jeden z nich výměnu založí, zvolí částku a kdo platí poplatek, a druhému pošle odkaz, krátký kód nebo QR. Kdo ho otevře a přijme první,
   je protistrana. Částky i to, kdo platí, vidí před přijetím.
1. Bob zaplatí předem poplatek a vloží doklad o platbě. Tím se ověří, že jeho peněženka doklad umí ukázat.
2. Anna vloží fakturu ze své peněženky. Oba prohlížeče si z jejího hashe a dvou klíčů složí stejnou adresu.
3. Anna uloží zálohu a pošle BTC na adresu. Bobův prohlížeč zámek najde a ověří na řetězci.
4. Bob zaplatí Anninu fakturu a dostane doklad (tajemství). Prohlížeč jím BTC vybere.

Ze zámku vedou tři cesty (`src/core/contract.ts`): výběr tajemstvím, návrat Anně po 2196 blocích, okamžité vrácení
s podpisy obou.

**Proč je zámek na dva týdny, když faktura platí hodinu.** Platnost faktury říká jen, dokdy se smí platba začít. Platba,
která už běží, má vlastní lhůtu, do kdy musí být vyřízená. S každým uzlem po cestě je kratší, nejdelší ji má plátce,
tedy Bob. Do té doby může viset a příjemce ji smí přijmout. Kdyby on-chain zámek skončil dřív, vzala by si Anna BTC zpět
a potom ještě přijala platbu. Lhůta je proto součet tří dílů (`src/core/limits.ts`): 36 bloků na začátek placení, 2016
na nejdelší platbu, 144 na výběr BTC. Počítat jen se zdržením z faktury nestačí: Anna by mohla mít na trase vlastní uzel
s dlouhým zdržením a trasu vybírá až Bobova peněženka. Proto rozhoduje strop peněženek: LND, CLN a Eclair mají 2016
bloků, LDK 1008. Electrum má vlastní strop 4032, tam spoléháme na uzly po cestě, které platbu delší než 2016 bloků
nepředají.

Blok, ve kterém si Anna může vzít BTC zpět, jí stránka ukáže dřív, než je pošle. Celou lhůtu čeká, jen když Bob zmizí.
Bobovi od chvíle, kdy může platit, ukazuje, před kterým blokem se jeho výběr musí potvrdit a kolik času zbývá.

**Záloha.** Adresu zámku ani fakturu stránka neukáže, dokud uživatel zálohu neuloží a neukáže jí ten samý soubor
(`checkBackup`): že prohlížeč stažení opravdu dokončil, se jinak zjistit nedá. Znovu si ji může stáhnout kdykoli. Je v ní klíč
k zámku v čitelné podobě, a kdo má klíče obou stran, otevře zámek hned (cesta „dohoda“). Proto stránka říká, že zálohu nesmí
dostat ani protistrana, ani my. Heslem chráněná není: zapomenuté heslo by znamenalo stejnou ztrátu jako žádná záloha.

**Návrat ke stránce.** Jestli Bob po ukázání faktury zaplatil, ví jen jeho peněženka. Kdo stránku otevře znovu nebo ze zálohy,
toho se proto nejdřív zeptá a pole na doklad má před fakturou.

**Zrušení po dohodě.** Po zamčení uvolní BTC Bobův podpis. Dokud mu stránka neukázala fakturu, stačí jedno tlačítko. Potom
musí nejdřív říct, co ukazuje peněženka, protože kdyby platba prošla po podpisu, přišel by o peníze. Když platba čeká nebo
výsledek není jasný, stránka vrácení nepodepíše. Anna si
o zrušení říká Bobovi sama, na stránce má návod. Poplatek se po zamčení nevrací.

**Platnost faktury.** Při zamykání musí faktura platit ještě 40 minut (jedno potvrzení), 2 hodiny (dvě) nebo 3 hodiny
(tři). U výměn do 1 000 000 sats tedy stačí běžná hodinová, když Anna pošle BTC do 20 minut. Když se zámek do vypršení
nepotvrdí, neplatí se a BTC se vrátí se souhlasem obou.

## Poplatek

**0,21 % z částky swapu, celkem.** Kdo ho nese, volí zakládající: napůl, jen on, nebo jen protistrana. Celý ho vždy
zaplatí předem Bob (Lightning strana) a Annin díl se mu vrátí tím, že její faktura zní o něj méně. Při 1 000 000 sats:

| Platí | Bob předem | Annina faktura | Bob celkem | Anna dostane |
| --- | --- | --- | --- | --- |
| napůl | 2 100 | 998 950 | 1 001 050 | 998 950 |
| Anna | 2 100 | 997 900 | 1 000 000 | 997 900 |
| Bob | 2 100 | 1 000 000 | 1 002 100 | 1 000 000 |

Síťové poplatky si platí každý sám: Anna poslání do zámku (a případné vrácení), Bob cestu Lightning sítí a výběr ze zámku.
Klient používá sazbu na potvrzení zhruba do hodiny, i pod 1 sat/vB (nejmíň 0,1), a výběr nesní víc než půlku částky.
Teprve když do konce zámku zbývá 144 bloků, smí devět desetin, protože potom by Bob nemusel dostat nic (`affordable`). Vrácení po dohodě má nejmíň 1 sat/vB, protože ho podepisují oba a zrychlit už nejde. Nejmenší výměna je
10 000 sats a web Lightning straně předem ukáže, kolik výběr ze zámku zrovna stojí.

Web ukazuje při dělení napůl jen to, co zaplatí každý sám (0,1 % a malými číslicemi 05). Celých 0,21 % ukáže, jen když
platí jedna strana.

Poplatek služby je konstanta v klientovi (`FEE_PPM`) a fakturu na jinou částku klient odmítne.

Když Anna BTC nezamkne, poplatek zůstává Bobovi jako kredit na další výměnu. Zrušit výměnu může Bob nejdřív hodinu po
svém souhlasu s fakturou, protože do té doby může být Annina platba na cestě.

**Jestli je zamčeno, si server ověřuje sám** (`src/server/locks.ts`), na slovo to nevěří ani jedné straně. Adresu zámku mu
řeknou obě, Anna s fakturou a Bob se souhlasem, a když se neshodnou, výměna nepokračuje. Anna sama by mohla ukázat na cizí
adresu, kde peníze leží, a připravit Boba o kredit. Bob sám by mohl ukázat na prázdnou, výměnu dokončit a vzít si kredit
zpátky. Poplatek propadne, až je na té adrese potvrzená platba aspoň v dohodnuté výši. Platba, která na potvrzení teprve
čeká, brání zrušení nejdéle den od souhlasu, a když řetězec nejde přečíst, po souhlasu se neruší nic. Kdo BTC opravdu
zamkne a výměnu nedokončí, druhého o poplatek pořád připraví. Musí k tomu ale mít celou částku, zaplatit síťové poplatky a
na vrácení čekat dva týdny, pokud mu ho druhý nepovolí dřív.

## Komu se musí věřit

| Co by server mohl zkusit | Co se stane |
| --- | --- |
| podstrčit cizí klíč, hash nebo adresu | adresa nevyjde nebo na ní nic neleží, Bob neplatí |
| tvrdit, že je zamčeno | Bobův prohlížeč ověří důkaz z bloku, viz níž |
| zatajit novější bloky, aby Bob platil pozdě | klient odmítne platit, když je blok se zámkem starší než 12 h |
| tvrdit, že si Anna BTC už vzala zpět | nepotvrzené vrácení klient nebere jako důkaz a vybírá dál |
| říct si o vyšší poplatek | klient fakturu odmítne |
| přestat fungovat uprostřed | klíče a záloha jsou u uživatelů, výběr i návrat jdou přes veřejné průzkumníky |
| nepřiznat kredit, zatajit nabídku, zaznamenat si IP adresu | **tomu zabránit neumíme**, jde o důvěru v provozovatele |

Server zprávy mezi stranami nepřečte: klíč se počítá z kódu výměny, který je v odkazu za znakem `#` a prohlížeč ho nikam
neposílá. Kód má 12 znaků (31^12 možností) a z něj se přes PBKDF2 (600 000 kol) spočítá číslo výměny i klíč ke zprávám
(`openCode` v `src/core/seal.ts`). Na kódu nestojí peníze, jen soukromí: klíč k zámku vzniká zvlášť v prohlížeči každé
strany. Ví jen částku, role, zda je zaplacený poplatek a že je zamčeno. Transakci, která zámek otevírá, posílá do sítě za
prohlížeč, takže v ní vidí i cílovou adresu, stejně jako ji potom každý uvidí na řetězci. Adresu zámku se dozví od obou
stran, aby si ho mohl ověřit, a prohlížeč se na ni přes něj i ptá. Jakmile má zámek dost potvrzení nebo se poplatek vrátí
jako kredit, server ji smaže. Do logu se nezapisuje (nginx má pro `/api/` log vypnutý).

Kdo si zapne upozornění, o tom server ví navíc adresu jeho prohlížeče u doručovací služby (Google, Mozilla, Apple,
Microsoft). Smaže se s výměnou, nejpozději do měsíce.

Zbývá jedno velké místo: **kód, který web pošle do prohlížeče.** Podvržený klient by ukrást mohl.

## Aby se u toho nemuselo sedět

Dokud výměna běží a stránka je vidět, obrazovka nezhasne (`src/web/notice.ts`). Když je její majitel na řadě a osm vteřin
na stránku nesáhl, celá se rozbliká, dokud na ni neklepne. To funguje i tam, kde prohlížeč upozornění neumí (iPhone mimo
plochu, Android bez služeb Googlu). Kdo odejde, může si zapnout upozornění.
Server (`src/server/notify.ts`) zavolá stranu, která je na řadě:

| Co se stalo | Komu |
| --- | --- |
| protistrana výměnu přijala | tomu, kdo ji zakládal: poplatek, nebo příprava faktury |
| poplatek je zaplacený a faktura do 10 s nepřišla | on-chain strana: vložit fakturu |
| faktura je vložená a stránka Lightning strany ji do 10 s sama nezkontrolovala | Lightning strana: otevřít stránku |
| faktura je zkontrolovaná | on-chain strana: poslat BTC |
| zámek má dost potvrzení | Lightning strana: zaplatit |
| souhlas s vrácením, zrušení | druhá strana |
| 1, 7 a 13 dní od zámku a stránka Lightning strany neohlásila konec | Lightning strana: vybrat BTC |

Jestli Lightning strana zaplatila a vybrala, server neví. Její stránka mu proto na konci výměny řekne jen to, že už ji volat
nemá, a připomínky tím končí. Kdo stránku zavřel dřív, dostane připomínku i po hotové výměně.

Zpráva je prázdná, doručovací služba se dozví jen to, že se něco stalo (`src/server/push.ts`). Text si doplní `sw.js`
v prohlížeči. Ten nic neukládá a do načítání stránky nezasahuje. Adresu posílá prohlížeč, server proto bere jen známé
doručovací služby. Podpisový klíč si server vytvoří při prvním startu a drží ho v databázi. Na iPhonu a iPadu upozornění
fungují jen ze stránky přidané na plochu, která má paměť oddělenou od Safari.

**Obě strany pracují zároveň.** On-chain strana vloží fakturu a adresu pro vrácení, zatímco Lightning strana platí poplatek
(`draft` v `src/core/flow.ts`). Jakmile je poplatek zaplacený, prohlížeč je pošle sám. Taková faktura musí platit o čtvrt
hodiny déle než jindy (`DRAFT_SPARE`), protože po souhlasu protistrany už vyměnit nejde a BTC se podle ní musí stihnout
zamknout. Když mezitím zestárla, stránka řekne o novou.

## Čtení řetězce

Prohlížeč se ptá přes náš server: na jeden výstupní skript, sazbu a odeslání transakce, na nic jiného. Server čte
z instance mempool.jednadvacet.org (`src/server/mempool.ts`), nebo umí i vlastní electrs (`electrum.ts`), přepíná se
nastavením `CHAIN`. Instance vidí adresy zámků, ale ne IP adresy lidí. Odpovědi si prohlížeč ověří sám (`src/core/proof.ts`, `proven.ts`): spočítá otisk transakce,
její místo v bloku a na sebe navazující vytěžené hlavičky. Hlavička musí mít aspoň čtvrtinu dnešní obtížnosti
(`easiestBlock`), takže podvrh jediného bloku stojí přes půl BTC. Počet potvrzení roste s částkou
(`confirmationsFor`): jedno do 1 000 000 sats, dvě do 5 000 000, jinak tři. Do 0,15 BTC tak vyjde podvrh aspoň desetkrát
dráž než výměna. Horní strop výměna nemá a víc než tři potvrzení nechce: nad 1,5 BTC už by podvrh mohl stát míň než
výměna, tam se vyplatí zámek ověřit i ve vlastním uzlu.

Když služba řetězec nepřečte nebo se výběr nepotvrzuje, může uživatel tlačítkem přejít na veřejné průzkumníky
(`src/core/explorer.ts`, musí se shodnout aspoň dva). Samo se to nestane, uviděly by jeho IP adresu. Bez téhle cesty by
výběr i návrat závisely na nás. Kdyby zmizel i web, klient se dá pustit z vlastního počítače, postup je v [OBNOVA.md](OBNOVA.md).

Bez spojení na řetězec nebo bez funkční LNbits server nové výměny nezakládá (`GET /api/status` řekne, co chybí),
rozdělané běží dál. LNbits po startu bez LND odpovídá, ale faktury nevystaví (přepne se na `VoidWallet`), proto si server po
každém jeho startu vystaví jednu zkušební fakturu na 1 sat (`src/server/fees.ts`).

## Jak doložit, že běží zveřejněný kód

Body 1, 2 a 4 (skript) už platí. Podepsaná vydání a pravidelná kontrola jsou připravené, začnou platit prvním vydáním.

Co běží na serveru, zvenku dokázat nejde. Proto na něm bezpečnost nesmí záviset a dokládá se klient:

1. **Klient je jen statická složka souborů.** Nic se nenačítá odjinud, přísná CSP, server do stránky nic nevkládá.
2. **Opakovatelné sestavení.** Stejný commit dá komukoli stejné soubory bajt po bajtu (připnuté verze, zámek
   závislostí, žádná data ani cesty z počítače ve výstupu). Ověří to `scripts/reproduce.sh`, v CI při každé změně.
3. **Podepsané vydání** na GitHubu se seznamem otisků SHA-256. Podpisový klíč neleží na webovém serveru, na GitHubu ani na
   počítači, ze kterého se nasazuje. Jeho veřejná část je v `docs/vydani.pub` a podpis ověří `scripts/verify.sh`.
4. **Veřejná kontrola.** Skript v repu stáhne web a porovná ho s vydáním. Jednou denně ho pouští CI mimo náš server
   (`.github/workflows/web.yml`) a kdykoli kdokoli další. Odhalí výměnu pro všechny, ne podvrh poslaný jedinému člověku.
5. **Kdo nechce věřit webu, pustí si klienta sám:** z vydání s ověřeným otiskem (`scripts/serve.mjs`), později i jako aplikaci
   v Umbrelu s obrazem připnutým na otisk. Tohle je jediná plná záruka.

Kontrola přímo v prohlížeči (WAICT) je zatím jen prototyp. Až bude běžně dostupná, přidá se.

## Hotovo a co chybí

- [x] Jádro: poplatek, čtení faktur, zámek, transakce, rozhodovací kontroly
- [x] Testy proti bitcoind a dvěma uzlům LND, včetně podvodů a platby držené skoro do konce lhůty
- [x] Párovací server: výměna přes odkaz, poplatek přes LNbits, kredit, šifrované zprávy
- [x] Webový klient: záloha, důkazy z bloku, dražší výběr, návrat bez serveru
- [x] Opakovatelné sestavení (`scripts/reproduce.sh`) a kontrola webu proti otiskům (`scripts/manifest.mjs`)
- [x] Nasazení na swap.twentyone.cz
- [x] Čtení skutečných bloků přes mempool.jednadvacet.org
- [x] Zkouška proti skutečné LNbits a první výměna na mainnetu
- [x] Zámek si server ověřuje na řetězci, falešné ohlášení nikoho o kredit nepřipraví
- [x] Zveřejnění repozitáře
- [x] Záloha ověřená přečtením, lhůta na výběr a připomínky, návod pro případ, že web zmizí
- [x] CI: typy, testy a opakovatelné sestavení při každé změně
- [ ] První podepsané vydání, balíček pro Umbrel
- [ ] Veřejný seznam nabídek pro ty, kdo protistranu nemají
- [ ] Zkouška s běžnými peněženkami (Phoenix, Zeus, Alby…) a upozornění na skutečných telefonech

## Zkouška s peněženkami

Výměna stojí na třech věcech, které umí doložit jen skutečná peněženka. U každé verze se zapíše, jak dopadly, a dokud v tabulce
není, neplatí o ní nic:

1. **Platba:** po zaplacení cizí faktury ukáže doklad (preimage) a jde zkopírovat. Podívat se i po zavření a novém otevření.
2. **Příjem:** vystaví fakturu na přesnou částku s platností aspoň hodinu a klient ji přijme.
3. **Nejdelší platba:** kolik bloků nejvýš může platba viset. Bezpečná je peněženka do 2016 bloků (`LONGEST_PAYMENT`). Hledá se
   v nastavení nebo ve zdrojovém kódu, zkouškou se zjistit nedá.

Nejdřív stačí výměna za 10 000 sats se dvěma vlastními peněženkami. Zkusit v obou směrech a na telefonu i uložení a otevření
zálohy.

| Peněženka a verze | Systém | Doklad | Faktura | Nejdelší platba | Záloha | Datum |
| --- | --- | --- | --- | --- | --- | --- |

## Vývoj

```bash
pnpm install
pnpm typecheck && pnpm test
pnpm regtest:fetch    # jednou: stáhne bitcoind a LND do .cache a ověří otisky
pnpm test:regtest
pnpm test:e2e         # dva prohlížeče proti celé službě (Chromium z Playwrightu, cesta jde změnit v CHROME)

pnpm build            # klient do dist/
bash scripts/reproduce.sh                       # sestaví dvakrát jinde a porovná
node scripts/manifest.mjs https://swap.twentyone.cz   # porovná běžící web se sestaveným klientem
```

Server běží přímo ze zdrojových souborů, nic se nepřekládá. Nastavení je v `.env.example`.

## Vydání

Vydává se commit, který běží na webu. Po každém nasazení, které mění klienta, musí následovat, jinak denní kontrola ohlásí
neshodu.

1. Na GitHubu se pustí „připravit vydání“ s číslem verze. Sestaví klienta a uloží rozepsané vydání se soubory `SHA256SUMS`
   a `klient.tar.gz`.
2. Kdo má klíč, stáhne si odtamtud `SHA256SUMS` a na svém počítači ho podepíše:
   `ssh-keygen -Y sign -n swap21 -f swap21.pub SHA256SUMS`. Vznikne `SHA256SUMS.sig`.
3. `bash scripts/release.sh finish v1.0.0 SHA256SUMS.sig` sestaví totéž znovu jinde než na GitHubu a podpis ověří proti
   vlastnímu výsledku, takže se pozná sestavení podvržené jen na jednom místě. Potom vypíše příkazy, kterými se zveřejní.

Podpis říká, že soubory vyšly z daného commitu, ne že je v něm všechno v pořádku. Škodlivou změnu ve zdrojovém kódu nezastaví,
ta ale zůstane v historii repozitáře vidět.

## Provoz

`bash deploy/deploy.sh uživatel@server` zkontroluje, sestaví, nahraje nové vydání do `/srv/swap21/releases`, přepne na něj a ověří, že
naběhlo; jinak vrátí předchozí. Služba je `swap21` v systemd, nastavení `/etc/swap21.env`, databáze `/var/lib/swap21`.

```bash
sudo journalctl -u swap21 -n 50     # chyby; adresy ani čísla výměn se nezapisují
curl https://swap.twentyone.cz/api/status    # {"open":true} = jde řetězec a je vyplněný klíč LNbits
```
