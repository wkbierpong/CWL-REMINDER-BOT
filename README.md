# Bruutgeweld CWL Reminder Bot

Deze Discord bot leest een verse ClashPerk Excel-export en stuurt een privebericht naar leden die in het tabblad **Missing members** staan.

Als de ClashPerk-export geen Discord IDs bevat, kun je een tweede Excel-bestand meegeven met jullie ledenlijst. De bot koppelt dan automatisch via **Player Tag**. Als een speler-tag ontbreekt, gebruikt hij spelernaam alleen als die naam precies een keer voorkomt.

De normale workflow met dashboard:

1. Draai in Discord met ClashPerk:
   ```text
   /export rosters category:CWL
   ```
2. Download de export als `.xlsx`.
3. Open het Discord-dashboard:
   ```text
   /remind-unregistered file:<ClashPerk-export.xlsx> member_file:<Clan Members.xlsx>
   ```
4. Controleer de aantallen en download eventueel het rapport.
5. Pas eventueel de filters/settings aan:
   - Kies in de TH-dropdown welke Town Hall levels een DM krijgen.
   - Selecteer spelers in de spelers-dropdown om ze handmatig over te slaan.
   - Gebruik `Spelers vorige` / `Spelers volgende` om door langere lijsten te bladeren.
   - Gebruik `Overslaan wissen` om alle handmatige skips terug te zetten.
   - `Max -10` / `Max +10`
   - `Pauze -0.5s` / `Pauze +0.5s`
6. Klik op `Verstuur DM's`.
7. Bevestig daarna met `Bevestig en verstuur`.

De bot toont tijdens en na het versturen hoeveel DM's zijn verzonden, mislukt of overgeslagen. Het rapport laat ook zien naar wie al is gestuurd.

Als meerdere Clash-accounts aan dezelfde Discord User ID hangen, stuurt de bot maar een DM. In die DM noemt hij alle account(s) waar het om gaat.

## Wat de bot nodig heeft

De bot gebruikt het tabblad **Missing members** om te bepalen wie niet is ingeschreven.

Voor het versturen van DM's heeft de bot uiteindelijk een Discord User ID nodig. Dat mag in **Missing members** staan, of in het optionele `member_file`.

Voorbeelden die werken in een Discord-kolom:

```text
<@123456789012345678>
123456789012345678
```

Alleen een Discord-naam is niet genoeg om betrouwbaar een DM te sturen.

Het optionele ledenbestand moet minimaal bevatten:

```text
Player Tag
Discord User ID of Discord mention
```

In de ClashPerk member export heet die Discord ID-kolom vaak gewoon **ID**. Een spelernaam erbij is handig voor het rapport, maar Player Tag is de belangrijkste koppeling.

## Discord bot aanmaken

1. Ga naar de Discord Developer Portal.
2. Maak een nieuwe application aan.
3. Ga naar **Bot** en maak een bot aan.
4. Kopieer de bot token. Zet die later in `DISCORD_TOKEN`.
5. Ga naar **OAuth2 > General** en kopieer de **Client ID**. Zet die later in `DISCORD_CLIENT_ID`.
6. Nodig de bot uit met scopes:
   - `bot`
   - `applications.commands`
7. Geef de bot minimaal toestemming om berichten te sturen in jullie server.

De server staat standaard al ingesteld op:

```text
951865015126851584
```

## Instellen

Maak lokaal of op Railway deze environment variables aan:

```text
DISCORD_TOKEN=...
DISCORD_CLIENT_ID=...
DISCORD_GUILD_ID=951865015126851584
ALLOWED_ROLE_NAMES=admins,co leider [BG1],co leider [BGX]
DM_DELAY_MS=2500
MAX_DMS_PER_RUN=100
REGISTER_COMMANDS_ON_START=true
```

Role IDs zijn betrouwbaarder dan rolnamen. Als je die later hebt, kun je dit gebruiken:

```text
ALLOWED_ROLE_IDS=role_id_1,role_id_2,role_id_3
```

## Starten

Na het invullen van de environment variables:

```bash
npm install
npm start
```

De bot registreert de slash command standaard automatisch bij het opstarten.

Wil je dat toch handmatig doen, zet dan `REGISTER_COMMANDS_ON_START=false` en draai:

```bash
npm run register-commands
```

## Railway

Voor Railway:

1. Upload of koppel dit project aan Railway.
2. Zet dezelfde environment variables in Railway.
3. Gebruik als start command:
   ```text
   npm start
   ```
4. De slash command wordt automatisch geregistreerd bij het opstarten.

## Veiligheid

De command kan alleen worden gebruikt door rollen uit `ALLOWED_ROLE_NAMES` of `ALLOWED_ROLE_IDS`.

De bot verstuurt nooit meteen na de slash command. Eerst verschijnt het dashboard, daarna is er nog een aparte bevestigknop. Standaard wacht de bot 2,5 seconde tussen DM's en stopt standaard na 100 DM's per run.

Als meerdere Clash-accounts aan dezelfde Discord User ID hangen, stuurt de bot maar een DM naar die Discord-gebruiker. In het bericht worden de accountnamen, player tags en Town Hall levels opgesomd.
