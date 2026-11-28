# SonoraDeck – Professioneller Multi-Server Discord & TeamSpeak 3 Musik-Bot

**SonoraDeck** ist ein vollständiges Webinterface samt Live-Audio-Backend für **Discord (inkl. DAVE E2EE Voice-Protokoll)** und **TeamSpeak 3**. Der Bot ist für den professionellen Betrieb auf **mehreren öffentlichen und privaten Community-Servern** ausgelegt – mit **Google- & Discord-Anmeldung**, **User-Panel**, **mehreren Plattform-Inhabern**, **getrennten Inhabern & Admins pro Server**, **19 eingebauten Slash-Commands**, **Live-Command-Channel-Umschaltung ohne Neustart**, **vollständiger YouTube- & Spotify-Wiedergabe ohne Werbe-Abbrüche**, **Medien-Uploads**, **24/7-Webradio** und **Anti-Abuse-Schutzregeln**.

---

## Inhaltsverzeichnis

1. [Funktionen im Überblick](#1-funktionen-im-überblick)
2. [Systemvoraussetzungen & Architektur](#2-systemvoraussetzungen--architektur)
3. [Automatische Installation & Autostart auf Debian 13 (`install.sh`)](#3-automatische-installation--autostart-auf-debian-13-installsh)
4. [Manuelle Installation & Entwicklung](#4-manuelle-installation--entwicklung)
5. [Anmeldung, Inaktivitäts-Logout & User-Panel](#5-anmeldung-inaktivitäts-logout--user-panel)
6. [Discord-Bot & Spotify im Browser einrichten](#6-discord-bot--spotify-im-browser-einrichten)
7. [TeamSpeak 3 einrichten](#7-teamspeak-3-einrichten)
8. [Rollen-, Multi-Owner- & Multi-Server-Verwaltung](#8-rollen--multi-owner--multi-server-verwaltung)
9. [Schutzregeln & Command-Channel ohne Neustart](#9-schutzregeln--command-channel-ohne-neustart)
10. [Slash-Commands & Custom Commands](#10-slash-commands--custom-commands)
11. [Medien-Quellen, Eigene Uploads & Audio-Filter](#11-medien-quellen-eigene-uploads--audio-filter)
12. [Datenspeicherung, Stabilität & Sicherheit](#12-datenspeicherung-stabilität--sicherheit)
13. [Fehlerbehebung (Troubleshooting)](#13-fehlerbehebung-troubleshooting)

---

## 1. Funktionen im Überblick

- **Live-Audio-Deck & Echtzeit-Synchronisation:** Alle angemeldeten Nutzer sehen live den aktuellen Titel, Fortschritt, Lautstärke, DSP-Filter und die Warteschlange über WebSockets.
- **Native Discord Voice Engine (DAVE E2EE):** Direkte Sprachkanal-Verbindung mit `@discordjs/voice` + `@snazzah/davey` (Discord End-to-End Audio-Verschlüsselung), FFmpeg-Audio-Pipeline, sofortiger Lautstärkeregelung, automatischer Stream-Selbstheilung und Slash-Command-Synchronisation.
- **Vollständige YouTube- & Spotify-Wiedergabe:**
  - **YouTube:** Suche **und** direktes Einfügen von YouTube-URLs (Videos, Shorts, Playlists, Livestreams). Automatische Stream-Vorprüfung verhindert stumme 403-Streams; der werbefreie Server-Audio-Proxy und der selbstheilende YouTube-Player verhindern Ausfälle nach Werbung.
  - **Spotify:** Spotify-URLs, Suche und Browser-Einrichtung der Spotify-API-Daten direkt im Webinterface. Songs laufen immer **in voller Länge** (keine 30-Sekunden-Vorschau).
- **Anmeldung mit Google & Discord + 30-Minuten-Timeout:** Kein automatischer Login beim Öffnen der Seite; nach 30 Minuten Inaktivität erfolgt eine automatische Abmeldung.
- **Dediziertes User-Panel:** Normale Nutzer (`user` / `listener`) erhalten eine aufgeräumte Musik-Oberfläche (Musik suchen, URLs einfügen, abspielen, Start/Stop und Queue verwalten) ohne Zugriff auf Admin- oder Server-Einstellungen.
- **Command-Channel live ohne Bot-Neustart:** Der zulässige Textkanal für Bot-Befehle lässt sich im laufenden Betrieb sofort ändern, ohne dass der Bot die Sprachverbindung trennt oder neu startet.
- **TeamSpeak 3 Bridge:** Unterstützung für TS3 ServerQuery, TS3AudioBot REST-API sowie herunterladbares externes Bridge-Worker-Skript (`sonoradeck-bridge-worker.mjs`).
- **Multi-Server, Multi-Owner & isolierte Server-Teams:** Betrieb auf beliebig vielen Discord- und TS3-Servern mit automatischer Server-Inhaber-Registrierung beim Beitritt.
- **24/7-Webradio, eigene Uploads & Audio-DSP-Filter:** MP3/WAV/OGG/M4A/FLAC-Uploads sowie live umschaltbare Filter (`Flat`, `Bassboost`, `Nightcore`, `Vocal`, `Vaporwave`, `Radio`).

---

## 2. Systemvoraussetzungen & Architektur

### Voraussetzungen
- **Betriebssystem:** **Debian 13 (Trixie)** empfohlen (auch andere Linux-Systeme mit Node.js 24 LTS werden unterstützt)
- **Node.js 24 LTS** (aktueller Active LTS; Mindestanforderung 22.13+ für das integrierte `node:sqlite`-Modul)
- **FFmpeg** im System-`PATH` (für Audio-Transkodierung, werbefreien Audio-Proxy, DSP-Filter und Discord-Voice-Streaming)
- **Native Build-Tools:** `build-essential`, `python3`, `libopus-dev`, `libsodium-dev` (werden von `install.sh` automatisch installiert)
- **Discord Bot Token** (optional, für Discord Voice, Slash-Commands & Discord-Login)
- **Firebase-Projekt** (optional für Google-Login, Playlists & automatische Cloud-Sicherung über `firebase-applet-config.json`)

### Technischer Aufbau
| Schicht | Technologie | Aufgabe |
| --- | --- | --- |
| Frontend | React 19, Vite, TypeScript, Tailwind CSS | Live-Deck, User-Panel, Medien-Browser, Server- & Rollenverwaltung |
| Backend | Express, `ws`, `tsx` (`server.ts`) | REST-API, Echtzeit-State, werbefreier Audio-Proxy, Stream-Auflösung, RBAC |
| Discord Engine | `discord.js` v14, `@discordjs/voice`, `@snazzah/davey` | Gateway, Slash-Commands mit Embeds, DAVE E2EE Voice, Selbstheilung |
| Lokale Datenbank | SQLite (`data/sonoradeck.sqlite`) | AES-256-GCM-verschlüsselte Bot-Tokens, Server-Profile, Multi-Owner, Server-Teams, Commands, Uploads |
| Cloud-Sicherung | Firebase Auth & Firestore | Google-Anmeldung, Nutzerprofile, Playlists, Audit-Log & Konfigurations-Backup |

---

## 3. Automatische Installation & Autostart auf Debian 13 (`install.sh`)

Das mitgelieferte Skript `install.sh` richtet einen frischen **Debian 13 (Trixie)**-Server vollständig ein, fragt alle wichtigen Daten bequem **interaktiv im Terminal** ab und konfiguriert SonoraDeck direkt als **systemd-Autostart-Dienst**.

### Interaktive Einrichtung starten (Empfohlen)
```bash
chmod +x install.sh
sudo ./install.sh
```
Der interaktive Terminal-Assistent führt dich Schritt für Schritt durch:
1. **System & Netzwerk:** Installationsverzeichnis, interner Port (`9000`) und Linux-Systembenutzer.
2. **SSL-Zertifikat, Domain & E-Mail:**
   - **Plesk Reverse Proxy & Plesk Let's Encrypt** *(Automatisch vorausgewählt, wenn Plesk erkannt wird)* – lässt Plesks eigenen Nginx/Apache unangetastet und gibt die fertigen Plesk-Nginx-Anweisungen für Port `9000` aus.
   - **Let's Encrypt mit Nginx + Certbot** *(für Server ohne Plesk)* – inkl. WebSocket-Support, Live-Audio-Streaming (`proxy_buffering off`), HTTP→HTTPS-Redirect und automatischer Verlängerung (`certbot.timer`).
   - **Let's Encrypt mit Caddy** – vollautomatisches HTTPS über Caddyfile.
   - **Eigenes SSL-Zertifikat** – Angabe von `fullchain.pem` und `privkey.pem` über Nginx.
3. **Datenbank, Verschlüsselung & automatische Backups:**
   - Auswahl des SQLite-Datenbank- & Upload-Verzeichnisses (`sonoradeck.sqlite`).
   - Automatisch erzeugter oder eigener 256-Bit `SQLITE_ENCRYPTION_KEY` (bestehende Schlüssel & Datenbanken werden **niemals** überschrieben).
   - Optionaler täglicher **SQLite Online-Backup-Timer** (`sonoradeck-backup.timer`, 04:00 Uhr, 14 Tage Aufbewahrung).
   - Optionaler Import einer `firebase-applet-config.json`.
4. **Optionale Bot- & API-Zugangsdaten:** Discord Bot Token, Discord OAuth Client ID/Secret (inkl. Ausgabe der fertigen Callback-URL), Spotify Client ID/Secret und TeamSpeak-3-Daten (alle geheimen Werte per versteckter Terminaleingabe).

### Beispiel für vollautomatischen Aufruf ohne Rückfragen
```bash
sudo ./install.sh --non-interactive --ssl --ssl-mode certbot --domain musik.meinedomain.de --email admin@meinedomain.de
```

### Alle Optionen von `install.sh`
| Option | Beschreibung | Standard |
| --- | --- | --- |
| `--dir <PFAD>` | Zielverzeichnis für die Installation | `/opt/sonoradeck` |
| `--data-dir <PFAD>` | Datenbank- & Upload-Verzeichnis (`sonoradeck.sqlite`) | `<dir>/data` |
| `--backup-dir <PFAD>` | Zielordner für tägliche SQLite-Backups | `/var/backups/sonoradeck` |
| `--no-backup` | Keinen automatischen Backup-Timer anlegen | *(aktiv)* |
| `--port <PORT>` | Interner Port für Webinterface & WebSockets | `9000` |
| `--user <BENUTZER>` | Unprivilegierter Linux-Systembenutzer | `sonoradeck` |
| `--app-url <URL>` | Öffentliche Basis-URL (für OAuth-Redirects & `.env`) | `https://<Domain>` bzw. `http://<IP>:9000` |
| `--ssl` | SSL/HTTPS aktivieren | *(interaktiv)* |
| `--ssl-mode <MODUS>` | `plesk`, `certbot` (Nginx + Let's Encrypt), `caddy` oder `custom` | `plesk` (mit Plesk) / `certbot` |
| `--domain <DOMAIN>` | Domain für das SSL-Zertifikat (z. B. `musik.meinedomain.de`) | – |
| `--email <EMAIL>` | E-Mail-Adresse für Let's Encrypt | – |
| `--ssl-cert <PFAD>` | Pfad zur Fullchain-Datei (bei `--ssl-mode custom`) | – |
| `--ssl-key <PFAD>` | Pfad zum Private Key (bei `--ssl-mode custom`) | – |
| `--with-caddy <DOMAIN>` | Kurzform für `--ssl --ssl-mode caddy --domain <DOMAIN>` | – |
| `--repo <GIT-URL>` | Git-Repository klonen (wenn `install.sh` einzeln ausgeführt wird) | *(lokales Verzeichnis)* |
| `--non-interactive` | Ohne Terminal-Abfragen installieren | *(aus)* |
| `--force` | Überspringt die strikte Prüfung auf Debian 13 | *(aus)* |
| `--uninstall` | Stoppt & entfernt systemd-Dienste & Backup-Timer (`data/` & `.env` bleiben erhalten) | – |

### Was `install.sh` automatisch einrichtet
1. Installiert alle Systempakete (`ffmpeg`, `sqlite3`, `libopus-dev`, `libsodium-dev`, `build-essential`, `python3`, `git`, `rsync`, `curl`, `openssl`).
2. Richtet das offizielle NodeSource-Repository (Debian-13-konforme GPG-Keyring-Methode ohne `apt-key`) ein und installiert **Node.js 24 LTS**.
3. Erstellt den geschützten Systembenutzer `sonoradeck`, das gewählte Datenbankverzeichnis und synchronisiert die App nach `/opt/sonoradeck`.
4. Erzeugt/aktualisiert `.env` (`chmod 600`), **ohne bestehende `SQLITE_ENCRYPTION_KEY`, `data/sonoradeck.sqlite` oder `data/.db.key` jemals zu überschreiben**.
5. Installiert alle npm-Pakete, baut das Produktions-Frontend (`npm run build`), aktiviert den gehärteten `systemd`-Autostart-Dienst, richtet optional SSL + tägliche SQLite-Backups ein und prüft `/api/health`.

### Dienst & Backups verwalten (systemd)
```bash
# Status prüfen
sudo systemctl status sonoradeck

# Live-Logs anzeigen
sudo journalctl -u sonoradeck -f

# Dienst neu starten / stoppen
sudo systemctl restart sonoradeck
sudo systemctl stop sonoradeck

# Backup-Timer prüfen oder sofort ein Backup auslösen
sudo systemctl list-timers sonoradeck-backup.timer
sudo systemctl start sonoradeck-backup.service
```

### Update auf eine neue Version (ohne Datenverlust)
Führe im aktualisierten Projektverzeichnis einfach erneut `sudo ./install.sh` aus. Das Skript aktualisiert Code & Build, startet den Dienst neu und lässt `data/sonoradeck.sqlite`, `data/.db.key` sowie deinen Verschlüsselungsschlüssel in `.env` vollständig unangetastet.

---

## 4. Manuelle Installation & Entwicklung

### 1. Abhängigkeiten installieren
```bash
npm install
```

### 2. Umgebungsvariablen (optional)
Kopiere `.env.example` nach `.env`, falls du eigene Umgebungsvariablen setzen möchtest:
```env
PORT=9000
APP_URL="http://localhost:9000"
SQLITE_ENCRYPTION_KEY=""
```
> **Hinweis:** Discord-Tokens, TeamSpeak-3-Passwörter, Spotify-Zugangsdaten und Server-Einstellungen werden sicher **AES-256-GCM-verschlüsselt** über das Webinterface in `data/sonoradeck.sqlite` gespeichert und können zusätzlich optional über Umgebungsvariablen vorbelegt werden.

### 3. Verfügbare npm-Skripte
| Befehl | Beschreibung |
| --- | --- |
| `npm run dev` | Startet Express-Backend + Vite-Frontend im Entwicklungsmodus (Port aus `PORT`, Standard `9000` über `.env`) |
| `npm run build` | Baut das Produktions-Frontend nach `dist/` |
| `NODE_ENV=production ./node_modules/.bin/tsx server.ts` | Startet den Produktionsserver direkt (genutzt vom systemd-Dienst) |
| `npm start` | Startet den Produktionsserver (`node server.ts`) |
| `npm run lint` | Prüft das gesamte Projekt mit TypeScript (`tsc --noEmit`) |

---

## 5. Anmeldung, Inaktivitäts-Logout & User-Panel

- **Kein automatischer Login:** Beim Öffnen der App wird immer zunächst der Anmeldebildschirm angezeigt. Nutzer melden sich bewusst per **Google-Konto** oder **Discord-Konto** an.
- **Automatischer Logout nach 30 Minuten Inaktivität:** Erkennt das Webinterface 30 Minuten lang keine Benutzeraktivität (Klicks, Tastatur, Maus, Touch), wird die Sitzung automatisch sicher abgemeldet.
- **User-Panel für die Rolle `user` / `listener`:**
  - Nutzer mit normaler Benutzerrolle landen direkt im kompakten **User-Panel**.
  - Erlaubte Aktionen: Musik suchen (YouTube & Spotify), YouTube-/Spotify-URLs einfügen, Songs abspielen, Wiedergabe starten/stoppen und die Warteschlange nutzen.
  - Sensible Bereiche (Einrichtung, Bot-Tokens, Rollenverwaltung, Server-Regeln, Audit-Log) bleiben Administratoren und Inhabern vorbehalten.

---

## 6. Discord-Bot & Spotify im Browser einrichten

### Discord-Bot erstellen & verbinden
1. Öffne das [Discord Developer Portal](https://discord.com/developers/applications) und klicke auf **New Application**.
2. Wechsle links zu **Bot**:
   - Kopiere deinen **Bot Token**.
   - Aktiviere für öffentliche Server **Public Bot** und deaktiviere **Requires OAuth2 Code Grant**.
   - Aktiviere bei Bedarf unter **Privileged Gateway Intents** das **Server Members Intent**.
3. Für **Anmeldung mit Discord (OAuth2)**:
   - Kopiere unter **OAuth2** die **Client ID** und das **Client Secret**.
   - Trage unter **Redirects** deine Callback-URL ein: `<APP_URL>/auth/discord/callback` (z. B. `https://sonora.skybyte-development.de/auth/discord/callback`).
4. Für **Anmeldung mit Google (Firebase)** auf einer eigenen Domain:
   - Öffne in der Firebase Console **Authentication → Einstellungen → Autorisierte Domains** und füge deine Domain (z. B. `sonora.skybyte-development.de`) einmalig hinzu – sonst meldet Google-Login `auth/unauthorized-domain`.
5. Öffne im Webinterface **Einrichtung**, füge Token sowie optional Discord OAuth Client ID/Secret ein und speichere. Der Bot verbindet sich sofort mit Discord.
6. Über **Discord & TS3 → Öffentlicher Bot-Einladungslink** kannst du den Bot auf beliebig viele Server einladen – Server-Profil, Slash-Commands und Server-Inhaber werden beim Beitritt automatisch angelegt.

### Spotify direkt im Browser einrichten
- Unter **Einrichtung** und im **Medien-Browser → Spotify** kannst du Spotify Client ID & Client Secret (oder komplette Konfigurationszeilen per Einfügen im Browser) direkt ohne manuelles Bearbeiten von Server-Dateien hinterlegen.
- Alle Spotify-Titel und Playlists werden in **voller Songlänge** abgespielt (keine 30-Sekunden-Vorschau).

---

## 7. TeamSpeak 3 einrichten

1. Öffne **Einrichtung** oder **Discord & TS3 → Neuen Server hinzufügen → TeamSpeak 3 Server**.
2. Trage Host/IP, Server-Port (Standard: `9987`), Query-Port (Standard: `10011`), Channel-ID/Name sowie Query-Benutzer und Query-Passwort ein.
3. Optional kannst du eine öffentliche HTTPS-URL deines **TS3AudioBot** hinterlegen oder das vorkonfigurierte Bridge-Worker-Skript (`sonoradeck-bridge-worker.mjs`) herunterladen.

---

## 8. Rollen-, Multi-Owner- & Multi-Server-Verwaltung

SonoraDeck trennt strikt zwischen **globaler Plattform-Verwaltung** und **lokaler Server-Verwaltung**:

| Ebene | Rolle | Rechte |
| --- | --- | --- |
| **Plattform (Global)** | **Haupt-Inhaber / Plattform-Inhaber** | Vollzugriff auf alle Server, Bot-Tokens, Commands, globale Rollen sowie weitere Plattform-Inhaber. |
| **Plattform (Global)** | **Globaler Administrator** | Vollzugriff auf Bot-Konfiguration, alle Server-Profile, Commands und globale Nutzerrollen. |
| **Pro Server** | **Server-Inhaber** | Vollzugriff auf den eigenen Server (Regeln, Command-Channel, Discord-Rollen-Mapping, Server-Team). Kein Zugriff auf fremde Server oder Bot-Tokens. |
| **Pro Server** | **Server-Admin** | Bearbeitet Regeln seines Servers und verwaltet DJs & Moderatoren. |
| **Pro Server / Global** | **DJ** | Steuert Wiedergabe, Lautstärke, Filter, Warteschlange, Voice-Join/Leave und Webradio. |
| **Pro Server / Global** | **Moderator** | Überspringt Songs (`/skip`), entfernt Titel aus der Queue (`/remove`) und startet Radio. |
| **Standard** | **User / Hörer** | Zugriff auf das **User-Panel** (Musik suchen, URLs einfügen, abspielen, Start/Stop, Warteschlange) sowie `/play`, `/queue`, `/nowplaying`, `/voteskip` in Discord. |

---

## 9. Schutzregeln & Command-Channel ohne Neustart

Jeder Server besitzt unter **Discord & TS3** eigene Regeln, die im laufenden Betrieb sofort wirksam werden:

- **Bot-Command-Channel (ohne Bot-Neustart):** Wähle direkt per Dropdown oder Kanal-ID den gewünschten Discord-Textkanal für Bot-Befehle aus und speichere – die Änderung greift sofort live, ohne dass der Bot neu startet oder den Sprachkanal verlässt.
- **24/7 Modus:** Bot bleibt dauerhaft im Sprachkanal (auch per `/247`).
- **DJ-Only Modus:** Beschränkt Steuerbefehle auf DJs, Admins und Inhaber (auch per `/djonly`).
- **Nur im gleichen Sprachkanal:** Verhindert Fremdsteuerung außerhalb des Bot-Voice-Kanals.
- **Limits & Schutz:** Max. Lautstärke (%), max. Titel-Länge (Min), max. Titel pro Nutzer, Auto-Leave-Timer und Wort-Blacklist.

---

## 10. Slash-Commands & Custom Commands

Alle Befehle werden unter **Commands & Rechte** verwaltet und per 1-Klick mit Discord synchronisiert.

### Eingebaute Befehle (19 Stück)
| Befehl | Kategorie | Standard-Rechte | Beschreibung |
| --- | --- | --- | --- |
| `/play <suche_oder_url>` | Wiedergabe | Alle | Spielt eine URL (YouTube, Spotify, SoundCloud, Webradio) oder sucht einen Song |
| `/pause` | Wiedergabe | Admin, DJ | Pausiert die laufende Musikwiedergabe |
| `/resume` | Wiedergabe | Admin, DJ | Setzt die pausierte Wiedergabe fort |
| `/stop` | Wiedergabe | Admin, DJ | Stoppt die Wiedergabe komplett |
| `/radio <sender>` | Wiedergabe | Admin, DJ, Mod | Startet einen 24/7 Webradio-Sender (`chillhop`, `club`, `ilove`, `dance`, `chillout`, `dlf`) |
| `/skip` | Queue | Admin, DJ, Mod | Überspringt sofort den aktuellen Titel |
| `/voteskip` | Queue | Alle | Stimmt für das Überspringen des aktuellen Titels ab |
| `/queue` | Queue | Alle | Zeigt die aktuelle Warteschlange an |
| `/remove <position>` | Queue | Admin, DJ, Mod | Entfernt einen Titel per Position aus der Warteschlange |
| `/clear` | Queue | Admin, DJ | Leert die gesamte Warteschlange |
| `/volume <0-100>` | Audio | Admin, DJ | Stellt die Bot-Lautstärke ein (beachtet `Max. Lautstärke` des Servers) |
| `/filter <name>` | Audio | Admin, DJ | Aktiviert einen Audio-DSP-Filter (`flat`, `bassboost`, `nightcore`, `vocal`, `vaporwave`, `radio`) |
| `/join` | Voice | Admin, DJ | Holt den Bot in deinen aktuellen Discord-Sprachkanal |
| `/leave` | Voice | Admin, DJ | Trennt den Bot vom aktuellen Sprachkanal |
| `/247` | Voice | Admin / Server-Inhaber | Schaltet den 24/7-Sprachkanal-Modus um |
| `/djonly` | Info | Admin / Server-Inhaber | Schaltet den DJ-Only-Schutzmodus um |
| `/nowplaying` | Info | Alle | Zeigt Informationen zum aktuell laufenden Titel |
| `/serverinfo` | Info | Alle | Zeigt Server-Regeln, Inhaber, Admins, 24/7- und Voice-Status an |
| `/help` | Info | Alle | Zeigt alle aktiven Befehle und deine aktuelle Rolle auf diesem Server |

Zusätzlich können Administratoren eigene **Custom Commands** anlegen (`reply`, `play_url`, `set_filter`).

---

## 11. Medien-Quellen, Eigene Uploads & Audio-Filter

- **YouTube & Spotify:** Suche oder direktes Einfügen von URLs im Live-Deck, Medien-Browser oder User-Panel.
- **Werbefreier Audio-Stream & selbstheilender Player:** YouTube-Wiedergabe nutzt vorrangig geprüfte, werbefreie Direkt- und Voll-Längen-Streams (kein Abbruch nach Werbung). Sollte der Browser Autoplay stummschalten, erscheint ein direkter **„Ton starten“ / „Ton einschalten“**-Button.
- **Eigene Uploads:** Audiodateien (MP3, WAV, OGG, M4A, FLAC) mit Header-Signaturprüfung direkt hochladen und in Discord Voice oder im Browser abspielen.
- **Audio-DSP Filter:** Live-Wechsel zwischen `Flat`, `Bassboost`, `Nightcore`, `Vocal`, `Vaporwave` und `Radio`.

---

## 12. Datenspeicherung, Stabilität & Sicherheit

- **Verschlüsselte SQLite-Datenbank (`data/sonoradeck.sqlite`):** Alle sensiblen Zugangsdaten (Discord Bot Token, OAuth Secret, TS3-Passwort, Spotify Secret, Worker Secret) werden mit **AES-256-GCM** verschlüsselt gespeichert und niemals im Klartext an den Browser gesendet. WAL-Modus, `busy_timeout` und `SIGTERM`-Shutdown-Checkpoint verhindern Datenverlust.
- **Signierte Stream-Tokens & FFmpeg-Schutz:** Der Browser-Audio-Proxy verwendet zeitlich begrenzte HMAC-signierte Tokens; FFmpeg läuft mit strenger Protokoll-Whitelist, automatischer Wiederverbindung bei Netzwerk-/HTTP-Aussetzern (`-reconnect_on_http_error 4xx,5xx`) und Mid-Stream-Wiederherstellung.
- **API- & WebSocket-Schutz:** Rate-Limiting pro IP, HTTP-Sicherheits-Header, 30-Sekunden-WebSocket-Heartbeat, Brute-Force-Schutz und strikte serverseitige Rollenprüfung auf jedem geschützten Endpunkt.

---

## 13. Fehlerbehebung (Troubleshooting)

### Dienst startet nach `install.sh` nicht
- Prüfe die systemd-Logs:
  ```bash
  sudo journalctl -u sonoradeck -n 80 --no-pager
  ```
- Prüfe, ob Port `9000` (oder dein gewählter `--port`) bereits von einem anderen Prozess belegt ist:
  ```bash
  sudo ss -tulpn | grep 9000
  ```

### Der Bot ist im Sprachkanal, aber man hört keinen Ton
- Prüfe unter `http://127.0.0.1:9000/api/health`, ob `daveProtocolReady: true`, `voiceConnected: true` und `sqliteReady: true` gemeldet werden.
- Stelle sicher, dass `ffmpeg` installiert ist (`ffmpeg -version`) und die Bot-Rolle im Discord-Kanal **Verbinden** und **Sprechen** darf.
- Wenn du im Browser hörst und keinen Ton hörst, klicke auf den angezeigten **„Ton starten“**-Button bzw. hebe die Stummschaltung des Browser-Monitors in der Transportleiste auf.

### Der Bot erscheint nach dem Einladen nicht auf dem Discord-Server
- Prüfe im Discord Developer Portal unter **Bot**, dass **Requires OAuth2 Code Grant** deaktiviert und für fremde Server **Public Bot** aktiviert ist.

### Slash-Commands erscheinen nicht sofort in Discord
- Öffne **Commands & Rechte** und klicke auf **Mit Discord synchronisieren**.
