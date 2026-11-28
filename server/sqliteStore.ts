import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const DB_PATH = path.join(DATA_DIR, 'sonoradeck.sqlite');
const KEY_PATH = path.join(DATA_DIR, '.db.key');

const DEFAULT_ALLOWED_PLATFORMS = [
  'youtube',
  'soundcloud',
  'spotify',
  'twitch',
  'bandcamp',
  'mixcloud',
  'vimeo',
  'tiktok',
  'dailymotion',
  'radio',
  'direct',
  'other',
];

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Server-side 32-byte key for AES-256-GCM encryption of sensitive credentials at rest in SQLite
function loadOrCreateEncryptionKey(): Buffer {
  const envKey = process.env.SQLITE_ENCRYPTION_KEY;
  if (envKey && envKey.trim().length >= 16) {
    return crypto.createHash('sha256').update(envKey.trim()).digest();
  }
  if (fs.existsSync(KEY_PATH)) {
    try {
      fs.chmodSync(KEY_PATH, 0o600);
    } catch {
      // ignore chmod failures on restricted filesystems
    }
    const existing = fs.readFileSync(KEY_PATH, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(existing)) {
      return Buffer.from(existing, 'hex');
    }
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(KEY_PATH, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

const ENCRYPTION_KEY = loadOrCreateEncryptionKey();

export function signMediaToken(mediaId: string, expUnixSec: number): string {
  return crypto
    .createHmac('sha256', ENCRYPTION_KEY)
    .update(`${mediaId}:${expUnixSec}`)
    .digest('hex');
}

export function verifyMediaToken(mediaId: string, expUnixSec: number, sig: string): boolean {
  if (!sig || !Number.isFinite(expUnixSec) || expUnixSec < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const expected = signMediaToken(mediaId, expUnixSec);
  if (sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

function encryptSecret(plain: string): string {
  const trimmed = plain.trim();
  if (!trimmed) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSecret(encoded: string): string {
  if (!encoded) return '';
  const parts = encoded.split(':');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const data = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function maskHint(plain: string): string {
  if (!plain) return '';
  if (plain.length <= 6) return '••••••';
  return `${plain.slice(0, 3)}••••${plain.slice(-4)}`;
}

// Initialize SQLite Database with WAL mode, busy_timeout & normalized tables
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA temp_store = MEMORY;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS setup_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    setup_completed INTEGER NOT NULL DEFAULT 0,
    platform_mode TEXT NOT NULL DEFAULT 'both',
    updated_by_uid TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS discord_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 1,
    bot_nickname TEXT NOT NULL DEFAULT 'SonoraDeck Discord',
    client_id TEXT NOT NULL DEFAULT '',
    guild_id TEXT NOT NULL DEFAULT '',
    voice_channel_id TEXT NOT NULL DEFAULT '',
    server_label TEXT NOT NULL DEFAULT 'Haupt-Discord-Server',
    channel_label TEXT NOT NULL DEFAULT 'Musik-Lounge',
    encrypted_token TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ts3_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 1,
    bot_nickname TEXT NOT NULL DEFAULT 'SonoraDeck TS3',
    host TEXT NOT NULL DEFAULT '',
    query_port INTEGER NOT NULL DEFAULT 10011,
    server_port INTEGER NOT NULL DEFAULT 9987,
    username TEXT NOT NULL DEFAULT 'serveradmin',
    encrypted_password TEXT NOT NULL DEFAULT '',
    channel_id TEXT NOT NULL DEFAULT '',
    audiobot_url TEXT NOT NULL DEFAULT '',
    server_label TEXT NOT NULL DEFAULT 'TeamSpeak 3 Hauptserver',
    channel_label TEXT NOT NULL DEFAULT 'Musik-Channel',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS media_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    default_volume INTEGER NOT NULL DEFAULT 72,
    max_queue_length INTEGER NOT NULL DEFAULT 100,
    vote_skip_ratio REAL NOT NULL DEFAULT 0.5,
    auto_disconnect_min INTEGER NOT NULL DEFAULT 10,
    allow_listener_requests INTEGER NOT NULL DEFAULT 1,
    allowed_platforms_json TEXT NOT NULL,
    encrypted_worker_secret TEXT NOT NULL DEFAULT '',
    spotify_client_id TEXT NOT NULL DEFAULT '',
    encrypted_spotify_secret TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS uploaded_media (
    id TEXT PRIMARY KEY,
    stored_filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL DEFAULT '',
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    uploaded_by_uid TEXT NOT NULL,
    uploaded_by_name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS managed_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('discord', 'ts3')),
    enabled INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER NOT NULL DEFAULT 0,
    guild_id TEXT NOT NULL DEFAULT '',
    voice_channel_id TEXT NOT NULL DEFAULT '',
    channel_label TEXT NOT NULL DEFAULT '',
    ts3_host TEXT NOT NULL DEFAULT '',
    ts3_query_port INTEGER NOT NULL DEFAULT 10011,
    ts3_server_port INTEGER NOT NULL DEFAULT 9987,
    ts3_username TEXT NOT NULL DEFAULT 'serveradmin',
    encrypted_ts3_password TEXT NOT NULL DEFAULT '',
    ts3_channel_id TEXT NOT NULL DEFAULT '',
    ts3_audiobot_url TEXT NOT NULL DEFAULT '',
    bot_nickname TEXT NOT NULL DEFAULT '',
    command_prefix TEXT NOT NULL DEFAULT '!',
    dj_discord_role_id TEXT NOT NULL DEFAULT '',
    mod_discord_role_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bot_commands (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'playback',
    is_builtin INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    allowed_roles_json TEXT NOT NULL,
    allowed_discord_role_ids_json TEXT NOT NULL DEFAULT '[]',
    cooldown_sec INTEGER NOT NULL DEFAULT 0,
    platforms_json TEXT NOT NULL,
    custom_action TEXT NOT NULL DEFAULT 'reply',
    custom_payload TEXT NOT NULL DEFAULT '',
    usage_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS global_owners (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    uid TEXT NOT NULL DEFAULT '',
    discord_user_id TEXT NOT NULL DEFAULT '',
    is_primary INTEGER NOT NULL DEFAULT 0,
    added_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS server_memberships (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES managed_servers(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'dj', 'moderator')),
    label TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    uid TEXT NOT NULL DEFAULT '',
    discord_user_id TEXT NOT NULL DEFAULT '',
    ts3_uid TEXT NOT NULL DEFAULT '',
    added_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_server_memberships_server ON server_memberships(server_id);
  CREATE INDEX IF NOT EXISTS idx_server_memberships_discord ON server_memberships(discord_user_id);

  CREATE TABLE IF NOT EXISTS web_user_directory (
    uid TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    global_role TEXT NOT NULL DEFAULT 'listener',
    status TEXT NOT NULL DEFAULT 'active',
    last_seen_at TEXT NOT NULL
  );
`);

// Safe column migration for existing SQLite databases created before Spotify fields existed
const mediaCols = db.prepare('PRAGMA table_info(media_settings)').all() as Array<{ name?: string }>;
const mediaColNames = new Set(mediaCols.map((c) => String(c.name || '')));
if (!mediaColNames.has('spotify_client_id')) {
  db.exec(`ALTER TABLE media_settings ADD COLUMN spotify_client_id TEXT NOT NULL DEFAULT ''`);
}
if (!mediaColNames.has('encrypted_spotify_secret')) {
  db.exec(`ALTER TABLE media_settings ADD COLUMN encrypted_spotify_secret TEXT NOT NULL DEFAULT ''`);
}

// Safe column migration for Discord OAuth2 Client Secret (stored AES-256-GCM encrypted in SQLite)
const discordCols = db.prepare('PRAGMA table_info(discord_config)').all() as Array<{ name?: string }>;
const discordColNames = new Set(discordCols.map((c) => String(c.name || '')));
if (!discordColNames.has('encrypted_oauth_secret')) {
  db.exec(`ALTER TABLE discord_config ADD COLUMN encrypted_oauth_secret TEXT NOT NULL DEFAULT ''`);
}

// Safe column migration for managed_servers public-server & multi-owner features
const srvCols = db.prepare('PRAGMA table_info(managed_servers)').all() as Array<{ name?: string }>;
const srvColNames = new Set(srvCols.map((c) => String(c.name || '')));
const serverMigrations: Array<[string, string]> = [
  ['is_public', 'INTEGER NOT NULL DEFAULT 1'],
  ['owner_discord_id', "TEXT NOT NULL DEFAULT ''"],
  ['admin_discord_role_id', "TEXT NOT NULL DEFAULT ''"],
  ['dj_only_mode', 'INTEGER NOT NULL DEFAULT 0'],
  ['stay_247', 'INTEGER NOT NULL DEFAULT 0'],
  ['auto_disconnect_min', 'INTEGER NOT NULL DEFAULT 10'],
  ['max_volume', 'INTEGER NOT NULL DEFAULT 100'],
  ['max_track_duration_min', 'INTEGER NOT NULL DEFAULT 0'],
  ['max_tracks_per_user', 'INTEGER NOT NULL DEFAULT 0'],
  ['request_channel_id', "TEXT NOT NULL DEFAULT ''"],
  ['same_voice_channel_only', 'INTEGER NOT NULL DEFAULT 1'],
  ['announce_now_playing', 'INTEGER NOT NULL DEFAULT 1'],
  ['blacklisted_terms_json', "TEXT NOT NULL DEFAULT '[]'"],
];
for (const [colName, colDef] of serverMigrations) {
  if (!srvColNames.has(colName)) {
    db.exec(`ALTER TABLE managed_servers ADD COLUMN ${colName} ${colDef}`);
  }
}

// Seed singleton rows with parameterized statements if empty
const nowIso = new Date().toISOString();
db.prepare(
  `INSERT OR IGNORE INTO setup_state (id, setup_completed, platform_mode, updated_by_uid, updated_at)
   VALUES (1, 0, 'both', '', ?)`
).run(nowIso);

db.prepare(
  `INSERT OR IGNORE INTO discord_config (
     id, enabled, bot_nickname, client_id, guild_id, voice_channel_id,
     server_label, channel_label, encrypted_token, updated_at
   ) VALUES (1, 1, 'SonoraDeck Discord', '', '', '', 'Haupt-Discord-Server', 'Musik-Lounge', '', ?)`
).run(nowIso);

db.prepare(
  `INSERT OR IGNORE INTO ts3_config (
     id, enabled, bot_nickname, host, query_port, server_port,
     username, encrypted_password, channel_id, audiobot_url,
     server_label, channel_label, updated_at
   ) VALUES (1, 1, 'SonoraDeck TS3', '', 10011, 9987, 'serveradmin', '', '', '', 'TeamSpeak 3 Hauptserver', 'Musik-Channel', ?)`
).run(nowIso);

db.prepare(
  `INSERT OR IGNORE INTO media_settings (
     id, default_volume, max_queue_length, vote_skip_ratio, auto_disconnect_min,
     allow_listener_requests, allowed_platforms_json, encrypted_worker_secret,
     spotify_client_id, encrypted_spotify_secret, updated_at
   ) VALUES (1, 72, 100, 0.5, 10, 1, ?, '', '', '', ?)`
).run(JSON.stringify(DEFAULT_ALLOWED_PLATFORMS), nowIso);

// Seed primary platform owner so lockout is impossible
db.prepare(
  `INSERT OR IGNORE INTO global_owners (
     id, label, email, uid, discord_user_id, is_primary, added_by, created_at
   ) VALUES ('owner_primary', 'Haupt-Inhaber (Plattform)', 'dominik.neumail@gmail.com', '', '', 1, 'system', ?)`
).run(nowIso);

// Seed default built-in commands with granular role permissions
const DEFAULT_BUILTIN_COMMANDS: Array<{
  id: string;
  name: string;
  description: string;
  category: string;
  allowedRoles: string[];
  cooldownSec: number;
  platforms: string[];
}> = [
  {
    id: 'cmd_play',
    name: 'play',
    description: 'Spielt eine URL (YouTube, Spotify, SoundCloud, Webradio) oder sucht einen Song',
    category: 'playback',
    allowedRoles: ['admin', 'dj', 'moderator', 'user', 'listener'],
    cooldownSec: 3,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_pause',
    name: 'pause',
    description: 'Pausiert die laufende Musikwiedergabe',
    category: 'playback',
    allowedRoles: ['admin', 'dj', 'user'],
    cooldownSec: 1,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_resume',
    name: 'resume',
    description: 'Setzt die pausierte Wiedergabe fort',
    category: 'playback',
    allowedRoles: ['admin', 'dj', 'user'],
    cooldownSec: 1,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_stop',
    name: 'stop',
    description: 'Stoppt die Wiedergabe komplett',
    category: 'playback',
    allowedRoles: ['admin', 'dj', 'user'],
    cooldownSec: 2,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_skip',
    name: 'skip',
    description: 'Überspringt sofort den aktuellen Titel',
    category: 'queue',
    allowedRoles: ['admin', 'dj', 'moderator'],
    cooldownSec: 2,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_voteskip',
    name: 'voteskip',
    description: 'Stimmt für das Überspringen des aktuellen Titels ab',
    category: 'queue',
    allowedRoles: ['admin', 'dj', 'moderator', 'listener'],
    cooldownSec: 5,
    platforms: ['discord', 'web'],
  },
  {
    id: 'cmd_queue',
    name: 'queue',
    description: 'Zeigt die aktuelle Warteschlange an',
    category: 'queue',
    allowedRoles: ['admin', 'dj', 'moderator', 'user', 'listener'],
    cooldownSec: 3,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_nowplaying',
    name: 'nowplaying',
    description: 'Zeigt Informationen zum aktuell laufenden Titel',
    category: 'info',
    allowedRoles: ['admin', 'dj', 'moderator', 'user', 'listener'],
    cooldownSec: 3,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_clear',
    name: 'clear',
    description: 'Leert die gesamte Warteschlange',
    category: 'queue',
    allowedRoles: ['admin', 'dj'],
    cooldownSec: 5,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_volume',
    name: 'volume',
    description: 'Stellt die Bot-Lautstärke ein (0 bis 100 Prozent)',
    category: 'audio',
    allowedRoles: ['admin', 'dj'],
    cooldownSec: 1,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_filter',
    name: 'filter',
    description: 'Aktiviert einen Audio-DSP Filter (flat, bassboost, nightcore, vocal, vaporwave, radio)',
    category: 'audio',
    allowedRoles: ['admin', 'dj'],
    cooldownSec: 3,
    platforms: ['discord', 'web'],
  },
  {
    id: 'cmd_radio',
    name: 'radio',
    description: 'Startet einen 24/7 Webradio-Sender (chillhop, club, ilove, dance, chillout, dlf)',
    category: 'playback',
    allowedRoles: ['admin', 'dj', 'moderator'],
    cooldownSec: 3,
    platforms: ['discord', 'ts3', 'web'],
  },
  {
    id: 'cmd_join',
    name: 'join',
    description: 'Holt den Bot in deinen aktuellen Discord-Sprachkanal',
    category: 'voice',
    allowedRoles: ['admin', 'dj'],
    cooldownSec: 3,
    platforms: ['discord'],
  },
  {
    id: 'cmd_leave',
    name: 'leave',
    description: 'Trennt den Bot vom aktuellen Sprachkanal',
    category: 'voice',
    allowedRoles: ['admin', 'dj'],
    cooldownSec: 3,
    platforms: ['discord'],
  },
  {
    id: 'cmd_remove',
    name: 'remove',
    description: 'Entfernt einen Titel per Position aus der Warteschlange',
    category: 'queue',
    allowedRoles: ['admin', 'dj', 'moderator'],
    cooldownSec: 2,
    platforms: ['discord', 'web'],
  },
  {
    id: 'cmd_247',
    name: '247',
    description: 'Schaltet den 24/7 Sprachkanal-Modus für diesen Server um',
    category: 'voice',
    allowedRoles: ['admin'],
    cooldownSec: 3,
    platforms: ['discord', 'web'],
  },
  {
    id: 'cmd_djonly',
    name: 'djonly',
    description: 'Schaltet den DJ-Only Schutzmodus für öffentliche Server um',
    category: 'info',
    allowedRoles: ['admin'],
    cooldownSec: 3,
    platforms: ['discord', 'web'],
  },
  {
    id: 'cmd_setchannel',
    name: 'setchannel',
    description: 'Legt live (ohne Bot-Neustart) den Textkanal für Bot-Commands fest oder hebt ihn auf',
    category: 'info',
    allowedRoles: ['admin'],
    cooldownSec: 2,
    platforms: ['discord', 'web'],
  },
  {
    id: 'cmd_serverinfo',
    name: 'serverinfo',
    description: 'Zeigt Server-Regeln, Command-Kanal, Inhaber, Admins, 24/7 und Voice-Status an',
    category: 'info',
    allowedRoles: ['admin', 'dj', 'moderator', 'listener'],
    cooldownSec: 4,
    platforms: ['discord', 'web'],
  },
  {
    id: 'cmd_help',
    name: 'help',
    description: 'Zeigt alle aktiven Musik-Befehle und deine aktuelle Server-Rolle',
    category: 'info',
    allowedRoles: ['admin', 'dj', 'moderator', 'user', 'listener'],
    cooldownSec: 4,
    platforms: ['discord', 'web'],
  },
];

const seedCmdStmt = db.prepare(
  `INSERT OR IGNORE INTO bot_commands (
     id, name, description, category, is_builtin, enabled,
     allowed_roles_json, allowed_discord_role_ids_json, cooldown_sec,
     platforms_json, custom_action, custom_payload, usage_count, updated_at
   ) VALUES (?, ?, ?, ?, 1, 1, ?, '[]', ?, ?, 'reply', '', 0, ?)`
);
for (const cmd of DEFAULT_BUILTIN_COMMANDS) {
  seedCmdStmt.run(
    cmd.id,
    cmd.name,
    cmd.description,
    cmd.category,
    JSON.stringify(cmd.allowedRoles),
    cmd.cooldownSec,
    JSON.stringify(cmd.platforms),
    nowIso
  );
}

// One-time migration: grant 'user' role to allowed playback/queue/info built-in commands on existing DBs
db.exec(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  );
`);
const userRoleMigApplied = db
  .prepare('SELECT id FROM schema_migrations WHERE id = ?')
  .get('seed_user_role_commands_v1');
if (!userRoleMigApplied) {
  const userAllowedIds = [
    'cmd_play',
    'cmd_pause',
    'cmd_resume',
    'cmd_stop',
    'cmd_queue',
    'cmd_nowplaying',
    'cmd_help',
  ];
  for (const cid of userAllowedIds) {
    const row = db
      .prepare('SELECT allowed_roles_json FROM bot_commands WHERE id = ?')
      .get(cid) as { allowed_roles_json?: string } | undefined;
    if (!row) continue;
    try {
      const roles = JSON.parse(String(row.allowed_roles_json || '[]')) as string[];
      if (Array.isArray(roles) && !roles.includes('user')) {
        roles.push('user');
        db.prepare('UPDATE bot_commands SET allowed_roles_json = ?, updated_at = ? WHERE id = ?').run(
          JSON.stringify(roles),
          nowIso,
          cid
        );
      }
    } catch {
      // ignore malformed json
    }
  }
  db.prepare('INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(
    'seed_user_role_commands_v1',
    nowIso
  );
}

// Auto-migrate existing primary Discord / TS3 setup into managed_servers if empty
const existingServerCount = Number(
  ((db.prepare('SELECT COUNT(*) as c FROM managed_servers').get() as { c?: number }) || {}).c || 0
);
if (existingServerCount === 0) {
  const dcRow = db.prepare('SELECT * FROM discord_config WHERE id = 1').get() as Record<string, unknown> | undefined;
  if (dcRow && (String(dcRow.guild_id || '') || String(dcRow.encrypted_token || ''))) {
    db.prepare(
      `INSERT INTO managed_servers (
         id, name, platform, enabled, is_active, guild_id, voice_channel_id, channel_label,
         bot_nickname, command_prefix, created_at, updated_at
       ) VALUES (?, ?, 'discord', 1, 1, ?, ?, ?, ?, '!', ?, ?)`
    ).run(
      `srv_${crypto.randomBytes(6).toString('hex')}`,
      String(dcRow.server_label || 'Haupt-Discord-Server'),
      String(dcRow.guild_id || ''),
      String(dcRow.voice_channel_id || ''),
      String(dcRow.channel_label || 'Musik-Lounge'),
      String(dcRow.bot_nickname || 'SonoraDeck Discord'),
      nowIso,
      nowIso
    );
  }
  const tsRow = db.prepare('SELECT * FROM ts3_config WHERE id = 1').get() as Record<string, unknown> | undefined;
  if (tsRow && (String(tsRow.host || '') || String(tsRow.audiobot_url || ''))) {
    db.prepare(
      `INSERT INTO managed_servers (
         id, name, platform, enabled, is_active, channel_label,
         ts3_host, ts3_query_port, ts3_server_port, ts3_username, encrypted_ts3_password,
         ts3_channel_id, ts3_audiobot_url, bot_nickname, command_prefix, created_at, updated_at
       ) VALUES (?, ?, 'ts3', 1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, '!', ?, ?)`
    ).run(
      `srv_${crypto.randomBytes(6).toString('hex')}`,
      String(tsRow.server_label || 'TeamSpeak 3 Hauptserver'),
      String(tsRow.channel_label || 'Musik-Channel'),
      String(tsRow.host || ''),
      Number(tsRow.query_port || 10011),
      Number(tsRow.server_port || 9987),
      String(tsRow.username || 'serveradmin'),
      String(tsRow.encrypted_password || ''),
      String(tsRow.channel_id || ''),
      String(tsRow.audiobot_url || ''),
      String(tsRow.bot_nickname || 'SonoraDeck TS3'),
      nowIso,
      nowIso
    );
  }
}

export interface PublicSqliteSetupConfig {
  setupCompleted: boolean;
  platformMode: 'both' | 'discord' | 'ts3';
  updatedAt: string;
  sqliteFile: string;
  discord: {
    enabled: boolean;
    botNickname: string;
    clientId: string;
    guildId: string;
    voiceChannelId: string;
    serverLabel: string;
    channelLabel: string;
    tokenConfigured: boolean;
    tokenHint: string;
    oauthSecretConfigured: boolean;
  };
  ts3: {
    enabled: boolean;
    botNickname: string;
    host: string;
    queryPort: number;
    serverPort: number;
    username: string;
    passwordConfigured: boolean;
    channelId: string;
    audiobotUrl: string;
    serverLabel: string;
    channelLabel: string;
  };
  media: {
    defaultVolume: number;
    maxQueueLength: number;
    voteSkipRatio: number;
    autoDisconnectMin: number;
    allowListenerRequests: boolean;
    allowedPlatforms: string[];
    workerSecretConfigured: boolean;
    workerSecretHint: string;
    spotifyClientId: string;
    spotifySecretConfigured: boolean;
  };
}

export interface RuntimeSqliteSecrets {
  discordClientId: string;
  discordToken: string;
  discordOAuthSecret: string;
  discordGuildId: string;
  discordVoiceChannelId: string;
  ts3Host: string;
  ts3QueryPort: number;
  ts3ServerPort: number;
  ts3Username: string;
  ts3Password: string;
  ts3ChannelId: string;
  ts3AudioBotUrl: string;
  workerSecret: string;
  spotifyClientId: string;
  spotifyClientSecret: string;
}

export interface SaveSetupPayload {
  setupCompleted?: boolean;
  platformMode?: 'both' | 'discord' | 'ts3';
  discord?: {
    enabled?: boolean;
    botNickname?: string;
    clientId?: string;
    guildId?: string;
    voiceChannelId?: string;
    serverLabel?: string;
    channelLabel?: string;
    botToken?: string;
    clearBotToken?: boolean;
    oauthClientSecret?: string;
    clearOAuthClientSecret?: boolean;
  };
  ts3?: {
    enabled?: boolean;
    botNickname?: string;
    host?: string;
    queryPort?: number;
    serverPort?: number;
    username?: string;
    password?: string;
    clearPassword?: boolean;
    channelId?: string;
    audiobotUrl?: string;
    serverLabel?: string;
    channelLabel?: string;
  };
  media?: {
    defaultVolume?: number;
    maxQueueLength?: number;
    voteSkipRatio?: number;
    autoDisconnectMin?: number;
    allowListenerRequests?: boolean;
    allowedPlatforms?: string[];
    workerSecret?: string;
    clearWorkerSecret?: boolean;
    spotifyClientId?: string;
    spotifyClientSecret?: string;
    clearSpotifySecret?: boolean;
  };
}

export interface UploadedMediaRecord {
  id: string;
  storedFilename: string;
  originalName: string;
  title: string;
  artist: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  uploadedByUid: string;
  uploadedByName: string;
  createdAt: string;
}

function readRows() {
  const setupRow = db.prepare('SELECT * FROM setup_state WHERE id = 1').get() as Record<string, unknown>;
  const discordRow = db.prepare('SELECT * FROM discord_config WHERE id = 1').get() as Record<string, unknown>;
  const ts3Row = db.prepare('SELECT * FROM ts3_config WHERE id = 1').get() as Record<string, unknown>;
  const mediaRow = db.prepare('SELECT * FROM media_settings WHERE id = 1').get() as Record<string, unknown>;
  return { setupRow, discordRow, ts3Row, mediaRow };
}

export function getPublicSetupConfig(): PublicSqliteSetupConfig {
  const { setupRow, discordRow, ts3Row, mediaRow } = readRows();

  const decryptedDiscordToken =
    decryptSecret(String(discordRow.encrypted_token || '')) ||
    (process.env.DISCORD_BOT_TOKEN || '').trim();
  const decryptedDiscordOAuthSecret =
    decryptSecret(String(discordRow.encrypted_oauth_secret || '')) ||
    (process.env.DISCORD_CLIENT_SECRET || '').trim();
  const decryptedTs3Pass =
    decryptSecret(String(ts3Row.encrypted_password || '')) ||
    (process.env.TS3_PASSWORD || '').trim();
  const decryptedWorkerSecret =
    decryptSecret(String(mediaRow.encrypted_worker_secret || '')) ||
    (process.env.BOT_WORKER_SECRET || '').trim();
  const decryptedSpotifySecret =
    decryptSecret(String(mediaRow.encrypted_spotify_secret || '')) ||
    (process.env.SPOTIFY_CLIENT_SECRET || '').trim();

  const effectiveDiscordClientId =
    String(discordRow.client_id || '').trim() ||
    sanitizeNumericId(process.env.DISCORD_CLIENT_ID || '', 32);
  const effectiveTs3Host =
    String(ts3Row.host || '').trim() ||
    (process.env.TS3_HOST || '').trim().slice(0, 160);
  const effectiveSpotifyClientId =
    String(mediaRow.spotify_client_id || '').trim() ||
    (process.env.SPOTIFY_CLIENT_ID || '').trim().replace(/[^a-zA-Z0-9]/g, '').slice(0, 64);

  let allowedPlatforms = DEFAULT_ALLOWED_PLATFORMS;
  try {
    const parsed = JSON.parse(String(mediaRow.allowed_platforms_json || '[]'));
    if (Array.isArray(parsed)) {
      allowedPlatforms = parsed.filter((x): x is string => typeof x === 'string').slice(0, 15);
    }
  } catch {
    allowedPlatforms = DEFAULT_ALLOWED_PLATFORMS;
  }

  const rawMode = String(setupRow.platform_mode || 'both');
  const platformMode: 'both' | 'discord' | 'ts3' =
    rawMode === 'discord' || rawMode === 'ts3' ? rawMode : 'both';

  return {
    setupCompleted: Number(setupRow.setup_completed) === 1,
    platformMode,
    updatedAt: String(setupRow.updated_at || ''),
    sqliteFile: 'data/sonoradeck.sqlite',
    discord: {
      enabled: Number(discordRow.enabled) === 1,
      botNickname: String(discordRow.bot_nickname || 'SonoraDeck Discord'),
      clientId: effectiveDiscordClientId,
      guildId: String(discordRow.guild_id || ''),
      voiceChannelId: String(discordRow.voice_channel_id || ''),
      serverLabel: String(discordRow.server_label || 'Haupt-Discord-Server'),
      channelLabel: String(discordRow.channel_label || 'Musik-Lounge'),
      tokenConfigured: Boolean(decryptedDiscordToken),
      tokenHint: maskHint(decryptedDiscordToken),
      oauthSecretConfigured: Boolean(decryptedDiscordOAuthSecret),
    },
    ts3: {
      enabled: Number(ts3Row.enabled) === 1,
      botNickname: String(ts3Row.bot_nickname || 'SonoraDeck TS3'),
      host: effectiveTs3Host,
      queryPort: Number(ts3Row.query_port || 10011),
      serverPort: Number(ts3Row.server_port || 9987),
      username: String(ts3Row.username || 'serveradmin'),
      passwordConfigured: Boolean(decryptedTs3Pass),
      channelId: String(ts3Row.channel_id || ''),
      audiobotUrl: String(ts3Row.audiobot_url || ''),
      serverLabel: String(ts3Row.server_label || 'TeamSpeak 3 Hauptserver'),
      channelLabel: String(ts3Row.channel_label || 'Musik-Channel'),
    },
    media: {
      defaultVolume: Number(mediaRow.default_volume ?? 72),
      maxQueueLength: Number(mediaRow.max_queue_length ?? 100),
      voteSkipRatio: Number(mediaRow.vote_skip_ratio ?? 0.5),
      autoDisconnectMin: Number(mediaRow.auto_disconnect_min ?? 10),
      allowListenerRequests: Number(mediaRow.allow_listener_requests ?? 1) === 1,
      allowedPlatforms,
      workerSecretConfigured: Boolean(decryptedWorkerSecret),
      workerSecretHint: maskHint(decryptedWorkerSecret),
      spotifyClientId: effectiveSpotifyClientId,
      spotifySecretConfigured: Boolean(decryptedSpotifySecret),
    },
  };
}

export function getRuntimeSecrets(): RuntimeSqliteSecrets {
  const { discordRow, ts3Row, mediaRow } = readRows();
  return {
    discordClientId:
      String(discordRow.client_id || '').trim() ||
      sanitizeNumericId(process.env.DISCORD_CLIENT_ID || '', 32),
    discordToken:
      decryptSecret(String(discordRow.encrypted_token || '')) ||
      (process.env.DISCORD_BOT_TOKEN || '').trim(),
    discordOAuthSecret:
      decryptSecret(String(discordRow.encrypted_oauth_secret || '')) ||
      (process.env.DISCORD_CLIENT_SECRET || '').trim(),
    discordGuildId:
      String(discordRow.guild_id || '').trim() ||
      sanitizeNumericId(process.env.DISCORD_GUILD_ID || '', 32),
    discordVoiceChannelId:
      String(discordRow.voice_channel_id || '').trim() ||
      sanitizeNumericId(process.env.DISCORD_VOICE_CHANNEL_ID || '', 32),
    ts3Host:
      String(ts3Row.host || '').trim() ||
      (process.env.TS3_HOST || '').trim().slice(0, 160),
    ts3QueryPort: Number(ts3Row.query_port || process.env.TS3_QUERY_PORT || 10011),
    ts3ServerPort: Number(ts3Row.server_port || process.env.TS3_SERVER_PORT || 9987),
    ts3Username: String(ts3Row.username || process.env.TS3_USERNAME || 'serveradmin'),
    ts3Password:
      decryptSecret(String(ts3Row.encrypted_password || '')) ||
      (process.env.TS3_PASSWORD || '').trim(),
    ts3ChannelId: String(ts3Row.channel_id || process.env.TS3_CHANNEL_ID || ''),
    ts3AudioBotUrl: String(ts3Row.audiobot_url || process.env.TS3_AUDIOBOT_URL || ''),
    workerSecret:
      decryptSecret(String(mediaRow.encrypted_worker_secret || '')) ||
      (process.env.BOT_WORKER_SECRET || '').trim(),
    spotifyClientId:
      String(mediaRow.spotify_client_id || '').trim() ||
      (process.env.SPOTIFY_CLIENT_ID || '').trim().replace(/[^a-zA-Z0-9]/g, '').slice(0, 64),
    spotifyClientSecret:
      decryptSecret(String(mediaRow.encrypted_spotify_secret || '')) ||
      (process.env.SPOTIFY_CLIENT_SECRET || '').trim(),
  };
}

function sanitizeNumericId(val: unknown, maxLen = 32): string {
  return String(val ?? '')
    .replace(/[^0-9]/g, '')
    .slice(0, maxLen);
}

function sanitizeSafeHttpUrl(val: unknown): string {
  const raw = String(val ?? '').trim().slice(0, 300);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function saveSetupConfig(
  payload: SaveSetupPayload,
  updatedByUid: string
): PublicSqliteSetupConfig {
  const now = new Date().toISOString();
  const { setupRow, discordRow, ts3Row, mediaRow } = readRows();

  const nextCompleted =
    typeof payload.setupCompleted === 'boolean'
      ? payload.setupCompleted
        ? 1
        : 0
      : Number(setupRow.setup_completed || 0);

  const nextMode =
    payload.platformMode && ['both', 'discord', 'ts3'].includes(payload.platformMode)
      ? payload.platformMode
      : String(setupRow.platform_mode || 'both');

  // Discord fields
  const d = payload.discord || {};
  const nextDiscordEnabled =
    typeof d.enabled === 'boolean' ? (d.enabled ? 1 : 0) : Number(discordRow.enabled ?? 1);
  const nextDiscordNick =
    typeof d.botNickname === 'string' && d.botNickname.trim()
      ? d.botNickname.trim().slice(0, 64)
      : String(discordRow.bot_nickname || 'SonoraDeck Discord');
  const nextClientId =
    typeof d.clientId === 'string'
      ? sanitizeNumericId(d.clientId, 32)
      : String(discordRow.client_id || '');
  const nextGuildId =
    typeof d.guildId === 'string'
      ? sanitizeNumericId(d.guildId, 32)
      : String(discordRow.guild_id || '');
  const nextVoiceChannelId =
    typeof d.voiceChannelId === 'string'
      ? sanitizeNumericId(d.voiceChannelId, 32)
      : String(discordRow.voice_channel_id || '');
  const nextDiscordServer =
    typeof d.serverLabel === 'string'
      ? d.serverLabel.trim().slice(0, 120)
      : String(discordRow.server_label || 'Haupt-Discord-Server');
  const nextDiscordChannel =
    typeof d.channelLabel === 'string'
      ? d.channelLabel.trim().slice(0, 120)
      : String(discordRow.channel_label || 'Musik-Lounge');

  let nextEncryptedDiscordToken = String(discordRow.encrypted_token || '');
  if (d.clearBotToken) {
    nextEncryptedDiscordToken = '';
  } else if (typeof d.botToken === 'string' && d.botToken.trim().length > 0) {
    nextEncryptedDiscordToken = encryptSecret(d.botToken.trim().slice(0, 256));
  }

  let nextEncryptedDiscordOAuthSecret = String(discordRow.encrypted_oauth_secret || '');
  if (d.clearOAuthClientSecret) {
    nextEncryptedDiscordOAuthSecret = '';
  } else if (typeof d.oauthClientSecret === 'string' && d.oauthClientSecret.trim().length > 0) {
    nextEncryptedDiscordOAuthSecret = encryptSecret(d.oauthClientSecret.trim().slice(0, 256));
  }

  // TS3 fields
  const t = payload.ts3 || {};
  const nextTs3Enabled =
    typeof t.enabled === 'boolean' ? (t.enabled ? 1 : 0) : Number(ts3Row.enabled ?? 1);
  const nextTs3Nick =
    typeof t.botNickname === 'string' && t.botNickname.trim()
      ? t.botNickname.trim().slice(0, 64)
      : String(ts3Row.bot_nickname || 'SonoraDeck TS3');
  const nextTs3Host =
    typeof t.host === 'string' ? t.host.trim().slice(0, 160) : String(ts3Row.host || '');
  const nextTs3QueryPort =
    typeof t.queryPort === 'number' && Number.isFinite(t.queryPort)
      ? Math.max(1, Math.min(65535, Math.round(t.queryPort)))
      : Number(ts3Row.query_port || 10011);
  const nextTs3ServerPort =
    typeof t.serverPort === 'number' && Number.isFinite(t.serverPort)
      ? Math.max(1, Math.min(65535, Math.round(t.serverPort)))
      : Number(ts3Row.server_port || 9987);
  const nextTs3Username =
    typeof t.username === 'string'
      ? t.username.trim().slice(0, 64)
      : String(ts3Row.username || 'serveradmin');
  const nextTs3ChannelId =
    typeof t.channelId === 'string'
      ? t.channelId.trim().slice(0, 64)
      : String(ts3Row.channel_id || '');
  const nextTs3AudioBotUrl =
    typeof t.audiobotUrl === 'string'
      ? sanitizeSafeHttpUrl(t.audiobotUrl)
      : String(ts3Row.audiobot_url || '');
  const nextTs3Server =
    typeof t.serverLabel === 'string'
      ? t.serverLabel.trim().slice(0, 120)
      : String(ts3Row.server_label || 'TeamSpeak 3 Hauptserver');
  const nextTs3Channel =
    typeof t.channelLabel === 'string'
      ? t.channelLabel.trim().slice(0, 120)
      : String(ts3Row.channel_label || 'Musik-Channel');

  let nextEncryptedTs3Pass = String(ts3Row.encrypted_password || '');
  if (t.clearPassword) {
    nextEncryptedTs3Pass = '';
  } else if (typeof t.password === 'string' && t.password.trim().length > 0) {
    nextEncryptedTs3Pass = encryptSecret(t.password.trim().slice(0, 256));
  }

  // Media, Spotify API & Worker settings
  const m = payload.media || {};
  const nextVolume =
    typeof m.defaultVolume === 'number' && Number.isFinite(m.defaultVolume)
      ? Math.max(0, Math.min(100, Math.round(m.defaultVolume)))
      : Number(mediaRow.default_volume ?? 72);
  const nextMaxQueue =
    typeof m.maxQueueLength === 'number' && Number.isFinite(m.maxQueueLength)
      ? Math.max(1, Math.min(500, Math.round(m.maxQueueLength)))
      : Number(mediaRow.max_queue_length ?? 100);
  const nextVoteSkip =
    typeof m.voteSkipRatio === 'number' && Number.isFinite(m.voteSkipRatio)
      ? Math.max(0.1, Math.min(1.0, Number(m.voteSkipRatio.toFixed(2))))
      : Number(mediaRow.vote_skip_ratio ?? 0.5);
  const nextAutoDisconnect =
    typeof m.autoDisconnectMin === 'number' && Number.isFinite(m.autoDisconnectMin)
      ? Math.max(0, Math.min(120, Math.round(m.autoDisconnectMin)))
      : Number(mediaRow.auto_disconnect_min ?? 10);
  const nextAllowListeners =
    typeof m.allowListenerRequests === 'boolean'
      ? m.allowListenerRequests
        ? 1
        : 0
      : Number(mediaRow.allow_listener_requests ?? 1);
  const nextPlatformsJson = Array.isArray(m.allowedPlatforms)
    ? JSON.stringify(
        m.allowedPlatforms
          .filter((x): x is string => typeof x === 'string' && x.length <= 32)
          .slice(0, 15)
      )
    : String(mediaRow.allowed_platforms_json || JSON.stringify(DEFAULT_ALLOWED_PLATFORMS));

  let nextEncryptedWorkerSecret = String(mediaRow.encrypted_worker_secret || '');
  if (m.clearWorkerSecret) {
    nextEncryptedWorkerSecret = '';
  } else if (typeof m.workerSecret === 'string' && m.workerSecret.trim().length > 0) {
    nextEncryptedWorkerSecret = encryptSecret(m.workerSecret.trim().slice(0, 256));
  }

  const nextSpotifyClientId =
    typeof m.spotifyClientId === 'string'
      ? m.spotifyClientId.trim().replace(/[^a-zA-Z0-9]/g, '').slice(0, 64)
      : String(mediaRow.spotify_client_id || '');

  let nextEncryptedSpotifySecret = String(mediaRow.encrypted_spotify_secret || '');
  if (m.clearSpotifySecret) {
    nextEncryptedSpotifySecret = '';
  } else if (typeof m.spotifyClientSecret === 'string' && m.spotifyClientSecret.trim().length > 0) {
    nextEncryptedSpotifySecret = encryptSecret(m.spotifyClientSecret.trim().slice(0, 128));
  }

  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE setup_state
       SET setup_completed = ?, platform_mode = ?, updated_by_uid = ?, updated_at = ?
       WHERE id = 1`
    ).run(nextCompleted, nextMode, updatedByUid.slice(0, 128), now);

    db.prepare(
      `UPDATE discord_config
       SET enabled = ?, bot_nickname = ?, client_id = ?, guild_id = ?, voice_channel_id = ?,
           server_label = ?, channel_label = ?, encrypted_token = ?, encrypted_oauth_secret = ?, updated_at = ?
       WHERE id = 1`
    ).run(
      nextDiscordEnabled,
      nextDiscordNick,
      nextClientId,
      nextGuildId,
      nextVoiceChannelId,
      nextDiscordServer,
      nextDiscordChannel,
      nextEncryptedDiscordToken,
      nextEncryptedDiscordOAuthSecret,
      now
    );

    db.prepare(
      `UPDATE ts3_config
       SET enabled = ?, bot_nickname = ?, host = ?, query_port = ?, server_port = ?,
           username = ?, encrypted_password = ?, channel_id = ?, audiobot_url = ?,
           server_label = ?, channel_label = ?, updated_at = ?
       WHERE id = 1`
    ).run(
      nextTs3Enabled,
      nextTs3Nick,
      nextTs3Host,
      nextTs3QueryPort,
      nextTs3ServerPort,
      nextTs3Username,
      nextEncryptedTs3Pass,
      nextTs3ChannelId,
      nextTs3AudioBotUrl,
      nextTs3Server,
      nextTs3Channel,
      now
    );

    db.prepare(
      `UPDATE media_settings
       SET default_volume = ?, max_queue_length = ?, vote_skip_ratio = ?,
           auto_disconnect_min = ?, allow_listener_requests = ?,
           allowed_platforms_json = ?, encrypted_worker_secret = ?,
           spotify_client_id = ?, encrypted_spotify_secret = ?, updated_at = ?
       WHERE id = 1`
    ).run(
      nextVolume,
      nextMaxQueue,
      nextVoteSkip,
      nextAutoDisconnect,
      nextAllowListeners,
      nextPlatformsJson,
      nextEncryptedWorkerSecret,
      nextSpotifyClientId,
      nextEncryptedSpotifySecret,
      now
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getPublicSetupConfig();
}

export function generateAndStoreWorkerSecret(updatedByUid: string): {
  secret: string;
  config: PublicSqliteSetupConfig;
} {
  const secret = `sd_${crypto.randomBytes(24).toString('hex')}`;
  const config = saveSetupConfig({ media: { workerSecret: secret } }, updatedByUid);
  return { secret, config };
}

// --- Uploaded Media Library CRUD (SQLite) ---
function mapUploadRow(row: Record<string, unknown>): UploadedMediaRecord {
  return {
    id: String(row.id || ''),
    storedFilename: String(row.stored_filename || ''),
    originalName: String(row.original_name || ''),
    title: String(row.title || ''),
    artist: String(row.artist || ''),
    mimeType: String(row.mime_type || 'audio/mpeg'),
    sizeBytes: Number(row.size_bytes || 0),
    durationSec: Number(row.duration_sec || 0),
    uploadedByUid: String(row.uploaded_by_uid || ''),
    uploadedByName: String(row.uploaded_by_name || ''),
    createdAt: String(row.created_at || ''),
  };
}

export function insertUploadedMedia(record: UploadedMediaRecord): UploadedMediaRecord {
  db.prepare(
    `INSERT INTO uploaded_media (
       id, stored_filename, original_name, title, artist, mime_type,
       size_bytes, duration_sec, uploaded_by_uid, uploaded_by_name, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    record.id,
    record.storedFilename,
    record.originalName,
    record.title,
    record.artist,
    record.mimeType,
    record.sizeBytes,
    record.durationSec,
    record.uploadedByUid,
    record.uploadedByName,
    record.createdAt
  );
  return record;
}

export function listUploadedMedia(searchTerm = ''): UploadedMediaRecord[] {
  const q = searchTerm.trim();
  if (q) {
    const pattern = `%${q}%`;
    const rows = db
      .prepare(
        `SELECT * FROM uploaded_media
         WHERE title LIKE ? OR artist LIKE ? OR original_name LIKE ?
         ORDER BY created_at DESC
         LIMIT 200`
      )
      .all(pattern, pattern, pattern) as Array<Record<string, unknown>>;
    return rows.map(mapUploadRow);
  }
  const rows = db
    .prepare('SELECT * FROM uploaded_media ORDER BY created_at DESC LIMIT 200')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapUploadRow);
}

export function getUploadedMediaById(id: string): UploadedMediaRecord | null {
  const row = db
    .prepare('SELECT * FROM uploaded_media WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapUploadRow(row) : null;
}

export function deleteUploadedMediaRecord(id: string): UploadedMediaRecord | null {
  const existing = getUploadedMediaById(id);
  if (!existing) return null;
  db.prepare('DELETE FROM uploaded_media WHERE id = ?').run(id);
  const fullPath = path.resolve(UPLOADS_DIR, existing.storedFilename);
  if (fullPath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch {
      // ignore unlink error
    }
  }
  return existing;
}

export function getUploadStorageStats(): { fileCount: number; totalBytes: number } {
  const row = db
    .prepare('SELECT COUNT(*) as cnt, COALESCE(SUM(size_bytes), 0) as total FROM uploaded_media')
    .get() as { cnt?: number; total?: number };
  return {
    fileCount: Number(row?.cnt || 0),
    totalBytes: Number(row?.total || 0),
  };
}

export function isSqliteReady(): boolean {
  try {
    const row = db.prepare('SELECT COUNT(*) as c FROM setup_state').get() as { c?: number };
    return Number(row?.c || 0) === 1;
  } catch {
    return false;
  }
}

// =========================================================================
// MULTI-SERVER MANAGEMENT (Discord & TeamSpeak 3 Server Profiles in SQLite)
// =========================================================================
export type StoredServerRole = 'owner' | 'admin' | 'dj' | 'moderator';

export interface ManagedServerRecord {
  id: string;
  name: string;
  platform: 'discord' | 'ts3';
  enabled: boolean;
  isActive: boolean;
  isPublic: boolean;
  guildId: string;
  voiceChannelId: string;
  channelLabel: string;
  ownerDiscordId: string;
  ts3Host: string;
  ts3QueryPort: number;
  ts3ServerPort: number;
  ts3Username: string;
  ts3PasswordConfigured: boolean;
  ts3ChannelId: string;
  ts3AudioBotUrl: string;
  botNickname: string;
  commandPrefix: string;
  adminDiscordRoleId: string;
  djDiscordRoleId: string;
  modDiscordRoleId: string;
  djOnlyMode: boolean;
  stay247: boolean;
  autoDisconnectMin: number;
  maxVolume: number;
  maxTrackDurationMin: number;
  maxTracksPerUser: number;
  requestChannelId: string;
  sameVoiceChannelOnly: boolean;
  announceNowPlaying: boolean;
  blacklistedTerms: string[];
  ownerCount: number;
  adminCount: number;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertManagedServerInput {
  name: string;
  platform: 'discord' | 'ts3';
  enabled?: boolean;
  isPublic?: boolean;
  guildId?: string;
  voiceChannelId?: string;
  channelLabel?: string;
  ownerDiscordId?: string;
  ts3Host?: string;
  ts3QueryPort?: number;
  ts3ServerPort?: number;
  ts3Username?: string;
  ts3Password?: string;
  clearTs3Password?: boolean;
  ts3ChannelId?: string;
  ts3AudioBotUrl?: string;
  botNickname?: string;
  commandPrefix?: string;
  adminDiscordRoleId?: string;
  djDiscordRoleId?: string;
  modDiscordRoleId?: string;
  djOnlyMode?: boolean;
  stay247?: boolean;
  autoDisconnectMin?: number;
  maxVolume?: number;
  maxTrackDurationMin?: number;
  maxTracksPerUser?: number;
  requestChannelId?: string;
  sameVoiceChannelOnly?: boolean;
  announceNowPlaying?: boolean;
  blacklistedTerms?: string[];
}

function sanitizeBlacklistTerms(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return Array.from(
    new Set(
      input
        .map((item) => String(item || '').trim().toLowerCase().slice(0, 64))
        .filter((item) => item.length >= 2)
    )
  ).slice(0, 50);
}

function getServerMembershipCounts(serverId: string): {
  ownerCount: number;
  adminCount: number;
  memberCount: number;
} {
  const rows = db
    .prepare('SELECT role, COUNT(*) as cnt FROM server_memberships WHERE server_id = ? GROUP BY role')
    .all(serverId) as Array<{ role?: string; cnt?: number }>;
  let ownerCount = 0;
  let adminCount = 0;
  let memberCount = 0;
  for (const r of rows) {
    const cnt = Number(r.cnt || 0);
    memberCount += cnt;
    if (r.role === 'owner') ownerCount = cnt;
    if (r.role === 'admin') adminCount = cnt;
  }
  return { ownerCount, adminCount, memberCount };
}

function mapManagedServerRow(row: Record<string, unknown>): ManagedServerRecord {
  const encPass = String(row.encrypted_ts3_password || '');
  const id = String(row.id || '');
  const counts = getServerMembershipCounts(id);
  let blacklistedTerms: string[] = [];
  try {
    blacklistedTerms = sanitizeBlacklistTerms(JSON.parse(String(row.blacklisted_terms_json || '[]')));
  } catch {
    blacklistedTerms = [];
  }
  return {
    id,
    name: String(row.name || ''),
    platform: String(row.platform) === 'ts3' ? 'ts3' : 'discord',
    enabled: Number(row.enabled ?? 1) === 1,
    isActive: Number(row.is_active ?? 0) === 1,
    isPublic: Number(row.is_public ?? 1) === 1,
    guildId: String(row.guild_id || ''),
    voiceChannelId: String(row.voice_channel_id || ''),
    channelLabel: String(row.channel_label || ''),
    ownerDiscordId: String(row.owner_discord_id || ''),
    ts3Host: String(row.ts3_host || ''),
    ts3QueryPort: Number(row.ts3_query_port || 10011),
    ts3ServerPort: Number(row.ts3_server_port || 9987),
    ts3Username: String(row.ts3_username || 'serveradmin'),
    ts3PasswordConfigured: Boolean(decryptSecret(encPass)),
    ts3ChannelId: String(row.ts3_channel_id || ''),
    ts3AudioBotUrl: String(row.ts3_audiobot_url || ''),
    botNickname: String(row.bot_nickname || ''),
    commandPrefix: String(row.command_prefix || '!'),
    adminDiscordRoleId: String(row.admin_discord_role_id || ''),
    djDiscordRoleId: String(row.dj_discord_role_id || ''),
    modDiscordRoleId: String(row.mod_discord_role_id || ''),
    djOnlyMode: Number(row.dj_only_mode ?? 0) === 1,
    stay247: Number(row.stay_247 ?? 0) === 1,
    autoDisconnectMin: Number(row.auto_disconnect_min ?? 10),
    maxVolume: Number(row.max_volume ?? 100),
    maxTrackDurationMin: Number(row.max_track_duration_min ?? 0),
    maxTracksPerUser: Number(row.max_tracks_per_user ?? 0),
    requestChannelId: String(row.request_channel_id || ''),
    sameVoiceChannelOnly: Number(row.same_voice_channel_only ?? 1) === 1,
    announceNowPlaying: Number(row.announce_now_playing ?? 1) === 1,
    blacklistedTerms,
    ownerCount: counts.ownerCount,
    adminCount: counts.adminCount,
    memberCount: counts.memberCount,
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export function listManagedServers(): ManagedServerRecord[] {
  const rows = db
    .prepare('SELECT * FROM managed_servers ORDER BY is_active DESC, platform ASC, created_at ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapManagedServerRow);
}

export function getManagedServerById(id: string): ManagedServerRecord | null {
  const row = db
    .prepare('SELECT * FROM managed_servers WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapManagedServerRow(row) : null;
}

export function getManagedServerByGuildId(guildId: string): ManagedServerRecord | null {
  const clean = sanitizeNumericId(guildId, 32);
  if (!clean) return null;
  const row = db
    .prepare("SELECT * FROM managed_servers WHERE platform = 'discord' AND guild_id = ? LIMIT 1")
    .get(clean) as Record<string, unknown> | undefined;
  return row ? mapManagedServerRow(row) : null;
}

export function getActiveDiscordManagedServer(): ManagedServerRecord | null {
  const row = db
    .prepare("SELECT * FROM managed_servers WHERE platform = 'discord' AND is_active = 1 LIMIT 1")
    .get() as Record<string, unknown> | undefined;
  return row ? mapManagedServerRow(row) : null;
}

export function createManagedServer(input: UpsertManagedServerInput): ManagedServerRecord {
  const now = new Date().toISOString();
  const id = `srv_${crypto.randomBytes(6).toString('hex')}`;
  const platform: 'discord' | 'ts3' = input.platform === 'ts3' ? 'ts3' : 'discord';
  const name = String(input.name || '').trim().slice(0, 100) || (platform === 'discord' ? 'Discord Server' : 'TeamSpeak 3 Server');
  const guildId = sanitizeNumericId(input.guildId || '', 32);
  const voiceChannelId = sanitizeNumericId(input.voiceChannelId || '', 32);
  const channelLabel = String(input.channelLabel || (platform === 'discord' ? 'Musik-Lounge' : 'Musik-Channel')).trim().slice(0, 120);
  const ownerDiscordId = sanitizeNumericId(input.ownerDiscordId || '', 32);
  const ts3Host = String(input.ts3Host || '').trim().slice(0, 160);
  const ts3QueryPort = Number.isFinite(input.ts3QueryPort)
    ? Math.max(1, Math.min(65535, Math.round(Number(input.ts3QueryPort))))
    : 10011;
  const ts3ServerPort = Number.isFinite(input.ts3ServerPort)
    ? Math.max(1, Math.min(65535, Math.round(Number(input.ts3ServerPort))))
    : 9987;
  const ts3Username = String(input.ts3Username || 'serveradmin').trim().slice(0, 64);
  const encryptedTs3Pass = input.ts3Password?.trim()
    ? encryptSecret(input.ts3Password.trim().slice(0, 256))
    : '';
  const ts3ChannelId = String(input.ts3ChannelId || '').trim().slice(0, 64);
  const ts3AudioBotUrl = sanitizeSafeHttpUrl(input.ts3AudioBotUrl || '');
  const botNickname = String(input.botNickname || (platform === 'discord' ? 'SonoraDeck Discord' : 'SonoraDeck TS3')).trim().slice(0, 64);
  const commandPrefix = (String(input.commandPrefix || '!').trim().slice(0, 4) || '!');
  const adminDiscordRoleId = sanitizeNumericId(input.adminDiscordRoleId || '', 32);
  const djDiscordRoleId = sanitizeNumericId(input.djDiscordRoleId || '', 32);
  const modDiscordRoleId = sanitizeNumericId(input.modDiscordRoleId || '', 32);
  const isPublic = input.isPublic === false ? 0 : 1;
  const djOnlyMode = input.djOnlyMode ? 1 : 0;
  const stay247 = input.stay247 ? 1 : 0;
  const autoDisconnectMin = Number.isFinite(input.autoDisconnectMin)
    ? Math.max(0, Math.min(120, Math.round(Number(input.autoDisconnectMin))))
    : 10;
  const maxVolume = Number.isFinite(input.maxVolume)
    ? Math.max(10, Math.min(100, Math.round(Number(input.maxVolume))))
    : 100;
  const maxTrackDurationMin = Number.isFinite(input.maxTrackDurationMin)
    ? Math.max(0, Math.min(240, Math.round(Number(input.maxTrackDurationMin))))
    : 0;
  const maxTracksPerUser = Number.isFinite(input.maxTracksPerUser)
    ? Math.max(0, Math.min(50, Math.round(Number(input.maxTracksPerUser))))
    : 0;
  const requestChannelId = sanitizeNumericId(input.requestChannelId || '', 32);
  const sameVoiceChannelOnly = input.sameVoiceChannelOnly === false ? 0 : 1;
  const announceNowPlaying = input.announceNowPlaying === false ? 0 : 1;
  const blacklistedTermsJson = JSON.stringify(sanitizeBlacklistTerms(input.blacklistedTerms || []));

  // If this is the first server of its platform, mark it active automatically
  const countRow = db
    .prepare('SELECT COUNT(*) as c FROM managed_servers WHERE platform = ?')
    .get(platform) as { c?: number };
  const isActive = Number(countRow?.c || 0) === 0 ? 1 : 0;

  db.prepare(
    `INSERT INTO managed_servers (
       id, name, platform, enabled, is_active, is_public, guild_id, voice_channel_id, channel_label,
       owner_discord_id, ts3_host, ts3_query_port, ts3_server_port, ts3_username, encrypted_ts3_password,
       ts3_channel_id, ts3_audiobot_url, bot_nickname, command_prefix,
       admin_discord_role_id, dj_discord_role_id, mod_discord_role_id,
       dj_only_mode, stay_247, auto_disconnect_min, max_volume, max_track_duration_min,
       max_tracks_per_user, request_channel_id, same_voice_channel_only, announce_now_playing,
       blacklisted_terms_json, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    name,
    platform,
    input.enabled === false ? 0 : 1,
    isActive,
    isPublic,
    guildId,
    voiceChannelId,
    channelLabel,
    ownerDiscordId,
    ts3Host,
    ts3QueryPort,
    ts3ServerPort,
    ts3Username,
    encryptedTs3Pass,
    ts3ChannelId,
    ts3AudioBotUrl,
    botNickname,
    commandPrefix,
    adminDiscordRoleId,
    djDiscordRoleId,
    modDiscordRoleId,
    djOnlyMode,
    stay247,
    autoDisconnectMin,
    maxVolume,
    maxTrackDurationMin,
    maxTracksPerUser,
    requestChannelId,
    sameVoiceChannelOnly,
    announceNowPlaying,
    blacklistedTermsJson,
    now,
    now
  );

  // If Discord Owner ID was provided, auto-register them as a Server Owner
  if (ownerDiscordId) {
    upsertServerMembership({
      serverId: id,
      role: 'owner',
      label: `Discord Server-Inhaber (${name.slice(0, 30)})`,
      discordUserId: ownerDiscordId,
      addedBy: 'system',
    });
  }

  return getManagedServerById(id)!;
}

export function upsertDiscordGuildOnJoin(params: {
  guildId: string;
  guildName: string;
  ownerDiscordId: string;
  defaultVoiceChannelId?: string;
  defaultVoiceChannelName?: string;
}): ManagedServerRecord {
  const existing = getManagedServerByGuildId(params.guildId);
  if (existing) {
    const updated = updateManagedServer(existing.id, {
      name: params.guildName || existing.name,
      ownerDiscordId: params.ownerDiscordId || existing.ownerDiscordId,
      ...(!existing.voiceChannelId && params.defaultVoiceChannelId
        ? {
            voiceChannelId: params.defaultVoiceChannelId,
            channelLabel: params.defaultVoiceChannelName || existing.channelLabel,
          }
        : {}),
    });
    if (params.ownerDiscordId) {
      upsertServerMembership({
        serverId: existing.id,
        role: 'owner',
        label: `Discord Server-Inhaber (${(params.guildName || existing.name).slice(0, 30)})`,
        discordUserId: params.ownerDiscordId,
        addedBy: 'discord-sync',
      });
    }
    return updated || existing;
  }

  return createManagedServer({
    name: params.guildName || `Discord Server ${params.guildId}`,
    platform: 'discord',
    enabled: true,
    isPublic: true,
    guildId: params.guildId,
    voiceChannelId: params.defaultVoiceChannelId || '',
    channelLabel: params.defaultVoiceChannelName || 'Musik-Lounge',
    ownerDiscordId: params.ownerDiscordId,
    sameVoiceChannelOnly: true,
    announceNowPlaying: true,
    autoDisconnectMin: 10,
    maxVolume: 100,
  });
}

export function updateManagedServer(
  id: string,
  input: Partial<UpsertManagedServerInput>
): ManagedServerRecord | null {
  const rawRow = db
    .prepare('SELECT * FROM managed_servers WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!rawRow) return null;

  const now = new Date().toISOString();
  const nextName =
    typeof input.name === 'string' && input.name.trim()
      ? input.name.trim().slice(0, 100)
      : String(rawRow.name || '');
  const nextEnabled =
    typeof input.enabled === 'boolean' ? (input.enabled ? 1 : 0) : Number(rawRow.enabled ?? 1);
  const nextIsPublic =
    typeof input.isPublic === 'boolean' ? (input.isPublic ? 1 : 0) : Number(rawRow.is_public ?? 1);
  const nextGuildId =
    typeof input.guildId === 'string'
      ? sanitizeNumericId(input.guildId, 32)
      : String(rawRow.guild_id || '');
  const nextVoiceChannelId =
    typeof input.voiceChannelId === 'string'
      ? sanitizeNumericId(input.voiceChannelId, 32)
      : String(rawRow.voice_channel_id || '');
  const nextChannelLabel =
    typeof input.channelLabel === 'string'
      ? input.channelLabel.trim().slice(0, 120)
      : String(rawRow.channel_label || '');
  const nextOwnerDiscordId =
    typeof input.ownerDiscordId === 'string'
      ? sanitizeNumericId(input.ownerDiscordId, 32)
      : String(rawRow.owner_discord_id || '');
  const nextTs3Host =
    typeof input.ts3Host === 'string'
      ? input.ts3Host.trim().slice(0, 160)
      : String(rawRow.ts3_host || '');
  const nextTs3QueryPort =
    typeof input.ts3QueryPort === 'number' && Number.isFinite(input.ts3QueryPort)
      ? Math.max(1, Math.min(65535, Math.round(input.ts3QueryPort)))
      : Number(rawRow.ts3_query_port || 10011);
  const nextTs3ServerPort =
    typeof input.ts3ServerPort === 'number' && Number.isFinite(input.ts3ServerPort)
      ? Math.max(1, Math.min(65535, Math.round(input.ts3ServerPort)))
      : Number(rawRow.ts3_server_port || 9987);
  const nextTs3Username =
    typeof input.ts3Username === 'string'
      ? input.ts3Username.trim().slice(0, 64)
      : String(rawRow.ts3_username || 'serveradmin');
  let nextEncryptedPass = String(rawRow.encrypted_ts3_password || '');
  if (input.clearTs3Password) {
    nextEncryptedPass = '';
  } else if (typeof input.ts3Password === 'string' && input.ts3Password.trim()) {
    nextEncryptedPass = encryptSecret(input.ts3Password.trim().slice(0, 256));
  }
  const nextTs3ChannelId =
    typeof input.ts3ChannelId === 'string'
      ? input.ts3ChannelId.trim().slice(0, 64)
      : String(rawRow.ts3_channel_id || '');
  const nextTs3AudioBotUrl =
    typeof input.ts3AudioBotUrl === 'string'
      ? sanitizeSafeHttpUrl(input.ts3AudioBotUrl)
      : String(rawRow.ts3_audiobot_url || '');
  const nextBotNickname =
    typeof input.botNickname === 'string' && input.botNickname.trim()
      ? input.botNickname.trim().slice(0, 64)
      : String(rawRow.bot_nickname || '');
  const nextPrefix =
    typeof input.commandPrefix === 'string' && input.commandPrefix.trim()
      ? input.commandPrefix.trim().slice(0, 4)
      : String(rawRow.command_prefix || '!');
  const nextAdminRoleId =
    typeof input.adminDiscordRoleId === 'string'
      ? sanitizeNumericId(input.adminDiscordRoleId, 32)
      : String(rawRow.admin_discord_role_id || '');
  const nextDjRoleId =
    typeof input.djDiscordRoleId === 'string'
      ? sanitizeNumericId(input.djDiscordRoleId, 32)
      : String(rawRow.dj_discord_role_id || '');
  const nextModRoleId =
    typeof input.modDiscordRoleId === 'string'
      ? sanitizeNumericId(input.modDiscordRoleId, 32)
      : String(rawRow.mod_discord_role_id || '');
  const nextDjOnly =
    typeof input.djOnlyMode === 'boolean' ? (input.djOnlyMode ? 1 : 0) : Number(rawRow.dj_only_mode ?? 0);
  const nextStay247 =
    typeof input.stay247 === 'boolean' ? (input.stay247 ? 1 : 0) : Number(rawRow.stay_247 ?? 0);
  const nextAutoDisconnect =
    typeof input.autoDisconnectMin === 'number' && Number.isFinite(input.autoDisconnectMin)
      ? Math.max(0, Math.min(120, Math.round(input.autoDisconnectMin)))
      : Number(rawRow.auto_disconnect_min ?? 10);
  const nextMaxVol =
    typeof input.maxVolume === 'number' && Number.isFinite(input.maxVolume)
      ? Math.max(10, Math.min(100, Math.round(input.maxVolume)))
      : Number(rawRow.max_volume ?? 100);
  const nextMaxDur =
    typeof input.maxTrackDurationMin === 'number' && Number.isFinite(input.maxTrackDurationMin)
      ? Math.max(0, Math.min(240, Math.round(input.maxTrackDurationMin)))
      : Number(rawRow.max_track_duration_min ?? 0);
  const nextMaxPerUser =
    typeof input.maxTracksPerUser === 'number' && Number.isFinite(input.maxTracksPerUser)
      ? Math.max(0, Math.min(50, Math.round(input.maxTracksPerUser)))
      : Number(rawRow.max_tracks_per_user ?? 0);
  const nextReqChannelId =
    typeof input.requestChannelId === 'string'
      ? sanitizeNumericId(input.requestChannelId, 32)
      : String(rawRow.request_channel_id || '');
  const nextSameVoice =
    typeof input.sameVoiceChannelOnly === 'boolean'
      ? input.sameVoiceChannelOnly
        ? 1
        : 0
      : Number(rawRow.same_voice_channel_only ?? 1);
  const nextAnnounce =
    typeof input.announceNowPlaying === 'boolean'
      ? input.announceNowPlaying
        ? 1
        : 0
      : Number(rawRow.announce_now_playing ?? 1);
  const nextBlacklistJson = Array.isArray(input.blacklistedTerms)
    ? JSON.stringify(sanitizeBlacklistTerms(input.blacklistedTerms))
    : String(rawRow.blacklisted_terms_json || '[]');

  db.prepare(
    `UPDATE managed_servers
     SET name = ?, enabled = ?, is_public = ?, guild_id = ?, voice_channel_id = ?, channel_label = ?,
         owner_discord_id = ?, ts3_host = ?, ts3_query_port = ?, ts3_server_port = ?, ts3_username = ?,
         encrypted_ts3_password = ?, ts3_channel_id = ?, ts3_audiobot_url = ?,
         bot_nickname = ?, command_prefix = ?, admin_discord_role_id = ?, dj_discord_role_id = ?,
         mod_discord_role_id = ?, dj_only_mode = ?, stay_247 = ?, auto_disconnect_min = ?,
         max_volume = ?, max_track_duration_min = ?, max_tracks_per_user = ?,
         request_channel_id = ?, same_voice_channel_only = ?, announce_now_playing = ?,
         blacklisted_terms_json = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    nextName,
    nextEnabled,
    nextIsPublic,
    nextGuildId,
    nextVoiceChannelId,
    nextChannelLabel,
    nextOwnerDiscordId,
    nextTs3Host,
    nextTs3QueryPort,
    nextTs3ServerPort,
    nextTs3Username,
    nextEncryptedPass,
    nextTs3ChannelId,
    nextTs3AudioBotUrl,
    nextBotNickname,
    nextPrefix,
    nextAdminRoleId,
    nextDjRoleId,
    nextModRoleId,
    nextDjOnly,
    nextStay247,
    nextAutoDisconnect,
    nextMaxVol,
    nextMaxDur,
    nextMaxPerUser,
    nextReqChannelId,
    nextSameVoice,
    nextAnnounce,
    nextBlacklistJson,
    now,
    id
  );

  return getManagedServerById(id);
}

export function activateManagedServer(
  id: string,
  updatedByUid: string
): ManagedServerRecord | null {
  const rawRow = db
    .prepare('SELECT * FROM managed_servers WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!rawRow) return null;

  const platform: 'discord' | 'ts3' = String(rawRow.platform) === 'ts3' ? 'ts3' : 'discord';
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE managed_servers SET is_active = 0 WHERE platform = ?').run(platform);
    db.prepare('UPDATE managed_servers SET is_active = 1, enabled = 1, updated_at = ? WHERE id = ?').run(
      now,
      id
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Mirror active server profile into primary discord_config / ts3_config so runtime & worker stay synced
  const server = getManagedServerById(id)!;
  if (platform === 'discord') {
    saveSetupConfig(
      {
        discord: {
          enabled: true,
          botNickname: server.botNickname || 'SonoraDeck Discord',
          guildId: server.guildId,
          voiceChannelId: server.voiceChannelId,
          serverLabel: server.name,
          channelLabel: server.channelLabel || 'Musik-Lounge',
        },
      },
      updatedByUid
    );
  } else {
    const decryptedPass = decryptSecret(String(rawRow.encrypted_ts3_password || ''));
    saveSetupConfig(
      {
        ts3: {
          enabled: true,
          botNickname: server.botNickname || 'SonoraDeck TS3',
          host: server.ts3Host,
          queryPort: server.ts3QueryPort,
          serverPort: server.ts3ServerPort,
          username: server.ts3Username,
          ...(decryptedPass ? { password: decryptedPass } : {}),
          channelId: server.ts3ChannelId,
          audiobotUrl: server.ts3AudioBotUrl,
          serverLabel: server.name,
          channelLabel: server.channelLabel || 'Musik-Channel',
        },
      },
      updatedByUid
    );
  }

  return server;
}

export function deleteManagedServer(id: string): ManagedServerRecord | null {
  const existing = getManagedServerById(id);
  if (!existing) return null;
  db.prepare('DELETE FROM managed_servers WHERE id = ?').run(id);
  return existing;
}

// =========================================================================
// COMMANDS & GRANULAR PERMISSION MANAGEMENT (SQLite)
// =========================================================================
export type StoredUserRole = 'admin' | 'dj' | 'moderator' | 'user' | 'listener';
export type StoredCommandPlatform = 'discord' | 'ts3' | 'web';

export interface BotCommandRecord {
  id: string;
  name: string;
  description: string;
  category: 'playback' | 'queue' | 'voice' | 'audio' | 'info' | 'custom';
  isBuiltin: boolean;
  enabled: boolean;
  allowedRoles: StoredUserRole[];
  allowedDiscordRoleIds: string[];
  cooldownSec: number;
  platforms: StoredCommandPlatform[];
  customAction: 'reply' | 'play_url' | 'set_filter';
  customPayload: string;
  usageCount: number;
  updatedAt: string;
}

const VALID_ROLES = new Set<StoredUserRole>(['admin', 'dj', 'moderator', 'user', 'listener']);
const VALID_PLATFORMS = new Set<StoredCommandPlatform>(['discord', 'ts3', 'web']);
const VALID_CATEGORIES = new Set(['playback', 'queue', 'voice', 'audio', 'info', 'custom']);
const VALID_CUSTOM_ACTIONS = new Set(['reply', 'play_url', 'set_filter']);

function sanitizeRolesArray(input: unknown, fallback: StoredUserRole[] = ['admin']): StoredUserRole[] {
  if (!Array.isArray(input)) return fallback;
  const filtered = Array.from(
    new Set(
      input.filter((r): r is StoredUserRole => typeof r === 'string' && VALID_ROLES.has(r as StoredUserRole))
    )
  );
  return filtered.length > 0 ? filtered : ['admin'];
}

function sanitizeDiscordRoleIds(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return Array.from(
    new Set(
      input
        .map((id) => sanitizeNumericId(id, 32))
        .filter((id) => id.length >= 16)
    )
  ).slice(0, 20);
}

function sanitizePlatformsArray(
  input: unknown,
  fallback: StoredCommandPlatform[] = ['discord', 'web']
): StoredCommandPlatform[] {
  if (!Array.isArray(input)) return fallback;
  const filtered = Array.from(
    new Set(
      input.filter(
        (p): p is StoredCommandPlatform =>
          typeof p === 'string' && VALID_PLATFORMS.has(p as StoredCommandPlatform)
      )
    )
  );
  return filtered.length > 0 ? filtered : fallback;
}

function mapBotCommandRow(row: Record<string, unknown>): BotCommandRecord {
  let allowedRoles: StoredUserRole[] = ['admin'];
  let allowedDiscordRoleIds: string[] = [];
  let platforms: StoredCommandPlatform[] = ['discord', 'web'];
  try {
    allowedRoles = sanitizeRolesArray(JSON.parse(String(row.allowed_roles_json || '["admin"]')));
  } catch {
    allowedRoles = ['admin'];
  }
  try {
    allowedDiscordRoleIds = sanitizeDiscordRoleIds(
      JSON.parse(String(row.allowed_discord_role_ids_json || '[]'))
    );
  } catch {
    allowedDiscordRoleIds = [];
  }
  try {
    platforms = sanitizePlatformsArray(JSON.parse(String(row.platforms_json || '["discord","web"]')));
  } catch {
    platforms = ['discord', 'web'];
  }
  const rawCat = String(row.category || 'custom');
  const category = VALID_CATEGORIES.has(rawCat)
    ? (rawCat as BotCommandRecord['category'])
    : 'custom';
  const rawAction = String(row.custom_action || 'reply');
  const customAction = VALID_CUSTOM_ACTIONS.has(rawAction)
    ? (rawAction as BotCommandRecord['customAction'])
    : 'reply';

  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    description: String(row.description || ''),
    category,
    isBuiltin: Number(row.is_builtin ?? 0) === 1,
    enabled: Number(row.enabled ?? 1) === 1,
    allowedRoles,
    allowedDiscordRoleIds,
    cooldownSec: Number(row.cooldown_sec || 0),
    platforms,
    customAction,
    customPayload: String(row.custom_payload || ''),
    usageCount: Number(row.usage_count || 0),
    updatedAt: String(row.updated_at || ''),
  };
}

export function listBotCommands(): BotCommandRecord[] {
  const rows = db
    .prepare('SELECT * FROM bot_commands ORDER BY is_builtin DESC, category ASC, name ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapBotCommandRow);
}

export function getBotCommandByName(name: string): BotCommandRecord | null {
  const clean = name.trim().toLowerCase().replace(/^[/!]+/, '').replace(/[^a-z0-9_-]/g, '');
  if (!clean) return null;
  const row = db
    .prepare('SELECT * FROM bot_commands WHERE name = ?')
    .get(clean) as Record<string, unknown> | undefined;
  return row ? mapBotCommandRow(row) : null;
}

export function getBotCommandById(id: string): BotCommandRecord | null {
  const row = db
    .prepare('SELECT * FROM bot_commands WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapBotCommandRow(row) : null;
}

export function createCustomCommand(input: {
  name: string;
  description: string;
  allowedRoles: StoredUserRole[];
  allowedDiscordRoleIds?: string[];
  cooldownSec?: number;
  platforms?: StoredCommandPlatform[];
  customAction: 'reply' | 'play_url' | 'set_filter';
  customPayload: string;
}): BotCommandRecord {
  const cleanName = String(input.name || '')
    .trim()
    .toLowerCase()
    .replace(/^[/!]+/, '')
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
  if (!cleanName || cleanName.length < 2) {
    throw new Error('Command-Name muss mindestens 2 Zeichen (a–z, 0–9, _, -) enthalten.');
  }
  if (getBotCommandByName(cleanName)) {
    throw new Error(`Ein Command mit dem Namen „/${cleanName}“ existiert bereits.`);
  }

  const now = new Date().toISOString();
  const id = `cmd_custom_${crypto.randomBytes(5).toString('hex')}`;
  const description = String(input.description || `Eigener Command /${cleanName}`).trim().slice(0, 100);
  const allowedRoles = sanitizeRolesArray(input.allowedRoles, ['admin', 'dj']);
  const allowedDiscordRoleIds = sanitizeDiscordRoleIds(input.allowedDiscordRoleIds || []);
  const cooldownSec = Math.max(0, Math.min(300, Math.round(Number(input.cooldownSec || 0))));
  const platforms = sanitizePlatformsArray(input.platforms, ['discord', 'ts3', 'web']);
  const customAction = VALID_CUSTOM_ACTIONS.has(input.customAction) ? input.customAction : 'reply';
  const customPayload = String(input.customPayload || '').trim().slice(0, 500);

  if (customAction === 'play_url' && customPayload) {
    const safeUrl = sanitizeSafeHttpUrl(customPayload);
    if (!safeUrl) {
      throw new Error('Für die Aktion „Audio-URL abspielen“ muss eine gültige http(s):// URL angegeben werden.');
    }
  }

  db.prepare(
    `INSERT INTO bot_commands (
       id, name, description, category, is_builtin, enabled,
       allowed_roles_json, allowed_discord_role_ids_json, cooldown_sec,
       platforms_json, custom_action, custom_payload, usage_count, updated_at
     ) VALUES (?, ?, ?, 'custom', 0, 1, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    id,
    cleanName,
    description,
    JSON.stringify(allowedRoles),
    JSON.stringify(allowedDiscordRoleIds),
    cooldownSec,
    JSON.stringify(platforms),
    customAction,
    customPayload,
    now
  );

  return getBotCommandById(id)!;
}

export function updateBotCommand(
  id: string,
  input: {
    description?: string;
    enabled?: boolean;
    allowedRoles?: StoredUserRole[];
    allowedDiscordRoleIds?: string[];
    cooldownSec?: number;
    platforms?: StoredCommandPlatform[];
    customAction?: 'reply' | 'play_url' | 'set_filter';
    customPayload?: string;
  }
): BotCommandRecord | null {
  const existing = getBotCommandById(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextDesc =
    typeof input.description === 'string' && input.description.trim()
      ? input.description.trim().slice(0, 100)
      : existing.description;
  const nextEnabled = typeof input.enabled === 'boolean' ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0;
  const nextRoles = input.allowedRoles
    ? sanitizeRolesArray(input.allowedRoles, existing.allowedRoles)
    : existing.allowedRoles;
  const nextDiscordRoleIds = input.allowedDiscordRoleIds
    ? sanitizeDiscordRoleIds(input.allowedDiscordRoleIds)
    : existing.allowedDiscordRoleIds;
  const nextCooldown =
    typeof input.cooldownSec === 'number' && Number.isFinite(input.cooldownSec)
      ? Math.max(0, Math.min(300, Math.round(input.cooldownSec)))
      : existing.cooldownSec;
  const nextPlatforms = input.platforms
    ? sanitizePlatformsArray(input.platforms, existing.platforms)
    : existing.platforms;
  const nextAction =
    !existing.isBuiltin && input.customAction && VALID_CUSTOM_ACTIONS.has(input.customAction)
      ? input.customAction
      : existing.customAction;
  const nextPayload =
    !existing.isBuiltin && typeof input.customPayload === 'string'
      ? input.customPayload.trim().slice(0, 500)
      : existing.customPayload;

  if (!existing.isBuiltin && nextAction === 'play_url' && nextPayload && !sanitizeSafeHttpUrl(nextPayload)) {
    throw new Error('Ungültige Medien-URL für diesen Command.');
  }

  db.prepare(
    `UPDATE bot_commands
     SET description = ?, enabled = ?, allowed_roles_json = ?,
         allowed_discord_role_ids_json = ?, cooldown_sec = ?,
         platforms_json = ?, custom_action = ?, custom_payload = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    nextDesc,
    nextEnabled,
    JSON.stringify(nextRoles),
    JSON.stringify(nextDiscordRoleIds),
    nextCooldown,
    JSON.stringify(nextPlatforms),
    nextAction,
    nextPayload,
    now,
    id
  );

  return getBotCommandById(id);
}

export function deleteCustomCommand(id: string): BotCommandRecord | null {
  const existing = getBotCommandById(id);
  if (!existing) return null;
  if (existing.isBuiltin) {
    throw new Error('Standard-Commands können nicht gelöscht, sondern nur deaktiviert werden.');
  }
  db.prepare('DELETE FROM bot_commands WHERE id = ?').run(id);
  return existing;
}

export function incrementCommandUsage(id: string): void {
  db.prepare('UPDATE bot_commands SET usage_count = usage_count + 1 WHERE id = ?').run(id);
}

// =========================================================================
// MULTI-OWNER, MULTI-SERVER-ADMIN & USER DIRECTORY (SQLite RBAC)
// =========================================================================
export interface GlobalOwnerEntry {
  id: string;
  label: string;
  email: string;
  uid: string;
  discordUserId: string;
  isPrimary: boolean;
  addedBy: string;
  createdAt: string;
}

export interface ServerMembershipEntry {
  id: string;
  serverId: string;
  role: StoredServerRole;
  label: string;
  email: string;
  uid: string;
  discordUserId: string;
  ts3Uid: string;
  addedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebDirectoryUser {
  uid: string;
  displayName: string;
  email: string;
  globalRole: StoredUserRole;
  status: 'active' | 'muted' | 'banned';
  lastSeenAt: string;
}

const VALID_SERVER_ROLES = new Set<StoredServerRole>(['owner', 'admin', 'dj', 'moderator']);
const SERVER_ROLE_PRIORITY: Record<StoredServerRole, number> = {
  owner: 4,
  admin: 3,
  dj: 2,
  moderator: 1,
};

function sanitizeEmail(raw: unknown): string {
  const s = String(raw || '').trim().toLowerCase().slice(0, 160);
  if (!s) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}

function mapGlobalOwnerRow(row: Record<string, unknown>): GlobalOwnerEntry {
  return {
    id: String(row.id || ''),
    label: String(row.label || ''),
    email: String(row.email || ''),
    uid: String(row.uid || ''),
    discordUserId: String(row.discord_user_id || ''),
    isPrimary: Number(row.is_primary ?? 0) === 1,
    addedBy: String(row.added_by || ''),
    createdAt: String(row.created_at || ''),
  };
}

export function listGlobalOwners(): GlobalOwnerEntry[] {
  const rows = db
    .prepare('SELECT * FROM global_owners ORDER BY is_primary DESC, created_at ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapGlobalOwnerRow);
}

export function isGlobalOwnerMatch(params: {
  uid?: string;
  email?: string;
  emailVerified?: boolean;
  discordUserId?: string;
}): boolean {
  const cleanUid = String(params.uid || '').trim();
  const cleanEmail = params.emailVerified !== false ? sanitizeEmail(params.email || '') : '';
  const cleanDiscord = sanitizeNumericId(params.discordUserId || '', 32);

  if (!cleanUid && !cleanEmail && !cleanDiscord) return false;

  const owners = listGlobalOwners();
  return owners.some((o) => {
    if (cleanUid && o.uid && o.uid === cleanUid) return true;
    if (cleanEmail && o.email && o.email === cleanEmail) return true;
    if (cleanDiscord && o.discordUserId && o.discordUserId === cleanDiscord) return true;
    return false;
  });
}

export function addGlobalOwner(input: {
  label: string;
  email?: string;
  uid?: string;
  discordUserId?: string;
  addedBy: string;
}): GlobalOwnerEntry {
  const email = sanitizeEmail(input.email || '');
  const uid = String(input.uid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  const discordUserId = sanitizeNumericId(input.discordUserId || '', 32);
  if (!email && !discordUserId && !uid) {
    throw new Error('Bitte mindestens eine gültige E-Mail-Adresse oder Discord User-ID angeben.');
  }

  // Prevent duplicates
  const existing = listGlobalOwners().find(
    (o) =>
      (email && o.email === email) ||
      (discordUserId && o.discordUserId === discordUserId) ||
      (uid && o.uid === uid)
  );
  if (existing) {
    throw new Error('Dieser Benutzer ist bereits als Plattform-Inhaber eingetragen.');
  }

  const id = `own_${crypto.randomBytes(6).toString('hex')}`;
  const label = String(input.label || email || discordUserId || 'Mit-Inhaber').trim().slice(0, 80);
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO global_owners (id, label, email, uid, discord_user_id, is_primary, added_by, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(id, label, email, uid, discordUserId, input.addedBy.slice(0, 128), now);

  const row = db.prepare('SELECT * FROM global_owners WHERE id = ?').get(id) as Record<string, unknown>;
  return mapGlobalOwnerRow(row);
}

export function removeGlobalOwner(id: string): GlobalOwnerEntry | null {
  const row = db
    .prepare('SELECT * FROM global_owners WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  const entry = mapGlobalOwnerRow(row);
  if (entry.isPrimary) {
    throw new Error('Der Haupt-Inhaber der Plattform kann nicht entfernt werden.');
  }
  db.prepare('DELETE FROM global_owners WHERE id = ?').run(id);
  return entry;
}

function mapServerMembershipRow(row: Record<string, unknown>): ServerMembershipEntry {
  const rawRole = String(row.role || 'moderator');
  const role: StoredServerRole = VALID_SERVER_ROLES.has(rawRole as StoredServerRole)
    ? (rawRole as StoredServerRole)
    : 'moderator';
  return {
    id: String(row.id || ''),
    serverId: String(row.server_id || ''),
    role,
    label: String(row.label || ''),
    email: String(row.email || ''),
    uid: String(row.uid || ''),
    discordUserId: String(row.discord_user_id || ''),
    ts3Uid: String(row.ts3_uid || ''),
    addedBy: String(row.added_by || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export function listServerMemberships(serverId: string): ServerMembershipEntry[] {
  const rows = db
    .prepare(
      `SELECT * FROM server_memberships
       WHERE server_id = ?
       ORDER BY CASE role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 WHEN 'dj' THEN 3 ELSE 4 END, created_at ASC`
    )
    .all(serverId) as Array<Record<string, unknown>>;
  return rows.map(mapServerMembershipRow);
}

export function getServerMembershipById(id: string): ServerMembershipEntry | null {
  const row = db
    .prepare('SELECT * FROM server_memberships WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapServerMembershipRow(row) : null;
}

export function upsertServerMembership(input: {
  serverId: string;
  role: StoredServerRole;
  label: string;
  email?: string;
  uid?: string;
  discordUserId?: string;
  ts3Uid?: string;
  addedBy: string;
}): ServerMembershipEntry {
  if (!getManagedServerById(input.serverId)) {
    throw new Error('Ziel-Server wurde nicht gefunden.');
  }
  const role: StoredServerRole = VALID_SERVER_ROLES.has(input.role) ? input.role : 'admin';
  const email = sanitizeEmail(input.email || '');
  const uid = String(input.uid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  const discordUserId = sanitizeNumericId(input.discordUserId || '', 32);
  const ts3Uid = String(input.ts3Uid || '').trim().slice(0, 64);

  if (!email && !uid && !discordUserId && !ts3Uid) {
    throw new Error('Bitte mindestens E-Mail, Discord User-ID oder TeamSpeak-UID angeben.');
  }

  const label = String(input.label || email || discordUserId || ts3Uid || 'Team-Mitglied')
    .trim()
    .slice(0, 80);
  const now = new Date().toISOString();

  // Check if same user already exists on this server -> update cleanly
  const existing = listServerMemberships(input.serverId).find(
    (m) =>
      (uid && m.uid && m.uid === uid) ||
      (email && m.email && m.email === email) ||
      (discordUserId && m.discordUserId && m.discordUserId === discordUserId) ||
      (ts3Uid && m.ts3Uid && m.ts3Uid === ts3Uid)
  );

  if (existing) {
    const nextRole =
      input.addedBy === 'discord-sync' &&
      SERVER_ROLE_PRIORITY[existing.role] > SERVER_ROLE_PRIORITY[role]
        ? existing.role
        : role;
    db.prepare(
      `UPDATE server_memberships
       SET role = ?, label = ?, email = ?, uid = ?, discord_user_id = ?, ts3_uid = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextRole,
      label || existing.label,
      email || existing.email,
      uid || existing.uid,
      discordUserId || existing.discordUserId,
      ts3Uid || existing.ts3Uid,
      now,
      existing.id
    );
    return getServerMembershipById(existing.id)!;
  }

  const id = `mem_${crypto.randomBytes(6).toString('hex')}`;
  db.prepare(
    `INSERT INTO server_memberships (
       id, server_id, role, label, email, uid, discord_user_id, ts3_uid, added_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.serverId,
    role,
    label,
    email,
    uid,
    discordUserId,
    ts3Uid,
    input.addedBy.slice(0, 128),
    now,
    now
  );

  return getServerMembershipById(id)!;
}

export function updateServerMembershipRole(
  memberId: string,
  role: StoredServerRole,
  label?: string
): ServerMembershipEntry | null {
  const existing = getServerMembershipById(memberId);
  if (!existing) return null;
  const nextRole: StoredServerRole = VALID_SERVER_ROLES.has(role) ? role : existing.role;
  const nextLabel =
    typeof label === 'string' && label.trim() ? label.trim().slice(0, 80) : existing.label;
  db.prepare('UPDATE server_memberships SET role = ?, label = ?, updated_at = ? WHERE id = ?').run(
    nextRole,
    nextLabel,
    new Date().toISOString(),
    memberId
  );
  return getServerMembershipById(memberId);
}

export function deleteServerMembership(memberId: string): ServerMembershipEntry | null {
  const existing = getServerMembershipById(memberId);
  if (!existing) return null;
  db.prepare('DELETE FROM server_memberships WHERE id = ?').run(memberId);
  return existing;
}

export function listUserServerRoles(params: {
  uid?: string;
  email?: string;
  emailVerified?: boolean;
  discordUserId?: string;
  ownedDiscordGuildIds?: string[];
}): Record<string, StoredServerRole> {
  const cleanUid = String(params.uid || '').trim();
  const cleanEmail = params.emailVerified !== false ? sanitizeEmail(params.email || '') : '';
  const cleanDiscord = sanitizeNumericId(params.discordUserId || '', 32);
  const ownedGuilds = new Set(
    (params.ownedDiscordGuildIds || []).map((g) => sanitizeNumericId(g, 32)).filter(Boolean)
  );
  if (!cleanUid && !cleanEmail && !cleanDiscord && ownedGuilds.size === 0) return {};

  const out: Record<string, StoredServerRole> = {};

  // Check explicit server_memberships table
  const rows = db
    .prepare('SELECT server_id, role, uid, email, discord_user_id FROM server_memberships')
    .all() as Array<Record<string, unknown>>;

  for (const r of rows) {
    const rowUid = String(r.uid || '');
    const rowEmail = String(r.email || '').toLowerCase();
    const rowDiscord = sanitizeNumericId(r.discord_user_id || '', 32);
    const matched =
      (cleanUid && rowUid === cleanUid) ||
      (cleanEmail && rowEmail === cleanEmail) ||
      (cleanDiscord && rowDiscord === cleanDiscord);
    if (!matched) continue;
    const serverId = String(r.server_id || '');
    const role = String(r.role || 'moderator') as StoredServerRole;
    if (!VALID_SERVER_ROLES.has(role)) continue;
    const prev = out[serverId];
    if (!prev || SERVER_ROLE_PRIORITY[role] > SERVER_ROLE_PRIORITY[prev]) {
      out[serverId] = role;
    }
  }

  // Also grant 'owner' for any managed_server whose owner_discord_id matches OR whose Discord guild the user owns
  if (cleanDiscord || ownedGuilds.size > 0) {
    const srvRows = db
      .prepare('SELECT id, guild_id, owner_discord_id FROM managed_servers')
      .all() as Array<Record<string, unknown>>;
    for (const s of srvRows) {
      const srvId = String(s.id || '');
      const ownerDc = sanitizeNumericId(s.owner_discord_id || '', 32);
      const guildId = sanitizeNumericId(s.guild_id || '', 32);
      if ((cleanDiscord && ownerDc === cleanDiscord) || (guildId && ownedGuilds.has(guildId))) {
        out[srvId] = 'owner';
      }
    }
  }

  return out;
}

// --- Signed Discord OAuth Session Tokens (HMAC-SHA256 using server ENCRYPTION_KEY) ---
export interface DiscordSessionPayload {
  uid: string;
  discordId: string;
  displayName: string;
  username: string;
  email: string;
  emailVerified: boolean;
  photoURL: string;
  ownedGuildIds: string[];
  iat: number;
  exp: number;
}

export function signDiscordSessionToken(
  input: Omit<DiscordSessionPayload, 'iat' | 'exp'>,
  ttlSec = 12 * 3600
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: DiscordSessionPayload = {
    ...input,
    ownedGuildIds: (input.ownedGuildIds || []).slice(0, 60),
    iat: nowSec,
    exp: nowSec + ttlSec,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', ENCRYPTION_KEY)
    .update(`sonora_dc.${encoded}`)
    .digest('base64url');
  return `sonora_dc.${encoded}.${sig}`;
}

export function verifyDiscordSessionToken(token: string): DiscordSessionPayload | null {
  if (!token || !token.startsWith('sonora_dc.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', ENCRYPTION_KEY)
    .update(`sonora_dc.${encoded}`)
    .digest('base64url');

  const bufA = Buffer.from(providedSig, 'utf8');
  const bufB = Buffer.from(expectedSig, 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as DiscordSessionPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!parsed.uid || !parsed.discordId || !parsed.exp || parsed.exp <= nowSec) {
      return null;
    }
    return {
      uid: String(parsed.uid),
      discordId: sanitizeNumericId(parsed.discordId, 32),
      displayName: String(parsed.displayName || parsed.username || 'Discord Nutzer').slice(0, 80),
      username: String(parsed.username || '').slice(0, 64),
      email: String(parsed.email || '').slice(0, 120),
      emailVerified: Boolean(parsed.emailVerified),
      photoURL: String(parsed.photoURL || '').slice(0, 300),
      ownedGuildIds: Array.isArray(parsed.ownedGuildIds)
        ? parsed.ownedGuildIds.map((g) => sanitizeNumericId(g, 32)).filter(Boolean).slice(0, 60)
        : [],
      iat: Number(parsed.iat || 0),
      exp: Number(parsed.exp || 0),
    };
  } catch {
    return null;
  }
}

export function resolveDiscordUserServerRole(
  guildId: string,
  discordUserId: string
): StoredServerRole | null {
  const cleanUser = sanitizeNumericId(discordUserId, 32);
  if (!cleanUser) return null;
  const server = getManagedServerByGuildId(guildId);
  if (!server) return null;

  if (server.ownerDiscordId && server.ownerDiscordId === cleanUser) {
    return 'owner';
  }

  const rows = db
    .prepare('SELECT role FROM server_memberships WHERE server_id = ? AND discord_user_id = ?')
    .all(server.id, cleanUser) as Array<{ role?: string }>;

  let best: StoredServerRole | null = null;
  for (const r of rows) {
    const role = String(r.role || '') as StoredServerRole;
    if (!VALID_SERVER_ROLES.has(role)) continue;
    if (!best || SERVER_ROLE_PRIORITY[role] > SERVER_ROLE_PRIORITY[best]) {
      best = role;
    }
  }
  return best;
}

export function upsertDirectoryUser(input: {
  uid: string;
  displayName: string;
  email: string;
  globalRole: StoredUserRole;
  status: 'active' | 'muted' | 'banned';
}): void {
  const uid = String(input.uid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  if (!uid) return;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO web_user_directory (uid, display_name, email, global_role, status, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(uid) DO UPDATE SET
       display_name = excluded.display_name,
       email = excluded.email,
       global_role = excluded.global_role,
       status = excluded.status,
       last_seen_at = excluded.last_seen_at`
  ).run(
    uid,
    String(input.displayName || 'Nutzer').trim().slice(0, 80),
    sanitizeEmail(input.email || ''),
    VALID_ROLES.has(input.globalRole) ? input.globalRole : 'listener',
    input.status,
    now
  );
}

export function listDirectoryUsers(): WebDirectoryUser[] {
  const rows = db
    .prepare('SELECT * FROM web_user_directory ORDER BY last_seen_at DESC LIMIT 200')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    uid: String(r.uid || ''),
    displayName: String(r.display_name || 'Nutzer'),
    email: String(r.email || ''),
    globalRole: VALID_ROLES.has(String(r.global_role) as StoredUserRole)
      ? (String(r.global_role) as StoredUserRole)
      : 'listener',
    status: (['active', 'muted', 'banned'].includes(String(r.status))
      ? String(r.status)
      : 'active') as 'active' | 'muted' | 'banned',
    lastSeenAt: String(r.last_seen_at || ''),
  }));
}

export function getDirectoryUserByUid(uid: string): WebDirectoryUser | null {
  const cleanUid = String(uid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  if (!cleanUid) return null;
  const r = db
    .prepare('SELECT * FROM web_user_directory WHERE uid = ?')
    .get(cleanUid) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    uid: String(r.uid || ''),
    displayName: String(r.display_name || 'Nutzer'),
    email: String(r.email || ''),
    globalRole: VALID_ROLES.has(String(r.global_role) as StoredUserRole)
      ? (String(r.global_role) as StoredUserRole)
      : 'listener',
    status: (['active', 'muted', 'banned'].includes(String(r.status))
      ? String(r.status)
      : 'active') as 'active' | 'muted' | 'banned',
    lastSeenAt: String(r.last_seen_at || ''),
  };
}

export function updateDirectoryUserRole(
  uid: string,
  role: StoredUserRole,
  status?: 'active' | 'muted' | 'banned'
): WebDirectoryUser | null {
  const existing = getDirectoryUserByUid(uid);
  if (!existing) return null;
  const nextRole: StoredUserRole = VALID_ROLES.has(role) ? role : existing.globalRole;
  const nextStatus: 'active' | 'muted' | 'banned' =
    status && ['active', 'muted', 'banned'].includes(status) ? status : existing.status;
  db.prepare(
    'UPDATE web_user_directory SET global_role = ?, status = ? WHERE uid = ?'
  ).run(nextRole, nextStatus, existing.uid);
  return getDirectoryUserByUid(existing.uid);
}

// =========================================================================
// NON-SECRET OPERATIONAL SETTINGS SNAPSHOT (For Persistent Firestore Sync)
// =========================================================================
export interface OperationalSettingsSnapshot {
  version: number;
  setupCompleted: boolean;
  platformMode: 'both' | 'discord' | 'ts3';
  discord: {
    enabled: boolean;
    botNickname: string;
    clientId: string;
    guildId: string;
    voiceChannelId: string;
    serverLabel: string;
    channelLabel: string;
  };
  ts3: {
    enabled: boolean;
    botNickname: string;
    host: string;
    queryPort: number;
    serverPort: number;
    username: string;
    channelId: string;
    audiobotUrl: string;
    serverLabel: string;
    channelLabel: string;
  };
  media: {
    defaultVolume: number;
    maxQueueLength: number;
    voteSkipRatio: number;
    autoDisconnectMin: number;
    allowListenerRequests: boolean;
    allowedPlatforms: string[];
    spotifyClientId: string;
  };
  managedServers: Array<{
    id: string;
    name: string;
    platform: 'discord' | 'ts3';
    enabled: boolean;
    isActive: boolean;
    isPublic: boolean;
    guildId: string;
    voiceChannelId: string;
    channelLabel: string;
    ownerDiscordId: string;
    ts3Host: string;
    ts3QueryPort: number;
    ts3ServerPort: number;
    ts3Username: string;
    ts3ChannelId: string;
    ts3AudioBotUrl: string;
    botNickname: string;
    commandPrefix: string;
    adminDiscordRoleId: string;
    djDiscordRoleId: string;
    modDiscordRoleId: string;
    djOnlyMode: boolean;
    stay247: boolean;
    autoDisconnectMin: number;
    maxVolume: number;
    maxTrackDurationMin: number;
    maxTracksPerUser: number;
    requestChannelId: string;
    sameVoiceChannelOnly: boolean;
    announceNowPlaying: boolean;
    blacklistedTerms: string[];
  }>;
  globalOwners: Array<{
    id: string;
    label: string;
    email: string;
    uid: string;
    discordUserId: string;
    isPrimary: boolean;
    addedBy: string;
  }>;
  serverMemberships: Array<{
    id: string;
    serverId: string;
    role: StoredServerRole;
    label: string;
    email: string;
    uid: string;
    discordUserId: string;
    ts3Uid: string;
    addedBy: string;
  }>;
  botCommands: Array<{
    id: string;
    name: string;
    description: string;
    category: 'playback' | 'queue' | 'voice' | 'audio' | 'info' | 'custom';
    isBuiltin: boolean;
    enabled: boolean;
    allowedRoles: StoredUserRole[];
    allowedDiscordRoleIds: string[];
    cooldownSec: number;
    platforms: StoredCommandPlatform[];
    customAction: 'reply' | 'play_url' | 'set_filter';
    customPayload: string;
  }>;
  directoryRoles: Array<{
    uid: string;
    displayName: string;
    email: string;
    globalRole: StoredUserRole;
    status: 'active' | 'muted' | 'banned';
  }>;
}

export function exportOperationalSnapshot(): OperationalSettingsSnapshot {
  const pub = getPublicSetupConfig();
  const servers = listManagedServers().slice(0, 100);
  const owners = listGlobalOwners().slice(0, 50);
  const allMembershipRows = db
    .prepare('SELECT * FROM server_memberships ORDER BY created_at ASC LIMIT 200')
    .all() as Array<Record<string, unknown>>;
  const memberships = allMembershipRows.map(mapServerMembershipRow);
  const commands = listBotCommands().slice(0, 200);
  const directory = listDirectoryUsers().slice(0, 500);

  return {
    version: 1,
    setupCompleted: Boolean(pub.setupCompleted),
    platformMode: pub.platformMode,
    discord: {
      enabled: Boolean(pub.discord.enabled),
      botNickname: String(pub.discord.botNickname || 'SonoraDeck Discord').slice(0, 64),
      clientId: String(pub.discord.clientId || '').slice(0, 32),
      guildId: String(pub.discord.guildId || '').slice(0, 32),
      voiceChannelId: String(pub.discord.voiceChannelId || '').slice(0, 32),
      serverLabel: String(pub.discord.serverLabel || 'Haupt-Discord-Server').slice(0, 120),
      channelLabel: String(pub.discord.channelLabel || 'Musik-Lounge').slice(0, 120),
    },
    ts3: {
      enabled: Boolean(pub.ts3.enabled),
      botNickname: String(pub.ts3.botNickname || 'SonoraDeck TS3').slice(0, 64),
      host: String(pub.ts3.host || '').slice(0, 160),
      queryPort: Number(pub.ts3.queryPort || 10011),
      serverPort: Number(pub.ts3.serverPort || 9987),
      username: String(pub.ts3.username || 'serveradmin').slice(0, 64),
      channelId: String(pub.ts3.channelId || '').slice(0, 64),
      audiobotUrl: String(pub.ts3.audiobotUrl || '').slice(0, 300),
      serverLabel: String(pub.ts3.serverLabel || 'TeamSpeak 3 Hauptserver').slice(0, 120),
      channelLabel: String(pub.ts3.channelLabel || 'Musik-Channel').slice(0, 120),
    },
    media: {
      defaultVolume: Number(pub.media.defaultVolume ?? 72),
      maxQueueLength: Number(pub.media.maxQueueLength ?? 100),
      voteSkipRatio: Number(pub.media.voteSkipRatio ?? 0.5),
      autoDisconnectMin: Number(pub.media.autoDisconnectMin ?? 10),
      allowListenerRequests: Boolean(pub.media.allowListenerRequests),
      allowedPlatforms: Array.isArray(pub.media.allowedPlatforms)
        ? pub.media.allowedPlatforms.slice(0, 15)
        : DEFAULT_ALLOWED_PLATFORMS,
      spotifyClientId: String(pub.media.spotifyClientId || '').slice(0, 64),
    },
    managedServers: servers.map((s) => ({
      id: s.id,
      name: s.name,
      platform: s.platform,
      enabled: Boolean(s.enabled),
      isActive: Boolean(s.isActive),
      isPublic: Boolean(s.isPublic),
      guildId: s.guildId,
      voiceChannelId: s.voiceChannelId,
      channelLabel: s.channelLabel,
      ownerDiscordId: s.ownerDiscordId,
      ts3Host: s.ts3Host,
      ts3QueryPort: s.ts3QueryPort,
      ts3ServerPort: s.ts3ServerPort,
      ts3Username: s.ts3Username,
      ts3ChannelId: s.ts3ChannelId,
      ts3AudioBotUrl: s.ts3AudioBotUrl,
      botNickname: s.botNickname,
      commandPrefix: s.commandPrefix,
      adminDiscordRoleId: s.adminDiscordRoleId,
      djDiscordRoleId: s.djDiscordRoleId,
      modDiscordRoleId: s.modDiscordRoleId,
      djOnlyMode: Boolean(s.djOnlyMode),
      stay247: Boolean(s.stay247),
      autoDisconnectMin: s.autoDisconnectMin,
      maxVolume: s.maxVolume,
      maxTrackDurationMin: s.maxTrackDurationMin,
      maxTracksPerUser: s.maxTracksPerUser,
      requestChannelId: s.requestChannelId,
      sameVoiceChannelOnly: Boolean(s.sameVoiceChannelOnly),
      announceNowPlaying: Boolean(s.announceNowPlaying),
      blacklistedTerms: s.blacklistedTerms.slice(0, 50),
    })),
    globalOwners: owners.map((o) => ({
      id: o.id,
      label: o.label,
      email: o.email,
      uid: o.uid,
      discordUserId: o.discordUserId,
      isPrimary: Boolean(o.isPrimary),
      addedBy: o.addedBy,
    })),
    serverMemberships: memberships.map((m) => ({
      id: m.id,
      serverId: m.serverId,
      role: m.role,
      label: m.label,
      email: m.email,
      uid: m.uid,
      discordUserId: m.discordUserId,
      ts3Uid: m.ts3Uid,
      addedBy: m.addedBy,
    })),
    botCommands: commands.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      category: c.category,
      isBuiltin: Boolean(c.isBuiltin),
      enabled: Boolean(c.enabled),
      allowedRoles: c.allowedRoles,
      allowedDiscordRoleIds: c.allowedDiscordRoleIds,
      cooldownSec: c.cooldownSec,
      platforms: c.platforms,
      customAction: c.customAction,
      customPayload: c.customPayload,
    })),
    directoryRoles: directory.map((u) => ({
      uid: u.uid,
      displayName: u.displayName,
      email: u.email,
      globalRole: u.globalRole,
      status: u.status,
    })),
  };
}

export function importOperationalSnapshot(
  raw: Partial<OperationalSettingsSnapshot> | null | undefined,
  updatedByUid: string,
  options?: { onlyIfEmpty?: boolean }
): { restored: boolean; reason: string; config: PublicSqliteSetupConfig } {
  if (!raw || typeof raw !== 'object') {
    return { restored: false, reason: 'invalid_snapshot', config: getPublicSetupConfig() };
  }

  const { setupRow, discordRow, ts3Row } = readRows();
  const currentlyConfigured =
    Number(setupRow.setup_completed) === 1 ||
    Boolean(String(discordRow.guild_id || '').trim()) ||
    Boolean(String(discordRow.client_id || '').trim()) ||
    Boolean(String(ts3Row.host || '').trim());
  if (options?.onlyIfEmpty && currentlyConfigured) {
    return { restored: false, reason: 'already_configured', config: getPublicSetupConfig() };
  }

  const snapshotHasConfig =
    Boolean(raw.setupCompleted) ||
    Boolean(raw.discord?.guildId) ||
    Boolean(raw.discord?.clientId) ||
    Boolean(raw.ts3?.host) ||
    (Array.isArray(raw.managedServers) &&
      raw.managedServers.some((s) => Boolean(s?.guildId || s?.ts3Host)));

  if (!snapshotHasConfig) {
    return { restored: false, reason: 'snapshot_not_configured', config: getPublicSetupConfig() };
  }

  const now = new Date().toISOString();
  const cleanUid = String(updatedByUid || 'cloud-restore').slice(0, 128);

  // Restore core setup_state, discord_config, ts3_config, media_settings WITHOUT touching any encrypted secrets
  saveSetupConfig(
    {
      setupCompleted: Boolean(raw.setupCompleted),
      platformMode:
        raw.platformMode === 'discord' || raw.platformMode === 'ts3' ? raw.platformMode : 'both',
      discord: raw.discord
        ? {
            enabled: Boolean(raw.discord.enabled),
            botNickname: String(raw.discord.botNickname || 'SonoraDeck Discord').slice(0, 64),
            clientId: sanitizeNumericId(raw.discord.clientId || '', 32),
            guildId: sanitizeNumericId(raw.discord.guildId || '', 32),
            voiceChannelId: sanitizeNumericId(raw.discord.voiceChannelId || '', 32),
            serverLabel: String(raw.discord.serverLabel || 'Haupt-Discord-Server').slice(0, 120),
            channelLabel: String(raw.discord.channelLabel || 'Musik-Lounge').slice(0, 120),
          }
        : undefined,
      ts3: raw.ts3
        ? {
            enabled: Boolean(raw.ts3.enabled),
            botNickname: String(raw.ts3.botNickname || 'SonoraDeck TS3').slice(0, 64),
            host: String(raw.ts3.host || '').slice(0, 160),
            queryPort: Number(raw.ts3.queryPort || 10011),
            serverPort: Number(raw.ts3.serverPort || 9987),
            username: String(raw.ts3.username || 'serveradmin').slice(0, 64),
            channelId: String(raw.ts3.channelId || '').slice(0, 64),
            audiobotUrl: String(raw.ts3.audiobotUrl || '').slice(0, 300),
            serverLabel: String(raw.ts3.serverLabel || 'TeamSpeak 3 Hauptserver').slice(0, 120),
            channelLabel: String(raw.ts3.channelLabel || 'Musik-Channel').slice(0, 120),
          }
        : undefined,
      media: raw.media
        ? {
            defaultVolume: Number(raw.media.defaultVolume ?? 72),
            maxQueueLength: Number(raw.media.maxQueueLength ?? 100),
            voteSkipRatio: Number(raw.media.voteSkipRatio ?? 0.5),
            autoDisconnectMin: Number(raw.media.autoDisconnectMin ?? 10),
            allowListenerRequests: Boolean(raw.media.allowListenerRequests),
            allowedPlatforms: Array.isArray(raw.media.allowedPlatforms)
              ? raw.media.allowedPlatforms.filter((x): x is string => typeof x === 'string').slice(0, 15)
              : DEFAULT_ALLOWED_PLATFORMS,
            spotifyClientId: String(raw.media.spotifyClientId || '').slice(0, 64),
          }
        : undefined,
    },
    cleanUid
  );

  db.exec('BEGIN');
  try {
    // 1. Managed Servers (preserve existing encrypted_ts3_password on conflict)
    const snapshotServers = Array.isArray(raw.managedServers) ? raw.managedServers.slice(0, 100) : [];
    const restoredServerIds = new Set<string>();
    const hasActiveDiscord = snapshotServers.some((s) => s && s.platform === 'discord' && s.isActive);
    const hasActiveTs3 = snapshotServers.some((s) => s && s.platform === 'ts3' && s.isActive);

    if (hasActiveDiscord) {
      db.prepare("UPDATE managed_servers SET is_active = 0 WHERE platform = 'discord'").run();
    }
    if (hasActiveTs3) {
      db.prepare("UPDATE managed_servers SET is_active = 0 WHERE platform = 'ts3'").run();
    }

    const upsertServerStmt = db.prepare(
      `INSERT INTO managed_servers (
         id, name, platform, enabled, is_active, is_public, guild_id, voice_channel_id, channel_label,
         owner_discord_id, ts3_host, ts3_query_port, ts3_server_port, ts3_username, encrypted_ts3_password,
         ts3_channel_id, ts3_audiobot_url, bot_nickname, command_prefix,
         admin_discord_role_id, dj_discord_role_id, mod_discord_role_id,
         dj_only_mode, stay_247, auto_disconnect_min, max_volume, max_track_duration_min,
         max_tracks_per_user, request_channel_id, same_voice_channel_only, announce_now_playing,
         blacklisted_terms_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         platform = excluded.platform,
         enabled = excluded.enabled,
         is_active = excluded.is_active,
         is_public = excluded.is_public,
         guild_id = excluded.guild_id,
         voice_channel_id = excluded.voice_channel_id,
         channel_label = excluded.channel_label,
         owner_discord_id = excluded.owner_discord_id,
         ts3_host = excluded.ts3_host,
         ts3_query_port = excluded.ts3_query_port,
         ts3_server_port = excluded.ts3_server_port,
         ts3_username = excluded.ts3_username,
         ts3_channel_id = excluded.ts3_channel_id,
         ts3_audiobot_url = excluded.ts3_audiobot_url,
         bot_nickname = excluded.bot_nickname,
         command_prefix = excluded.command_prefix,
         admin_discord_role_id = excluded.admin_discord_role_id,
         dj_discord_role_id = excluded.dj_discord_role_id,
         mod_discord_role_id = excluded.mod_discord_role_id,
         dj_only_mode = excluded.dj_only_mode,
         stay_247 = excluded.stay_247,
         auto_disconnect_min = excluded.auto_disconnect_min,
         max_volume = excluded.max_volume,
         max_track_duration_min = excluded.max_track_duration_min,
         max_tracks_per_user = excluded.max_tracks_per_user,
         request_channel_id = excluded.request_channel_id,
         same_voice_channel_only = excluded.same_voice_channel_only,
         announce_now_playing = excluded.announce_now_playing,
         blacklisted_terms_json = excluded.blacklisted_terms_json,
         updated_at = excluded.updated_at`
    );

    for (const s of snapshotServers) {
      if (!s || typeof s !== 'object') continue;
      const id = String(s.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      if (!id) continue;
      const platform: 'discord' | 'ts3' = s.platform === 'ts3' ? 'ts3' : 'discord';
      upsertServerStmt.run(
        id,
        String(s.name || 'Server').trim().slice(0, 100),
        platform,
        s.enabled === false ? 0 : 1,
        s.isActive ? 1 : 0,
        s.isPublic === false ? 0 : 1,
        sanitizeNumericId(s.guildId || '', 32),
        sanitizeNumericId(s.voiceChannelId || '', 32),
        String(s.channelLabel || '').trim().slice(0, 120),
        sanitizeNumericId(s.ownerDiscordId || '', 32),
        String(s.ts3Host || '').trim().slice(0, 160),
        Math.max(1, Math.min(65535, Math.round(Number(s.ts3QueryPort || 10011)))),
        Math.max(1, Math.min(65535, Math.round(Number(s.ts3ServerPort || 9987)))),
        String(s.ts3Username || 'serveradmin').trim().slice(0, 64),
        String(s.ts3ChannelId || '').trim().slice(0, 64),
        sanitizeSafeHttpUrl(s.ts3AudioBotUrl || ''),
        String(s.botNickname || '').trim().slice(0, 64),
        String(s.commandPrefix || '!').trim().slice(0, 4) || '!',
        sanitizeNumericId(s.adminDiscordRoleId || '', 32),
        sanitizeNumericId(s.djDiscordRoleId || '', 32),
        sanitizeNumericId(s.modDiscordRoleId || '', 32),
        s.djOnlyMode ? 1 : 0,
        s.stay247 ? 1 : 0,
        Math.max(0, Math.min(120, Math.round(Number(s.autoDisconnectMin ?? 10)))),
        Math.max(10, Math.min(100, Math.round(Number(s.maxVolume ?? 100)))),
        Math.max(0, Math.min(240, Math.round(Number(s.maxTrackDurationMin ?? 0)))),
        Math.max(0, Math.min(50, Math.round(Number(s.maxTracksPerUser ?? 0)))),
        sanitizeNumericId(s.requestChannelId || '', 32),
        s.sameVoiceChannelOnly === false ? 0 : 1,
        s.announceNowPlaying === false ? 0 : 1,
        JSON.stringify(sanitizeBlacklistTerms(s.blacklistedTerms || [])),
        now,
        now
      );
      restoredServerIds.add(id);
    }

    // Remove blank auto-seeded default placeholder rows if real Discord/TS3 servers were restored
    if (restoredServerIds.size > 0) {
      const existingServers = db
        .prepare('SELECT id, guild_id, ts3_host, is_active FROM managed_servers')
        .all() as Array<{ id: string; guild_id: string; ts3_host: string; is_active: number }>;
      for (const row of existingServers) {
        if (
          !restoredServerIds.has(row.id) &&
          !row.guild_id &&
          !row.ts3_host &&
          row.is_active === 0 &&
          (row.id === 'srv_default_discord' || row.id === 'srv_default_ts3')
        ) {
          db.prepare('DELETE FROM managed_servers WHERE id = ?').run(row.id);
        }
      }
    }

    // 2. Global Owners
    const snapshotOwners = Array.isArray(raw.globalOwners) ? raw.globalOwners.slice(0, 50) : [];
    const upsertOwnerStmt = db.prepare(
      `INSERT INTO global_owners (id, label, email, uid, discord_user_id, is_primary, added_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         label = excluded.label,
         email = excluded.email,
         uid = excluded.uid,
         discord_user_id = excluded.discord_user_id`
    );
    for (const o of snapshotOwners) {
      if (!o || typeof o !== 'object') continue;
      const id = String(o.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      if (!id) continue;
      upsertOwnerStmt.run(
        id,
        String(o.label || 'Inhaber').trim().slice(0, 80),
        sanitizeEmail(o.email || ''),
        String(o.uid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128),
        sanitizeNumericId(o.discordUserId || '', 32),
        o.isPrimary ? 1 : 0,
        String(o.addedBy || cleanUid).slice(0, 128),
        now
      );
    }

    // 3. Server Memberships (only for servers that exist in managed_servers)
    const existingServerIdRows = db
      .prepare('SELECT id FROM managed_servers')
      .all() as Array<{ id: string }>;
    const validServerIds = new Set(existingServerIdRows.map((r) => r.id));

    const snapshotMembers = Array.isArray(raw.serverMemberships) ? raw.serverMemberships.slice(0, 200) : [];
    const upsertMemberStmt = db.prepare(
      `INSERT INTO server_memberships (
         id, server_id, role, label, email, uid, discord_user_id, ts3_uid, added_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         role = excluded.role,
         label = excluded.label,
         email = excluded.email,
         uid = excluded.uid,
         discord_user_id = excluded.discord_user_id,
         ts3_uid = excluded.ts3_uid,
         updated_at = excluded.updated_at`
    );
    for (const m of snapshotMembers) {
      if (!m || typeof m !== 'object') continue;
      const id = String(m.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      const serverId = String(m.serverId || '').trim();
      if (!id || !validServerIds.has(serverId)) continue;
      const role: StoredServerRole = VALID_SERVER_ROLES.has(m.role as StoredServerRole)
        ? (m.role as StoredServerRole)
        : 'moderator';
      upsertMemberStmt.run(
        id,
        serverId,
        role,
        String(m.label || 'Team-Mitglied').trim().slice(0, 80),
        sanitizeEmail(m.email || ''),
        String(m.uid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128),
        sanitizeNumericId(m.discordUserId || '', 32),
        String(m.ts3Uid || '').trim().slice(0, 64),
        String(m.addedBy || cleanUid).slice(0, 128),
        now,
        now
      );
    }

    // 4. Bot Commands (handle unique `name` cleanly for builtin + custom commands)
    const snapshotCommands = Array.isArray(raw.botCommands) ? raw.botCommands.slice(0, 200) : [];
    for (const c of snapshotCommands) {
      if (!c || typeof c !== 'object') continue;
      const cleanName = String(c.name || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
      if (!cleanName) continue;
      const id = String(c.id || `cmd_${cleanName}`).trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      const desc = String(c.description || '').trim().slice(0, 100);
      const category = VALID_CATEGORIES.has(String(c.category || '')) ? String(c.category) : 'custom';
      const isBuiltin = c.isBuiltin ? 1 : 0;
      const enabled = c.enabled === false ? 0 : 1;
      const roles = sanitizeRolesArray(c.allowedRoles, ['admin']);
      const discordRoleIds = sanitizeDiscordRoleIds(c.allowedDiscordRoleIds);
      const cooldownSec = Math.max(0, Math.min(300, Math.round(Number(c.cooldownSec || 0))));
      const platforms = sanitizePlatformsArray(c.platforms, ['discord', 'ts3', 'web']);
      const customAction = VALID_CUSTOM_ACTIONS.has(String(c.customAction || ''))
        ? String(c.customAction)
        : 'reply';
      const customPayload = String(c.customPayload || '').trim().slice(0, 500);

      const existingByName = db
        .prepare('SELECT id FROM bot_commands WHERE name = ?')
        .get(cleanName) as { id?: string } | undefined;

      if (existingByName?.id) {
        db.prepare(
          `UPDATE bot_commands
           SET description = ?, enabled = ?, allowed_roles_json = ?,
               allowed_discord_role_ids_json = ?, cooldown_sec = ?,
               platforms_json = ?, custom_action = ?, custom_payload = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          desc,
          enabled,
          JSON.stringify(roles),
          JSON.stringify(discordRoleIds),
          cooldownSec,
          JSON.stringify(platforms),
          customAction,
          customPayload,
          now,
          existingByName.id
        );
      } else {
        db.prepare(
          `INSERT INTO bot_commands (
             id, name, description, category, is_builtin, enabled,
             allowed_roles_json, allowed_discord_role_ids_json, cooldown_sec,
             platforms_json, custom_action, custom_payload, usage_count, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT(id) DO UPDATE SET
             description = excluded.description,
             enabled = excluded.enabled,
             allowed_roles_json = excluded.allowed_roles_json,
             allowed_discord_role_ids_json = excluded.allowed_discord_role_ids_json,
             cooldown_sec = excluded.cooldown_sec,
             platforms_json = excluded.platforms_json,
             custom_action = excluded.custom_action,
             custom_payload = excluded.custom_payload,
             updated_at = excluded.updated_at`
        ).run(
          id,
          cleanName,
          desc,
          category,
          isBuiltin,
          enabled,
          JSON.stringify(roles),
          JSON.stringify(discordRoleIds),
          cooldownSec,
          JSON.stringify(platforms),
          customAction,
          customPayload,
          now
        );
      }
    }

    // 5. Web User Directory Roles & Status
    const snapshotDir = Array.isArray(raw.directoryRoles) ? raw.directoryRoles.slice(0, 500) : [];
    const upsertDirStmt = db.prepare(
      `INSERT INTO web_user_directory (uid, display_name, email, global_role, status, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(uid) DO UPDATE SET
         display_name = excluded.display_name,
         email = CASE WHEN excluded.email != '' THEN excluded.email ELSE web_user_directory.email END,
         global_role = excluded.global_role,
         status = excluded.status`
    );
    for (const u of snapshotDir) {
      if (!u || typeof u !== 'object') continue;
      const uid = String(u.uid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
      if (!uid) continue;
      const role: StoredUserRole = VALID_ROLES.has(u.globalRole as StoredUserRole)
        ? (u.globalRole as StoredUserRole)
        : 'listener';
      const status: 'active' | 'muted' | 'banned' = ['active', 'muted', 'banned'].includes(
        String(u.status || '')
      )
        ? (String(u.status) as 'active' | 'muted' | 'banned')
        : 'active';
      upsertDirStmt.run(
        uid,
        String(u.displayName || 'Nutzer').trim().slice(0, 80),
        sanitizeEmail(u.email || ''),
        role,
        status,
        now
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { restored: true, reason: 'restored', config: getPublicSetupConfig() };
}

export function closeSqliteDatabase(): void {
  try {
    db.exec('PRAGMA wal_checkpoint(PASSIVE);');
  } catch {
    // ignore checkpoint errors during shutdown
  }
  try {
    db.close();
  } catch {
    // ignore if already closed
  }
}

