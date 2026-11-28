#!/usr/bin/env bash
# ==============================================================================
# SonoraDeck – Interaktives Komplett-Installations- & Autostart-Skript (Debian 13)
# ==============================================================================
# Richtet das komplette System interaktiv per Terminal (oder per CLI-Flags) ein:
#   - Interaktive Abfrage von Domain, E-Mail-Adresse, SSL-Zertifikat, Datenbank-
#     Pfad, Verschlüsselung, automatischen Backups & optionalen Bot-/API-Keys
#   - Systempakete (FFmpeg, sqlite3, Build-Tools, libopus, libsodium, curl, rsync)
#   - Node.js 24 LTS (aktueller Active LTS inkl. integriertem node:sqlite-Modul)
#   - SSL/HTTPS: Let's Encrypt (Nginx + Certbot oder Caddy) oder eigenes Zertifikat
#   - Dedizierter Systembenutzer, Produktions-Build & gehärteter systemd-Autostart
#   - Optionaler täglicher SQLite-Backup-Timer (WAL-sicheres Online-Backup)
#   - Schützt bestehende data/sonoradeck.sqlite, data/.db.key & .env IMMER!
# ==============================================================================

set -euo pipefail

# --- Standardkonfiguration ---
APP_NAME="sonoradeck"
SERVICE_NAME="sonoradeck"
INSTALL_DIR="/opt/sonoradeck"
DATA_DIR=""
BACKUP_ENABLED="true"
BACKUP_DIR="/var/backups/sonoradeck"
SERVICE_USER="sonoradeck"
PORT="9000"
APP_URL=""
GIT_REPO=""

# SSL-Konfiguration
USE_SSL="false"
SSL_MODE="certbot"         # certbot | caddy | custom | plesk
SSL_DOMAIN=""
SSL_EMAIL=""
SSL_CERT_PATH=""
SSL_KEY_PATH=""
PLESK_AUTO_CONFIGURED="false"

# Optionale Datenbank- & API-Konfiguration (für .env)
SQLITE_ENC_KEY_INPUT=""
FIREBASE_CONFIG_IMPORT=""
DISCORD_BOT_TOKEN_INPUT=""
DISCORD_CLIENT_ID_INPUT=""
DISCORD_CLIENT_SECRET_INPUT=""
SPOTIFY_CLIENT_ID_INPUT=""
SPOTIFY_CLIENT_SECRET_INPUT=""
TS3_HOST_INPUT=""
TS3_PASSWORD_INPUT=""

# Laufzeit-Flags
FORCE_OS="false"
NON_INTERACTIVE="false"
DO_UNINSTALL="false"

# --- Farben (ANSI-C Quoting für saubere Darstellung in echo & cat) ---
RED=$'\033[0;31m'
GREEN=$'\033[0;32m'
YELLOW=$'\033[1;33m'
BLUE=$'\033[0;34m'
CYAN=$'\033[0;36m'
BOLD=$'\033[1m'
NC=$'\033[0m'

log_info()    { echo -e "${BLUE}[INFO]${NC}  $*"; }
log_ok()      { echo -e "${GREEN}[OK]${NC}    $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_err()     { echo -e "${RED}[FEHLER]${NC} $*" >&2; }
log_section() { echo -e "\n${CYAN}${BOLD}--- $* ---${NC}"; }

usage() {
  cat <<EOF
${BOLD}SonoraDeck Installer für Debian 13 (Trixie)${NC}

Verwendung:
  sudo bash install.sh [Optionen]

Startet im Terminal automatisch einen interaktiven Einrichtungs-Assistenten
für SSL-Zertifikat, Domain, E-Mail-Adresse, Datenbank, Backups und API-Keys.

Optionen:
  --dir <PFAD>            Zielverzeichnis der App (Standard: /opt/sonoradeck)
  --data-dir <PFAD>       Datenbank- & Upload-Verzeichnis (Standard: <dir>/data)
  --backup-dir <PFAD>     Verzeichnis für tägliche SQLite-Backups (Standard: /var/backups/sonoradeck)
  --no-backup             Keinen automatischen Backup-Timer einrichten
  --port <PORT>           Interner HTTP/WebSocket-Port (Standard: 9000)
  --user <BENUTZER>       Linux-Systembenutzer (Standard: sonoradeck)
  --app-url <URL>         Öffentliche Basis-URL (z. B. https://musik.example.de)
  --repo <GIT-URL>        Optional: Git-Repository klonen, falls nicht im Projektordner gestartet

  SSL / HTTPS Optionen:
  --ssl                   SSL/HTTPS aktivieren
  --ssl-mode <MODUS>      certbot (Nginx + Let's Encrypt), caddy, custom oder plesk
  --domain <DOMAIN>       Domain für das SSL-Zertifikat (z. B. musik.meinedomain.de)
  --email <EMAIL>         E-Mail-Adresse für Let's Encrypt Zertifikats-Registrierung
  --ssl-cert <PFAD>       Pfad zur Zertifikats-Fullchain (nur bei --ssl-mode custom)
  --ssl-key <PFAD>        Pfad zum Private Key (nur bei --ssl-mode custom)
  --with-caddy <DOMAIN>   Kurzform für --ssl --ssl-mode caddy --domain <DOMAIN>

  Sonstiges:
  --non-interactive       Ohne Terminal-Rückfragen ausführen (nutzt Standardwerte / CLI-Flags)
  --force                 Prüfung auf Debian 13 überspringen
  --uninstall             systemd-Dienste & Backup-Timer entfernen (behält data/ & .env bei)
  -h, --help              Diese Hilfe anzeigen

Beispiele:
  sudo bash install.sh
  sudo bash install.sh --ssl --domain musik.example.de --email admin@example.de
  sudo bash install.sh --non-interactive --ssl --ssl-mode caddy --domain musik.example.de --email admin@example.de
EOF
}

# --- CLI-Argumente parsen ---
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)
      INSTALL_DIR="${2:?--dir benötigt einen Pfad}"
      shift 2
      ;;
    --data-dir)
      DATA_DIR="${2:?--data-dir benötigt einen Pfad}"
      shift 2
      ;;
    --backup-dir)
      BACKUP_DIR="${2:?--backup-dir benötigt einen Pfad}"
      BACKUP_ENABLED="true"
      shift 2
      ;;
    --no-backup)
      BACKUP_ENABLED="false"
      shift
      ;;
    --port)
      PORT="${2:?--port benötigt eine Portnummer}"
      shift 2
      ;;
    --user)
      SERVICE_USER="${2:?--user benötigt einen Benutzernamen}"
      shift 2
      ;;
    --app-url)
      APP_URL="${2:?--app-url benötigt eine URL}"
      shift 2
      ;;
    --repo)
      GIT_REPO="${2:?--repo benötigt eine Git-URL}"
      shift 2
      ;;
    --ssl)
      USE_SSL="true"
      shift
      ;;
    --ssl-mode)
      USE_SSL="true"
      SSL_MODE="${2:?--ssl-mode benötigt certbot, caddy oder custom}"
      shift 2
      ;;
    --domain)
      USE_SSL="true"
      SSL_DOMAIN="${2:?--domain benötigt eine Domain}"
      shift 2
      ;;
    --email)
      SSL_EMAIL="${2:?--email benötigt eine E-Mail-Adresse}"
      shift 2
      ;;
    --ssl-cert)
      USE_SSL="true"
      SSL_MODE="custom"
      SSL_CERT_PATH="${2:?--ssl-cert benötigt einen Dateipfad}"
      shift 2
      ;;
    --ssl-key)
      USE_SSL="true"
      SSL_MODE="custom"
      SSL_KEY_PATH="${2:?--ssl-key benötigt einen Dateipfad}"
      shift 2
      ;;
    --with-caddy)
      USE_SSL="true"
      SSL_MODE="caddy"
      SSL_DOMAIN="${2:?--with-caddy benötigt eine Domain}"
      shift 2
      ;;
    --non-interactive)
      NON_INTERACTIVE="true"
      shift
      ;;
    --force)
      FORCE_OS="true"
      shift
      ;;
    --uninstall)
      DO_UNINSTALL="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      log_err "Unbekannte Option: $1"
      usage
      exit 1
      ;;
  esac
done

# --- Validierungs-Helfer ---
is_valid_port() {
  [[ "$1" =~ ^[0-9]+$ ]] && (( "$1" >= 1 && "$1" <= 65535 ))
}

is_valid_domain() {
  # Strikte Domain-Prüfung (verhindert Konfigurations-/Shell-Injection)
  [[ "$1" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]]
}

is_valid_email() {
  [[ "$1" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]
}

is_safe_path() {
  [[ "$1" == /* && "$1" != *$'\n'* && "$1" != *";"* && "$1" != *"&"* && "$1" != *"|"* ]]
}

is_plesk_installed() {
  [[ -x /usr/sbin/plesk || -d /opt/psa || -d /usr/local/psa || -f /etc/psa/psa.conf ]] \
    || systemctl list-unit-files sw-cp-server.service 2>/dev/null | grep -q sw-cp-server
}

prompt_text() {
  local label="$1"
  local default_val="$2"
  local reply=""
  if [[ -n "${default_val}" ]]; then
    read -r -p "${BOLD}${label}${NC} [${default_val}]: " reply
    echo "${reply:-${default_val}}"
  else
    read -r -p "${BOLD}${label}${NC}: " reply
    echo "${reply}"
  fi
}

prompt_secret() {
  local label="$1"
  local reply=""
  read -r -s -p "${BOLD}${label}${NC} (versteckte Eingabe, Enter zum Überspringen): " reply
  echo "" >&2
  echo "${reply}"
}

prompt_yes_no() {
  local label="$1"
  local default_yes="$2" # "true" oder "false"
  local hint="[j/N]"
  [[ "${default_yes}" == "true" ]] && hint="[J/n]"
  local reply=""
  while true; do
    read -r -p "${BOLD}${label}${NC} ${hint}: " reply
    reply="${reply,,}"
    if [[ -z "${reply}" ]]; then
      [[ "${default_yes}" == "true" ]] && return 0 || return 1
    fi
    case "${reply}" in
      j|ja|y|yes) return 0 ;;
      n|nein|no)  return 1 ;;
      *) echo "Bitte 'j' (Ja) oder 'n' (Nein) eingeben." ;;
    esac
  done
}

# --- Root-Prüfung ---
if [[ "${EUID}" -ne 0 ]]; then
  log_err "Bitte dieses Skript mit Root-Rechten ausführen: sudo bash $0"
  exit 1
fi

# --- Deinstallation ---
if [[ "${DO_UNINSTALL}" == "true" ]]; then
  log_info "Entferne systemd-Dienste für '${SERVICE_NAME}'..."
  systemctl stop "${SERVICE_NAME}.service" 2>/dev/null || true
  systemctl disable "${SERVICE_NAME}.service" 2>/dev/null || true
  systemctl stop "${SERVICE_NAME}-backup.timer" 2>/dev/null || true
  systemctl disable "${SERVICE_NAME}-backup.timer" 2>/dev/null || true
  rm -f "/etc/systemd/system/${SERVICE_NAME}.service"
  rm -f "/etc/systemd/system/${SERVICE_NAME}-backup.service"
  rm -f "/etc/systemd/system/${SERVICE_NAME}-backup.timer"
  systemctl daemon-reload
  log_ok "systemd-Dienste & Backup-Timer wurden entfernt."
  log_warn "Datenbankverzeichnis, Backups und '${INSTALL_DIR}/.env' wurden aus Sicherheitsgründen NICHT gelöscht."
  exit 0
fi

# --- Interaktiver Terminal-Assistent ---
run_interactive_wizard() {
  if [[ "${NON_INTERACTIVE}" == "true" || ! -t 0 ]]; then
    return 0
  fi

  echo ""
  echo -e "${GREEN}${BOLD}======================================================================${NC}"
  echo -e "${GREEN}${BOLD}   SonoraDeck – Interaktiver Einrichtungs-Assistent (Debian 13)       ${NC}"
  echo -e "${GREEN}${BOLD}======================================================================${NC}"
  echo -e "Drücke einfach ${BOLD}Enter${NC}, um den jeweils vorgeschlagenen Standardwert zu übernehmen."

  # 1. Basis-Einstellungen
  log_section "1. System & Netzwerk"
  while true; do
    INSTALL_DIR="$(prompt_text "Installationsverzeichnis" "${INSTALL_DIR}")"
    if is_safe_path "${INSTALL_DIR}"; then break; fi
    log_warn "Bitte einen gültigen absoluten Pfad eingeben (z. B. /opt/sonoradeck)."
  done

  while true; do
    PORT="$(prompt_text "Interner Server-Port" "${PORT}")"
    if is_valid_port "${PORT}"; then break; fi
    log_warn "Bitte eine gültige Portnummer zwischen 1 und 65535 eingeben."
  done

  SERVICE_USER="$(prompt_text "Linux-Systembenutzer für den Autostart-Dienst" "${SERVICE_USER}")"

  # 2. SSL-Zertifikat & Domain
  log_section "2. SSL-Zertifikat, Domain & E-Mail"
  local has_plesk="false"
  if is_plesk_installed; then
    has_plesk="true"
    log_warn "Plesk wurde auf diesem Server erkannt – Plesk bleibt vollständig unberührt!"
    log_info "SSL & Reverse Proxy werden über Plesk eingerichtet (Option 4), damit Apache/Nginx nicht kollidieren."
  fi

  local ssl_default="${USE_SSL}"
  [[ -n "${SSL_DOMAIN}" || "${has_plesk}" == "true" ]] && ssl_default="true"
  if prompt_yes_no "SSL-Zertifikat (HTTPS) mit eigener Domain einrichten?" "${ssl_default}"; then
    USE_SSL="true"

    while true; do
      SSL_DOMAIN="$(prompt_text "Domain für SonoraDeck (z. B. musik.meinedomain.de)" "${SSL_DOMAIN}")"
      if is_valid_domain "${SSL_DOMAIN}"; then break; fi
      log_warn "Ungültige Domain. Bitte nur den Hostnamen ohne https:// eingeben (z. B. musik.meinedomain.de)."
    done

    echo ""
    echo "  Wähle die SSL-Methode:"
    echo "    1) Let's Encrypt automatisch mit Nginx + Certbot (für Server ohne Plesk)"
    echo "    2) Let's Encrypt automatisch mit Caddy"
    echo "    3) Eigenes vorhandenes SSL-Zertifikat (Fullchain + Key über Nginx)"
    echo "    4) Plesk Reverse Proxy & Plesk Let's Encrypt (Empfohlen bei Plesk-Servern)"
    local mode_default="1"
    [[ "${has_plesk}" == "true" ]] && mode_default="4"
    [[ "${SSL_MODE}" == "caddy" ]] && mode_default="2"
    [[ "${SSL_MODE}" == "custom" ]] && mode_default="3"
    [[ "${SSL_MODE}" == "plesk" ]] && mode_default="4"

    while true; do
      local mode_choice
      mode_choice="$(prompt_text "SSL-Methode wählen (1-4)" "${mode_default}")"
      case "${mode_choice}" in
        1) SSL_MODE="certbot"; break ;;
        2) SSL_MODE="caddy"; break ;;
        3) SSL_MODE="custom"; break ;;
        4) SSL_MODE="plesk"; break ;;
        *) log_warn "Bitte 1, 2, 3 oder 4 eingeben." ;;
      esac
    done

    if [[ "${SSL_MODE}" == "certbot" || "${SSL_MODE}" == "caddy" || "${SSL_MODE}" == "plesk" ]]; then
      while true; do
        SSL_EMAIL="$(prompt_text "E-Mail-Adresse für Let's Encrypt (Zertifikats-Benachrichtigungen)" "${SSL_EMAIL}")"
        if is_valid_email "${SSL_EMAIL}"; then break; fi
        log_warn "Bitte eine gültige E-Mail-Adresse eingeben (z. B. admin@meinedomain.de)."
      done
      if [[ "${SSL_MODE}" == "plesk" ]]; then
        log_ok "Plesk-Modus gewählt: Reverse Proxy (Apache/Nginx) & Let's Encrypt werden vollautomatisch über Plesk eingerichtet."
      fi
    elif [[ "${SSL_MODE}" == "custom" ]]; then
      while true; do
        SSL_CERT_PATH="$(prompt_text "Pfad zur SSL-Zertifikatsdatei (fullchain.pem)" "${SSL_CERT_PATH:-/etc/ssl/certs/sonoradeck-fullchain.pem}")"
        if is_safe_path "${SSL_CERT_PATH}" && [[ -f "${SSL_CERT_PATH}" ]]; then break; fi
        log_warn "Datei '${SSL_CERT_PATH}' nicht gefunden. Bitte vorhandenen Pfad angeben."
      done
      while true; do
        SSL_KEY_PATH="$(prompt_text "Pfad zum SSL Private Key (privkey.pem)" "${SSL_KEY_PATH:-/etc/ssl/private/sonoradeck-privkey.pem}")"
        if is_safe_path "${SSL_KEY_PATH}" && [[ -f "${SSL_KEY_PATH}" ]]; then break; fi
        log_warn "Datei '${SSL_KEY_PATH}' nicht gefunden. Bitte vorhandenen Pfad angeben."
      done
    fi

    APP_URL="https://${SSL_DOMAIN}"
  else
    USE_SSL="false"
    local detected_ip
    detected_ip="$(hostname -I 2>/dev/null | awk '{print $1}' || echo '127.0.0.1')"
    [[ -z "${detected_ip}" ]] && detected_ip="127.0.0.1"
    APP_URL="$(prompt_text "Öffentliche Webinterface-URL (APP_URL)" "${APP_URL:-http://${detected_ip}:${PORT}}")"
  fi

  # 3. Datenbank, Verschlüsselung & automatische Backups
  log_section "3. Datenbank (SQLite), Verschlüsselung & Backups"
  local default_data_dir="${DATA_DIR:-${INSTALL_DIR}/data}"
  while true; do
    DATA_DIR="$(prompt_text "Datenbank- & Upload-Verzeichnis (sonoradeck.sqlite)" "${default_data_dir}")"
    if is_safe_path "${DATA_DIR}"; then break; fi
    log_warn "Bitte einen gültigen absoluten Pfad eingeben."
  done

  if [[ -f "${INSTALL_DIR}/.env" ]] && grep -q '^SQLITE_ENCRYPTION_KEY="[^"]\+"' "${INSTALL_DIR}/.env"; then
    log_ok "Vorhandener SQLITE_ENCRYPTION_KEY in ${INSTALL_DIR}/.env erkannt – bleibt zum Schutz der Datenbank unverändert!"
  else
    echo "  Für die AES-256-GCM-Verschlüsselung sensibler Bot-Tokens in SQLite wird ein Schlüssel benötigt."
    if prompt_yes_no "Sicheren 256-Bit Datenbank-Schlüssel automatisch erzeugen?" "true"; then
      SQLITE_ENC_KEY_INPUT=""
    else
      while true; do
        SQLITE_ENC_KEY_INPUT="$(prompt_secret "Eigenen SQLITE_ENCRYPTION_KEY (min. 16 Zeichen) eingeben")"
        if (( ${#SQLITE_ENC_KEY_INPUT} >= 16 )); then break; fi
        log_warn "Der Schlüssel muss mindestens 16 Zeichen lang sein."
      done
    fi
  fi

  if prompt_yes_no "Automatische tägliche SQLite-Datenbank-Backups (04:00 Uhr, 14 Tage) einrichten?" "${BACKUP_ENABLED}"; then
    BACKUP_ENABLED="true"
    while true; do
      BACKUP_DIR="$(prompt_text "Backup-Verzeichnis" "${BACKUP_DIR}")"
      if is_safe_path "${BACKUP_DIR}"; then break; fi
      log_warn "Bitte einen gültigen absoluten Pfad eingeben."
    done
  else
    BACKUP_ENABLED="false"
  fi

  local script_dir
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [[ -f "${script_dir}/firebase-applet-config.json" || -f "${INSTALL_DIR}/firebase-applet-config.json" ]]; then
    log_ok "Firebase-Konfiguration (firebase-applet-config.json) vorhanden und wird übernommen."
  else
    if prompt_yes_no "Optional: Pfad zu einer eigenen firebase-applet-config.json angeben?" "false"; then
      local fb_path
      fb_path="$(prompt_text "Pfad zur firebase-applet-config.json" "")"
      if [[ -n "${fb_path}" && -f "${fb_path}" ]]; then
        FIREBASE_CONFIG_IMPORT="${fb_path}"
      else
        log_warn "Datei nicht gefunden – überspringe Firebase-Import."
      fi
    fi
  fi

  # 4. Optionale Bot- & API-Zugangsdaten
  log_section "4. Optionale Bot- & API-Zugangsdaten (.env)"
  echo "  Alle Bot-Tokens, Discord-OAuth- & Spotify-Keys können auch später bequem im Webinterface"
  echo "  eingerichtet werden. Optional kannst du sie hier bereits in .env hinterlegen."
  if prompt_yes_no "Bot-/API-Zugangsdaten jetzt im Terminal eingeben?" "false"; then
    DISCORD_BOT_TOKEN_INPUT="$(prompt_secret "Discord Bot Token")"
    DISCORD_CLIENT_ID_INPUT="$(prompt_text "Discord OAuth Client ID (Enter zum Überspringen)" "")"
    if [[ -n "${DISCORD_CLIENT_ID_INPUT}" ]]; then
      DISCORD_CLIENT_SECRET_INPUT="$(prompt_secret "Discord OAuth Client Secret")"
      log_info "Trage im Discord Developer Portal folgende Redirect-URL ein:"
      echo -e "         ${CYAN}${APP_URL}/auth/discord/callback${NC}"
    fi
    SPOTIFY_CLIENT_ID_INPUT="$(prompt_text "Spotify Client ID (Enter zum Überspringen)" "")"
    if [[ -n "${SPOTIFY_CLIENT_ID_INPUT}" ]]; then
      SPOTIFY_CLIENT_SECRET_INPUT="$(prompt_secret "Spotify Client Secret")"
    fi
    TS3_HOST_INPUT="$(prompt_text "TeamSpeak 3 Host / IP (Enter zum Überspringen)" "")"
    if [[ -n "${TS3_HOST_INPUT}" ]]; then
      TS3_PASSWORD_INPUT="$(prompt_secret "TeamSpeak 3 Query-Passwort")"
    fi
  fi

  # 5. Übersicht & Bestätigung
  log_section "5. Zusammenfassung vor der Installation"
  echo -e "  ${BOLD}Installationsordner:${NC}  ${INSTALL_DIR}"
  echo -e "  ${BOLD}Systembenutzer:${NC}       ${SERVICE_USER}"
  echo -e "  ${BOLD}Interner Port:${NC}        ${PORT}"
  echo -e "  ${BOLD}Webinterface-URL:${NC}     ${APP_URL}"
  if [[ "${USE_SSL}" == "true" ]]; then
    echo -e "  ${BOLD}SSL / HTTPS:${NC}          Aktiviert (${SSL_MODE})"
    echo -e "  ${BOLD}Domain:${NC}               ${SSL_DOMAIN}"
    if [[ "${SSL_MODE}" == "custom" ]]; then
      echo -e "  ${BOLD}Zertifikat / Key:${NC}     ${SSL_CERT_PATH} / ${SSL_KEY_PATH}"
    elif [[ "${SSL_MODE}" == "plesk" ]]; then
      echo -e "  ${BOLD}SSL-Verwaltung:${NC}       Über Plesk (Let's Encrypt + Reverse Proxy -> 127.0.0.1:${PORT})"
    else
      echo -e "  ${BOLD}Let's Encrypt E-Mail:${NC} ${SSL_EMAIL}"
    fi
  else
    echo -e "  ${BOLD}SSL / HTTPS:${NC}          Deaktiviert (nur HTTP)"
  fi
  echo -e "  ${BOLD}Datenbank-Ordner:${NC}     ${DATA_DIR}"
  if [[ "${BACKUP_ENABLED}" == "true" ]]; then
    echo -e "  ${BOLD}Tägliches Backup:${NC}     Aktiviert -> ${BACKUP_DIR} (04:00 Uhr, 14 Tage)"
  else
    echo -e "  ${BOLD}Tägliches Backup:${NC}     Deaktiviert"
  fi
  echo -e "  ${BOLD}Autostart:${NC}            systemd (${SERVICE_NAME}.service)"
  echo ""

  if ! prompt_yes_no "Installation jetzt mit diesen Einstellungen starten?" "true"; then
    log_warn "Installation vom Benutzer abgebrochen."
    exit 0
  fi
}

# --- Parameter nach Assistent final validieren ---
validate_configuration() {
  [[ -z "${DATA_DIR}" ]] && DATA_DIR="${INSTALL_DIR}/data"

  if ! is_valid_port "${PORT}"; then
    log_err "Ungültiger Port: ${PORT} (erlaubt: 1-65535)"
    exit 1
  fi
  if ! is_safe_path "${INSTALL_DIR}" || ! is_safe_path "${DATA_DIR}"; then
    log_err "Installations- und Datenbankpfad müssen gültige absolute Pfade sein."
    exit 1
  fi
  if [[ "${USE_SSL}" == "true" ]]; then
    if ! is_valid_domain "${SSL_DOMAIN}"; then
      log_err "SSL ist aktiviert, aber es wurde keine gültige --domain angegeben."
      exit 1
    fi
    case "${SSL_MODE}" in
      certbot|caddy)
        if ! is_valid_email "${SSL_EMAIL}"; then
          log_err "Für Let's Encrypt (${SSL_MODE}) wird eine gültige E-Mail-Adresse (--email) benötigt."
          exit 1
        fi
        ;;
      custom)
        if [[ ! -f "${SSL_CERT_PATH}" || ! -f "${SSL_KEY_PATH}" ]]; then
          log_err "Für --ssl-mode custom müssen --ssl-cert und --ssl-key existierende Dateien sein."
          exit 1
        fi
        ;;
      plesk)
        # Plesk verwaltet SSL & Reverse Proxy direkt
        ;;
      *)
        log_err "Ungültiger --ssl-mode '${SSL_MODE}' (erlaubt: certbot, caddy, custom, plesk)."
        exit 1
        ;;
    esac
    [[ -z "${APP_URL}" ]] && APP_URL="https://${SSL_DOMAIN}"
  fi
}

# --- Betriebssystem prüfen (Debian 13 Trixie) ---
check_os() {
  if [[ ! -r /etc/os-release ]]; then
    log_err "/etc/os-release nicht gefunden."
    exit 1
  fi
  # shellcheck disable=SC1091
  source /etc/os-release
  local os_id="${ID:-unknown}"
  local os_ver="${VERSION_ID:-unknown}"
  local os_name="${PRETTY_NAME:-${os_id} ${os_ver}}"

  log_info "Erkanntes System: ${os_name}"
  if [[ "${os_id}" != "debian" || "${os_ver}" != "13" ]]; then
    if [[ "${FORCE_OS}" == "true" ]]; then
      log_warn "System ist nicht Debian 13 (Trixie), fahre wegen --force fort."
    else
      log_warn "Dieses Skript wurde speziell für Debian 13 (Trixie) entwickelt (erkannt: ${os_name})."
      log_warn "Starte mit --force, falls du dennoch auf diesem Debian-basierten System installieren möchtest."
      exit 1
    fi
  fi
}

# --- Systempakete installieren ---
install_system_packages() {
  log_info "Aktualisiere Paketlisten & installiere Systemabhängigkeiten..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gnupg \
    git \
    rsync \
    openssl \
    sqlite3 \
    ffmpeg \
    build-essential \
    python3 \
    pkg-config \
    libtool \
    autoconf \
    automake \
    libopus-dev \
    libsodium-dev
  log_ok "Systempakete (inkl. FFmpeg, sqlite3, libopus, libsodium & Build-Tools) installiert."
}

# --- Node.js 24 LTS installieren (Debian 13 Keyring-Methode ohne apt-key) ---
install_nodejs24() {
  local need_node="true"
  if command -v node >/dev/null 2>&1; then
    local current_major
    current_major="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
    if (( current_major >= 24 )); then
      log_ok "Node.js $(node -v) ist bereits installiert."
      need_node="false"
    else
      log_warn "Vorhandenes Node.js $(node -v) ist älter als 24 LTS – aktualisiere auf Node.js 24 LTS..."
    fi
  fi

  if [[ "${need_node}" == "true" ]]; then
    log_info "Richte offizielles NodeSource-Repository für Node.js 24 LTS ein..."
    install -d -m 0755 /etc/apt/keyrings
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
      | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    chmod 0644 /etc/apt/keyrings/nodesource.gpg

    # Eventuelle alte DEB822/List-Dateien bereinigen und NodeSource priorisieren
    rm -f /etc/apt/sources.list.d/nodesource.sources
    cat > /etc/apt/sources.list.d/nodesource.list <<'EOF'
deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main
EOF
    cat > /etc/apt/preferences.d/nodesource <<'EOF'
Package: nodejs
Pin: origin deb.nodesource.com
Pin-Priority: 1001
EOF

    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y --allow-downgrades nodejs
    hash -r
    log_ok "Node.js $(node -v) & npm $(npm -v) erfolgreich installiert."
  fi

  if ! node -e "import('node:sqlite').then(() => process.exit(0)).catch(() => process.exit(1))" 2>/dev/null; then
    log_err "Node.js unterstützt 'node:sqlite' nicht. Bitte Node.js 24 LTS verwenden."
    exit 1
  fi
  if ! command -v ffmpeg >/dev/null 2>&1; then
    log_err "FFmpeg wurde nicht im PATH gefunden."
    exit 1
  fi
  log_ok "Laufzeitprüfung bestanden: Node.js $(node -v), node:sqlite & FFmpeg bereit."
}

# --- Systembenutzer anlegen ---
ensure_service_user() {
  if ! id -u "${SERVICE_USER}" >/dev/null 2>&1; then
    log_info "Erstelle Systembenutzer '${SERVICE_USER}'..."
    useradd \
      --system \
      --home-dir "${INSTALL_DIR}" \
      --shell /usr/sbin/nologin \
      --comment "SonoraDeck Music Bot Service" \
      "${SERVICE_USER}"
    log_ok "Benutzer '${SERVICE_USER}' angelegt."
  else
    log_ok "Systembenutzer '${SERVICE_USER}' existiert bereits."
  fi
}

# --- Projektdateien & Datenbankverzeichnis bereitstellen (NIEMALS data/ oder .env überschreiben!) ---
deploy_project_files() {
  local script_dir
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

  mkdir -p "${INSTALL_DIR}"

  if [[ -f "${script_dir}/package.json" && -f "${script_dir}/server.ts" ]]; then
    local real_src real_dst
    real_src="$(realpath "${script_dir}")"
    real_dst="$(realpath "${INSTALL_DIR}")"
    if [[ "${real_src}" != "${real_dst}" ]]; then
      log_info "Synchronisiere Projektdateien nach ${INSTALL_DIR} (schütze data/ & .env)..."
      rsync -a --delete \
        --exclude '/data/' \
        --exclude '/data' \
        --exclude '/.env' \
        --exclude '/node_modules/' \
        --exclude '/dist/' \
        --exclude '/.git/' \
        "${real_src}/" "${real_dst}/"
      log_ok "Projektdateien erfolgreich synchronisiert."
    else
      log_ok "Projekt befindet sich bereits im Zielverzeichnis ${INSTALL_DIR}."
    fi
  elif [[ -n "${GIT_REPO}" ]]; then
    if [[ -d "${INSTALL_DIR}/.git" ]]; then
      log_info "Aktualisiere bestehendes Git-Repository in ${INSTALL_DIR}..."
      git -C "${INSTALL_DIR}" pull --ff-only
    else
      log_info "Klone Repository ${GIT_REPO} nach ${INSTALL_DIR}..."
      local tmp_clone
      tmp_clone="$(mktemp -d)"
      git clone --depth 1 "${GIT_REPO}" "${tmp_clone}"
      rsync -a \
        --exclude '/data/' \
        --exclude '/data' \
        --exclude '/.env' \
        "${tmp_clone}/" "${INSTALL_DIR}/"
      rm -rf "${tmp_clone}"
    fi
    log_ok "Projekt aus Git-Repository bereitgestellt."
  elif [[ -f "${INSTALL_DIR}/package.json" && -f "${INSTALL_DIR}/server.ts" ]]; then
    log_ok "Verwende vorhandene Projektdateien in ${INSTALL_DIR}."
  else
    log_err "Keine SonoraDeck-Quelldateien gefunden!"
    log_err "Starte install.sh entweder direkt im SonoraDeck-Ordner oder gib --repo <GIT-URL> an."
    exit 1
  fi

  # Optional: Firebase-Konfiguration importieren
  if [[ -n "${FIREBASE_CONFIG_IMPORT}" && -f "${FIREBASE_CONFIG_IMPORT}" ]]; then
    cp "${FIREBASE_CONFIG_IMPORT}" "${INSTALL_DIR}/firebase-applet-config.json"
    log_ok "firebase-applet-config.json importiert."
  fi

  # Datenbank- & Upload-Verzeichnis einrichten (auch wenn benutzerdefinierter DATA_DIR gewählt wurde)
  mkdir -p "${DATA_DIR}/uploads"
  local real_default_data real_custom_data
  real_default_data="$(realpath -m "${INSTALL_DIR}/data")"
  real_custom_data="$(realpath -m "${DATA_DIR}")"

  if [[ "${real_custom_data}" != "${real_default_data}" ]]; then
    if [[ -L "${INSTALL_DIR}/data" ]]; then
      ln -sfn "${real_custom_data}" "${INSTALL_DIR}/data"
    elif [[ -d "${INSTALL_DIR}/data" && -f "${INSTALL_DIR}/data/sonoradeck.sqlite" ]]; then
      log_warn "Bestehende Datenbank in ${INSTALL_DIR}/data gefunden – behalte diesen Pfad zum Schutz deiner Daten bei."
      DATA_DIR="${INSTALL_DIR}/data"
    else
      rmdir "${INSTALL_DIR}/data" 2>/dev/null || true
      if [[ ! -e "${INSTALL_DIR}/data" ]]; then
        ln -s "${real_custom_data}" "${INSTALL_DIR}/data"
      fi
    fi
  fi

  chown -R "${SERVICE_USER}:${SERVICE_USER}" "${INSTALL_DIR}" "${DATA_DIR}"
  chmod 0750 "${DATA_DIR}" "${DATA_DIR}/uploads"
  log_ok "Datenbankverzeichnis bereit: ${DATA_DIR}"
}

# --- Sicher einzelne .env-Variable setzen/aktualisieren ohne bestehende Secrets zu zerstören ---
upsert_env_var() {
  local file="$1"
  local key="$2"
  local value="$3"
  local escaped="${value//\\/\\\\}"
  escaped="${escaped//\"/\\\"}"

  if grep -q "^${key}=" "${file}" 2>/dev/null; then
    local tmp_env
    tmp_env="$(mktemp)"
    awk -v k="${key}" -v v="\"${escaped}\"" '
      BEGIN { replaced = 0 }
      index($0, k "=") == 1 { print k "=" v; replaced = 1; next }
      { print }
      END { if (!replaced) print k "=" v }
    ' "${file}" > "${tmp_env}"
    mv "${tmp_env}" "${file}"
  else
    printf '%s="%s"\n' "${key}" "${escaped}" >> "${file}"
  fi
}

# --- .env sicher anlegen / aktualisieren (bestehender SQLITE_ENCRYPTION_KEY wird NIEMALS überschrieben) ---
setup_env_file() {
  local env_file="${INSTALL_DIR}/.env"
  local detected_ip
  detected_ip="$(hostname -I 2>/dev/null | awk '{print $1}' || echo '127.0.0.1')"
  [[ -z "${detected_ip}" ]] && detected_ip="127.0.0.1"

  local default_url="http://${detected_ip}:${PORT}"
  if [[ "${USE_SSL}" == "true" && -n "${SSL_DOMAIN}" ]]; then
    default_url="https://${SSL_DOMAIN}"
  fi
  local final_app_url="${APP_URL:-${default_url}}"

  if [[ ! -f "${env_file}" ]]; then
    log_info "Erstelle neue ${env_file}..."
    local enc_key="${SQLITE_ENC_KEY_INPUT}"
    if [[ -z "${enc_key}" ]]; then
      enc_key="$(openssl rand -hex 32)"
    fi
    cat > "${env_file}" <<EOF
# SonoraDeck Produktionskonfiguration (automatisch durch install.sh erzeugt)
# Hinweis: NODE_ENV=production wird direkt im systemd-Dienst gesetzt (nicht in .env, um Vite-Warnungen zu vermeiden).
PORT="${PORT}"
APP_URL="${final_app_url}"

# AES-256-GCM Schlüssel zur Verschlüsselung der lokalen SQLite-Datenbank
# WICHTIG: Diesen Schlüssel niemals verlieren oder überschreiben!
SQLITE_ENCRYPTION_KEY="${enc_key}"
EOF
    log_ok "${env_file} wurde sicher erstellt."
  else
    log_ok "Bestehende ${env_file} erkannt – vorhandene Schlüssel bleiben geschützt."
    # NODE_ENV aus .env entfernen (wird sauber über systemd gesetzt; Vite 8 warnt sonst beim Build)
    if grep -q '^NODE_ENV=' "${env_file}"; then
      local tmp_clean
      tmp_clean="$(mktemp)"
      grep -v '^NODE_ENV=' "${env_file}" > "${tmp_clean}" || true
      mv "${tmp_clean}" "${env_file}"
    fi
    upsert_env_var "${env_file}" "PORT" "${PORT}"
    if [[ -n "${APP_URL}" ]]; then
      upsert_env_var "${env_file}" "APP_URL" "${final_app_url}"
    fi
    if ! grep -q '^SQLITE_ENCRYPTION_KEY=' "${env_file}"; then
      local fallback_key="${SQLITE_ENC_KEY_INPUT:-$(openssl rand -hex 32)}"
      upsert_env_var "${env_file}" "SQLITE_ENCRYPTION_KEY" "${fallback_key}"
    fi
  fi

  # Nur explizit neu eingegebene Bot-/API-Werte eintragen
  [[ -n "${DISCORD_BOT_TOKEN_INPUT}" ]]     && upsert_env_var "${env_file}" "DISCORD_BOT_TOKEN" "${DISCORD_BOT_TOKEN_INPUT}"
  [[ -n "${DISCORD_CLIENT_ID_INPUT}" ]]     && upsert_env_var "${env_file}" "DISCORD_CLIENT_ID" "${DISCORD_CLIENT_ID_INPUT}"
  [[ -n "${DISCORD_CLIENT_SECRET_INPUT}" ]] && upsert_env_var "${env_file}" "DISCORD_CLIENT_SECRET" "${DISCORD_CLIENT_SECRET_INPUT}"
  [[ -n "${SPOTIFY_CLIENT_ID_INPUT}" ]]     && upsert_env_var "${env_file}" "SPOTIFY_CLIENT_ID" "${SPOTIFY_CLIENT_ID_INPUT}"
  [[ -n "${SPOTIFY_CLIENT_SECRET_INPUT}" ]] && upsert_env_var "${env_file}" "SPOTIFY_CLIENT_SECRET" "${SPOTIFY_CLIENT_SECRET_INPUT}"
  [[ -n "${TS3_HOST_INPUT}" ]]              && upsert_env_var "${env_file}" "TS3_HOST" "${TS3_HOST_INPUT}"
  [[ -n "${TS3_PASSWORD_INPUT}" ]]          && upsert_env_var "${env_file}" "TS3_PASSWORD" "${TS3_PASSWORD_INPUT}"

  chown "${SERVICE_USER}:${SERVICE_USER}" "${env_file}"
  chmod 0600 "${env_file}"
}

# --- npm Abhängigkeiten installieren & Frontend bauen ---
install_and_build_app() {
  # Laufenden Dienst vor Update/Build sauber stoppen, damit keine Lock-Dateien blockieren
  if systemctl is-active --quiet "${SERVICE_NAME}.service" 2>/dev/null; then
    log_info "Stoppe laufenden Dienst '${SERVICE_NAME}' für sauberes Update..."
    systemctl stop "${SERVICE_NAME}.service" || true
  fi

  log_info "Installiere Node.js-Abhängigkeiten in ${INSTALL_DIR}..."
  if ! su -s /bin/bash "${SERVICE_USER}" -c "cd '${INSTALL_DIR}' && npm install --no-audit --no-fund"; then
    log_warn "Standard-npm-Auflösung meldete einen Peer-Konflikt – wiederhole mit --legacy-peer-deps..."
    su -s /bin/bash "${SERVICE_USER}" -c "cd '${INSTALL_DIR}' && npm install --no-audit --no-fund --legacy-peer-deps"
  fi

  log_info "Erstelle Produktions-Build (vite build --bypass-lock)..."
  su -s /bin/bash "${SERVICE_USER}" -c "cd '${INSTALL_DIR}' && ./node_modules/.bin/vite build --bypass-lock"

  if [[ ! -f "${INSTALL_DIR}/dist/index.html" ]]; then
    log_err "Produktions-Build fehlgeschlagen: ${INSTALL_DIR}/dist/index.html fehlt."
    exit 1
  fi
  if [[ ! -x "${INSTALL_DIR}/node_modules/.bin/tsx" ]]; then
    log_err "tsx-Binary nicht gefunden unter ${INSTALL_DIR}/node_modules/.bin/tsx."
    exit 1
  fi
  log_ok "Abhängigkeiten installiert & Produktions-Frontend erfolgreich gebaut."
}

# --- systemd-Dienst & Autostart einrichten ---
setup_systemd_service() {
  local service_file="/etc/systemd/system/${SERVICE_NAME}.service"
  log_info "Erstelle systemd-Dienst ${service_file}..."

  local rw_paths="${INSTALL_DIR}/data ${INSTALL_DIR}/.env"
  if [[ "$(realpath -m "${DATA_DIR}")" != "$(realpath -m "${INSTALL_DIR}/data")" ]]; then
    rw_paths="${rw_paths} ${DATA_DIR}"
  fi

  cat > "${service_file}" <<EOF
[Unit]
Description=SonoraDeck Multi-Server Discord & TeamSpeak 3 Music Bot
Documentation=file://${INSTALL_DIR}/README.md
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
WorkingDirectory=${INSTALL_DIR}
EnvironmentFile=${INSTALL_DIR}/.env
Environment=NODE_ENV=production
ExecStart=${INSTALL_DIR}/node_modules/.bin/tsx ${INSTALL_DIR}/server.ts

# Automatischer Neustart bei Absturz
Restart=always
RestartSec=5
StartLimitIntervalSec=60
StartLimitBurst=10

# Sauberes Herunterfahren (SQLite WAL-Checkpoint & Discord-Disconnect)
KillSignal=SIGTERM
TimeoutStopSec=15

# Ressourcen & Journal-Logging
LimitNOFILE=65535
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${SERVICE_NAME}

# systemd Sicherheits-Härtung
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
ReadWritePaths=${rw_paths}

[Install]
WantedBy=multi-user.target
EOF

  chmod 0644 "${service_file}"
  systemctl daemon-reload
  systemctl enable "${SERVICE_NAME}.service"
  systemctl restart "${SERVICE_NAME}.service"
  log_ok "systemd-Dienst '${SERVICE_NAME}' aktiviert (Autostart aktiv) und gestartet."
}

# --- Tägliches WAL-sicheres SQLite-Backup (systemd timer) ---
setup_backup_timer() {
  if [[ "${BACKUP_ENABLED}" != "true" ]]; then
    return 0
  fi

  log_info "Richte tägliches SQLite-Online-Backup nach ${BACKUP_DIR} ein..."
  mkdir -p "${BACKUP_DIR}"
  chown "${SERVICE_USER}:${SERVICE_USER}" "${BACKUP_DIR}"
  chmod 0750 "${BACKUP_DIR}"

  local backup_script="/usr/local/bin/${SERVICE_NAME}-backup.sh"
  cat > "${backup_script}" <<EOF
#!/usr/bin/env bash
set -euo pipefail
DB_FILE="${DATA_DIR}/sonoradeck.sqlite"
DEST_DIR="${BACKUP_DIR}"
STAMP="\$(date +%Y%m%d-%H%M%S)"
mkdir -p "\${DEST_DIR}"
if [[ -f "\${DB_FILE}" ]]; then
  sqlite3 "\${DB_FILE}" ".backup '\${DEST_DIR}/sonoradeck-\${STAMP}.sqlite'"
  chmod 0600 "\${DEST_DIR}/sonoradeck-\${STAMP}.sqlite"
fi
if [[ -f "${DATA_DIR}/.db.key" && ! -f "\${DEST_DIR}/db.key.bak" ]]; then
  cp "${DATA_DIR}/.db.key" "\${DEST_DIR}/db.key.bak"
  chmod 0600 "\${DEST_DIR}/db.key.bak"
fi
# Behalte die letzten 14 Tage
find "\${DEST_DIR}" -maxdepth 1 -name 'sonoradeck-*.sqlite' -type f -mtime +14 -delete
EOF
  chmod 0750 "${backup_script}"
  chown "${SERVICE_USER}:${SERVICE_USER}" "${backup_script}"

  cat > "/etc/systemd/system/${SERVICE_NAME}-backup.service" <<EOF
[Unit]
Description=SonoraDeck Daily SQLite Online Backup

[Service]
Type=oneshot
User=${SERVICE_USER}
Group=${SERVICE_USER}
ExecStart=${backup_script}
EOF

  cat > "/etc/systemd/system/${SERVICE_NAME}-backup.timer" <<EOF
[Unit]
Description=Run SonoraDeck Daily SQLite Backup at 04:00

[Timer]
OnCalendar=*-*-* 04:00:00
RandomizedDelaySec=10m
Persistent=true

[Install]
WantedBy=timers.target
EOF

  systemctl daemon-reload
  systemctl enable --now "${SERVICE_NAME}-backup.timer"
  log_ok "Täglicher Backup-Timer '${SERVICE_NAME}-backup.timer' aktiviert (04:00 Uhr, 14 Tage Aufbewahrung)."
}

# --- Nginx Konfiguration prüfen, Altkonfigurations-Fehler beheben & sauber starten ---
validate_and_reload_nginx() {
  local test_out=""
  local attempt=0
  local tried_brotli_pkg="false"

  while (( attempt < 5 )); do
    attempt=$((attempt + 1))
    if test_out="$(nginx -t 2>&1)"; then
      break
    fi

    if echo "${test_out}" | grep -qi 'unknown directive "brotli"' && [[ "${tried_brotli_pkg}" == "false" ]]; then
      tried_brotli_pkg="true"
      log_warn "Vorhandene Nginx-Konfiguration nutzt 'brotli', aber das Modul fehlt – installiere libnginx-mod-http-brotli..."
      apt-get install -y --no-install-recommends libnginx-mod-http-brotli >/dev/null 2>&1 || true
      continue
    fi

    local bad_conf
    bad_conf="$(echo "${test_out}" | sed -n 's/.* in \(\/etc\/nginx\/conf\.d\/[^:]*\.conf\):.*/\1/p' | head -n 1)"
    if [[ -n "${bad_conf}" && -f "${bad_conf}" ]]; then
      log_warn "Fehlerhafte/doppelte Nginx-Altkonfiguration erkannt (${bad_conf}) – deaktiviere als ${bad_conf}.disabled..."
      mv "${bad_conf}" "${bad_conf}.disabled"
      continue
    fi

    echo "${test_out}" >&2
    log_err "Nginx-Konfigurationstest fehlgeschlagen. Bitte prüfe die obige Fehlermeldung."
    exit 1
  done

  nginx -t
  systemctl enable nginx >/dev/null 2>&1 || true

  if ! systemctl reload-or-restart nginx; then
    local err_log
    err_log="$(journalctl -u nginx -n 20 --no-pager 2>&1 || true)"

    # Falls IPv6 auf dem Server deaktiviert ist, listen [::]: Zeilen entfernen und neu starten
    if echo "${err_log}" | grep -qiE '\[::\]|Cannot assign requested address|Address family not supported'; then
      log_warn "IPv6-Bindung für Nginx fehlgeschlagen – wechsle auf reines IPv4 und starte Nginx neu..."
      sed -i '/listen \[::\]:/d' "/etc/nginx/sites-available/${SERVICE_NAME}.conf" 2>/dev/null || true
      if systemctl restart nginx; then
        return 0
      fi
    fi

    log_err "Nginx konnte nicht gestartet werden!"
    echo -e "${YELLOW}--- Letzte Nginx-Fehlermeldungen ---${NC}" >&2
    echo "${err_log}" >&2
    echo -e "${YELLOW}--- Belegte Ports 80 / 443 ---${NC}" >&2
    ss -tulpn 2>/dev/null | grep -E ':(80|443)\b' >&2 || true
    log_warn "Falls ein anderer Webserver (z. B. Apache2 oder Caddy) Port 80/443 belegt:"
    log_warn "  - Entweder anderen Webserver stoppen (z. B. 'sudo systemctl disable --now apache2'),"
    log_warn "  - oder SonoraDeck über deinen vorhandenen Webserver auf 127.0.0.1:${PORT} weiterleiten."
    exit 1
  fi
}

# --- SSL / HTTPS Reverse Proxy einrichten (Certbot+Nginx, Caddy, Custom oder Plesk) ---
setup_ssl_reverse_proxy() {
  if [[ "${USE_SSL}" != "true" ]]; then
    return 0
  fi

  # Sicherheitsnetz: Auf Plesk-Servern niemals Standalone-Nginx/Certbot gegen Plesk starten!
  if is_plesk_installed && [[ "${SSL_MODE}" != "plesk" ]]; then
    log_warn "Plesk erkannt: wechsle automatisch in den sicheren Plesk-Modus, damit Plesk/Apache2 nicht gestört werden."
    SSL_MODE="plesk"
  fi

  if [[ "${SSL_MODE}" == "plesk" ]]; then
    log_info "Plesk-Modus aktiv: Richte Domain, Reverse Proxy & Let's Encrypt vollautomatisch in Plesk ein..."
    # Eventuelle Reste eines vorherigen Standalone-Nginx-Versuchs sauber entfernen & Plesk-Dateien wiederherstellen
    rm -f "/etc/nginx/sites-enabled/${SERVICE_NAME}.conf" "/etc/nginx/sites-available/${SERVICE_NAME}.conf"
    [[ -f /etc/nginx/conf.d/brotli.conf.disabled && ! -f /etc/nginx/conf.d/brotli.conf ]] && mv /etc/nginx/conf.d/brotli.conf.disabled /etc/nginx/conf.d/brotli.conf
    [[ -f /etc/nginx/conf.d/ssl.conf.disabled && ! -f /etc/nginx/conf.d/ssl.conf ]] && mv /etc/nginx/conf.d/ssl.conf.disabled /etc/nginx/conf.d/ssl.conf

    if ! command -v plesk >/dev/null 2>&1; then
      log_err "Plesk CLI ('plesk') wurde nicht im PATH gefunden."
      exit 1
    fi

    local plesk_conf_dir="/var/www/vhosts/system/${SSL_DOMAIN}/conf"

    # 1. Domain oder Subdomain automatisch in Plesk anlegen, falls noch nicht vorhanden
    if [[ ! -d "${plesk_conf_dir}" ]]; then
      log_info "Domain '${SSL_DOMAIN}' existiert noch nicht in Plesk – lege sie automatisch an..."
      local sub_prefix="${SSL_DOMAIN%%.*}"
      local parent_domain="${SSL_DOMAIN#*.}"

      if [[ "${parent_domain}" == *.* ]] && plesk bin domain --info "${parent_domain}" >/dev/null 2>&1; then
        log_info "Übergeordnete Domain '${parent_domain}' in Plesk gefunden – erstelle Subdomain '${SSL_DOMAIN}'..."
        plesk bin subdomain --create "${sub_prefix}" -domain "${parent_domain}" -www-root "/${SSL_DOMAIN}" -ssl true
      else
        log_info "Erstelle neues Plesk-Abonnement / neue Domain '${SSL_DOMAIN}'..."
        local plesk_ip
        plesk_ip="$(plesk bin ipmanage --ip_list 2>/dev/null | awk 'NR>1 {gsub(/\/.*/, "", $2); if ($2 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) { print $2; exit }}')"
        [[ -z "${plesk_ip}" ]] && plesk_ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
        local plesk_login="sd$(echo "${SSL_DOMAIN}" | tr -cd 'a-z0-9' | head -c 10)"
        local plesk_pass
        plesk_pass="$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 14)Aa1!"

        if ! plesk bin subscription --create "${SSL_DOMAIN}" -owner admin -service-plan "Default Domain" -ip "${plesk_ip}" -login "${plesk_login}" -passwd "${plesk_pass}" 2>/dev/null; then
          plesk bin subscription --create "${SSL_DOMAIN}" -owner admin -ip "${plesk_ip}" -login "${plesk_login}" -passwd "${plesk_pass}"
        fi
      fi
      log_ok "Domain '${SSL_DOMAIN}' erfolgreich in Plesk angelegt."
    else
      log_ok "Domain '${SSL_DOMAIN}' ist bereits in Plesk vorhanden."
    fi

    # Sicherstellen, dass das conf-Verzeichnis existiert
    if [[ ! -d "${plesk_conf_dir}" ]]; then
      plesk sbin httpdmng --reconfigure-domain "${SSL_DOMAIN}" >/dev/null 2>&1 || true
      mkdir -p "${plesk_conf_dir}"
    fi

    # 2. Prüfen, ob Plesk aktuell im Nginx-Proxy-Modus oder direkt mit Apache2 läuft
    local plesk_nginx_enabled="false"
    if plesk sbin nginxmng -s 2>/dev/null | grep -qi "Enabled"; then
      if systemctl is-active --quiet nginx 2>/dev/null; then
        plesk_nginx_enabled="true"
      fi
    fi

    # 3. Proxy- & WebSocket-Regeln direkt in die Plesk-VHost-Konfiguration schreiben
    if [[ "${plesk_nginx_enabled}" == "true" ]]; then
      log_info "Plesk Nginx-Proxy aktiv – schreibe ${plesk_conf_dir}/vhost_nginx.conf..."
      cat > "${plesk_conf_dir}/vhost_nginx.conf" <<EOF
# Automatisch von SonoraDeck install.sh erzeugt
client_max_body_size 256M;

location ^~ /.well-known/acme-challenge/ {
    default_type "text/plain";
}

location / {
    proxy_pass http://127.0.0.1:${PORT};
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}
EOF
      chmod 0644 "${plesk_conf_dir}/vhost_nginx.conf"
    else
      log_info "Plesk Apache2 aktiv – aktiviere Apache Proxy/WebSocket-Module & schreibe vhost.conf + vhost_ssl.conf..."
      if command -v a2enmod >/dev/null 2>&1; then
        a2enmod proxy proxy_http proxy_wstunnel rewrite headers >/dev/null 2>&1 || true
      fi

      local apache_proxy_rules
      apache_proxy_rules=$(cat <<EOF
# Automatisch von SonoraDeck install.sh erzeugt
ProxyPass /.well-known/acme-challenge/ !
ProxyPreserveHost On
ProxyRequests Off
RewriteEngine On
RewriteCond %{REQUEST_URI} !^/\.well-known/acme-challenge/
RewriteCond %{HTTP:Upgrade} =websocket [NC]
RewriteRule ^/(.*)$ ws://127.0.0.1:${PORT}/\$1 [P,L]
ProxyPass / http://127.0.0.1:${PORT}/ flushpackets=on
ProxyPassReverse / http://127.0.0.1:${PORT}/
EOF
)
      printf '%s\n' "${apache_proxy_rules}" > "${plesk_conf_dir}/vhost.conf"
      printf '%s\n' "${apache_proxy_rules}" > "${plesk_conf_dir}/vhost_ssl.conf"
      chmod 0644 "${plesk_conf_dir}/vhost.conf" "${plesk_conf_dir}/vhost_ssl.conf"

      # Apache2 einmal sauber neu laden/starten, damit neu aktivierte proxy_wstunnel/proxy_http Module aktiv sind
      systemctl restart apache2 >/dev/null 2>&1 || systemctl reload apache2 >/dev/null 2>&1 || true
    fi

    # 4. Plesk-VHost neu generieren (bindet vhost.conf & vhost_ssl.conf ein)
    log_info "Übernehme Konfiguration in Plesk (httpdmng --reconfigure-domain ${SSL_DOMAIN})..."
    plesk sbin httpdmng --reconfigure-domain "${SSL_DOMAIN}" || plesk repair web "${SSL_DOMAIN}" -y || true

    # 5. Let's-Encrypt SSL-Zertifikat automatisch über Plesk anfordern
    if [[ -n "${SSL_EMAIL}" ]]; then
      log_info "Fordere Let's-Encrypt SSL-Zertifikat über Plesk für ${SSL_DOMAIN} an..."
      if plesk ext letsencrypt -d "${SSL_DOMAIN}" -m "${SSL_EMAIL}"; then
        log_ok "Plesk Let's-Encrypt Zertifikat für https://${SSL_DOMAIN} erfolgreich ausgestellt!"
      elif plesk ext sslit --certificate -issue -domain "${SSL_DOMAIN}" -registrationEmail "${SSL_EMAIL}"; then
        log_ok "Plesk SSL It! Zertifikat für https://${SSL_DOMAIN} erfolgreich ausgestellt!"
      else
        log_warn "Plesk Let's Encrypt meldete eine Warnung (evtl. Zertifikat bereits aktiv oder DNS-Check fehlgeschlagen)."
      fi
    fi

    # 6. SSL & dauerhafte HTTPS-Weiterleitung aktivieren + VHost final neu laden
    plesk bin site --update "${SSL_DOMAIN}" -ssl true -ssl-redirect true >/dev/null 2>&1 || true
    plesk sbin httpdmng --reconfigure-domain "${SSL_DOMAIN}" >/dev/null 2>&1 || true
    systemctl reload apache2 >/dev/null 2>&1 || true
    [[ "${plesk_nginx_enabled}" == "true" ]] && systemctl reload nginx >/dev/null 2>&1 || true

    # 7. Direkt testen, ob https://${SSL_DOMAIN}/api/health SonoraDeck ausliefert!
    if curl -sk --max-time 8 "https://${SSL_DOMAIN}/api/health" 2>/dev/null | grep -q '"sqliteReady"'; then
      log_ok "Live-Prüfung bestanden: https://${SSL_DOMAIN} liefert SonoraDeck erfolgreich über HTTPS aus!"
    else
      log_warn "Plesk wurde konfiguriert, aber https://${SSL_DOMAIN}/api/health antwortete noch nicht direkt mit SonoraDeck."
      log_warn "Prüfe kurz mit: curl -sk https://${SSL_DOMAIN}/api/health"
    fi

    PLESK_AUTO_CONFIGURED="true"
    return 0
  fi

  export DEBIAN_FRONTEND=noninteractive

  if [[ "${SSL_MODE}" == "caddy" ]]; then
    log_info "Installiere & konfiguriere Caddy mit Let's Encrypt (${SSL_DOMAIN}, ${SSL_EMAIL})..."
    apt-get install -y --no-install-recommends caddy

    cat > /etc/caddy/Caddyfile <<EOF
{
    email ${SSL_EMAIL}
}

${SSL_DOMAIN} {
    encode gzip zstd
    reverse_proxy 127.0.0.1:${PORT} {
        flush_interval -1
    }
}
EOF

    systemctl enable caddy
    systemctl reload-or-restart caddy
    log_ok "Caddy mit automatischem Let's-Encrypt-SSL für https://${SSL_DOMAIN} eingerichtet."
    return 0
  fi

  # Nginx-basierte Einrichtung (certbot oder custom)
  log_info "Installiere Nginx & SSL-Komponenten..."
  if [[ "${SSL_MODE}" == "certbot" ]]; then
    apt-get install -y --no-install-recommends nginx certbot python3-certbot-nginx
  else
    apt-get install -y --no-install-recommends nginx
  fi

  local nginx_avail="/etc/nginx/sites-available/${SERVICE_NAME}.conf"
  local nginx_enabled="/etc/nginx/sites-enabled/${SERVICE_NAME}.conf"
  local ipv6_listen_80=""
  local ipv6_listen_443=""
  if [[ -f /proc/net/if_inet6 ]]; then
    ipv6_listen_80="    listen [::]:80;"
    ipv6_listen_443="    listen [::]:443 ssl http2;"
  fi

  if [[ "${SSL_MODE}" == "certbot" ]]; then
    # HTTP-VHost erstellen, dann automatisch von Certbot auf HTTPS + Redirect upgraden lassen
    cat > "${nginx_avail}" <<EOF
server {
    listen 80;
${ipv6_listen_80}
    server_name ${SSL_DOMAIN};

    client_max_body_size 256M;

    location / {
        proxy_pass http://127.0.0.1:${PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;

        # WebSockets & Live-Audio-Streaming ohne Verzögerung
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
EOF
    ln -sf "${nginx_avail}" "${nginx_enabled}"
    validate_and_reload_nginx

    log_info "Fordere Let's-Encrypt SSL-Zertifikat für ${SSL_DOMAIN} an (E-Mail: ${SSL_EMAIL})..."
    if certbot --nginx --non-interactive --agree-tos --email "${SSL_EMAIL}" -d "${SSL_DOMAIN}" --redirect; then
      systemctl enable --now certbot.timer 2>/dev/null || true
      log_ok "Let's-Encrypt SSL-Zertifikat für https://${SSL_DOMAIN} erfolgreich ausgestellt & Auto-Renewal aktiviert!"
    else
      log_warn "Certbot konnte das Zertifikat noch nicht ausstellen (prüfe DNS A/AAAA-Record & Port 80/443)."
      log_warn "Sobald DNS auf diesen Server zeigt, einfach nachholen mit:"
      log_warn "  sudo certbot --nginx --email ${SSL_EMAIL} -d ${SSL_DOMAIN} --redirect"
    fi
  else
    # Eigenes bestehendes SSL-Zertifikat
    cat > "${nginx_avail}" <<EOF
server {
    listen 80;
${ipv6_listen_80}
    server_name ${SSL_DOMAIN};
    return 301 https://\$host\$request_uri;
}

server {
    listen 443 ssl http2;
${ipv6_listen_443}
    server_name ${SSL_DOMAIN};

    ssl_certificate     ${SSL_CERT_PATH};
    ssl_certificate_key ${SSL_KEY_PATH};
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         HIGH:!aNULL:!MD5;
    ssl_prefer_server_ciphers on;
    ssl_session_cache   shared:SSL:10m;
    ssl_session_timeout 1d;

    client_max_body_size 256M;

    location / {
        proxy_pass http://127.0.0.1:${PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;

        # WebSockets & Live-Audio-Streaming ohne Verzögerung
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
EOF
    ln -sf "${nginx_avail}" "${nginx_enabled}"
    validate_and_reload_nginx
    log_ok "Nginx mit eigenem SSL-Zertifikat für https://${SSL_DOMAIN} eingerichtet."
  fi
}

# --- Optional: UFW Firewall freigeben ---
configure_firewall_if_active() {
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    if [[ "${USE_SSL}" == "true" ]]; then
      log_info "UFW aktiv: öffne Ports 80/tcp und 443/tcp für HTTPS/SSL..."
      ufw allow 80/tcp >/dev/null || true
      ufw allow 443/tcp >/dev/null || true
    else
      log_info "UFW aktiv: öffne Port ${PORT}/tcp für SonoraDeck..."
      ufw allow "${PORT}/tcp" >/dev/null || true
    fi
    log_ok "Firewall-Regeln aktualisiert."
  fi
}

# --- Health-Check nach dem Start ---
verify_running_service() {
  log_info "Warte auf SonoraDeck Health-Check (http://127.0.0.1:${PORT}/api/health)..."
  local ok="false"
  for _ in $(seq 1 25); do
    if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
      ok="true"
      break
    fi
    sleep 1
  done

  if [[ "${ok}" == "true" ]]; then
    log_ok "SonoraDeck läuft und antwortet auf /api/health!"
  else
    log_warn "Dienst wurde gestartet, antwortet aber noch nicht auf Port ${PORT}."
    log_warn "Prüfe die Logs mit: journalctl -u ${SERVICE_NAME} -n 50 --no-pager"
  fi
}

# --- Zusammenfassung ausgeben ---
print_summary() {
  local detected_ip
  detected_ip="$(hostname -I 2>/dev/null | awk '{print $1}' || echo '127.0.0.1')"
  [[ -z "${detected_ip}" ]] && detected_ip="127.0.0.1"

  local display_url="http://${detected_ip}:${PORT}"
  if [[ "${USE_SSL}" == "true" && -n "${SSL_DOMAIN}" ]]; then
    display_url="https://${SSL_DOMAIN}"
  elif [[ -n "${APP_URL}" ]]; then
    display_url="${APP_URL}"
  fi

  echo ""
  echo -e "${GREEN}${BOLD}======================================================================${NC}"
  echo -e "${GREEN}${BOLD}  SonoraDeck Installation auf Debian 13 erfolgreich abgeschlossen!${NC}"
  echo -e "${GREEN}${BOLD}======================================================================${NC}"
  echo -e "  ${BOLD}Webinterface:${NC}      ${display_url}"
  echo -e "  ${BOLD}Discord Callback:${NC}  ${display_url}/auth/discord/callback"
  echo -e "  ${BOLD}Health-Check:${NC}      http://127.0.0.1:${PORT}/api/health"
  echo -e "  ${BOLD}Install-Ordner:${NC}    ${INSTALL_DIR}"
  echo -e "  ${BOLD}SQLite Datenbank:${NC}  ${DATA_DIR}/sonoradeck.sqlite"
  echo -e "  ${BOLD}Konfiguration:${NC}     ${INSTALL_DIR}/.env"
  if [[ "${USE_SSL}" == "true" ]]; then
    echo -e "  ${BOLD}SSL / HTTPS:${NC}       Aktiv (${SSL_MODE}) für ${SSL_DOMAIN}"
  fi
  if [[ "${BACKUP_ENABLED}" == "true" ]]; then
    echo -e "  ${BOLD}Auto-Backups:${NC}      Täglich 04:00 Uhr -> ${BACKUP_DIR}"
  fi
  echo -e "  ${BOLD}systemd-Dienst:${NC}    ${SERVICE_NAME}.service (Autostart: aktiviert)"
  echo ""
  echo -e "  ${BOLD}Wichtige Befehle:${NC}"
  echo -e "    Status prüfen:     ${BLUE}systemctl status ${SERVICE_NAME}${NC}"
  echo -e "    Live-Logs:         ${BLUE}journalctl -u ${SERVICE_NAME} -f${NC}"
  echo -e "    Neu starten:       ${BLUE}systemctl restart ${SERVICE_NAME}${NC}"
  echo -e "    Stoppen:           ${BLUE}systemctl stop ${SERVICE_NAME}${NC}"
  if [[ "${SSL_MODE}" == "plesk" ]]; then
    echo ""
    if [[ "${PLESK_AUTO_CONFIGURED}" == "true" ]]; then
      echo -e "  ${GREEN}${BOLD}Plesk Einrichtung: Automatisch abgeschlossen!${NC}"
      echo -e "    Reverse Proxy (127.0.0.1:${PORT}), WebSockets & Let's Encrypt wurden direkt in Plesk für ${BOLD}${SSL_DOMAIN}${NC} aktiviert."
    else
      echo -e "  ${CYAN}${BOLD}Plesk Hinweis:${NC}"
      echo -e "    Lege die Domain ${BOLD}${SSL_DOMAIN}${NC} einmalig in Plesk an und führe dann erneut ${BLUE}sudo ./install.sh${NC} aus,"
      echo -e "    damit Reverse Proxy & Let's Encrypt vollautomatisch eingetragen werden."
    fi
  fi
  echo ""
  echo -e "  ${YELLOW}Wichtig für Updates & Backups:${NC}"
  echo -e "    Sichere regelmäßig ${BOLD}${DATA_DIR}/${NC} und ${BOLD}${INSTALL_DIR}/.env${NC}."
  echo -e "    Erneutes Ausführen von install.sh aktualisiert die App und behält alle Einstellungen."
  echo -e "${GREEN}${BOLD}======================================================================${NC}"
}

# --- Hauptablauf ---
main() {
  echo -e "${BOLD}Starte SonoraDeck Einrichtung für Debian 13 (Trixie)...${NC}"
  check_os
  run_interactive_wizard
  validate_configuration
  install_system_packages
  install_nodejs24
  ensure_service_user
  deploy_project_files
  setup_env_file
  install_and_build_app
  setup_systemd_service
  setup_backup_timer
  setup_ssl_reverse_proxy
  configure_firewall_if_active
  verify_running_service
  print_summary
}

main "$@"
