# DMX-styring

Brugervenlig lysstyring i browseren. Lamper hentes fra **Open Fixture Library**, og det hele kan fjernstyres fra **Bitfocus Companion**.

## Windows-program (anbefalet)

Installer **`dist/DMX-styring-Setup-0.1.4.exe`**. Det kræver ikke Node.js eller andet.
- Programmet får eget vindue, et ikon på skrivebordet og i startmenuen og et ikon ved uret.
- **Luk vinduet** = programmet kører videre ved uret, så lyset ikke går ud. Vælg **Afslut DMX-styring** i menuen ved uret for at stoppe det.
- Højreklik på ikonet ved uret: adresse til telefon/iPad, **Start med Windows**, datamappen og Companion-modulet.
- Data gemmes i `%APPDATA%\DMX-styring\data`. Har du et show fra udviklingsudgaven, så brug **Gem backup** og **Indlæs backup** under Lamper.

Første gang:
- Windows kan vise **"Windows beskyttede din pc"**, fordi programmet ikke er signeret. Klik **Flere oplysninger → Kør alligevel**.
- Windows Firewall spørger, om programmet må bruge netværket. Sæt flueben ved **Private netværk**, så telefon, iPad og Companion kan forbinde.

Byg en ny installer efter ændringer i koden: `npm install` og derefter `npm run dist`.

## Start uden installation (udvikling)

Dobbeltklik på **`Start DMX-styring.bat`**. Browseren åbner på <http://localhost:8080>.
Fra telefon eller iPad på samme netværk: brug adressen, der vises i det sorte vindue.

Kræver [Node.js](https://nodejs.org) 18 eller nyere. Kør ikke denne og Windows-programmet samtidig, for de bruger samme port.

## Sådan bruges det

1. **Lamper** → "+ Tilføj lampe" → søg efter modellen → vælg den kanal-mode, lampen står i → Tilføj.
2. **Udgange** → vælg din dongle/udgang for hvert univers → "Gem og forbind". Herefter forbinder programmet selv: ved opstart, når donglen sættes i (også i en anden USB-port) og hvis den falder ud. Imens står der "Søger efter donglen …". En ENTTEC-dongle meldes først "aktiv", når den har svaret, og står den gemte port forkert, leder programmet selv efter donglen på USB-portene. Bluetooth-porte vises ikke.
3. **Live** → tryk på lamper for at vælge dem → styr lysstyrke, farve og kanaler.
4. **Scener** → "Gem nuværende lys som scene". Scener startes med et tryk, med tasterne 1–9 eller fra Companion. Ret en scene med "Rediger" → "Overskriv med nuværende lys": vælg scenens egne lamper, alle lamper eller kun de valgte på Live.
5. **Effekter** → "+ Ny effekt". Vælg mønster (løbelys, bølge, puls, blink, glimt, regnbue, farveskift, cirkel, 8-tal), lamper, hastighed, spredning og retning. Ændringer slår igennem, mens effekten kører. En ny scene eller effekt overtager automatisk fra den effekt, der kørte før, og "Sluk alt" stopper alt. Fra Companion: `/dmx/effect/<nr>/toggle`.

Tastatur: `B` = blackout, `1–9` = scene, `Esc` = ryd valg, Shift+klik = vælg række.

## Udgange

| Udgang | Status |
|---|---|
| ENTTEC DMX USB Pro (og kompatible, fx DMXking ultraDMX) | Understøttet |
| ENTTEC Open DMX / FTDI-dongles | Understøttet (timing afhænger af PC'en) |
| Art-Net | Understøttet |
| sACN / E1.31 | Understøttet |
| ADJ MyDMX 2.0 / 2.1 | Understøttet (afprøvet med lamper): bruger Nicolaudies `DasHard2006.dll` |
| ChamSys MagicDMX | Via MagicQ som sACN-bro (afprøvet, se nedenfor) |

### MyDMX 2.0 / 2.1 (afprøvet med SIUDI-9C)
1. Installer MyDMX-softwaren fra ADJ, så Windows-driveren til donglen kommer på PC'en.
2. MyDMX 2.1 har ikke `DasHard2006.dll` med. Hent Nicolaudies udviklerpakke [siudi_usb_developerkit.exe](https://storage.googleapis.com/nicolaudie-eu-software/dmxsoft/siudi_usb_developerkit.exe), og pak den ud. DLL'en ligger i `siudiUsb_developerkit\src\`.
3. Under Udgange: vælg "ADJ MyDMX 2.0", og angiv den fulde sti, fx `C:\siudi\siudiUsb_developerkit\src\DasHard2006.dll`. DLL-type: 32-bit.
4. **Har MyDMX været åben, så tag donglen ud og sæt den i igen.** MyDMX holder fast i donglen, selv efter at programmet er lukket. Ellers giver DMX-styring fejlen "Interface ikke fundet (kode -1)".

### ChamSys MagicDMX via MagicQ (afprøvet med MagicDMX Full)
DMX-styring kan ikke tale direkte med ChamSys-donglen (protokollen er krypteret), men ChamSys' gratis MagicQ kan sende lyset videre. MagicQ skal køre i baggrunden.
1. I DMX-styring: sæt universet til **sACN / E1.31**, sACN-univers `1`, ingen IP (multicast).
2. I MagicQ: *Setup → View DMX I/O*. På univers 1: **Status** = Enabled, **Out type** = MagicDMX, **In type** = sACN, **In uni** = sACN 1, **Test** = Merge.
3. Kontrol: kolonnen **In IP** i DMX I/O skal vise PC'ens IP, og **In last byte** skal ændre sig.

Brug ikke Art-Net: MagicQ ignorerer Art-Net, der kommer fra samme PC.

Begge dongles kan bruges samtidig, fx MyDMX på univers 1 og ChamSys (via MagicQ) på univers 2.

## Rum
Fanen **Rum** viser rummet set ovenfra med lamperne. Hver lampe vises med den farve og lysstyrke, den har lige nu, og med en lysstråle. Strobe vises med ⚡. Under planen står en liste over de lamper, der lyser, og hvad de gør.
- **Styr lys**: tryk på lamper i rummet for at vælge og styre dem.
- **Flyt lamper**: træk dem på plads. Drej dem med scrollhjulet eller knapperne.
- **Tegn rum**: tegn vægge (klik, klik), områder (træk) og sæt rummets mål.
- **📷 Billede → rum**: tag et foto eller vælg en tegning. Brug billedet som baggrund og tegn ovenpå, eller lad Claude (AI) omdanne det til en plan. AI kræver en Anthropic API-nøgle. Den gemmes i `data/secrets.json` og kommer ikke med i backup.

## Bitfocus Companion

### Companion-modul (anbefalet)
I mappen `companion-module/` ligger et færdigt modul: `dmx-styring-0.1.0.tgz`.
1. I Companion: gå til **Modules** → **Import module package**, og vælg `.tgz`-filen.
   (Har din Companion ikke den knap: åbn Companions startvindue → tandhjulet → *Developer modules path*, og vælg mappen `dmx-styring`.)
2. Tilføj forbindelsen **DMX-styring** med IP `127.0.0.1` (eller PC'ens IP) og port `8080`.
3. Under **Presets → DMX-styring** ligger færdige knapper til hver scene (med navn og farve), Sluk alt, Blackout, Master +/− og hver lampe.

Modulet har handlinger, feedback (scene aktiv, blackout, lampe tændt) og variabler (`master`, `active_scene_name` osv.).

### Uden modul
Se fanen **Companion** i programmet. Kort fortalt:

- Tilføj forbindelsen **Generic: OSC** med port `9000` og send fx `/dmx/scene/1/go`.
- Eller **Generic: HTTP Requests** med fx `http://<pc>:8080/api/cmd/scene/1/go`.
- Feedback (aktiv scene, master, blackout) kan sendes tilbage til Companion via OSC.

## Følg FreeShow
I fanen Companion kan **Følg FreeShow** slås til. Så skifter lyset selv efter det, FreeShow viser (REST-API på port 5506 skal være slået til i FreeShow):
- **Sang** live → scenen, der passer til baggrundsvideoen (liste "del af filnavn = scene"), ellers standard-sangscenen.
- **Tekst** der ikke er en sang, eller tom skærm før en **sektion** i programmet (Velkomst, Prædiken, Juleevangeliet …) → tale-scenen (dæmpede floods).
- **Film** fra programmet (video der ikke looper) → film-scenen.

Lyset skifter kun, når FreeShow skifter, så manuel styring imellem får lov at blive. Til/fra også med `/dmx/freeshow/toggle` (OSC) eller `/api/cmd/freeshow/on|off|toggle`; feedback `/dmx/freeshow/active` (1/0) så en Companion-knap kan lyse. Kan også køre alene fra en anden PC: `node freeshow-follow.js --dmx http://<pc>:8080 --freeshow http://<pc>:5506` (`--prove` = vis kun, skift ikke lys).

## Styr lyset fra Claude (MCP)
`mcp/dmx-mcp.mjs` er en MCP-server, så Claude kan styre lyset live via DMX-styrings API. Den kræver kun Node 22+ (ingen pakker).

Værktøjer: `dmx_status` (lamper, scener, effekter, udgange), `dmx_lamper` (lysstyrke, farve, kanaler), `dmx_scene`, `dmx_effekt`, `dmx_master` (master, blackout, sluk alt) og `dmx_gem_scene` (ny scene eller opdatér en scene).

Tilføj den i Claude Code, fx i en `.mcp.json`:
```json
{ "mcpServers": { "dmx-styring": { "command": "node", "args": ["<sti>/dmx-styring/mcp/dmx-mcp.mjs"], "env": { "DMX_URL": "http://localhost:8080" } } } }
```
DMX-styring skal køre. `DMX_URL` kan pege på en anden PC, fx `http://192.168.1.50:8080`.

## Filer

- `data/show.json`: dit show (lamper, scener, udgange). Gem backup fra fanen Lamper.
- `data/ofl-cache/`: hentede lampedata fra Open Fixture Library (virker offline bagefter).
