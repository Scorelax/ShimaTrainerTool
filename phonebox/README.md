# Trenerne på PhoneBox-panelet (første test)

`push_party.py` leser trenerne og den aktive partyen deres (partySlot 1–6) fra databasen på Pi-en og sender alt som
én push til PhoneBox på PC-en (nøkkelen `dnd-party`). `trainer-widget.html` er en Custom HTML-widget som viser én
trener: treneren øverst og en lysbildefremvisning av partyet nederst.

```
Pi (push_party.py) ──https, pinnet sertifikat──▶ PC (PhoneBox-agent :8766) ──▶ nettbrett (widget)
nettbrett (widget) ──https over Tailscale──▶ Pi (bilder og video: /character-images/…, /gifs/…)
```

- Bilder og video sendes som adresser, aldri som data. Widgeten henter dem selv fra Pi-en over Tailscale
  (`https://scorelaxpi.tail32272d.ts.net/…`). Pi-en serverer dem allerede, skrivebeskyttet. Ingenting på Pi-en er
  endret, og ingen port er åpnet på hjemmenettet.
- Skriptet bruker bare Python-standardbiblioteket. Det låner appens egen bilderegel (`pi-server/app/media.py`, også
  bare standardbibliotek), så widgeten viser samme portrett og samme animasjon som appen, shiny inkludert.
- Databasen åpnes skrivebeskyttet. Bare navn, level, bilde og partyet leses ut, ikke PIN-koden.
- Kjøres for hånd i denne testen. Ingen cron ennå.

## 1. På PC-en (PhoneBox)

1. PhoneBox-innstillingene (`http://127.0.0.1:8765`) › **Wi-Fi**: slå det på og kopier **webhook-nøkkelen**.
2. Finn fingeravtrykket til PhoneBox-sertifikatet **på PC-en selv** (da kan ingen på nettet stå i mellom), i PowerShell:
   ```powershell
   $c = New-Object Net.Sockets.TcpClient('127.0.0.1', 8766); $s = New-Object Net.Security.SslStream($c.GetStream(), $false, { $true }); $s.AuthenticateAsClient('phonebox'); ([Security.Cryptography.SHA256]::Create().ComputeHash($s.RemoteCertificate.GetRawCertData()) | ForEach-Object { $_.ToString('x2') }) -join ''; $c.Close()
   ```
3. Finn PC-ens IP-adresse på hjemmenettet (`ipconfig`, «IPv4 Address»). Pi-en sender dit.

## 2. På nettbrettet (Tailscale)

1. Installer **Tailscale** fra Play Butikk og logg inn, slik spillerne gjør.
2. Åpne `https://scorelaxpi.tail32272d.ts.net/` i Chrome på nettbrettet. Kommer appen opp, når widgeten også fram til
   bildene. PhoneBox' egen forbindelse til PC-en går som før, ved siden av.
   (Android tillater bare én VPN om gangen: har nettbrettet en annen VPN på, må den av.)

## 3. På Pi-en

Hent koden (`git pull` i `~/pokemon-dnd`), og lag env-filen **utenfor** repoet:

```bash
mkdir -p ~/.config
nano ~/.config/phonebox-party.env
chmod 600 ~/.config/phonebox-party.env     # bare du kan lese den: den har webhook-nøkkelen
```

Innhold:

```ini
# PC-en med PhoneBox, på Wi-Fi-porten
PB_URL=https://192.168.1.50:8766
# PhoneBox › Wi-Fi › webhook-nøkkel (åpner bare webhook-endepunktene, aldri telefon-API-et)
PB_TOKEN=
# SHA-256 fra steg 1.2 (kolon og mellomrom ignoreres)
PB_FINGERPRINT=
# Pi-ens adresse slik nettbrettet når den (bilde- og videoadressene bygges på denne)
PI_URL=https://scorelaxpi.tail32272d.ts.net
# Valgfritt: databasen, hvis pokedex-tjenesten bruker en annen enn pi-server/data/pokedex.db
#DB_PATH=
```

Skriptet nekter å kjøre hvis andre enn du kan lese filen.
`systemctl cat pokedex` viser om tjenesten setter `POKEDEX_DB`. Gjør den det, setter du samme sti i `DB_PATH`.

Sjekk fingeravtrykket fra Pi-en også:

```bash
python3 ~/pokemon-dnd/phonebox/push_party.py --fingerprint
```

Det skal være **det samme** som du fikk på PC-en. Er det ikke det, svarer noe annet enn PC-en din på den adressen:
ikke pin det.

## 4. Kjør

```bash
python3 ~/pokemon-dnd/phonebox/push_party.py --dry-run   # viser payloaden, sender ingenting
python3 ~/pokemon-dnd/phonebox/push_party.py             # én ekte push
```

| Hva skjer | Melding | Avslutningskode |
|---|---|---|
| Sendt | `pushed 5 trainers, 20 Pokémon (2351 bytes)` | 0 |
| PC-en er av eller svarer ikke innen 5 s | `PhoneBox does not answer (...), nothing sent` | 0 |
| Feil sertifikat | `... does not match PB_FINGERPRINT: nothing was sent` | 2 |
| PhoneBox avviser (feil nøkkel o.l.) | `PhoneBox answered HTTP 401` | 1 |

Nøkkelen skrives aldri ut. Ved feil sertifikat lukkes forbindelsen før nøkkelen eller noen data er sendt.

## 5. Widgeten

Én widget per trener, **2 ruter bred og 4 høy**:

1. PhoneBox-innstillingene › en side › legg til **Custom HTML**, 2 × 4.
2. Lim inn hele `trainer-widget.html`.
3. Endre `TRAINER_ID` øverst i skriptdelen til trenerens id (`--dry-run` viser `"id"` for hver trener).
   `SLIDE_SECONDS` (8) er tiden per Pokémon. Hver trener legger til opptil 1,9 s av sitt eget og starter litt
   forskjøvet, så de bytter ikke samtidig.

Widgeten:
- viser «Venter på data …» til første push har kommet, og «Fant ingen trener med ID …» hvis id-en ikke finnes
- viser «Ingen Pokémon i partyet» for en trener uten party
- viser en bokstav i stedet for et trenerbilde som ikke lastes, og «Ingen video» / «Ingen bilde» for en Pokémon
- bytter Pokémon ved trykk og viser posisjonen («2/4»)
- har bare én video lastet om gangen, og pauser den og klokka når siden ikke vises (annen side, nattskjerm)
- bruker ingen blur, `backdrop-filter`, CSS-filtre eller overganger (Mali-GPU-er)
- setter alt fra dataene med `textContent`

## Teste fra ende til ende

1. Pi: `--dry-run`. Sjekk at hver trener har riktig party, og at `image` og `media` er adresser på
   `https://scorelaxpi…ts.net/`. Åpne én `media`-adresse i Chrome på nettbrettet: videoen skal spilles.
2. Pi: kjør skriptet uten `--dry-run`. Det skal si `pushed …`.
3. PC: `curl http://127.0.0.1:8765/api/push/dnd-party` viser verdien PhoneBox har fått (fra PC-en trengs ingen nøkkel).
4. Nettbrettet: widgeten fyller seg. Trykk på den nedre halvdelen for neste Pokémon. Bytt side og tilbake: videoen
   skal fortsette.
5. Endre noe i appen (en Pokémon inn i partyet, et level), kjør skriptet igjen: widgeten oppdateres uten omlasting.
6. Feiltilfellene: sett en feil `PB_FINGERPRINT` (skal si «nothing was sent»), og kjør det med PhoneBox stengt
   (én loggmelding, ingen krasj). Sett riktig fingeravtrykk tilbake etterpå.

## Rydde bort

På PC-en: `curl -X DELETE http://127.0.0.1:8765/api/push/dnd-party` (pushede verdier overlever omstart), og slett
widgetene. På Pi-en: `rm ~/.config/phonebox-party.env`.
