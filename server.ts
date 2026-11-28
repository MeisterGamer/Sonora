import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import {
  UPLOADS_DIR,
  activateManagedServer,
  addGlobalOwner,
  closeSqliteDatabase,
  createCustomCommand,
  createManagedServer,
  deleteCustomCommand,
  deleteManagedServer,
  deleteServerMembership,
  deleteUploadedMediaRecord,
  exportOperationalSnapshot,
  generateAndStoreWorkerSecret,
  getActiveDiscordManagedServer,
  getBotCommandByName,
  getDirectoryUserByUid,
  getManagedServerByGuildId,
  getManagedServerById,
  getPublicSetupConfig,
  getRuntimeSecrets,
  getServerMembershipById,
  getUploadStorageStats,
  getUploadedMediaById,
  importOperationalSnapshot,
  incrementCommandUsage,
  insertUploadedMedia,
  isGlobalOwnerMatch,
  isSqliteReady,
  listBotCommands,
  listDirectoryUsers,
  listGlobalOwners,
  listManagedServers,
  listServerMemberships,
  listUploadedMedia,
  listUserServerRoles,
  removeGlobalOwner,
  resolveDiscordUserServerRole,
  saveSetupConfig,
  signDiscordSessionToken,
  signMediaToken,
  updateBotCommand,
  updateDirectoryUserRole,
  updateManagedServer,
  updateServerMembershipRole,
  upsertDirectoryUser,
  upsertDiscordGuildOnJoin,
  upsertServerMembership,
  verifyDiscordSessionToken,
  verifyMediaToken,
  type OperationalSettingsSnapshot,
  type SaveSetupPayload,
  type StoredCommandPlatform,
  type StoredServerRole,
  type StoredUserRole,
  type UploadedMediaRecord,
  type UpsertManagedServerInput,
} from './server/sqliteStore.ts';
import { discordRuntime } from './server/discordRuntime.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const BOOTSTRAP_ADMIN_EMAIL = 'dominik.neumail@gmail.com';

// --- Load Firebase public project config ---
interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

let firebaseConfig: FirebaseAppletConfig = {
  projectId: '',
  firestoreDatabaseId: '(default)',
};

try {
  const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    firebaseConfig = {
      projectId: String(raw.projectId || ''),
      firestoreDatabaseId: String(raw.firestoreDatabaseId || '(default)'),
    };
  }
} catch (err) {
  console.error('Failed to read firebase-applet-config.json:', err);
}

// --- Types ---
type UserRole = 'admin' | 'dj' | 'moderator' | 'user' | 'listener';
type UserStatus = 'active' | 'muted' | 'banned';
type MediaPlatform =
  | 'youtube'
  | 'soundcloud'
  | 'spotify'
  | 'twitch'
  | 'vimeo'
  | 'bandcamp'
  | 'tiktok'
  | 'mixcloud'
  | 'dailymotion'
  | 'radio'
  | 'direct'
  | 'other';

type PlaybackMode = 'direct-audio' | 'youtube-embed' | 'soundcloud-embed' | 'spotify-embed' | 'vimeo-embed' | 'mixcloud-embed' | 'external-worker';
type RepeatMode = 'off' | 'track' | 'queue';
type AudioFilter = 'flat' | 'bassboost' | 'nightcore' | 'vocal' | 'vaporwave' | 'radio';

interface QueueTrack {
  id: string;
  title: string;
  artist: string;
  url: string;
  sourcePlatform: MediaPlatform;
  playbackMode: PlaybackMode;
  streamUrl: string;
  embedUrl: string;
  artworkUrl: string;
  durationSec: number;
  isLive: boolean;
  requestedByUid: string;
  requestedByName: string;
  requestedByRole: UserRole;
  addedAt: number;
}

interface ConnectedPresence {
  uid: string;
  displayName: string;
  role: UserRole;
}

interface BridgeRuntimeInfo {
  configured: boolean;
  connected: boolean;
  botIdentity: string;
  serverLabel: string;
  channelLabel: string;
  workerOnline: boolean;
}

interface BotRuntimeState {
  currentTrack: QueueTrack | null;
  queue: QueueTrack[];
  history: QueueTrack[];
  isPlaying: boolean;
  positionSec: number;
  volume: number;
  muted: boolean;
  repeatMode: RepeatMode;
  shuffle: boolean;
  audioFilter: AudioFilter;
  voteSkips: string[];
  voteSkipRatio: number;
  maxQueueLength: number;
  allowListenerRequests: boolean;
  outputTargets: {
    discord: boolean;
    ts3: boolean;
  };
  discordBridge: BridgeRuntimeInfo;
  ts3Bridge: BridgeRuntimeInfo;
  connectedUsers: ConnectedPresence[];
  connectedWorkers: number;
  serverTimestamp: number;
}

interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  discordId?: string;
  ownedDiscordGuildIds?: string[];
  authProvider?: 'google' | 'discord';
  photoURL?: string;
}

// --- Firebase ID Token Verification (RS256 via Google Public Certs, zero IAM needed) ---
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error('Failed to fetch Google public certificates');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = (await resp.json()) as Record<string, string>;
  certsExpiresAt = now + maxAgeSec * 1000;
  return cachedCerts;
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

const roleCache = new Map<string, { role: UserRole; status: UserStatus; displayName: string; expiresAt: number }>();

async function fetchAuthoritativeRole(
  uid: string,
  idToken: string,
  email: string,
  emailVerified: boolean,
  fallbackName: string
): Promise<{ role: UserRole; status: UserStatus; displayName: string }> {
  const cached = roleCache.get(uid);
  if (cached && cached.expiresAt > Date.now()) {
    return { role: cached.role, status: cached.status, displayName: cached.displayName };
  }

  let role: UserRole =
    emailVerified && email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()
      ? 'admin'
      : 'listener';
  let status: UserStatus = 'active';
  let displayName = fallbackName || 'Nutzer';

  if (firebaseConfig.projectId) {
    try {
      const dbId = encodeURIComponent(firebaseConfig.firestoreDatabaseId || '(default)');
      const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        firebaseConfig.projectId
      )}/databases/${dbId}/documents/users/${encodeURIComponent(uid)}`;
      const res = await fetch(docUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (res.ok) {
        const docData = (await res.json()) as {
          fields?: Record<string, { stringValue?: string }>;
        };
        const fields = docData.fields || {};
        const dbRole = fields.role?.stringValue as UserRole | undefined;
        const dbStatus = fields.status?.stringValue as UserStatus | undefined;
        const dbName = fields.displayName?.stringValue;
        if (dbRole && ['admin', 'dj', 'moderator', 'user', 'listener'].includes(dbRole)) {
          role = dbRole;
        }
        if (dbStatus && ['active', 'muted', 'banned'].includes(dbStatus)) {
          status = dbStatus;
        }
        if (dbName) {
          displayName = dbName;
        }
      }
    } catch {
      // Fallback to verified bootstrap admin check or listener default
    }
  }

  // Promote any verified Platform Co-Owner stored in SQLite to full admin authority
  if (isGlobalOwnerMatch({ uid, email, emailVerified })) {
    role = 'admin';
  }

  roleCache.set(uid, { role, status, displayName, expiresAt: Date.now() + 15000 });
  return { role, status, displayName };
}

const verifiedTokenCache = new Map<string, { user: VerifiedUser; expiresAt: number }>();

async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedUser | null> {
  if (!idToken) return null;

  // Support signed Discord OAuth2 session tokens alongside Firebase ID tokens
  if (idToken.startsWith('sonora_dc.')) {
    const dc = verifyDiscordSessionToken(idToken);
    if (!dc) return null;
    const isOwner =
      isGlobalOwnerMatch({
        uid: dc.uid,
        email: dc.email,
        emailVerified: dc.emailVerified,
        discordUserId: dc.discordId,
      }) ||
      (dc.emailVerified && dc.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase());
    const dirEntry = getDirectoryUserByUid(dc.uid);
    const assignedRole: UserRole = isOwner
      ? 'admin'
      : dirEntry?.globalRole && ['admin', 'dj', 'moderator', 'user', 'listener'].includes(dirEntry.globalRole)
      ? (dirEntry.globalRole as UserRole)
      : 'listener';
    const assignedStatus: UserStatus = isOwner ? 'active' : dirEntry?.status || 'active';
    return {
      uid: dc.uid,
      email: dc.email,
      emailVerified: dc.emailVerified,
      displayName: dc.displayName,
      role: assignedRole,
      status: assignedStatus,
      discordId: dc.discordId,
      ownedDiscordGuildIds: dc.ownedGuildIds,
      authProvider: 'discord',
      photoURL: dc.photoURL,
    };
  }

  if (!firebaseConfig.projectId) return null;
  const tokenHash = crypto.createHash('sha256').update(idToken).digest('hex');
  const cachedToken = verifiedTokenCache.get(tokenHash);
  if (cachedToken && cachedToken.expiresAt > Date.now()) {
    // Re-check roleCache in case admin just updated a user's role
    const cachedRole = roleCache.get(cachedToken.user.uid);
    if (cachedRole && cachedRole.expiresAt > Date.now()) {
      return {
        ...cachedToken.user,
        role: cachedRole.role,
        status: cachedRole.status,
        displayName: cachedRole.displayName,
      };
    }
  }
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };

    if (header.alg !== 'RS256' || !header.kid) return null;
    const certs = await getFirebasePublicCerts();
    const cert = certs[header.kid];
    if (!cert) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const sigBuffer = base64UrlDecode(parts[2]);
    if (!verifier.verify(cert, sigBuffer)) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== firebaseConfig.projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${firebaseConfig.projectId}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;
    if (!payload.exp || payload.exp <= nowSec) return null;
    if (!payload.iat || payload.iat > nowSec + 300) return null;

    const email = String(payload.email || '');
    const emailVerified = Boolean(payload.email_verified);
    const fallbackName = String(payload.name || email.split('@')[0] || 'Nutzer');
    const authProfile = await fetchAuthoritativeRole(
      payload.sub,
      idToken,
      email,
      emailVerified,
      fallbackName
    );

    const verifiedUser: VerifiedUser = {
      uid: payload.sub,
      email,
      emailVerified,
      displayName: authProfile.displayName,
      role: authProfile.role,
      status: authProfile.status,
    };

    if (verifiedTokenCache.size > 500) {
      verifiedTokenCache.clear();
    }
    const cacheUntil = Math.min(Date.now() + 25_000, payload.exp * 1000);
    verifiedTokenCache.set(tokenHash, { user: verifiedUser, expiresAt: cacheUntil });
    return verifiedUser;
  } catch {
    return null;
  }
}

// --- SSRF Protection Helpers ---
function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Link-local / Cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast / Reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // Unique local
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // Link-local
    }
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
    }
    return false;
  }
  return true;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Ungültige URL. Bitte eine vollständige http:// oder https:// Adresse angeben.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Nur http:// und https:// Medien-URLs sind erlaubt.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new Error('Lokale oder interne Adressen sind aus Sicherheitsgründen blockiert.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Private IP-Bereiche sind aus Sicherheitsgründen blockiert.');
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length) {
      throw new Error('Domain konnte nicht aufgelöst werden.');
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error('Ziel-IP liegt in einem geschützten Netzwerk.');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('geschützten')) {
      throw err;
    }
    throw new Error('Domain konnte nicht sicher überprüft werden.');
  }

  return parsed;
}

async function safeFetchText(url: string, maxBytes = 262144, timeoutMs = 6000): Promise<{ text: string; contentType: string; finalUrl: string }> {
  await assertSafePublicUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': 'SonoraDeckBot/1.0 (+https://sonoradeck.local)',
        Accept: 'text/html,application/json,application/xhtml+xml;q=0.9,*/*;q=0.8',
      },
    });

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (loc) {
        const nextUrl = new URL(loc, url).toString();
        await assertSafePublicUrl(nextUrl);
        const resp2 = await fetch(nextUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': 'SonoraDeckBot/1.0',
            Accept: 'text/html,application/json,*/*;q=0.8',
          },
        });
        const ct2 = resp2.headers.get('content-type') || '';
        if (ct2.startsWith('audio/') || ct2.includes('mpegurl')) {
          return { text: '', contentType: ct2, finalUrl: nextUrl };
        }
        const buf2 = Buffer.from(await resp2.arrayBuffer()).subarray(0, maxBytes);
        return { text: buf2.toString('utf8'), contentType: ct2, finalUrl: nextUrl };
      }
    }

    const ct = resp.headers.get('content-type') || '';
    if (ct.startsWith('audio/') || ct.includes('mpegurl') || ct.includes('octet-stream')) {
      return { text: '', contentType: ct, finalUrl: url };
    }
    const reader = resp.body?.getReader();
    if (!reader) {
      return { text: '', contentType: ct, finalUrl: url };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await reader.cancel().catch(() => {});
    const merged = Buffer.concat(chunks).subarray(0, maxBytes);
    return { text: merged.toString('utf8'), contentType: ct, finalUrl: url };
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMetaTag(html: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const p1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
    'i'
  );
  const m1 = html.match(p1);
  if (m1?.[1]) return decodeHtmlEntities(m1[1]);
  const p2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
    'i'
  );
  const m2 = html.match(p2);
  if (m2?.[1]) return decodeHtmlEntities(m2[1]);
  return '';
}

function extractHtmlTitle(html: string): string {
  const match = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return match?.[1] ? decodeHtmlEntities(match[1]) : '';
}

function extractYouTubeId(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase();
  if (host === 'youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0];
    return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
  }
  if (host.endsWith('youtube.com')) {
    const v = parsed.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1]) {
      return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
    }
  }
  return null;
}

function detectPlatform(parsed: URL): MediaPlatform {
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();
  if (host.endsWith('youtube.com') || host === 'youtu.be') return 'youtube';
  if (host.endsWith('soundcloud.com') || host === 'on.soundcloud.com') return 'soundcloud';
  if (host.endsWith('spotify.com')) return 'spotify';
  if (host.endsWith('twitch.tv')) return 'twitch';
  if (host.endsWith('vimeo.com')) return 'vimeo';
  if (host.endsWith('bandcamp.com')) return 'bandcamp';
  if (host.endsWith('tiktok.com')) return 'tiktok';
  if (host.endsWith('mixcloud.com')) return 'mixcloud';
  if (host.endsWith('dailymotion.com') || host === 'dai.ly') return 'dailymotion';
  if (/\.(mp3|ogg|wav|flac|aac|m4a|opus|webm)(\?|$)/i.test(pathname)) return 'direct';
  if (/\.(m3u8|pls)(\?|$)/i.test(pathname) || host.includes('radio') || host.includes('somafm') || host.includes('stream') || host.includes('icecast')) {
    return 'radio';
  }
  return 'other';
}

interface ResolvedMediaResult {
  title: string;
  artist: string;
  url: string;
  sourcePlatform: MediaPlatform;
  playbackMode: PlaybackMode;
  streamUrl: string;
  embedUrl: string;
  artworkUrl: string;
  durationSec: number;
  isLive: boolean;
}

async function resolveUniversalMedia(rawUrl: string): Promise<ResolvedMediaResult> {
  const parsed = await assertSafePublicUrl(rawUrl);
  const cleanUrl = parsed.toString();
  const platform = detectPlatform(parsed);

  // 1. YouTube (real duration & live flag via HTML search + oEmbed so long videos/livestreams are never cut off!)
  if (platform === 'youtube') {
    const videoId = extractYouTubeId(parsed);
    let title = 'YouTube Track';
    let artist = 'YouTube';
    let artworkUrl = videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '';
    let durationSec = 0;
    let isLive = parsed.pathname.includes('/live/');

    if (videoId) {
      try {
        const ytItems = await searchYouTubeHtmlList(videoId);
        const exact = ytItems.find((v) => v.videoId === videoId);
        if (exact) {
          if (exact.title) title = exact.title;
          if (exact.channel) artist = exact.channel;
          if (exact.thumbnailUrl) artworkUrl = exact.thumbnailUrl;
          durationSec = exact.isLive ? 0 : exact.durationSec;
          isLive = exact.isLive;
        }
      } catch {
        // fall through to oEmbed
      }
    }

    if (title === 'YouTube Track' || artist === 'YouTube') {
      try {
        const oe = await safeFetchText(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`,
          65536,
          5000
        );
        if (oe.text) {
          const json = JSON.parse(oe.text) as { title?: string; author_name?: string; thumbnail_url?: string };
          if (title === 'YouTube Track' && json.title) title = json.title;
          if (artist === 'YouTube' && json.author_name) artist = json.author_name;
          if (!artworkUrl && json.thumbnail_url) artworkUrl = json.thumbnail_url;
        }
      } catch {
        // keep fallback metadata
      }
    }

    return {
      title: title.slice(0, 200),
      artist: artist.slice(0, 120),
      url: cleanUrl,
      sourcePlatform: 'youtube',
      playbackMode: videoId ? 'youtube-embed' : 'external-worker',
      streamUrl: '',
      embedUrl: videoId ? `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0` : '',
      artworkUrl,
      durationSec,
      isLive,
    };
  }

  // 2. SoundCloud
  if (platform === 'soundcloud') {
    let title = 'SoundCloud Track';
    let artist = 'SoundCloud';
    let artworkUrl = '';
    try {
      const oe = await safeFetchText(
        `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(cleanUrl)}`,
        65536,
        5000
      );
      if (oe.text) {
        const json = JSON.parse(oe.text) as { title?: string; author_name?: string; thumbnail_url?: string };
        if (json.title) title = json.title;
        if (json.author_name) artist = json.author_name;
        if (json.thumbnail_url) artworkUrl = json.thumbnail_url;
      }
    } catch {
      // fallback
    }
    return {
      title: title.slice(0, 200),
      artist: artist.slice(0, 120),
      url: cleanUrl,
      sourcePlatform: 'soundcloud',
      playbackMode: 'soundcloud-embed',
      streamUrl: '',
      embedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(cleanUrl)}&auto_play=true&visual=true`,
      artworkUrl,
      durationSec: 215,
      isLive: false,
    };
  }

  // 3. Spotify (Full-Length Metadata + Full YouTube Playback Match — NEVER 30s Previews!)
  if (platform === 'spotify') {
    let title = 'Spotify Track';
    let artist = 'Spotify';
    let artworkUrl = '';
    let durationSec = 0;

    const spRes = extractSpotifyResource(cleanUrl);
    if (spRes) {
      // 3a. Try official Spotify Web API if configured
      try {
        const spToken = await getSpotifyAccessToken();
        if (spToken && spRes.type === 'track') {
          const spResp = await fetch(
            `https://api.spotify.com/v1/tracks/${encodeURIComponent(spRes.id)}`,
            {
              headers: { Authorization: `Bearer ${spToken}` },
              signal: AbortSignal.timeout(5000),
            }
          );
          if (spResp.ok) {
            const t = (await spResp.json()) as {
              name?: string;
              duration_ms?: number;
              artists?: Array<{ name?: string }>;
              album?: { images?: Array<{ url?: string }> };
            };
            if (t.name) title = t.name;
            const joinedArtists = (t.artists || []).map((a) => a.name).filter(Boolean).join(', ');
            if (joinedArtists) artist = joinedArtists;
            if (t.album?.images?.[0]?.url) artworkUrl = t.album.images[0].url;
            if (t.duration_ms && t.duration_ms > 0) durationSec = Math.round(t.duration_ms / 1000);
          }
        }
      } catch {
        // fall through to embed metadata parser
      }

      // 3b. Fallback to Spotify Embed __NEXT_DATA__ (provides full artist, title, real duration & artwork without API keys)
      if (artist === 'Spotify' || !durationSec || title === 'Spotify Track') {
        try {
          const embedData = await fetchSpotifyEmbedResource(spRes.type, spRes.id);
          const first = embedData.items[0];
          if (first) {
            if (title === 'Spotify Track' && first.title) title = first.title;
            if (artist === 'Spotify' && first.artist) artist = first.artist;
            if (!artworkUrl && (first.artworkUrl || embedData.collectionArtwork)) {
              artworkUrl = first.artworkUrl || embedData.collectionArtwork;
            }
            if (!durationSec && first.durationSec >= 45) durationSec = first.durationSec;
          }
        } catch {
          // fall through to oEmbed
        }
      }
    }

    // 3c. Fallback to Spotify oEmbed if still missing title/artwork
    if (title === 'Spotify Track' || !artworkUrl) {
      try {
        const oe = await safeFetchText(
          `https://open.spotify.com/oembed?url=${encodeURIComponent(cleanUrl)}`,
          65536,
          5000
        );
        if (oe.text) {
          const json = JSON.parse(oe.text) as { title?: string; thumbnail_url?: string };
          if (title === 'Spotify Track' && json.title) title = json.title;
          if (!artworkUrl && json.thumbnail_url) artworkUrl = json.thumbnail_url;
        }
      } catch {
        // fallback
      }
    }

    // Resolve full-length YouTube player so Browser playback ALSO plays the entire song instead of Spotify's 30s embed!
    let fullEmbedUrl = '';
    let playbackMode: PlaybackMode = 'external-worker';
    const ytMatch = await searchYouTubeBestFullMatch(artist, title, durationSec);
    if (ytMatch) {
      fullEmbedUrl = ytMatch.embedUrl;
      playbackMode = 'youtube-embed';
      if (durationSec < 60 && ytMatch.durationSec >= 60) {
        durationSec = ytMatch.durationSec;
      }
      if (!artworkUrl) artworkUrl = ytMatch.thumbnailUrl;
    }

    return {
      title: title.slice(0, 200),
      artist: artist.slice(0, 120),
      url: cleanUrl,
      sourcePlatform: 'spotify',
      playbackMode,
      streamUrl: '',
      embedUrl: fullEmbedUrl,
      artworkUrl,
      durationSec: durationSec >= 60 ? durationSec : 210,
      isLive: false,
    };
  }

  // 4. Vimeo
  if (platform === 'vimeo') {
    let title = 'Vimeo Media';
    let artist = 'Vimeo';
    let artworkUrl = '';
    let durationSec = 240;
    let videoId = parsed.pathname.split('/').filter(Boolean)[0] || '';
    try {
      const oe = await safeFetchText(
        `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(cleanUrl)}`,
        65536,
        5000
      );
      if (oe.text) {
        const json = JSON.parse(oe.text) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
          duration?: number;
          video_id?: number;
        };
        if (json.title) title = json.title;
        if (json.author_name) artist = json.author_name;
        if (json.thumbnail_url) artworkUrl = json.thumbnail_url;
        if (json.duration) durationSec = json.duration;
        if (json.video_id) videoId = String(json.video_id);
      }
    } catch {
      // fallback
    }
    return {
      title: title.slice(0, 200),
      artist: artist.slice(0, 120),
      url: cleanUrl,
      sourcePlatform: 'vimeo',
      playbackMode: /^\d+$/.test(videoId) ? 'vimeo-embed' : 'external-worker',
      streamUrl: '',
      embedUrl: /^\d+$/.test(videoId) ? `https://player.vimeo.com/video/${videoId}?autoplay=1` : '',
      artworkUrl,
      durationSec,
      isLive: false,
    };
  }

  // 5. Mixcloud
  if (platform === 'mixcloud') {
    let title = 'Mixcloud Set';
    let artist = 'Mixcloud';
    let artworkUrl = '';
    try {
      const oe = await safeFetchText(
        `https://www.mixcloud.com/oembed/?format=json&url=${encodeURIComponent(cleanUrl)}`,
        65536,
        5000
      );
      if (oe.text) {
        const json = JSON.parse(oe.text) as { title?: string; author_name?: string; image?: string };
        if (json.title) title = json.title;
        if (json.author_name) artist = json.author_name;
        if (json.image) artworkUrl = json.image;
      }
    } catch {
      // fallback
    }
    return {
      title: title.slice(0, 200),
      artist: artist.slice(0, 120),
      url: cleanUrl,
      sourcePlatform: 'mixcloud',
      playbackMode: 'mixcloud-embed',
      streamUrl: '',
      embedUrl: `https://player-widget.mixcloud.com/widget/iframe/?hide_cover=1&autoplay=1&feed=${encodeURIComponent(parsed.pathname)}`,
      artworkUrl,
      durationSec: 1800,
      isLive: false,
    };
  }

  // 6. Direct Audio or Radio Stream
  if (platform === 'direct' || platform === 'radio') {
    const baseName = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname)
      .replace(/\.(mp3|ogg|wav|flac|aac|m4a|opus|m3u8)$/i, '')
      .replace(/[-_]+/g, ' ');
    return {
      title: (baseName || parsed.hostname).slice(0, 200),
      artist: platform === 'radio' ? `Live-Stream (${parsed.hostname})` : parsed.hostname,
      url: cleanUrl,
      sourcePlatform: platform,
      playbackMode: 'direct-audio',
      streamUrl: cleanUrl,
      embedUrl: '',
      artworkUrl: '',
      durationSec: platform === 'radio' ? 0 : 210,
      isLive: platform === 'radio',
    };
  }

  // 7. TikTok / Twitch / Bandcamp / Dailymotion / Universal OpenGraph Media Site Resolver
  let title = parsed.hostname;
  let artist = parsed.hostname.replace(/^www\./, '');
  let artworkUrl = '';
  let streamUrl = '';
  let playbackMode: PlaybackMode = 'external-worker';
  let isLive = platform === 'twitch' && !parsed.pathname.includes('/videos/');

  if (platform === 'tiktok') {
    try {
      const oe = await safeFetchText(
        `https://www.tiktok.com/oembed?url=${encodeURIComponent(cleanUrl)}`,
        65536,
        5000
      );
      if (oe.text) {
        const json = JSON.parse(oe.text) as { title?: string; author_name?: string; thumbnail_url?: string };
        if (json.title) title = json.title;
        if (json.author_name) artist = json.author_name;
        if (json.thumbnail_url) artworkUrl = json.thumbnail_url;
      }
    } catch {
      // continue to OG fallback
    }
  } else {
    try {
      const fetched = await safeFetchText(cleanUrl, 196608, 6000);
      if (fetched.contentType.startsWith('audio/') || fetched.contentType.includes('mpegurl')) {
        return {
          title: (parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname).slice(0, 200),
          artist: parsed.hostname,
          url: cleanUrl,
          sourcePlatform: fetched.contentType.includes('mpegurl') ? 'radio' : 'direct',
          playbackMode: 'direct-audio',
          streamUrl: fetched.finalUrl,
          embedUrl: '',
          artworkUrl: '',
          durationSec: 0,
          isLive: true,
        };
      }
      const html = fetched.text;
      const ogTitle = extractMetaTag(html, 'og:title') || extractMetaTag(html, 'twitter:title') || extractHtmlTitle(html);
      const ogSite = extractMetaTag(html, 'og:site_name') || extractMetaTag(html, 'author');
      const ogImg = extractMetaTag(html, 'og:image') || extractMetaTag(html, 'twitter:image');
      const ogAudio = extractMetaTag(html, 'og:audio') || extractMetaTag(html, 'og:audio:secure_url');
      if (ogTitle) title = ogTitle;
      if (ogSite) artist = ogSite;
      if (ogImg && /^https?:\/\//i.test(ogImg)) artworkUrl = ogImg;
      if (ogAudio && /^https?:\/\//i.test(ogAudio)) {
        streamUrl = ogAudio;
        playbackMode = 'direct-audio';
      }
    } catch {
      // Fallback gracefully when site blocks headless scraping (still supported by yt-dlp bridge!)
      if (platform === 'twitch') {
        const chan = parsed.pathname.split('/').filter(Boolean)[0] || 'Twitch Stream';
        title = `Twitch Live: ${chan}`;
        artist = chan;
      }
    }
  }

  return {
    title: title.slice(0, 200),
    artist: artist.slice(0, 120),
    url: cleanUrl,
    sourcePlatform: platform,
    playbackMode,
    streamUrl,
    embedUrl: '',
    artworkUrl,
    durationSec: isLive ? 0 : 240,
    isLive,
  };
}

// --- Authoritative Bot State & Discord/TS3 Bridge Connectors (Backed by SQLite) ---
function getActiveCredentials() {
  const sq = getRuntimeSecrets();
  return {
    discordToken: sq.discordToken || process.env.DISCORD_BOT_TOKEN || '',
    discordGuildId: sq.discordGuildId || process.env.DISCORD_GUILD_ID || '',
    discordVoiceChannelId: sq.discordVoiceChannelId || process.env.DISCORD_VOICE_CHANNEL_ID || '',
    ts3Host: sq.ts3Host || process.env.TS3_HOST || '',
    ts3QueryPort: sq.ts3QueryPort || Number(process.env.TS3_QUERY_PORT || 10011),
    ts3ServerPort: sq.ts3ServerPort || Number(process.env.TS3_SERVER_PORT || 9987),
    ts3Username: sq.ts3Username || process.env.TS3_USERNAME || 'serveradmin',
    ts3Password: sq.ts3Password || process.env.TS3_PASSWORD || '',
    ts3ChannelId: sq.ts3ChannelId || process.env.TS3_CHANNEL_ID || '',
    ts3AudioBotUrl: sq.ts3AudioBotUrl || process.env.TS3_AUDIOBOT_URL || '',
    workerSecret: sq.workerSecret || process.env.BOT_WORKER_SECRET || '',
  };
}

const initialPublicCfg = getPublicSetupConfig();
const initialCreds = getActiveCredentials();

const botState: BotRuntimeState = {
  currentTrack: null,
  queue: [],
  history: [],
  isPlaying: false,
  positionSec: 0,
  volume: initialPublicCfg.media.defaultVolume,
  muted: false,
  repeatMode: 'off',
  shuffle: false,
  audioFilter: 'flat',
  voteSkips: [],
  voteSkipRatio: initialPublicCfg.media.voteSkipRatio,
  maxQueueLength: initialPublicCfg.media.maxQueueLength,
  allowListenerRequests: initialPublicCfg.media.allowListenerRequests,
  outputTargets: {
    discord: initialPublicCfg.discord.enabled,
    ts3: initialPublicCfg.ts3.enabled,
  },
  discordBridge: {
    configured: Boolean(initialCreds.discordToken),
    connected: false,
    botIdentity: initialCreds.discordToken ? 'Verbindet…' : 'Nicht in SQLite hinterlegt',
    serverLabel: initialPublicCfg.discord.serverLabel,
    channelLabel: initialPublicCfg.discord.channelLabel,
    workerOnline: false,
  },
  ts3Bridge: {
    configured: Boolean(initialCreds.ts3Host || initialCreds.ts3AudioBotUrl),
    connected: false,
    botIdentity:
      initialCreds.ts3Host || initialCreds.ts3AudioBotUrl
        ? initialPublicCfg.ts3.botNickname
        : 'Nicht in SQLite hinterlegt',
    serverLabel: initialPublicCfg.ts3.serverLabel,
    channelLabel: initialPublicCfg.ts3.channelLabel,
    workerOnline: false,
  },
  connectedUsers: [],
  connectedWorkers: 0,
  serverTimestamp: Date.now(),
};

function syncBotStateFromSqlite(): void {
  const cfg = getPublicSetupConfig();
  const creds = getActiveCredentials();
  botState.volume = cfg.media.defaultVolume;
  botState.maxQueueLength = cfg.media.maxQueueLength;
  botState.voteSkipRatio = cfg.media.voteSkipRatio;
  botState.allowListenerRequests = cfg.media.allowListenerRequests;
  botState.outputTargets.discord = cfg.discord.enabled;
  botState.outputTargets.ts3 = cfg.ts3.enabled;

  botState.discordBridge.configured = Boolean(creds.discordToken);
  botState.discordBridge.serverLabel = cfg.discord.serverLabel;
  botState.discordBridge.channelLabel = cfg.discord.channelLabel;
  if (!creds.discordToken) {
    botState.discordBridge.connected = false;
    botState.discordBridge.botIdentity = 'Nicht in SQLite hinterlegt';
  }

  botState.ts3Bridge.configured = Boolean(creds.ts3Host || creds.ts3AudioBotUrl);
  botState.ts3Bridge.serverLabel = cfg.ts3.serverLabel;
  botState.ts3Bridge.channelLabel = cfg.ts3.channelLabel;
  if (!creds.ts3Host && !creds.ts3AudioBotUrl) {
    botState.ts3Bridge.connected = false;
    botState.ts3Bridge.botIdentity = 'Nicht in SQLite hinterlegt';
  } else if (!botState.ts3Bridge.connected) {
    botState.ts3Bridge.botIdentity = cfg.ts3.botNickname;
  }
}

// Sync live discord.js runtime status into authoritative botState
function applyDiscordRuntimeToBotState(): void {
  const st = discordRuntime.getStatus();
  const creds = getActiveCredentials();
  botState.discordBridge.configured = Boolean(creds.discordToken);
  if (!creds.discordToken) {
    botState.discordBridge.connected = false;
    botState.discordBridge.botIdentity = 'Nicht in SQLite hinterlegt';
    return;
  }
  botState.discordBridge.connected = st.gatewayConnected;
  if (st.gatewayConnected) {
    const guildSuffix = st.guildCount > 0 ? ` · ${st.guildCount} Server` : ' · 0 Server';
    const voiceSuffix =
      st.voiceConnected && st.activeVoiceChannelName
        ? ` · Voice: ${st.activeVoiceChannelName}`
        : '';
    const audioSuffix =
      st.playerStatus === 'playing'
        ? ` · Audio aktiv (${st.activeAudioSource || 'DAVE'})`
        : st.playerStatus === 'buffering'
        ? ' · Puffert…'
        : st.lastAudioError
        ? ` · Fehler: ${st.lastAudioError.slice(0, 60)}`
        : '';
    botState.discordBridge.botIdentity = `${st.botUsername || 'Discord Bot'} (Online${guildSuffix}${voiceSuffix}${audioSuffix})`;
    if (st.activeGuildName) botState.discordBridge.serverLabel = st.activeGuildName;
    if (st.activeVoiceChannelName) botState.discordBridge.channelLabel = st.activeVoiceChannelName;
  } else if (st.gatewayError) {
    botState.discordBridge.botIdentity = st.gatewayError.slice(0, 100);
  } else if (st.botUsername) {
    botState.discordBridge.botIdentity = `${st.botUsername} (Verbinde Gateway…)`;
  }
}

function triggerDiscordAudioForCurrentTrack(): void {
  if (!botState.outputTargets.discord || !botState.isPlaying || !botState.currentTrack) {
    return;
  }
  const creds = getActiveCredentials();
  if (!creds.discordToken) return;
  void discordRuntime.playTrack(botState.currentTrack, {
    volume: botState.volume,
    muted: botState.muted,
    filter: botState.audioFilter,
    autoGuildId: creds.discordGuildId,
    autoVoiceChannelId: creds.discordVoiceChannelId,
  });
}

discordRuntime.setStatusListener(() => {
  applyDiscordRuntimeToBotState();
  broadcastState('discord:updated');
});

discordRuntime.setTrackEndedListener((endedTrackId) => {
  if (botState.isPlaying && botState.currentTrack && botState.currentTrack.id === endedTrackId) {
    advanceTrack(false);
    broadcastState('track:advanced');
  }
});

const RADIO_COMMAND_STATIONS: Record<string, { title: string; artist: string; url: string }> = {
  chillhop: {
    title: 'FluxFM Chillhop',
    artist: 'FluxFM Berlin · 24/7 Lo-Fi & Beats',
    url: 'https://streams.fluxfm.de/Chillhop/mp3-320/streams.fluxfm.de/',
  },
  club: {
    title: 'FluxFM Clubradio',
    artist: 'FluxFM Berlin · Electronic & House',
    url: 'https://streams.fluxfm.de/clubradio/mp3-320/streams.fluxfm.de/',
  },
  ilove: {
    title: 'I Love Radio',
    artist: 'I Love Music · Charts & Top Hits',
    url: 'https://streams.ilovemusic.de/iloveradio1.mp3',
  },
  dance: {
    title: 'I Love 2 Dance',
    artist: 'I Love Music · EDM & Festival',
    url: 'https://streams.ilovemusic.de/iloveradio2.mp3',
  },
  chillout: {
    title: 'Antenne Chillout',
    artist: 'Antenne Bayern · Ambient & Relax',
    url: 'https://stream.antenne.de/chillout/stream/mp3',
  },
  dlf: {
    title: 'Deutschlandfunk Live',
    artist: 'Deutschlandradio · Nachrichten & Kultur',
    url: 'https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3',
  },
};

const commandCooldowns = new Map<string, number>();

async function executeBotCommand(params: {
  commandName: string;
  args: string;
  actorId: string;
  actorName: string;
  role: UserRole;
  roleLabel?: string;
  isServerPrivilegeBypass?: boolean;
  discordRoleIds?: string[];
  guildId?: string;
  guildName?: string;
  channelId?: string;
  voiceChannelId?: string;
  botVoiceChannelId?: string;
  source: StoredCommandPlatform;
}): Promise<{
  ok: boolean;
  statusCode: number;
  message: string;
  command?: string;
  embedTitle?: string;
  embedColor?: number;
  embedFields?: Array<{ name: string; value: string; inline?: boolean }>;
  footerText?: string;
}> {
  const cleanName = params.commandName
    .trim()
    .toLowerCase()
    .replace(/^[/!]+/, '')
    .split(/\s+/)[0]
    .replace(/[^a-z0-9_-]/g, '');

  const serverProfile = params.guildId
    ? getManagedServerByGuildId(params.guildId)
    : getActiveDiscordManagedServer();
  const serverLabel = params.guildName || serverProfile?.name || botState.discordBridge.serverLabel || 'SonoraDeck';
  const footerText = `SonoraDeck · ${serverLabel}${params.roleLabel ? ` · ${params.roleLabel}` : ''}`;
  const bypassGuards = Boolean(params.isServerPrivilegeBypass || params.role === 'admin');

  if (!cleanName) {
    return {
      ok: false,
      statusCode: 400,
      message: 'Bitte gib einen gültigen Command an (z. B. /nowplaying).',
      footerText,
    };
  }

  const cmd = getBotCommandByName(cleanName);
  if (!cmd) {
    return {
      ok: false,
      statusCode: 404,
      message: `Unbekannter Command „/${cleanName}“. Nutze /help für alle verfügbaren Befehle.`,
      footerText,
    };
  }

  if (!cmd.enabled) {
    return {
      ok: false,
      statusCode: 403,
      message: `Der Command „/${cmd.name}“ ist derzeit deaktiviert.`,
      footerText,
    };
  }

  if (!cmd.platforms.includes(params.source)) {
    return {
      ok: false,
      statusCode: 403,
      message: `Der Command „/${cmd.name}“ ist für die Plattform „${params.source}“ nicht freigegeben.`,
      footerText,
    };
  }

  // Public Server Guard 1: Request Text-Channel Lock (Admins & Owners bypass)
  if (
    params.source === 'discord' &&
    serverProfile?.requestChannelId &&
    params.channelId &&
    params.channelId !== serverProfile.requestChannelId &&
    !bypassGuards &&
    !['help', 'serverinfo', 'setchannel'].includes(cmd.name)
  ) {
    return {
      ok: false,
      statusCode: 403,
      embedTitle: 'Falscher Textkanal',
      message: `Bot-Commands sind auf diesem Server auf <#${serverProfile.requestChannelId}> festgelegt.`,
      footerText,
    };
  }

  // Public Server Guard 2: DJ-Only Mode (blocks regular listeners on playback/queue actions)
  if (
    serverProfile?.djOnlyMode &&
    params.role === 'listener' &&
    !['nowplaying', 'queue', 'help', 'serverinfo'].includes(cmd.name)
  ) {
    return {
      ok: false,
      statusCode: 403,
      embedTitle: 'DJ-Only Modus aktiv',
      message: `Auf **${serverLabel}** ist der DJ-Only Schutzmodus aktiv. Nur DJs, Moderatoren, Server-Admins und Inhaber dürfen „/${cmd.name}“ nutzen.`,
      footerText,
    };
  }

  // Public Server Guard 3: Same Voice Channel requirement
  if (
    params.source === 'discord' &&
    serverProfile?.sameVoiceChannelOnly &&
    !bypassGuards &&
    ['play', 'pause', 'resume', 'stop', 'skip', 'voteskip', 'clear', 'volume', 'filter', 'radio', 'remove'].includes(cmd.name)
  ) {
    const activeBotVoice = params.botVoiceChannelId || '';
    if (activeBotVoice && params.voiceChannelId !== activeBotVoice) {
      return {
        ok: false,
        statusCode: 403,
        embedTitle: 'Sprachkanal erforderlich',
        message: 'Du musst im selben Sprachkanal wie der Bot sein, um diesen Befehl zu nutzen.',
        footerText,
      };
    }
  }

  // Server-side granular RBAC + optional explicit Discord Role ID authorization
  const hasAppRole = params.role === 'admin' || cmd.allowedRoles.includes(params.role);
  const hasExplicitDiscordRole =
    params.source === 'discord' &&
    cmd.allowedDiscordRoleIds.length > 0 &&
    Array.isArray(params.discordRoleIds) &&
    cmd.allowedDiscordRoleIds.some((rid) => params.discordRoleIds!.includes(rid));

  if (!hasAppRole && !hasExplicitDiscordRole) {
    return {
      ok: false,
      statusCode: 403,
      embedTitle: 'Keine Berechtigung',
      message: `Keine Berechtigung für „/${cmd.name}“. Erlaubte Rollen: ${cmd.allowedRoles.join(', ')}.`,
      footerText,
    };
  }

  // Per-user cooldown check (admins & owners bypass cooldown)
  if (cmd.cooldownSec > 0 && !bypassGuards) {
    const key = `${cmd.id}:${params.actorId}`;
    const lastUsed = commandCooldowns.get(key) || 0;
    const elapsedSec = (Date.now() - lastUsed) / 1000;
    if (elapsedSec < cmd.cooldownSec) {
      const remaining = Math.ceil(cmd.cooldownSec - elapsedSec);
      return {
        ok: false,
        statusCode: 429,
        embedTitle: 'Cooldown aktiv',
        message: `Bitte warte noch ${remaining}s, bevor du „/${cmd.name}“ erneut nutzt.`,
        footerText,
      };
    }
    commandCooldowns.set(key, Date.now());
  }

  const args = params.args.trim();

  const validatePublicTrackRules = (track: QueueTrack): string | null => {
    if (!serverProfile || bypassGuards) return null;
    if (serverProfile.blacklistedTerms.length > 0) {
      const hay = `${track.title} ${track.artist} ${track.url} ${args}`.toLowerCase();
      const matched = serverProfile.blacklistedTerms.find((term) => term && hay.includes(term));
      if (matched) {
        return `Dieser Titel wurde durch die Server-Sperrliste blockiert (Begriff: „${matched}“).`;
      }
    }
    if (
      serverProfile.maxTrackDurationMin > 0 &&
      !track.isLive &&
      track.durationSec > serverProfile.maxTrackDurationMin * 60
    ) {
      return `Titel ist zu lang. Maximal erlaubt auf diesem Server: ${serverProfile.maxTrackDurationMin} Minuten.`;
    }
    if (serverProfile.maxTracksPerUser > 0) {
      const userQueuedCount = botState.queue.filter((t) => t.requestedByUid === params.actorId).length;
      if (userQueuedCount >= serverProfile.maxTracksPerUser) {
        return `Du hast bereits ${userQueuedCount} Titel in der Warteschlange (Limit: ${serverProfile.maxTracksPerUser} pro Nutzer).`;
      }
    }
    return null;
  };

  const enqueueAndPlay = (track: QueueTrack): string => {
    const ruleErr = validatePublicTrackRules(track);
    if (ruleErr) {
      throw new Error(ruleErr);
    }
    if (botState.queue.length >= botState.maxQueueLength) {
      throw new Error(`Warteschlange ist voll (Max. ${botState.maxQueueLength} Titel).`);
    }
    if (!botState.currentTrack) {
      botState.currentTrack = track;
      botState.positionSec = 0;
      botState.isPlaying = true;
      botState.voteSkips = [];
      if (botState.outputTargets.discord) {
        discordRuntime.updateActivity(track.title);
        triggerDiscordAudioForCurrentTrack();
      }
      if (botState.outputTargets.ts3 && botState.ts3Bridge.configured) {
        void relayToTs3AudioBot(`/api/bot/use/0/(/play/${encodeURIComponent(track.url)})`);
      }
      broadcastState(`command:${cmd.name}`);
      return `Spiele jetzt ab: **${track.title}** (${track.artist})`;
    }
    botState.queue.push(track);
    broadcastState(`command:${cmd.name}`);
    return `Zur Warteschlange hinzugefügt (#${botState.queue.length}): **${track.title}**`;
  };

  try {
    // Custom admin-defined commands
    if (!cmd.isBuiltin) {
      incrementCommandUsage(cmd.id);
      if (cmd.customAction === 'reply') {
        const msg = cmd.customPayload || `Command /${cmd.name} erfolgreich ausgeführt.`;
        return { ok: true, statusCode: 200, command: cmd.name, message: msg };
      }
      if (cmd.customAction === 'set_filter') {
        const mode = (cmd.customPayload || 'flat').toLowerCase() as AudioFilter;
        if (!['flat', 'bassboost', 'nightcore', 'vocal', 'vaporwave', 'radio'].includes(mode)) {
          return { ok: false, statusCode: 400, message: 'Ungültiger Audio-Filter im Custom-Command.' };
        }
        botState.audioFilter = mode;
        if (botState.currentTrack && botState.isPlaying) {
          triggerDiscordAudioForCurrentTrack();
        }
        broadcastState('command:custom_filter');
        return { ok: true, statusCode: 200, command: cmd.name, message: `Audio-DSP Filter aktiviert: ${mode}` };
      }
      if (cmd.customAction === 'play_url') {
        if (!cmd.customPayload) {
          return { ok: false, statusCode: 400, message: 'Für diesen Custom-Command ist keine Ziel-URL hinterlegt.' };
        }
        const resolved = await resolveUniversalMedia(cmd.customPayload);
        const track: QueueTrack = {
          id: `trk_${crypto.randomBytes(5).toString('hex')}`,
          ...resolved,
          requestedByUid: params.actorId,
          requestedByName: params.actorName,
          requestedByRole: params.role,
          addedAt: Date.now(),
        };
        const msg = enqueueAndPlay(track);
        return { ok: true, statusCode: 200, command: cmd.name, message: msg };
      }
    }

    // Built-in commands
    switch (cmd.name) {
      case 'play': {
        if (!args) {
          return { ok: false, statusCode: 400, message: 'Verwendung: /play <URL oder Song-Titel>' };
        }
        let track: QueueTrack;
        if (/^https?:\/\//i.test(args)) {
          const resolved = await resolveUniversalMedia(args);
          track = {
            id: `trk_${crypto.randomBytes(5).toString('hex')}`,
            ...resolved,
            requestedByUid: params.actorId,
            requestedByName: params.actorName,
            requestedByRole: params.role,
            addedAt: Date.now(),
          };
        } else {
          // Search query: construct track so Discord runtime streams directly via SoundCloud/YouTube resolver
          track = {
            id: `trk_${crypto.randomBytes(5).toString('hex')}`,
            title: args.slice(0, 140),
            artist: 'Suche',
            url: `https://soundcloud.com/search?q=${encodeURIComponent(args)}`,
            sourcePlatform: 'soundcloud',
            playbackMode: 'external-worker',
            streamUrl: '',
            embedUrl: '',
            artworkUrl: '',
            durationSec: 210,
            isLive: false,
            requestedByUid: params.actorId,
            requestedByName: params.actorName,
            requestedByRole: params.role,
            addedAt: Date.now(),
          };
        }
        incrementCommandUsage(cmd.id);
        const msg = enqueueAndPlay(track);
        return { ok: true, statusCode: 200, command: cmd.name, message: msg };
      }

      case 'pause': {
        botState.isPlaying = false;
        discordRuntime.pauseAudio();
        void relayToTs3AudioBot('/api/bot/use/0/(/pause)');
        incrementCommandUsage(cmd.id);
        broadcastState('command:pause');
        return { ok: true, statusCode: 200, command: cmd.name, message: 'Wiedergabe pausiert.' };
      }

      case 'resume': {
        if (!botState.currentTrack) {
          return { ok: false, statusCode: 400, message: 'Aktuell ist kein Titel geladen.' };
        }
        botState.isPlaying = true;
        const dcStatus = discordRuntime.getStatus();
        if (dcStatus.playerStatus === 'paused') {
          discordRuntime.resumeAudio();
        } else {
          triggerDiscordAudioForCurrentTrack();
        }
        void relayToTs3AudioBot('/api/bot/use/0/(/play)');
        incrementCommandUsage(cmd.id);
        broadcastState('command:resume');
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          message: `Wiedergabe fortgesetzt: ${botState.currentTrack.title}`,
        };
      }

      case 'stop': {
        botState.currentTrack = null;
        botState.isPlaying = false;
        botState.positionSec = 0;
        botState.voteSkips = [];
        discordRuntime.stopAudio();
        void relayToTs3AudioBot('/api/bot/use/0/(/stop)');
        incrementCommandUsage(cmd.id);
        broadcastState('command:stop');
        return { ok: true, statusCode: 200, command: cmd.name, message: 'Wiedergabe gestoppt.' };
      }

      case 'skip': {
        if (!botState.currentTrack) {
          return { ok: false, statusCode: 400, message: 'Es läuft aktuell kein Titel zum Überspringen.' };
        }
        const prevTitle = botState.currentTrack.title;
        advanceTrack(true);
        incrementCommandUsage(cmd.id);
        broadcastState('command:skip');
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          message: botState.currentTrack
            ? `Übersprungen: ${prevTitle} → Jetzt läuft: ${botState.currentTrack.title}`
            : `Übersprungen: ${prevTitle}. Warteschlange ist jetzt leer.`,
        };
      }

      case 'voteskip': {
        if (!botState.currentTrack) {
          return { ok: false, statusCode: 400, message: 'Aktuell läuft kein Titel.' };
        }
        if (!botState.voteSkips.includes(params.actorId)) {
          botState.voteSkips.push(params.actorId);
        }
        const activeCount = Math.max(1, botState.connectedUsers.length);
        const needed = Math.max(1, Math.ceil(activeCount * botState.voteSkipRatio));
        incrementCommandUsage(cmd.id);
        if (botState.voteSkips.length >= needed) {
          advanceTrack(true);
          broadcastState('command:voteskip');
          return { ok: true, statusCode: 200, command: cmd.name, message: 'Vote-Skip erreicht — Titel übersprungen!' };
        }
        broadcastState('command:voteskip');
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          message: `Vote-Skip gezählt (${botState.voteSkips.length}/${needed}).`,
        };
      }

      case 'queue': {
        incrementCommandUsage(cmd.id);
        if (!botState.currentTrack && botState.queue.length === 0) {
          return { ok: true, statusCode: 200, command: cmd.name, message: 'Die Warteschlange ist leer.' };
        }
        const lines: string[] = [];
        if (botState.currentTrack) {
          lines.push(`Aktuell: ${botState.currentTrack.title} (${botState.currentTrack.artist})`);
        }
        if (botState.queue.length > 0) {
          const preview = botState.queue
            .slice(0, 5)
            .map((t, idx) => `${idx + 1}. ${t.title}`)
            .join(' | ');
          lines.push(`Nächste (${botState.queue.length}): ${preview}`);
        }
        return { ok: true, statusCode: 200, command: cmd.name, message: lines.join('\n') };
      }

      case 'nowplaying': {
        incrementCommandUsage(cmd.id);
        if (!botState.currentTrack) {
          return { ok: true, statusCode: 200, command: cmd.name, message: 'Aktuell läuft kein Titel.' };
        }
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          message: `Jetzt läuft: ${botState.currentTrack.title} — ${botState.currentTrack.artist} (${botState.isPlaying ? 'Aktiv' : 'Pausiert'}, Lautstärke ${botState.volume}%, Filter ${botState.audioFilter})`,
        };
      }

      case 'clear': {
        const count = botState.queue.length;
        botState.queue = [];
        incrementCommandUsage(cmd.id);
        broadcastState('command:clear');
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          message: `Warteschlange geleert (${count} Titel entfernt).`,
        };
      }

      case 'volume': {
        const maxAllowed = serverProfile?.maxVolume ?? 100;
        const val = Number(args);
        if (!args || !Number.isFinite(val)) {
          return {
            ok: false,
            statusCode: 400,
            message: `Aktuelle Lautstärke: ${botState.volume}% (Server-Limit: ${maxAllowed}%). Verwendung: /volume <0-${maxAllowed}>`,
            footerText,
          };
        }
        const rawClamped = Math.max(0, Math.min(100, Math.round(val)));
        const clamped = bypassGuards ? rawClamped : Math.min(rawClamped, maxAllowed);
        botState.volume = clamped;
        botState.muted = clamped === 0;
        discordRuntime.setVolume(botState.volume, botState.muted);
        void relayToTs3AudioBot(`/api/bot/use/0/(/volume/${clamped})`);
        incrementCommandUsage(cmd.id);
        broadcastState('command:volume');
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          embedTitle: 'Lautstärke angepasst',
          message: `Lautstärke auf **${clamped}%** gesetzt${!bypassGuards && rawClamped > maxAllowed ? ` (Server-Maximum: ${maxAllowed}%)` : ''}.`,
          footerText,
        };
      }

      case 'filter': {
        const mode = args.toLowerCase() as AudioFilter;
        if (!['flat', 'bassboost', 'nightcore', 'vocal', 'vaporwave', 'radio'].includes(mode)) {
          return {
            ok: false,
            statusCode: 400,
            message: 'Verwendung: /filter <flat | bassboost | nightcore | vocal | vaporwave | radio>',
          };
        }
        botState.audioFilter = mode;
        if (botState.currentTrack && botState.isPlaying) {
          triggerDiscordAudioForCurrentTrack();
        }
        incrementCommandUsage(cmd.id);
        broadcastState('command:filter');
        return { ok: true, statusCode: 200, command: cmd.name, message: `Audio-DSP Filter auf „${mode}“ umgestellt.` };
      }

      case 'radio': {
        const key = (args.toLowerCase() || 'chillhop').trim();
        const station = RADIO_COMMAND_STATIONS[key];
        if (!station) {
          return {
            ok: false,
            statusCode: 400,
            message: `Unbekannter Sender. Verfügbar: ${Object.keys(RADIO_COMMAND_STATIONS).join(', ')}`,
          };
        }
        const track: QueueTrack = {
          id: `trk_${crypto.randomBytes(5).toString('hex')}`,
          title: station.title,
          artist: station.artist,
          url: station.url,
          sourcePlatform: 'radio',
          playbackMode: 'direct-audio',
          streamUrl: station.url,
          embedUrl: '',
          artworkUrl: '',
          durationSec: 0,
          isLive: true,
          requestedByUid: params.actorId,
          requestedByName: params.actorName,
          requestedByRole: params.role,
          addedAt: Date.now(),
        };
        // Radio starts immediately on the deck
        botState.currentTrack = track;
        botState.positionSec = 0;
        botState.isPlaying = true;
        botState.voteSkips = [];
        if (botState.outputTargets.discord) {
          discordRuntime.updateActivity(track.title);
          triggerDiscordAudioForCurrentTrack();
        }
        if (botState.outputTargets.ts3 && botState.ts3Bridge.configured) {
          void relayToTs3AudioBot(`/api/bot/use/0/(/play/${encodeURIComponent(track.url)})`);
        }
        incrementCommandUsage(cmd.id);
        broadcastState('command:radio');
        return { ok: true, statusCode: 200, command: cmd.name, message: `Live-Radio gestartet: ${station.title}` };
      }

      case 'join': {
        const creds = getActiveCredentials();
        const targetGuild = params.guildId || creds.discordGuildId;
        const targetChannel = params.voiceChannelId || creds.discordVoiceChannelId;
        if (!targetGuild || !targetChannel) {
          return {
            ok: false,
            statusCode: 400,
            message: 'Kein Sprachkanal gefunden. Tritt zuerst einem Discord-Sprachkanal bei oder wähle einen Server im Webinterface.',
          };
        }
        const joined = await discordRuntime.joinVoice(targetGuild, targetChannel);
        if (!joined.ok) {
          return { ok: false, statusCode: 400, message: joined.error || 'Voice-Beitritt fehlgeschlagen.' };
        }
        incrementCommandUsage(cmd.id);
        applyDiscordRuntimeToBotState();
        broadcastState('command:join');
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          message: `Bot ist „${joined.channelName}“ auf ${joined.guildName} beigetreten.`,
        };
      }

      case 'leave': {
        discordRuntime.leaveVoice();
        incrementCommandUsage(cmd.id);
        applyDiscordRuntimeToBotState();
        broadcastState('command:leave');
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          embedTitle: 'Sprachkanal verlassen',
          message: 'Bot hat den Sprachkanal verlassen.',
          footerText,
        };
      }

      case 'remove': {
        const pos = Math.floor(Number(args));
        if (!Number.isFinite(pos) || pos < 1 || pos > botState.queue.length) {
          return {
            ok: false,
            statusCode: 400,
            message:
              botState.queue.length === 0
                ? 'Die Warteschlange ist leer.'
                : `Ungültige Position. Bitte eine Zahl zwischen 1 und ${botState.queue.length} angeben.`,
            footerText,
          };
        }
        const [removed] = botState.queue.splice(pos - 1, 1);
        incrementCommandUsage(cmd.id);
        broadcastState('command:remove');
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          embedTitle: 'Titel entfernt',
          message: `Position #${pos} entfernt: **${removed.title}**`,
          footerText,
        };
      }

      case '247': {
        if (!serverProfile) {
          return {
            ok: false,
            statusCode: 400,
            message: 'Kein gespeichertes Server-Profil für diesen Server gefunden.',
            footerText,
          };
        }
        const next247 = !serverProfile.stay247;
        updateManagedServer(serverProfile.id, { stay247: next247 });
        incrementCommandUsage(cmd.id);
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          embedTitle: '24/7 Modus aktualisiert',
          embedColor: next247 ? 0x10b981 : 0xd97706,
          message: next247
            ? `**24/7 Modus aktiviert** für ${serverProfile.name}. Der Bot bleibt dauerhaft im Sprachkanal.`
            : `**24/7 Modus deaktiviert** für ${serverProfile.name}. Auto-Disconnect nach ${serverProfile.autoDisconnectMin} Min. Inaktivität.`,
          footerText,
        };
      }

      case 'djonly': {
        if (!serverProfile) {
          return {
            ok: false,
            statusCode: 400,
            message: 'Kein gespeichertes Server-Profil für diesen Server gefunden.',
            footerText,
          };
        }
        const nextDjOnly = !serverProfile.djOnlyMode;
        updateManagedServer(serverProfile.id, { djOnlyMode: nextDjOnly });
        incrementCommandUsage(cmd.id);
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          embedTitle: 'DJ-Only Modus aktualisiert',
          embedColor: nextDjOnly ? 0x10b981 : 0xd97706,
          message: nextDjOnly
            ? '**DJ-Only Modus aktiviert.** Nur DJs, Moderatoren, Server-Admins und Inhaber können Musik steuern.'
            : '**DJ-Only Modus deaktiviert.** Alle Server-Mitglieder können wieder gemäß Command-Rechten Musik abspielen.',
          footerText,
        };
      }

      case 'setchannel': {
        if (!serverProfile) {
          return {
            ok: false,
            statusCode: 400,
            message: 'Kein gespeichertes Server-Profil für diesen Server gefunden.',
            footerText,
          };
        }
        const rawArg = params.args.trim();
        const lowerArg = rawArg.toLowerCase();

        // Clear restriction -> allow commands in all text channels again
        if (['reset', 'clear', 'all', 'alle', 'off', 'aus', 'none'].includes(lowerArg)) {
          updateManagedServer(serverProfile.id, { requestChannelId: '' });
          incrementCommandUsage(cmd.id);
          return {
            ok: true,
            statusCode: 200,
            command: cmd.name,
            embedTitle: 'Command-Kanal freigegeben (Live)',
            embedColor: 0x10b981,
            message: `Bot-Commands für **${serverProfile.name}** sind ab sofort wieder in **allen Textkanälen** erlaubt.\n_Kein Bot-Neustart nötig — Musik läuft ohne Unterbrechung weiter._`,
            footerText,
          };
        }

        const parsedId = rawArg.replace(/^<#/, '').replace(/>$/, '').replace(/[^0-9]/g, '');
        const targetChannelId =
          parsedId || (params.source === 'discord' ? (params.channelId || '').replace(/[^0-9]/g, '') : '');

        if (!targetChannelId || targetChannelId.length < 16 || targetChannelId.length > 22) {
          return {
            ok: false,
            statusCode: 400,
            message:
              'Bitte wähle einen Discord-Textkanal (z. B. `/setchannel channel:#musik-bot`, direkt im Zielkanal `/setchannel`, oder `/setchannel alle:True` für alle Kanäle).',
            footerText,
          };
        }

        updateManagedServer(serverProfile.id, { requestChannelId: targetChannelId });
        incrementCommandUsage(cmd.id);
        const chName = serverProfile.guildId
          ? discordRuntime.getLiveTextChannelName(serverProfile.guildId, targetChannelId)
          : '';
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          embedTitle: 'Command-Kanal live festgelegt',
          embedColor: 0x10b981,
          message: `Bot-Commands für **${serverProfile.name}** sind ab sofort live auf <#${targetChannelId}>${chName ? ` (#${chName})` : ''} festgelegt.\n_Sofort aktiv ohne Bot-Neustart · Admins & Inhaber können den Kanal jederzeit ändern._`,
          footerText,
        };
      }

      case 'serverinfo': {
        const dc = discordRuntime.getStatus();
        incrementCommandUsage(cmd.id);
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          embedTitle: `Server-Konfiguration · ${serverLabel}`,
          embedColor: 0x10b981,
          message: serverProfile
            ? `Öffentlicher Multi-Server Bot-Status für **${serverProfile.name}**`
            : 'Aktive SonoraDeck Server-Instanz',
          embedFields: [
            {
              name: 'Team & Leitung',
              value: serverProfile
                ? `${serverProfile.ownerCount} Inhaber · ${serverProfile.adminCount} Admins · ${serverProfile.memberCount} gesamt`
                : 'Standard-Konfiguration',
              inline: true,
            },
            {
              name: 'Command-Kanal',
              value: serverProfile?.requestChannelId
                ? `<#${serverProfile.requestChannelId}>`
                : 'Alle Textkanäle',
              inline: true,
            },
            {
              name: 'Schutzmodus',
              value: serverProfile
                ? `DJ-Only: ${serverProfile.djOnlyMode ? 'An' : 'Aus'} · Gleicher Voice: ${serverProfile.sameVoiceChannelOnly ? 'An' : 'Aus'}`
                : 'Standard',
              inline: true,
            },
            {
              name: '24/7 & Auto-Leave',
              value: serverProfile
                ? serverProfile.stay247
                  ? '24/7 Aktiv'
                  : `Auto-Leave nach ${serverProfile.autoDisconnectMin} Min.`
                : 'Standard',
              inline: true,
            },
            {
              name: 'Limits',
              value: serverProfile
                ? `Max. Vol: ${serverProfile.maxVolume}% · Max. Dauer: ${serverProfile.maxTrackDurationMin > 0 ? `${serverProfile.maxTrackDurationMin}m` : '∞'} · Pro Nutzer: ${serverProfile.maxTracksPerUser > 0 ? serverProfile.maxTracksPerUser : '∞'}`
                : 'Standard',
              inline: true,
            },
            {
              name: 'Voice & Verschlüsselung',
              value: dc.voiceConnected
                ? `Verbunden (${dc.activeVoiceChannelName}) · ${dc.daveSessionReady ? 'DAVE E2EE' : dc.encryptionMode || 'Ready'}`
                : 'Nicht im Sprachkanal',
              inline: true,
            },
            {
              name: 'Deine Rolle',
              value: params.roleLabel || params.role,
              inline: true,
            },
          ],
          footerText,
        };
      }

      case 'help': {
        const enabledCmds = listBotCommands()
          .filter((c) => c.enabled && c.platforms.includes(params.source))
          .map((c) => `\`/${c.name}\` — ${c.description}`)
          .slice(0, 20);
        incrementCommandUsage(cmd.id);
        return {
          ok: true,
          statusCode: 200,
          command: cmd.name,
          embedTitle: 'SonoraDeck · Befehlsübersicht',
          embedColor: 0xd97706,
          message: enabledCmds.join('\n') || 'Keine aktiven Befehle konfiguriert.',
          embedFields: [
            {
              name: 'Deine erkannte Rolle',
              value: params.roleLabel || params.role,
              inline: true,
            },
            {
              name: 'Aktiver Server',
              value: serverLabel,
              inline: true,
            },
          ],
          footerText,
        };
      }

      default:
        return {
          ok: false,
          statusCode: 400,
          message: `Command „/${cmd.name}“ hat keinen Handler.`,
          footerText,
        };
    }
  } catch (err) {
    return {
      ok: false,
      statusCode: 400,
      message: err instanceof Error ? err.message : 'Command fehlgeschlagen.',
      footerText,
    };
  }
}

// Auto-register any public Discord server when the bot joins or connects to Gateway
discordRuntime.setGuildDiscoveredListener((guild) => {
  try {
    upsertDiscordGuildOnJoin({
      guildId: guild.guildId,
      guildName: guild.guildName,
      ownerDiscordId: guild.ownerDiscordId,
      defaultVoiceChannelId: guild.defaultVoiceChannelId,
      defaultVoiceChannelName: guild.defaultVoiceChannelName,
    });
  } catch {
    // non-fatal
  }
});

// Wire live Discord Slash Command interactions into our unified Multi-Owner & Multi-Server RBAC engine
discordRuntime.setCommandHandler(
  async (ctx) => {
    const serverProfile = ctx.guildId ? getManagedServerByGuildId(ctx.guildId) : null;
    const isGlobalOwner = isGlobalOwnerMatch({ discordUserId: ctx.userId });
    const storedServerRole = ctx.guildId ? resolveDiscordUserServerRole(ctx.guildId, ctx.userId) : null;

    let resolvedRole: UserRole = 'listener';
    let roleLabel = 'Zuhörer';
    let isServerPrivilegeBypass = false;

    if (isGlobalOwner) {
      resolvedRole = 'admin';
      roleLabel = 'Plattform-Inhaber';
      isServerPrivilegeBypass = true;
    } else if (ctx.isGuildOwner || storedServerRole === 'owner') {
      resolvedRole = 'admin';
      roleLabel = 'Server-Inhaber';
      isServerPrivilegeBypass = true;
    } else if (
      ctx.isGuildAdmin ||
      storedServerRole === 'admin' ||
      Boolean(serverProfile?.adminDiscordRoleId && ctx.memberRoleIds.includes(serverProfile.adminDiscordRoleId))
    ) {
      resolvedRole = 'admin';
      roleLabel = 'Server-Admin';
      isServerPrivilegeBypass = true;
    } else if (
      storedServerRole === 'dj' ||
      Boolean(serverProfile?.djDiscordRoleId && ctx.memberRoleIds.includes(serverProfile.djDiscordRoleId))
    ) {
      resolvedRole = 'dj';
      roleLabel = 'DJ';
    } else if (
      storedServerRole === 'moderator' ||
      Boolean(serverProfile?.modDiscordRoleId && ctx.memberRoleIds.includes(serverProfile.modDiscordRoleId))
    ) {
      resolvedRole = 'moderator';
      roleLabel = 'Moderator';
    }

    const res = await executeBotCommand({
      commandName: ctx.commandName,
      args: ctx.args,
      actorId: `discord:${ctx.userId}`,
      actorName: ctx.username,
      role: resolvedRole,
      roleLabel,
      isServerPrivilegeBypass,
      discordRoleIds: ctx.memberRoleIds,
      guildId: ctx.guildId,
      guildName: ctx.guildName,
      channelId: ctx.channelId,
      voiceChannelId: ctx.memberVoiceChannelId || serverProfile?.voiceChannelId || '',
      botVoiceChannelId: ctx.botVoiceChannelId,
      source: 'discord',
    });
    return {
      ok: res.ok,
      message: res.message,
      embedTitle: res.embedTitle,
      embedColor: res.embedColor,
      embedFields: res.embedFields,
      footerText: res.footerText,
    };
  },
  () => listBotCommands()
);

// Probe real Discord bot token stored in SQLite & connect live Discord Gateway client
async function probeDiscordConnection(): Promise<void> {
  const cfg = getPublicSetupConfig();
  const creds = getActiveCredentials();
  botState.discordBridge.configured = Boolean(creds.discordToken);
  if (!creds.discordToken || !cfg.discord.enabled) {
    await discordRuntime.disconnect();
    applyDiscordRuntimeToBotState();
    return;
  }

  const inspection = await discordRuntime.inspectTokenViaRest(creds.discordToken);
  if (!inspection.valid) {
    await discordRuntime.disconnect();
    botState.discordBridge.connected = false;
    botState.discordBridge.botIdentity = inspection.error || 'Token ungültig oder abgelaufen';
    return;
  }

  // Auto-save exact verified Discord Application / Client ID into SQLite so Invite Link always works
  if (inspection.applicationId && inspection.applicationId !== cfg.discord.clientId) {
    saveSetupConfig({ discord: { clientId: inspection.applicationId } }, 'system');
  }

  await discordRuntime.syncConnection({
    token: creds.discordToken,
    enabled: cfg.discord.enabled,
    guildId: creds.discordGuildId,
    voiceChannelId: creds.discordVoiceChannelId,
    activityText: botState.currentTrack?.title || 'SonoraDeck Musik-Deck',
  });

  applyDiscordRuntimeToBotState();
}

// Relay command to real TS3AudioBot HTTP API configured in SQLite
async function relayToTs3AudioBot(commandPath: string): Promise<void> {
  const { ts3AudioBotUrl } = getActiveCredentials();
  if (!ts3AudioBotUrl) return;
  try {
    await assertSafePublicUrl(ts3AudioBotUrl);
    const target = `${ts3AudioBotUrl.replace(/\/+$/, '')}${commandPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(target, { signal: controller.signal });
      botState.ts3Bridge.connected = res.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    botState.ts3Bridge.connected = false;
  }
}

async function probeTs3Connection(): Promise<void> {
  const creds = getActiveCredentials();
  botState.ts3Bridge.configured = Boolean(creds.ts3Host || creds.ts3AudioBotUrl);
  if (creds.ts3AudioBotUrl) {
    await relayToTs3AudioBot('/api/bot/list');
    if (botState.ts3Bridge.connected) {
      botState.ts3Bridge.botIdentity = creds.ts3Username || 'TS3AudioBot aktiv';
    }
  } else if (creds.ts3Host) {
    botState.ts3Bridge.connected = false;
    botState.ts3Bridge.botIdentity = `${creds.ts3Host}:${creds.ts3ServerPort} (Worker bereit)`;
  } else {
    botState.ts3Bridge.connected = false;
    botState.ts3Bridge.botIdentity = 'Nicht in SQLite hinterlegt';
  }
}

function buildSetupDiagnostics() {
  recomputePresence();
  const cfg = getPublicSetupConfig();
  const creds = getActiveCredentials();
  const appUrl = process.env.APP_URL || `http://localhost:${PORT}`;
  const wsEndpoint = appUrl.replace(/^http/, 'ws').replace(/\/+$/, '') + '/ws';
  return {
    webServerOnline: true,
    firebaseConfigured: Boolean(firebaseConfig.projectId),
    sqliteReady: isSqliteReady(),
    sqliteFile: cfg.sqliteFile,
    setupCompleted: cfg.setupCompleted,
    discordTokenSet: Boolean(creds.discordToken),
    discordConnected: botState.discordBridge.connected,
    discordBotIdentity: botState.discordBridge.botIdentity,
    ts3Configured: Boolean(creds.ts3Host || creds.ts3AudioBotUrl),
    ts3Connected: botState.ts3Bridge.connected,
    ts3Identity: botState.ts3Bridge.botIdentity,
    workerSecretSet: Boolean(creds.workerSecret),
    connectedWorkers: botState.connectedWorkers,
    wsEndpoint,
    checkedAt: Date.now(),
  };
}

// --- WebSocket Clients & Broadcast ---
interface ClientSession {
  ws: WebSocket;
  kind: 'browser' | 'worker';
  ip: string;
  isAlive: boolean;
  connectedAt: number;
  sessionKey?: string;
  user?: ConnectedPresence;
  workerPlatforms?: { discord?: boolean; ts3?: boolean };
}

const wsSessions = new Set<ClientSession>();
const MAX_WS_TOTAL = 200;
const MAX_WS_PER_IP = 15;
const workerAuthFailures = new Map<string, { count: number; lockedUntil: number }>();

function recomputePresence(): void {
  const uniqueUsers = new Map<string, ConnectedPresence>();
  let workerCount = 0;
  let discordWorker = false;
  let ts3Worker = false;

  for (const s of wsSessions) {
    if (s.ws.readyState !== WebSocket.OPEN) continue;
    if (s.kind === 'browser' && s.user) {
      uniqueUsers.set(s.user.uid, s.user);
    }
    if (s.kind === 'worker') {
      workerCount += 1;
      if (s.workerPlatforms?.discord) discordWorker = true;
      if (s.workerPlatforms?.ts3) ts3Worker = true;
    }
  }

  botState.connectedUsers = Array.from(uniqueUsers.values());
  botState.connectedWorkers = workerCount;
  botState.discordBridge.workerOnline = discordWorker;
  botState.ts3Bridge.workerOnline = ts3Worker;
}

function broadcastState(eventType = 'state:sync'): void {
  recomputePresence();
  botState.serverTimestamp = Date.now();
  const payload = JSON.stringify({ type: eventType, state: botState });
  for (const s of wsSessions) {
    const isAuthed = (s.kind === 'browser' && Boolean(s.user)) || s.kind === 'worker';
    if (isAuthed && s.ws.readyState === WebSocket.OPEN) {
      try {
        s.ws.send(payload);
      } catch {
        // Ignore transient write errors on closing sockets
      }
    }
  }
}

function advanceTrack(manualSkip = false): void {
  if (botState.currentTrack) {
    const finished = botState.currentTrack;
    if (!manualSkip && botState.repeatMode === 'track') {
      botState.positionSec = 0;
      botState.voteSkips = [];
      botState.isPlaying = true;
      triggerDiscordAudioForCurrentTrack();
      return;
    }
    botState.history = [finished, ...botState.history.slice(0, 29)];
    if (botState.repeatMode === 'queue') {
      botState.queue.push({ ...finished, id: `trk_${crypto.randomBytes(5).toString('hex')}` });
    }
  }

  botState.voteSkips = [];
  if (botState.queue.length === 0) {
    botState.currentTrack = null;
    botState.isPlaying = false;
    botState.positionSec = 0;
    discordRuntime.stopAudio();
    void relayToTs3AudioBot('/api/bot/use/0/(/stop)');
    return;
  }

  let nextIndex = 0;
  if (botState.shuffle && botState.queue.length > 1) {
    nextIndex = Math.floor(Math.random() * botState.queue.length);
  }
  const [nextTrack] = botState.queue.splice(nextIndex, 1);
  botState.currentTrack = nextTrack;
  botState.positionSec = 0;
  botState.isPlaying = true;

  if (
    nextTrack.sourcePlatform === 'spotify' &&
    !nextTrack.embedUrl.startsWith('https://www.youtube-nocookie.com/embed/')
  ) {
    void enrichSpotifyTrackWithFullPlayback(nextTrack);
  }

  if (botState.outputTargets.discord) {
    discordRuntime.updateActivity(nextTrack.title);
    triggerDiscordAudioForCurrentTrack();
  }
  if (botState.outputTargets.ts3 && botState.ts3Bridge.configured) {
    void relayToTs3AudioBot(`/api/bot/use/0/(/play/${encodeURIComponent(nextTrack.url)})`);
  }
}

// Authoritative server playback clock (1s tick, paused while Discord Voice is still buffering)
setInterval(() => {
  if (!botState.isPlaying || !botState.currentTrack) return;
  const dc = discordRuntime.getStatus();
  if (botState.outputTargets.discord && dc.voiceConnected && dc.playerStatus === 'buffering') {
    return;
  }
  // When Discord Voice is actively playing a full audio stream, let discordRuntime's real trackEndedListener
  // advance the track when the audio actually finishes so songs are NEVER cut off early by estimated durations!
  if (botState.outputTargets.discord && dc.voiceConnected && dc.playerStatus === 'playing') {
    botState.positionSec += 1;
    if (!botState.currentTrack.isLive && botState.currentTrack.durationSec > 0 && botState.positionSec > botState.currentTrack.durationSec) {
      botState.currentTrack.durationSec = botState.positionSec;
    }
    return;
  }
  if (botState.currentTrack.isLive || botState.currentTrack.durationSec <= 0) {
    botState.positionSec += 1;
    return;
  }
  botState.positionSec += 1;
  if (botState.positionSec >= botState.currentTrack.durationSec) {
    advanceTrack(false);
    broadcastState('track:advanced');
  }
}, 1000);

// Public-Server Auto-Disconnect Timer (respects per-server 24/7 mode & idle timeout)
let voiceIdleSinceMs: number | null = null;
setInterval(() => {
  const dc = discordRuntime.getStatus();
  if (!dc.voiceConnected) {
    voiceIdleSinceMs = null;
    return;
  }
  const activeSrv =
    (dc.activeGuildId ? getManagedServerByGuildId(dc.activeGuildId) : null) ||
    getActiveDiscordManagedServer();
  if (activeSrv?.stay247) {
    voiceIdleSinceMs = null;
    return;
  }
  const globalAutoMin = getPublicSetupConfig().media.autoDisconnectMin;
  const autoMin = activeSrv?.autoDisconnectMin ?? globalAutoMin ?? 10;
  if (autoMin <= 0) {
    voiceIdleSinceMs = null;
    return;
  }
  // Independent of webinterface sessions (wsSessions): only checks actual Discord voice activity & listeners.
  const humans = discordRuntime.getHumanVoiceListenerCount();
  const isAudioActive =
    botState.isPlaying || dc.playerStatus === 'playing' || dc.playerStatus === 'buffering';
  const isIdle = !isAudioActive || humans === 0;
  if (!isIdle) {
    voiceIdleSinceMs = null;
    return;
  }
  if (voiceIdleSinceMs === null) {
    voiceIdleSinceMs = Date.now();
    return;
  }
  if (Date.now() - voiceIdleSinceMs >= autoMin * 60_000) {
    voiceIdleSinceMs = null;
    botState.isPlaying = false;
    discordRuntime.leaveVoice();
    applyDiscordRuntimeToBotState();
    broadcastState('voice:auto_disconnect');
  }
}, 30_000);

// --- Express App Setup & Security Middleware ---
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Defensive HTTP security headers (iframe-safe for AI Studio preview)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (req.path.startsWith('/api/') && !req.path.startsWith('/api/media/files/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

// Bounded sliding-window rate limiter for API routes (DoS & brute-force protection)
const apiRateBuckets = new Map<string, { count: number; resetAt: number }>();
const RATE_WINDOW_MS = 60_000;
const RATE_CLEANUP_TIMER = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of apiRateBuckets) {
    if (entry.resetAt <= now) apiRateBuckets.delete(key);
  }
  for (const [ip, fail] of workerAuthFailures) {
    if (fail.lockedUntil <= now) workerAuthFailures.delete(ip);
  }
}, 60_000);
RATE_CLEANUP_TIMER.unref();

function getClientIp(req: express.Request | http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim().slice(0, 64);
  }
  return (req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

app.use('/api', (req, res, next) => {
  if (req.path === '/health' || req.path.startsWith('/media/files/')) {
    next();
    return;
  }
  const ip = getClientIp(req);
  const isSensitiveWrite =
    req.method !== 'GET' &&
    (req.path.startsWith('/setup') ||
      req.path.startsWith('/owners') ||
      req.path.startsWith('/media/upload') ||
      req.path.startsWith('/media/resolve') ||
      req.path.startsWith('/commands') ||
      req.path.startsWith('/discord/test-tone') ||
      req.path.includes('/members'));
  const bucketKey = `${ip}:${isSensitiveWrite ? 'strict' : 'std'}`;
  const limit = isSensitiveWrite ? 45 : 240;
  const now = Date.now();
  let bucket = apiRateBuckets.get(bucketKey);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
    if (apiRateBuckets.size < 10_000) {
      apiRateBuckets.set(bucketKey, bucket);
    }
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    const retrySec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retrySec));
    res.status(429).json({
      error: `Zu viele Anfragen. Bitte warte ${retrySec} Sekunden.`,
    });
    return;
  }
  next();
});

app.use(express.json({ limit: '256kb' }));

// Auth Middleware for protected API routes
interface AuthedRequest extends express.Request {
  authUser?: VerifiedUser;
  sessionKey?: string;
}

const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes inactivity timeout
const sessionLastActiveAt = new Map<string, number>();
const revokedSessionKeys = new Map<string, number>();

function deriveSessionKey(token: string, uid: string): string {
  if (token.startsWith('sonora_dc.')) {
    const digest = crypto.createHash('sha256').update(token).digest('hex').slice(0, 24);
    return `dc:${uid}:${digest}`;
  }
  // For Firebase JWTs, auth_time stays stable across hourly ID token refreshes for the same sign-in
  try {
    const parts = token.split('.');
    if (parts.length === 3 && parts[1]) {
      const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
        auth_time?: number;
      };
      if (typeof parsed.auth_time === 'number' && parsed.auth_time > 0) {
        return `fb:${uid}:${parsed.auth_time}`;
      }
    }
  } catch {
    // Fallback to hashed token
  }
  const digest = crypto.createHash('sha256').update(token).digest('hex').slice(0, 24);
  return `fb:${uid}:${digest}`;
}

function pruneSessionActivityMaps(now = Date.now()): void {
  for (const [key, expiresAt] of revokedSessionKeys.entries()) {
    if (expiresAt <= now) revokedSessionKeys.delete(key);
  }
  for (const [key, lastAt] of sessionLastActiveAt.entries()) {
    if (now - lastAt > SESSION_IDLE_TIMEOUT_MS * 2) {
      sessionLastActiveAt.delete(key);
    }
  }
}

function revokeSessionByKey(sessionKey: string, token?: string): void {
  const now = Date.now();
  sessionLastActiveAt.delete(sessionKey);
  revokedSessionKeys.set(sessionKey, now + 12 * 3600_000);
  if (token) {
    verifiedTokenCache.delete(token);
  }
  for (const s of wsSessions) {
    if (s.kind === 'browser' && s.sessionKey === sessionKey) {
      try {
        s.ws.close(4002, 'Session ended');
      } catch {
        // ignore
      }
      wsSessions.delete(s);
    }
  }
}

function isUserGlobalOwner(user: VerifiedUser): boolean {
  return isGlobalOwnerMatch({
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    discordUserId: user.discordId,
  });
}

function isUserGlobalAdmin(user: VerifiedUser): boolean {
  return isUserGlobalOwner(user) || user.role === 'admin';
}

function getUserServerRole(user: VerifiedUser, serverId: string): StoredServerRole | null {
  const roles = listUserServerRoles({
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    discordUserId: user.discordId,
    ownedDiscordGuildIds: user.ownedDiscordGuildIds,
  });
  return roles[serverId] || null;
}

function canUserManageServer(user: VerifiedUser, serverId: string): boolean {
  if (isUserGlobalAdmin(user)) return true;
  const srvRole = getUserServerRole(user, serverId);
  return srvRole === 'owner' || srvRole === 'admin';
}

function canUserManageServerLeaders(user: VerifiedUser, serverId: string): boolean {
  if (isUserGlobalAdmin(user)) return true;
  return getUserServerRole(user, serverId) === 'owner';
}

function getEffectivePlaybackRole(user: VerifiedUser): UserRole {
  if (isUserGlobalAdmin(user)) return 'admin';
  const activeSrv = getActiveDiscordManagedServer();
  if (activeSrv) {
    const srvRole = getUserServerRole(user, activeSrv.id);
    if (srvRole === 'owner' || srvRole === 'admin') return 'admin';
    if (srvRole === 'dj') return 'dj';
    if (srvRole === 'moderator' && (user.role === 'listener' || user.role === 'user')) return 'moderator';
  }
  return user.role;
}

async function requireAuth(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Anmeldung erforderlich.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const user = await verifyFirebaseIdToken(token);
  if (!user) {
    res.status(401).json({ error: 'Ungültige oder abgelaufene Sitzung.' });
    return;
  }
  if (user.status === 'banned') {
    res.status(403).json({ error: 'Dein Konto wurde von einem Administrator gesperrt.' });
    return;
  }

  const now = Date.now();
  const sessionKey = deriveSessionKey(token, user.uid);
  const revokedUntil = revokedSessionKeys.get(sessionKey);
  if (revokedUntil && revokedUntil > now) {
    verifiedTokenCache.delete(token);
    res.status(401).json({
      error: 'Sitzung wurde beendet oder ist abgelaufen. Bitte melde dich erneut an.',
      code: 'SESSION_IDLE_TIMEOUT',
    });
    return;
  }

  const lastActive = sessionLastActiveAt.get(sessionKey);
  if (lastActive !== undefined && now - lastActive > SESSION_IDLE_TIMEOUT_MS) {
    revokeSessionByKey(sessionKey, token);
    res.status(401).json({
      error: 'Du wurdest nach 30 Minuten Inaktivität automatisch abgemeldet. Bitte melde dich erneut an.',
      code: 'SESSION_IDLE_TIMEOUT',
    });
    return;
  }

  // Passive background status polls should not reset the 30-minute idle timer once initialized
  const isPassivePoll =
    req.method === 'GET' &&
    (req.path === '/api/bot/state' || req.path === '/api/discord/status');
  if (lastActive === undefined || !isPassivePoll) {
    sessionLastActiveAt.set(sessionKey, now);
  }

  // Keep operational user directory updated for multi-owner / multi-server admin assignment
  try {
    upsertDirectoryUser({
      uid: user.uid,
      displayName: user.displayName,
      email: user.email,
      globalRole: user.role,
      status: user.status,
    });
  } catch {
    // non-fatal
  }
  req.authUser = user;
  req.sessionKey = sessionKey;
  next();
}

function hasControlPermission(role: UserRole, action: string): boolean {
  if (role === 'admin') return true;
  if (role === 'dj') {
    return [
      'play', 'pause', 'toggle', 'stop', 'skip', 'previous', 'seek', 'volume', 'mute',
      'repeat', 'shuffle', 'filter', 'enqueue', 'enqueueBatch', 'remove', 'move', 'clear', 'voteSkip', 'targets'
    ].includes(action);
  }
  if (role === 'moderator') {
    return ['enqueue', 'enqueueBatch', 'remove', 'skip', 'voteSkip'].includes(action);
  }
  if (role === 'user') {
    // Strictly limited to searching/playing/queuing music + start/pause/stop playback
    return ['enqueue', 'enqueueBatch', 'play', 'pause', 'toggle', 'stop'].includes(action);
  }
  // Listener permissions
  if (action === 'voteSkip') return true;
  if (action === 'enqueue' && botState.allowListenerRequests) return true;
  return false;
}

// --- API Routes ---
app.get('/api/health', (_req, res) => {
  const creds = getActiveCredentials();
  const dc = discordRuntime.getStatus();
  res.json({
    ok: true,
    uptimeSec: Math.round(process.uptime()),
    memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    wsConnections: wsSessions.size,
    sqliteReady: isSqliteReady(),
    discordConfigured: Boolean(creds.discordToken),
    ts3Configured: Boolean(creds.ts3Host || creds.ts3AudioBotUrl),
    discord: {
      gatewayConnected: dc.gatewayConnected,
      voiceConnected: dc.voiceConnected,
      voiceState: dc.voiceState,
      voiceReconnectCount: dc.voiceReconnectCount,
      playerStatus: dc.playerStatus,
      daveProtocolReady: dc.daveProtocolReady,
      daveSessionReady: dc.daveSessionReady,
      encryptionMode: dc.encryptionMode,
      packetsPlayed: dc.packetsPlayed,
      activeAudioSource: dc.activeAudioSource,
      lastAudioError: dc.lastAudioError,
      activeChannel: dc.activeVoiceChannelName,
    },
  });
});

app.get('/api/bot/state', requireAuth, (_req, res) => {
  recomputePresence();
  botState.serverTimestamp = Date.now();
  res.json({ state: botState });
});

app.get('/api/setup/config', requireAuth, (_req, res) => {
  res.json({ config: getPublicSetupConfig() });
});

app.put('/api/setup/config', requireAuth, async (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren können die SQLite-Konfiguration speichern.' });
    return;
  }
  try {
    const payload = (req.body || {}) as SaveSetupPayload;
    const saved = saveSetupConfig(payload, req.authUser!.uid);
    syncBotStateFromSqlite();
    await Promise.all([probeDiscordConnection(), probeTs3Connection()]);
    broadcastState('setup:updated');
    res.json({
      ok: true,
      config: saved,
      diagnostics: buildSetupDiagnostics(),
      state: botState,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Fehler beim Speichern in SQLite.';
    res.status(400).json({ error: msg });
  }
});

app.post('/api/setup/generate-worker-secret', requireAuth, (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren dürfen ein Worker-Secret erzeugen.' });
    return;
  }
  const result = generateAndStoreWorkerSecret(req.authUser!.uid);
  res.json({
    ok: true,
    secret: result.secret,
    config: result.config,
    diagnostics: buildSetupDiagnostics(),
  });
});

app.get('/api/setup/diagnostics', requireAuth, (_req, res) => {
  res.json({ diagnostics: buildSetupDiagnostics() });
});

app.post('/api/setup/recheck', requireAuth, async (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren können die Systemprüfung auslösen.' });
    return;
  }
  syncBotStateFromSqlite();
  await Promise.all([probeDiscordConnection(), probeTs3Connection()]);
  broadcastState('setup:rechecked');
  res.json({ diagnostics: buildSetupDiagnostics(), state: botState });
});

app.get('/api/setup/snapshot', requireAuth, (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur globale Administratoren können Einstellungs-Snapshots exportieren.' });
    return;
  }
  res.json({ snapshot: exportOperationalSnapshot() });
});

app.post('/api/setup/snapshot/restore', requireAuth, async (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur globale Administratoren können Einstellungs-Snapshots wiederherstellen.' });
    return;
  }
  try {
    const body = (req.body || {}) as {
      snapshot?: Partial<OperationalSettingsSnapshot>;
      onlyIfEmpty?: boolean;
    };
    const result = importOperationalSnapshot(body.snapshot, req.authUser!.uid, {
      onlyIfEmpty: Boolean(body.onlyIfEmpty),
    });
    if (result.restored) {
      syncBotStateFromSqlite();
      await Promise.all([probeDiscordConnection(), probeTs3Connection()]);
      broadcastState('setup:restored');
    }
    res.json({
      ok: true,
      restored: result.restored,
      reason: result.reason,
      config: result.config,
      diagnostics: buildSetupDiagnostics(),
      state: botState,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Wiederherstellung fehlgeschlagen.';
    res.status(400).json({ error: msg });
  }
});

// Live Discord Bot Inspection (auto-detects Application ID, OAuth2 flags, joined servers & voice channels)
app.get('/api/discord/status', requireAuth, async (_req, res) => {
  const creds = getActiveCredentials();
  if (!creds.discordToken) {
    res.json({
      configured: false,
      inspection: null,
      runtime: discordRuntime.getStatus(),
    });
    return;
  }
  const inspection = await discordRuntime.inspectTokenViaRest(creds.discordToken);
  const cfg = getPublicSetupConfig();
  if (inspection.valid && inspection.applicationId && inspection.applicationId !== cfg.discord.clientId) {
    saveSetupConfig({ discord: { clientId: inspection.applicationId } }, 'system');
  }
  res.json({
    configured: true,
    inspection,
    runtime: discordRuntime.getStatus(),
    config: getPublicSetupConfig(),
  });
});

// Save & Verify Discord Bot Token immediately, auto-fill Client ID, and bring the real Bot ONLINE
app.post('/api/discord/connect', requireAuth, async (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren können den Discord Bot verbinden.' });
    return;
  }
  const body = (req.body || {}) as {
    botToken?: string;
    guildId?: string;
    voiceChannelId?: string;
  };
  const creds = getActiveCredentials();
  const tokenToUse = String(body.botToken || '').trim() || creds.discordToken;
  if (!tokenToUse) {
    res.status(400).json({ error: 'Bitte zuerst einen Discord Bot-Token eingeben.' });
    return;
  }

  const inspection = await discordRuntime.inspectTokenViaRest(tokenToUse);
  if (!inspection.valid) {
    res.status(400).json({ error: inspection.error || 'Ungültiger Discord Bot-Token.', inspection });
    return;
  }

  const cleanGuildId =
    body.guildId !== undefined ? String(body.guildId).replace(/[^0-9]/g, '').slice(0, 32) : creds.discordGuildId;
  const cleanChannelId =
    body.voiceChannelId !== undefined
      ? String(body.voiceChannelId).replace(/[^0-9]/g, '').slice(0, 32)
      : creds.discordVoiceChannelId;

  const saved = saveSetupConfig(
    {
      discord: {
        enabled: true,
        ...(body.botToken?.trim() ? { botToken: body.botToken.trim() } : {}),
        clientId: inspection.applicationId,
        guildId: cleanGuildId,
        voiceChannelId: cleanChannelId,
      },
    },
    req.authUser!.uid
  );

  syncBotStateFromSqlite();
  await discordRuntime.syncConnection({
    token: tokenToUse,
    enabled: true,
    guildId: cleanGuildId,
    voiceChannelId: cleanChannelId,
    activityText: botState.currentTrack?.title || 'SonoraDeck Musik-Deck',
  });
  applyDiscordRuntimeToBotState();
  broadcastState('discord:connected');

  const refreshed = await discordRuntime.inspectTokenViaRest(tokenToUse);
  res.json({
    ok: true,
    inspection: refreshed,
    config: saved,
    diagnostics: buildSetupDiagnostics(),
    state: botState,
  });
});

// Join or leave a real Discord Voice Channel
app.post('/api/discord/voice', requireAuth, async (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin' && req.authUser!.role !== 'dj') {
    res.status(403).json({ error: 'Nur Admins oder DJs können den Discord Sprachkanal steuern.' });
    return;
  }
  const body = (req.body || {}) as {
    action?: 'join' | 'leave';
    guildId?: string;
    voiceChannelId?: string;
  };
  if (body.action === 'leave') {
    discordRuntime.leaveVoice();
    applyDiscordRuntimeToBotState();
    broadcastState('discord:voice-left');
    res.json({ ok: true, runtime: discordRuntime.getStatus(), state: botState });
    return;
  }

  const creds = getActiveCredentials();
  const guildId = String(body.guildId || creds.discordGuildId || '').replace(/[^0-9]/g, '');
  const voiceChannelId = String(body.voiceChannelId || creds.discordVoiceChannelId || '').replace(/[^0-9]/g, '');
  const result = await discordRuntime.joinVoice(guildId, voiceChannelId);
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Voice-Join fehlgeschlagen.' });
    return;
  }

  // Persist chosen guild/channel and labels in SQLite
  saveSetupConfig(
    {
      discord: {
        guildId,
        voiceChannelId,
        ...(result.guildName ? { serverLabel: result.guildName } : {}),
        ...(result.channelName ? { channelLabel: result.channelName } : {}),
      },
    },
    req.authUser!.uid
  );

  applyDiscordRuntimeToBotState();
  // If a track is already playing in the deck, start streaming it to Discord Voice immediately!
  if (botState.currentTrack && botState.isPlaying && botState.outputTargets.discord) {
    triggerDiscordAudioForCurrentTrack();
  }
  broadcastState('discord:voice-joined');
  res.json({
    ok: true,
    guildName: result.guildName,
    channelName: result.channelName,
    runtime: discordRuntime.getStatus(),
    config: getPublicSetupConfig(),
    state: botState,
  });
});

// Send a 3-second 440Hz + 554Hz test tone directly into the connected Discord Voice Channel
app.post('/api/discord/test-tone', requireAuth, async (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin' && req.authUser!.role !== 'dj') {
    res.status(403).json({ error: 'Nur Admins oder DJs können den Discord Test-Ton senden.' });
    return;
  }
  const creds = getActiveCredentials();
  const result = await discordRuntime.playTestTone(creds.discordGuildId, creds.discordVoiceChannelId);
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Test-Ton konnte nicht abgespielt werden.' });
    return;
  }
  applyDiscordRuntimeToBotState();
  broadcastState('discord:test-tone');
  res.json({ ok: true, runtime: discordRuntime.getStatus() });
});

function isPreviewSnippetUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  const lower = rawUrl.toLowerCase();
  return (
    lower.includes('audio-ssl.itunes.apple.com') ||
    lower.includes('mzstatic.com') ||
    lower.includes('p.scdn.co/mp3-preview') ||
    lower.includes('cdns-preview-') ||
    /\/preview\.mp3(?:$|\?)/i.test(lower)
  );
}

async function searchYouTubeHtmlList(query: string): Promise<YouTubeBrowserItem[]> {
  const q = query.trim();
  if (!q) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const resp = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=de`,
      {
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
        },
      }
    );
    if (!resp.ok) return [];
    const html = await resp.text();
    const match =
      html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/) ||
      html.match(/ytInitialData"\s*\]\s*=\s*(\{[\s\S]*?\});/);
    const results: YouTubeBrowserItem[] = [];
    if (match?.[1]) {
      const parsed = JSON.parse(match[1]) as unknown;
      collectYouTubeVideos(parsed, results, new Set<string>());
    }
    return results;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function searchYouTubeBestFullMatch(
  artist: string,
  title: string,
  expectedDurationSec = 0
): Promise<YouTubeBrowserItem | null> {
  const cleanArtist = /^(Spotify|YouTube|Suche|SoundCloud|Unbekannter Interpret)$/i.test(artist.trim())
    ? ''
    : artist.trim();
  const cleanTitle = title.trim();
  const baseQuery = `${cleanArtist} ${cleanTitle}`.trim();
  if (!baseQuery) return null;

  const candidates = await searchYouTubeHtmlList(`${baseQuery} official audio`);
  const pool = candidates.length > 0 ? candidates : await searchYouTubeHtmlList(baseQuery);
  if (pool.length === 0) return null;

  const expectedLower = baseQuery.toLowerCase();
  const unwanted = [
    'remix', 'nightcore', 'slowed', 'reverb', 'sped up', 'karaoke', 'instrumental',
    'cover', 'mashup', '8d', 'type beat', 'parody', 'tribute', 'bootleg', 'hardstyle',
    'snippet', 'preview', 'teaser', 'reaction', 'shorts',
  ];

  const scored = pool
    .filter((v) => !v.isLive && v.durationSec >= 55 && v.durationSec <= 1200)
    .map((v) => {
      const hay = `${v.title} ${v.channel}`.toLowerCase();
      const tokens = expectedLower
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 2);
      const hayNorm = hay.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      let hits = 0;
      for (const tok of tokens) {
        if (hayNorm.includes(tok)) hits += 1;
      }
      let score = tokens.length > 0 ? hits / tokens.length : 0.5;
      for (const marker of unwanted) {
        if (hay.includes(marker) && !expectedLower.includes(marker)) {
          score -= 0.35;
        }
      }
      if (hay.includes('official audio') || hay.includes('topic')) score += 0.12;
      if (expectedDurationSec >= 60) {
        const diff = Math.abs(v.durationSec - expectedDurationSec);
        if (diff <= 15) score += 0.2;
        else if (diff <= 35) score += 0.1;
        else if (diff > 90) score -= 0.2;
      }
      return { item: v, score };
    })
    .sort((a, b) => b.score - a.score);

  return scored[0]?.item || pool.find((v) => !v.isLive && v.durationSec >= 55) || pool[0] || null;
}

async function enrichSpotifyTrackWithFullPlayback(track: QueueTrack): Promise<void> {
  if (track.sourcePlatform !== 'spotify') return;
  if (track.embedUrl.startsWith('https://www.youtube-nocookie.com/embed/')) return;
  try {
    const ytMatch = await searchYouTubeBestFullMatch(track.artist, track.title, track.durationSec);
    if (!ytMatch) return;
    track.embedUrl = ytMatch.embedUrl;
    track.playbackMode = 'youtube-embed';
    track.streamUrl = '';
    if (track.durationSec < 60 && ytMatch.durationSec >= 60) {
      track.durationSec = ytMatch.durationSec;
    }
    if (!track.artworkUrl && ytMatch.thumbnailUrl) {
      track.artworkUrl = ytMatch.thumbnailUrl;
    }
    broadcastState('track:updated');
  } catch {
    // non-fatal; Discord still resolves full audio independently
  }
}

// Ad-Free Server Audio Proxy for Browser Playback (eliminates YouTube ads & post-ad iframe crashes)
app.get('/api/audio/stream-token/:trackId', requireAuth, async (req: AuthedRequest, res) => {
  const trackId = String(req.params.trackId || '').trim();
  if (!/^trk_[a-f0-9]{8,24}$/.test(trackId)) {
    res.status(400).json({ error: 'Ungültige Track-ID.' });
    return;
  }
  const track =
    (botState.currentTrack?.id === trackId ? botState.currentTrack : null) ||
    botState.queue.find((t) => t.id === trackId) ||
    null;
  if (!track) {
    res.status(404).json({ error: 'Titel nicht aktiv.' });
    return;
  }
  const resolved = await discordRuntime.resolvePlayableAudioInput(track);
  if (!resolved) {
    res.json({ ok: true, available: false, trackId, streamUrl: '' });
    return;
  }
  const exp = Math.floor(Date.now() / 1000) + 7200;
  const sig = signMediaToken(`proxy_${trackId}`, exp);
  res.json({
    ok: true,
    available: true,
    trackId,
    sourceLabel: resolved.sourceLabel,
    streamUrl: `/api/audio/stream/${encodeURIComponent(trackId)}?exp=${exp}&sig=${sig}`,
  });
});

app.get('/api/audio/stream/:trackId', async (req, res) => {
  const trackId = String(req.params.trackId || '').trim();
  const exp = Number(req.query.exp || 0);
  const sig = String(req.query.sig || '');
  const seekSec = Math.max(0, Math.min(86400, Math.floor(Number(req.query.t || 0))));

  if (!/^trk_[a-f0-9]{8,24}$/.test(trackId) || !verifyMediaToken(`proxy_${trackId}`, exp, sig)) {
    res.status(401).json({ error: 'Ungültiger oder abgelaufener Stream-Token.' });
    return;
  }

  const track =
    (botState.currentTrack?.id === trackId ? botState.currentTrack : null) ||
    botState.queue.find((t) => t.id === trackId) ||
    botState.history.find((t) => t.id === trackId) ||
    null;
  if (!track) {
    res.status(404).json({ error: 'Titel nicht gefunden.' });
    return;
  }

  try {
    const resolved = await discordRuntime.resolvePlayableAudioInput(track);
    if (!resolved) {
      res.status(404).json({ error: 'Kein werbefreier Audio-Stream für diesen Titel verfügbar.' });
      return;
    }

    const isHlsInput = /\.m3u8(?:$|\?)|\/hls\//i.test(resolved.input);
    const ffmpegArgs: string[] = [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      resolved.isLocalFile ? 'file,crypto' : 'http,https,tcp,tls,crypto',
      '-fflags',
      '+discardcorrupt+genpts',
      '-err_detect',
      'ignore_err',
    ];
    if (!resolved.isLocalFile) {
      if (resolved.userAgent) {
        ffmpegArgs.push('-user_agent', resolved.userAgent);
      }
      ffmpegArgs.push(
        '-rw_timeout',
        '15000000',
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_on_network_error',
        '1',
        '-reconnect_on_http_error',
        '4xx,5xx',
        '-reconnect_delay_max',
        '5'
      );
      if (track.isLive) ffmpegArgs.push('-reconnect_at_eof', '1');
      if (isHlsInput) ffmpegArgs.push('-http_persistent', '0');
    }
    if (seekSec > 0 && !track.isLive) {
      ffmpegArgs.push('-ss', String(seekSec));
    }
    ffmpegArgs.push(
      '-i',
      resolved.input,
      '-map',
      '0:a:0',
      '-vn',
      '-sn',
      '-dn',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '192k',
      '-f',
      'mp3',
      'pipe:1'
    );

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Audio-Source', encodeURIComponent(resolved.sourceLabel));

    const ff = spawn('ffmpeg', ffmpegArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    const cleanup = () => {
      try {
        if (!ff.killed) ff.kill('SIGKILL');
      } catch {
        // ignore
      }
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    ff.on('error', () => {
      cleanup();
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    ff.stdout.pipe(res);
  } catch {
    if (!res.headersSent) {
      res.status(502).json({ error: 'Audio-Proxy konnte Stream nicht starten.' });
    }
  }
});

// Full-Length Media Search API (YouTube HTML full songs, never 30-second iTunes previews!)
app.get('/api/media/search', requireAuth, async (req: AuthedRequest, res) => {
  const q = String(req.query.q || '').trim();
  if (!q || q.length > 140) {
    res.status(400).json({ error: 'Bitte einen gültigen Suchbegriff eingeben (max. 140 Zeichen).' });
    return;
  }
  try {
    const ytResults = await searchYouTubeHtmlList(q);
    const fullYtItems = ytResults
      .filter((v) => v.isLive || v.durationSec >= 55)
      .slice(0, 8)
      .map((v) => ({
        id: `search_yt_${v.videoId}`,
        title: v.title,
        artist: v.channel,
        album: v.isLive ? 'Livestream' : 'YouTube',
        url: v.url,
        streamUrl: '',
        embedUrl: v.embedUrl,
        artworkUrl: v.thumbnailUrl,
        durationSec: v.isLive ? 0 : v.durationSec,
        sourcePlatform: 'youtube' as MediaPlatform,
        playbackMode: 'youtube-embed' as PlaybackMode,
        isLive: v.isLive,
      }));

    if (fullYtItems.length > 0) {
      res.json({ results: fullYtItems });
      return;
    }

    // Fallback metadata search (full song duration, NO 30-second preview streamUrl!)
    const searchUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=8`;
    const resp = await fetch(searchUrl);
    if (!resp.ok) {
      res.status(502).json({ error: 'Mediensuche derzeit nicht erreichbar.' });
      return;
    }
    const data = (await resp.json()) as {
      results?: Array<{
        trackId?: number;
        trackName?: string;
        artistName?: string;
        collectionName?: string;
        artworkUrl100?: string;
        trackTimeMillis?: number;
      }>;
    };
    const items = (data.results || [])
      .filter((r) => Boolean(r.trackName))
      .map((r) => {
        const title = String(r.trackName || 'Unbekannter Titel').slice(0, 200);
        const artist = String(r.artistName || 'Unbekannter Interpret').slice(0, 120);
        return {
          id: `search_${r.trackId || crypto.randomBytes(4).toString('hex')}`,
          title,
          artist,
          album: String(r.collectionName || '').slice(0, 120),
          url: `https://open.spotify.com/search/${encodeURIComponent(`${artist} ${title}`)}`,
          streamUrl: '',
          embedUrl: '',
          artworkUrl: String(r.artworkUrl100 || '').replace('100x100bb', '300x300bb'),
          durationSec: Math.max(60, Math.round((r.trackTimeMillis || 210000) / 1000)),
          sourcePlatform: 'spotify' as MediaPlatform,
          playbackMode: 'external-worker' as PlaybackMode,
          isLive: false,
        };
      });
    res.json({ results: items });
  } catch {
    res.status(500).json({ error: 'Fehler bei der Titelsuche.' });
  }
});

// Universal SSRF-Hardened Media URL Resolver
app.post('/api/media/resolve', requireAuth, async (req: AuthedRequest, res) => {
  const url = String(req.body?.url || '').trim();
  if (!url || url.length > 1000) {
    res.status(400).json({ error: 'Bitte eine gültige Medien-URL angeben.' });
    return;
  }
  try {
    const resolved = await resolveUniversalMedia(url);
    res.json({ media: resolved });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Medien-URL konnte nicht aufgelöst werden.';
    res.status(400).json({ error: message });
  }
});

// --- YouTube Live Browser Search (Zero API Key Required) ---
function parseDurationTextToSec(text: string): number {
  const parts = text
    .trim()
    .split(':')
    .map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function collectYouTubeVideos(
  node: unknown,
  out: Array<{
    videoId: string;
    title: string;
    channel: string;
    durationText: string;
    durationSec: number;
    isLive: boolean;
    viewCountText: string;
    thumbnailUrl: string;
    url: string;
    embedUrl: string;
  }>,
  seen: Set<string>
): void {
  if (!node || typeof node !== 'object' || out.length >= 16) return;
  if (Array.isArray(node)) {
    for (const item of node) collectYouTubeVideos(item, out, seen);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
    const vr = obj.videoRenderer as Record<string, unknown>;
    const videoId = String(vr.videoId || '');
    if (/^[a-zA-Z0-9_-]{11}$/.test(videoId) && !seen.has(videoId)) {
      seen.add(videoId);
      const titleObj = vr.title as { runs?: Array<{ text?: string }>; simpleText?: string } | undefined;
      const title =
        titleObj?.simpleText ||
        titleObj?.runs?.map((r) => r.text || '').join('') ||
        'YouTube Video';
      const ownerObj = (vr.ownerText || vr.longBylineText) as
        | { runs?: Array<{ text?: string }>; simpleText?: string }
        | undefined;
      const channel =
        ownerObj?.simpleText ||
        ownerObj?.runs?.map((r) => r.text || '').join('') ||
        'YouTube';
      const lenObj = vr.lengthText as { simpleText?: string } | undefined;
      const durationText = lenObj?.simpleText || '';
      const isLive = !durationText;
      const viewsObj = vr.shortViewCountText as
        | { simpleText?: string; runs?: Array<{ text?: string }> }
        | undefined;
      const viewCountText =
        viewsObj?.simpleText ||
        viewsObj?.runs?.map((r) => r.text || '').join('') ||
        (isLive ? 'Live' : '');
      out.push({
        videoId,
        title: title.slice(0, 200),
        channel: channel.slice(0, 120),
        durationText: durationText || 'LIVE',
        durationSec: isLive ? 0 : parseDurationTextToSec(durationText),
        isLive,
        viewCountText: viewCountText.slice(0, 60),
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`,
      });
    }
  }
  for (const val of Object.values(obj)) {
    if (out.length >= 16) break;
    if (val && typeof val === 'object') collectYouTubeVideos(val, out, seen);
  }
}

interface YouTubeBrowserItem {
  videoId: string;
  title: string;
  channel: string;
  durationText: string;
  durationSec: number;
  isLive: boolean;
  viewCountText: string;
  thumbnailUrl: string;
  url: string;
  embedUrl: string;
}

function extractYouTubeUrlInfo(input: string): {
  videoId: string | null;
  playlistId: string | null;
  isExplicitPlaylist: boolean;
} {
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return { videoId: trimmed, playlistId: null, isExplicitPlaylist: false };
  }
  if (!/^https?:\/\//i.test(trimmed) && !/(?:youtube\.com|youtu\.be)/i.test(trimmed)) {
    return { videoId: null, playlistId: null, isExplicitPlaylist: false };
  }
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const isYtHost =
      host === 'youtu.be' ||
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtube-nocookie.com';
    if (!isYtHost) {
      return { videoId: null, playlistId: null, isExplicitPlaylist: false };
    }

    const rawList = parsed.searchParams.get('list') || '';
    const playlistId = /^[a-zA-Z0-9_-]{10,64}$/.test(rawList) ? rawList : null;

    let videoId: string | null = null;
    if (host === 'youtu.be') {
      const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
      if (/^[a-zA-Z0-9_-]{11}$/.test(seg)) videoId = seg;
    } else {
      const vParam = parsed.searchParams.get('v') || '';
      if (/^[a-zA-Z0-9_-]{11}$/.test(vParam)) {
        videoId = vParam;
      } else {
        const pathMatch = parsed.pathname.match(/^\/(?:shorts|live|embed|v)\/([a-zA-Z0-9_-]{11})/);
        if (pathMatch?.[1]) videoId = pathMatch[1];
      }
    }

    const isExplicitPlaylist = Boolean(
      playlistId && (parsed.pathname.startsWith('/playlist') || !videoId)
    );
    return { videoId, playlistId, isExplicitPlaylist };
  } catch {
    return { videoId: null, playlistId: null, isExplicitPlaylist: false };
  }
}

function collectYouTubePlaylistVideos(
  node: unknown,
  out: YouTubeBrowserItem[],
  seen: Set<string>
): void {
  if (!node || typeof node !== 'object' || out.length >= 50) return;
  if (Array.isArray(node)) {
    for (const item of node) collectYouTubePlaylistVideos(item, out, seen);
    return;
  }
  const obj = node as Record<string, unknown>;
  const pvr = (obj.playlistVideoRenderer || obj.playlistPanelVideoRenderer) as
    | Record<string, unknown>
    | undefined;
  if (pvr && typeof pvr === 'object') {
    const videoId = String(pvr.videoId || '');
    if (/^[a-zA-Z0-9_-]{11}$/.test(videoId) && !seen.has(videoId)) {
      seen.add(videoId);
      const titleObj = pvr.title as { runs?: Array<{ text?: string }>; simpleText?: string } | undefined;
      const title =
        titleObj?.simpleText ||
        titleObj?.runs?.map((r) => r.text || '').join('') ||
        'YouTube Video';
      const ownerObj = (pvr.shortBylineText || pvr.longBylineText) as
        | { runs?: Array<{ text?: string }>; simpleText?: string }
        | undefined;
      const channel =
        ownerObj?.simpleText ||
        ownerObj?.runs?.map((r) => r.text || '').join('') ||
        'YouTube';
      const lenObj = pvr.lengthText as { simpleText?: string } | undefined;
      const durationText = lenObj?.simpleText || '';
      const lengthSeconds = Number(pvr.lengthSeconds || 0);
      const durationSec =
        Number.isFinite(lengthSeconds) && lengthSeconds > 0
          ? Math.round(lengthSeconds)
          : durationText
          ? parseDurationTextToSec(durationText)
          : 0;
      out.push({
        videoId,
        title: title.slice(0, 200),
        channel: channel.slice(0, 120),
        durationText: durationText || (durationSec > 0 ? `${Math.floor(durationSec / 60)}:${String(durationSec % 60).padStart(2, '0')}` : 'Video'),
        durationSec,
        isLive: false,
        viewCountText: 'Playlist',
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`,
      });
    }
  }
  for (const val of Object.values(obj)) {
    if (out.length >= 50) break;
    if (val && typeof val === 'object') collectYouTubePlaylistVideos(val, out, seen);
  }
}

async function resolveSingleYouTubeBrowserItem(videoId: string): Promise<YouTubeBrowserItem | null> {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let title = '';
  let channel = 'YouTube';
  let durationSec = 0;
  let isLive = false;
  let viewCountText = '';

  // Fast oEmbed metadata
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const oembedResp = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
        { signal: controller.signal }
      );
      if (oembedResp.ok) {
        const data = (await oembedResp.json()) as { title?: string; author_name?: string };
        if (data.title) title = String(data.title).slice(0, 200);
        if (data.author_name) channel = String(data.author_name).slice(0, 120);
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // continue to watch page
  }

  // Enrich with duration / live flag from watch page ytInitialPlayerResponse
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const resp = await fetch(`${watchUrl}&hl=de`, {
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
        },
      });
      if (resp.ok) {
        const html = await resp.text();
        const playerMatch = html.match(/var ytInitialPlayerResponse\s*=\s*(\{[\s\S]*?\});\s*(?:var|<\/script>)/);
        if (playerMatch?.[1]) {
          const parsed = JSON.parse(playerMatch[1]) as {
            videoDetails?: {
              title?: string;
              author?: string;
              lengthSeconds?: string;
              isLiveContent?: boolean;
              viewCount?: string;
            };
          };
          const vd = parsed.videoDetails;
          if (vd) {
            if (!title && vd.title) title = String(vd.title).slice(0, 200);
            if ((!channel || channel === 'YouTube') && vd.author) channel = String(vd.author).slice(0, 120);
            const len = Number(vd.lengthSeconds || 0);
            if (Number.isFinite(len) && len > 0) durationSec = Math.round(len);
            isLive = Boolean(vd.isLiveContent && durationSec === 0);
            if (vd.viewCount && Number(vd.viewCount) > 0) {
              viewCountText = `${Number(vd.viewCount).toLocaleString('de-DE')} Aufrufe`;
            }
          }
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // oEmbed data is enough
  }

  if (!title) return null;
  const mins = Math.floor(durationSec / 60);
  const secs = durationSec % 60;
  const durationText = isLive
    ? 'LIVE'
    : durationSec > 0
    ? `${mins}:${String(secs).padStart(2, '0')}`
    : 'Video';

  return {
    videoId,
    title,
    channel,
    durationText,
    durationSec,
    isLive,
    viewCountText: viewCountText || (isLive ? 'Live' : 'Direkt-URL'),
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    url: watchUrl,
    embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`,
  };
}

app.get('/api/browser/youtube', requireAuth, async (req: AuthedRequest, res) => {
  const q = String(req.query.q || 'lofi hip hop radio').trim().slice(0, 500);
  const forcePlaylist = String(req.query.playlist || '') === '1';
  if (!q) {
    res.status(400).json({ error: 'Bitte einen Suchbegriff oder eine YouTube-URL eingeben.' });
    return;
  }

  try {
    const urlInfo = extractYouTubeUrlInfo(q);

    // 1. Direct YouTube Playlist URL
    if (urlInfo.playlistId && (urlInfo.isExplicitPlaylist || forcePlaylist)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      let html = '';
      try {
        const resp = await fetch(
          `https://www.youtube.com/playlist?list=${encodeURIComponent(urlInfo.playlistId)}&hl=de`,
          {
            signal: controller.signal,
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
              'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
            },
          }
        );
        html = await resp.text();
      } finally {
        clearTimeout(timer);
      }

      const match =
        html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/) ||
        html.match(/ytInitialData"\s*\]\s*=\s*(\{[\s\S]*?\});/);
      const results: YouTubeBrowserItem[] = [];
      let playlistTitle = 'YouTube Playlist';
      if (match?.[1]) {
        const parsed = JSON.parse(match[1]) as {
          metadata?: { playlistMetadataRenderer?: { title?: string } };
        };
        if (parsed?.metadata?.playlistMetadataRenderer?.title) {
          playlistTitle = String(parsed.metadata.playlistMetadataRenderer.title).slice(0, 160);
        }
        collectYouTubePlaylistVideos(parsed, results, new Set<string>());
      }
      if (results.length > 0) {
        res.json({
          query: q,
          mode: 'playlist',
          playlistId: urlInfo.playlistId,
          playlistTitle,
          results,
        });
        return;
      }
      // If playlist was private/empty but a video ID was also present, fall through to single video
      if (!urlInfo.videoId) {
        res.status(404).json({
          error: 'Playlist enthält keine öffentlich abrufbaren Videos (prüfe, ob sie auf „Öffentlich“ oder „Nicht gelistet“ steht).',
        });
        return;
      }
    }

    // 2. Direct YouTube Video / Shorts / Live / Music URL (or raw 11-char ID)
    if (urlInfo.videoId) {
      const item = await resolveSingleYouTubeBrowserItem(urlInfo.videoId);
      if (item) {
        res.json({
          query: q,
          mode: 'video',
          detectedPlaylistId: urlInfo.playlistId || undefined,
          results: [item],
        });
        return;
      }
      res.status(404).json({ error: 'YouTube-Video konnte nicht geladen werden (ungültige ID oder privat).' });
      return;
    }

    // 3. Keyword Search
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    let html = '';
    try {
      const resp = await fetch(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=de`,
        {
          signal: controller.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
          },
        }
      );
      html = await resp.text();
    } finally {
      clearTimeout(timer);
    }

    const match =
      html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/) ||
      html.match(/ytInitialData"\s*\]\s*=\s*(\{[\s\S]*?\});/);
    const results: YouTubeBrowserItem[] = [];

    if (match?.[1]) {
      const parsed = JSON.parse(match[1]) as unknown;
      collectYouTubeVideos(parsed, results, new Set<string>());
    }
    res.json({ query: q, mode: 'search', results });
  } catch {
    res.status(502).json({ error: 'YouTube-Suche derzeit nicht erreichbar.' });
  }
});

// --- Spotify Browser Search, Direct URL/URI/Playlist/Album Import & Inline Admin Credentials ---
let cachedSpotifyToken = '';
let spotifyTokenExpiresAt = 0;

interface SpotifyBrowserItemResponse {
  id: string;
  type: 'track' | 'album' | 'playlist';
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  artworkUrl: string;
  url: string;
  embedUrl: string;
  previewUrl: string;
  sourceMode: 'spotify-api' | 'spotify-embed' | 'catalog-fallback';
}

function extractSpotifyResource(input: string): {
  type: 'track' | 'album' | 'playlist' | 'artist';
  id: string;
} | null {
  const trimmed = input.trim();
  const urlMatch = trimmed.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(?:embed\/)?(track|album|playlist|artist)\/([a-zA-Z0-9]{22})/i
  );
  if (urlMatch?.[1] && urlMatch[2]) {
    return {
      type: urlMatch[1].toLowerCase() as 'track' | 'album' | 'playlist' | 'artist',
      id: urlMatch[2],
    };
  }
  const uriMatch = trimmed.match(/spotify:(track|album|playlist|artist):([a-zA-Z0-9]{22})/i);
  if (uriMatch?.[1] && uriMatch[2]) {
    return {
      type: uriMatch[1].toLowerCase() as 'track' | 'album' | 'playlist' | 'artist',
      id: uriMatch[2],
    };
  }
  return null;
}

async function fetchSpotifyEmbedResource(
  type: 'track' | 'album' | 'playlist' | 'artist',
  id: string
): Promise<{
  collectionTitle: string;
  collectionArtwork: string;
  items: SpotifyBrowserItemResponse[];
}> {
  const embedPageUrl = `https://open.spotify.com/embed/${type}/${encodeURIComponent(id)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  let html = '';
  try {
    const resp = await fetch(embedPageUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
      },
    });
    if (resp.ok) html = await resp.text();
  } finally {
    clearTimeout(timer);
  }

  let collectionTitle = '';
  let collectionArtwork = '';
  const items: SpotifyBrowserItemResponse[] = [];

  const nextDataMatch = html.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/
  );
  if (nextDataMatch?.[1]) {
    try {
      const parsed = JSON.parse(nextDataMatch[1]) as {
        props?: {
          pageProps?: {
            state?: {
              data?: {
                entity?: {
                  id?: string;
                  name?: string;
                  title?: string;
                  subtitle?: string;
                  duration?: number;
                  artists?: Array<{ name?: string }>;
                  coverArt?: { sources?: Array<{ url?: string }> };
                  visualIdentity?: { image?: Array<{ url?: string }> };
                  audioPreview?: { url?: string };
                  trackList?: Array<{
                    uid?: string;
                    uri?: string;
                    title?: string;
                    subtitle?: string;
                    duration?: number;
                    audioPreview?: { url?: string };
                  }>;
                };
              };
            };
          };
        };
      };
      const entity = parsed.props?.pageProps?.state?.data?.entity;
      if (entity) {
        collectionTitle = String(entity.name || entity.title || '').slice(0, 160);
        collectionArtwork =
          entity.coverArt?.sources?.[0]?.url ||
          entity.visualIdentity?.image?.[0]?.url ||
          '';

        if (type === 'track') {
          const artistName =
            (entity.artists || []).map((a) => a.name).filter(Boolean).join(', ') ||
            String(entity.subtitle || 'Spotify');
          items.push({
            id,
            type: 'track',
            title: String(entity.name || entity.title || 'Spotify Track').slice(0, 200),
            artist: artistName.slice(0, 120),
            album: '',
            durationSec: Math.round((Number(entity.duration) || 0) / 1000),
            artworkUrl: collectionArtwork,
            url: `https://open.spotify.com/track/${id}`,
            embedUrl: `https://open.spotify.com/embed/track/${id}?utm_source=generator&theme=0`,
            previewUrl: String(entity.audioPreview?.url || ''),
            sourceMode: 'spotify-embed',
          });
        } else if (Array.isArray(entity.trackList) && entity.trackList.length > 0) {
          for (const t of entity.trackList.slice(0, 50)) {
            const trackIdMatch = String(t.uri || '').match(/spotify:track:([a-zA-Z0-9]{22})/);
            const tid = trackIdMatch?.[1] || String(t.uid || '').slice(0, 32) || id;
            const trackTitle = String(t.title || '').trim();
            if (!trackTitle) continue;
            const cleanArtist = String(t.subtitle || 'Spotify').replace(/\u00a0/g, ' ').trim();
            items.push({
              id: tid,
              type: 'track',
              title: trackTitle.slice(0, 200),
              artist: cleanArtist.slice(0, 120),
              album: collectionTitle,
              durationSec: Math.round((Number(t.duration) || 0) / 1000),
              artworkUrl: collectionArtwork,
              url: trackIdMatch?.[1]
                ? `https://open.spotify.com/track/${trackIdMatch[1]}`
                : `https://open.spotify.com/${type}/${id}`,
              embedUrl: trackIdMatch?.[1]
                ? `https://open.spotify.com/embed/track/${trackIdMatch[1]}?utm_source=generator&theme=0`
                : `https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0`,
              previewUrl: String(t.audioPreview?.url || ''),
              sourceMode: 'spotify-embed',
            });
          }
        }
      }
    } catch {
      // fallback to oEmbed below
    }
  }

  // Fallback to Spotify oEmbed if embed JSON didn't yield items
  if (items.length === 0) {
    try {
      const canonical = `https://open.spotify.com/${type}/${id}`;
      const oembedResp = await fetch(
        `https://open.spotify.com/oembed?url=${encodeURIComponent(canonical)}`
      );
      if (oembedResp.ok) {
        const oe = (await oembedResp.json()) as { title?: string; thumbnail_url?: string };
        const rawTitle = String(oe.title || 'Spotify');
        collectionTitle = collectionTitle || rawTitle;
        collectionArtwork = collectionArtwork || String(oe.thumbnail_url || '');
        items.push({
          id,
          type: type === 'album' ? 'album' : type === 'playlist' ? 'playlist' : 'track',
          title: rawTitle.slice(0, 200),
          artist: type === 'playlist' ? 'Spotify Playlist' : type === 'album' ? 'Spotify Album' : 'Spotify',
          album: type === 'playlist' ? 'Playlist' : type === 'album' ? 'Album' : '',
          durationSec: 0,
          artworkUrl: collectionArtwork,
          url: canonical,
          embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0`,
          previewUrl: '',
          sourceMode: 'spotify-embed',
        });
      }
    } catch {
      // ignore
    }
  }

  return { collectionTitle, collectionArtwork, items };
}

async function getSpotifyAccessToken(forceRefresh = false): Promise<string | null> {
  const { spotifyClientId, spotifyClientSecret } = getRuntimeSecrets();
  if (!spotifyClientId || !spotifyClientSecret) return null;
  if (!forceRefresh && cachedSpotifyToken && Date.now() < spotifyTokenExpiresAt) {
    return cachedSpotifyToken;
  }
  const basic = Buffer.from(`${spotifyClientId}:${spotifyClientSecret}`).toString('base64');
  const resp = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!resp.ok) return null;
  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) return null;
  cachedSpotifyToken = data.access_token;
  spotifyTokenExpiresAt = Date.now() + Math.max(60, (data.expires_in || 3600) - 60) * 1000;
  return cachedSpotifyToken;
}

app.get('/api/browser/spotify/status', requireAuth, (req: AuthedRequest, res) => {
  const cfg = getPublicSetupConfig();
  const user = req.authUser!;
  res.json({
    spotifyApiConfigured: Boolean(cfg.media.spotifyClientId && cfg.media.spotifySecretConfigured),
    spotifyClientId: cfg.media.spotifyClientId,
    spotifySecretConfigured: cfg.media.spotifySecretConfigured,
    canManageSpotifyCredentials: isUserGlobalAdmin(user),
  });
});

app.post('/api/browser/spotify/credentials', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!isUserGlobalAdmin(user)) {
    res.status(403).json({
      error: 'Nur Plattform-Inhaber oder Globale Admins können Spotify-API-Zugangsdaten speichern.',
    });
    return;
  }
  const body = (req.body || {}) as {
    spotifyClientId?: string;
    spotifyClientSecret?: string;
    clearSpotifySecret?: boolean;
  };
  const saved = saveSetupConfig(
    {
      media: {
        ...(typeof body.spotifyClientId === 'string'
          ? { spotifyClientId: body.spotifyClientId.trim() }
          : {}),
        ...(typeof body.spotifyClientSecret === 'string' && body.spotifyClientSecret.trim()
          ? { spotifyClientSecret: body.spotifyClientSecret.trim() }
          : {}),
        ...(body.clearSpotifySecret ? { clearSpotifySecret: true } : {}),
      },
    },
    user.uid
  );

  // Invalidate cached token & verify immediately if both ID and secret are configured
  cachedSpotifyToken = '';
  spotifyTokenExpiresAt = 0;

  const hasBoth = Boolean(saved.media.spotifyClientId && saved.media.spotifySecretConfigured);
  let verified = false;
  let verifyError = '';
  if (hasBoth) {
    try {
      const tok = await getSpotifyAccessToken(true);
      verified = Boolean(tok);
      if (!tok) {
        verifyError = 'Spotify hat Client ID oder Client Secret abgelehnt. Bitte im Spotify Developer Dashboard prüfen.';
      }
    } catch {
      verifyError = 'Spotify-Verbindungstest fehlgeschlagen.';
    }
  }

  res.json({
    ok: true,
    spotifyApiConfigured: verified || hasBoth,
    verified,
    spotifyClientId: saved.media.spotifyClientId,
    spotifySecretConfigured: saved.media.spotifySecretConfigured,
    error: verifyError || undefined,
  });
});

app.get('/api/browser/spotify', requireAuth, async (req: AuthedRequest, res) => {
  const q = String(req.query.q || 'Daft Punk').trim().slice(0, 800);
  const rawType = String(req.query.type || 'track');
  const searchType: 'track' | 'album' | 'playlist' =
    rawType === 'album' || rawType === 'playlist' ? rawType : 'track';

  if (!q) {
    res.status(400).json({ error: 'Bitte einen Suchbegriff oder eine Spotify-URL / URI eingeben.' });
    return;
  }

  try {
    const token = await getSpotifyAccessToken();
    const directResource = extractSpotifyResource(q);

    // 1. Direct Spotify URL / URI / Embed snippet pasted
    if (directResource) {
      if (token) {
        try {
          if (directResource.type === 'track') {
            const resp = await fetch(`https://api.spotify.com/v1/tracks/${directResource.id}`, {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (resp.ok) {
              const t = (await resp.json()) as {
                id: string;
                name: string;
                duration_ms?: number;
                preview_url?: string | null;
                artists?: Array<{ name?: string }>;
                album?: { name?: string; images?: Array<{ url?: string }> };
                external_urls?: { spotify?: string };
              };
              const item: SpotifyBrowserItemResponse = {
                id: t.id,
                type: 'track',
                title: t.name,
                artist: (t.artists || []).map((a) => a.name).filter(Boolean).join(', ') || 'Spotify',
                album: t.album?.name || '',
                durationSec: Math.round((t.duration_ms || 0) / 1000),
                artworkUrl: t.album?.images?.[0]?.url || '',
                url: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
                embedUrl: `https://open.spotify.com/embed/track/${t.id}?utm_source=generator&theme=0`,
                previewUrl: t.preview_url || '',
                sourceMode: 'spotify-api',
              };
              res.json({
                spotifyApiConfigured: true,
                mode: 'track',
                collectionTitle: item.title,
                collectionUrl: item.url,
                results: [item],
              });
              return;
            }
          } else if (directResource.type === 'playlist') {
            const resp = await fetch(
              `https://api.spotify.com/v1/playlists/${directResource.id}?fields=name,images,external_urls,tracks.items(track(id,name,duration_ms,preview_url,artists(name),album(name,images),external_urls))`,
              { headers: { Authorization: `Bearer ${token}` } }
            );
            if (resp.ok) {
              const pl = (await resp.json()) as {
                name?: string;
                images?: Array<{ url?: string }>;
                external_urls?: { spotify?: string };
                tracks?: {
                  items?: Array<{
                    track?: {
                      id?: string;
                      name?: string;
                      duration_ms?: number;
                      preview_url?: string | null;
                      artists?: Array<{ name?: string }>;
                      album?: { name?: string; images?: Array<{ url?: string }> };
                      external_urls?: { spotify?: string };
                    } | null;
                  }>;
                };
              };
              const items: SpotifyBrowserItemResponse[] = (pl.tracks?.items || [])
                .map((entry) => entry.track)
                .filter((t): t is NonNullable<typeof t> => Boolean(t && t.id && t.name))
                .slice(0, 50)
                .map((t) => ({
                  id: t.id!,
                  type: 'track',
                  title: t.name!,
                  artist: (t.artists || []).map((a) => a.name).filter(Boolean).join(', ') || 'Spotify',
                  album: t.album?.name || pl.name || '',
                  durationSec: Math.round((t.duration_ms || 0) / 1000),
                  artworkUrl: t.album?.images?.[0]?.url || pl.images?.[0]?.url || '',
                  url: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
                  embedUrl: `https://open.spotify.com/embed/track/${t.id}?utm_source=generator&theme=0`,
                  previewUrl: t.preview_url || '',
                  sourceMode: 'spotify-api',
                }));
              if (items.length > 0) {
                res.json({
                  spotifyApiConfigured: true,
                  mode: 'playlist',
                  collectionTitle: pl.name || 'Spotify Playlist',
                  collectionUrl:
                    pl.external_urls?.spotify ||
                    `https://open.spotify.com/playlist/${directResource.id}`,
                  results: items,
                });
                return;
              }
            }
          } else if (directResource.type === 'album') {
            const resp = await fetch(`https://api.spotify.com/v1/albums/${directResource.id}`, {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (resp.ok) {
              const alb = (await resp.json()) as {
                name?: string;
                images?: Array<{ url?: string }>;
                external_urls?: { spotify?: string };
                tracks?: {
                  items?: Array<{
                    id: string;
                    name: string;
                    duration_ms?: number;
                    preview_url?: string | null;
                    artists?: Array<{ name?: string }>;
                    external_urls?: { spotify?: string };
                  }>;
                };
              };
              const cover = alb.images?.[0]?.url || '';
              const items: SpotifyBrowserItemResponse[] = (alb.tracks?.items || [])
                .slice(0, 50)
                .map((t) => ({
                  id: t.id,
                  type: 'track',
                  title: t.name,
                  artist: (t.artists || []).map((a) => a.name).filter(Boolean).join(', ') || 'Spotify',
                  album: alb.name || '',
                  durationSec: Math.round((t.duration_ms || 0) / 1000),
                  artworkUrl: cover,
                  url: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
                  embedUrl: `https://open.spotify.com/embed/track/${t.id}?utm_source=generator&theme=0`,
                  previewUrl: t.preview_url || '',
                  sourceMode: 'spotify-api',
                }));
              if (items.length > 0) {
                res.json({
                  spotifyApiConfigured: true,
                  mode: 'album',
                  collectionTitle: alb.name || 'Spotify Album',
                  collectionUrl:
                    alb.external_urls?.spotify ||
                    `https://open.spotify.com/album/${directResource.id}`,
                  results: items,
                });
                return;
              }
            }
          } else if (directResource.type === 'artist') {
            const [artistResp, topResp] = await Promise.all([
              fetch(`https://api.spotify.com/v1/artists/${directResource.id}`, {
                headers: { Authorization: `Bearer ${token}` },
              }),
              fetch(`https://api.spotify.com/v1/artists/${directResource.id}/top-tracks?market=DE`, {
                headers: { Authorization: `Bearer ${token}` },
              }),
            ]);
            if (topResp.ok) {
              const artistData = artistResp.ok
                ? ((await artistResp.json()) as { name?: string })
                : {};
              const topData = (await topResp.json()) as {
                tracks?: Array<{
                  id: string;
                  name: string;
                  duration_ms?: number;
                  preview_url?: string | null;
                  artists?: Array<{ name?: string }>;
                  album?: { name?: string; images?: Array<{ url?: string }> };
                  external_urls?: { spotify?: string };
                }>;
              };
              const items: SpotifyBrowserItemResponse[] = (topData.tracks || []).map((t) => ({
                id: t.id,
                type: 'track',
                title: t.name,
                artist: (t.artists || []).map((a) => a.name).filter(Boolean).join(', ') || 'Spotify',
                album: t.album?.name || '',
                durationSec: Math.round((t.duration_ms || 0) / 1000),
                artworkUrl: t.album?.images?.[0]?.url || '',
                url: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
                embedUrl: `https://open.spotify.com/embed/track/${t.id}?utm_source=generator&theme=0`,
                previewUrl: t.preview_url || '',
                sourceMode: 'spotify-api',
              }));
              if (items.length > 0) {
                res.json({
                  spotifyApiConfigured: true,
                  mode: 'artist',
                  collectionTitle: artistData.name || 'Spotify Artist',
                  collectionUrl: `https://open.spotify.com/artist/${directResource.id}`,
                  results: items,
                });
                return;
              }
            }
          }
        } catch {
          // Fall back to public Spotify embed resolver below
        }
      }

      // Zero-key public Spotify Embed / oEmbed fallback (works for Tracks, Playlists, Albums, Artists!)
      const embedded = await fetchSpotifyEmbedResource(directResource.type, directResource.id);
      if (embedded.items.length > 0) {
        res.json({
          spotifyApiConfigured: Boolean(token),
          mode: directResource.type,
          collectionTitle: embedded.collectionTitle || 'Spotify',
          collectionUrl: `https://open.spotify.com/${directResource.type}/${directResource.id}`,
          results: embedded.items,
        });
        return;
      }
      res.status(404).json({
        error: 'Spotify-Link konnte nicht geladen werden (prüfe, ob Track/Playlist öffentlich ist).',
      });
      return;
    }

    // 2. Keyword search via Spotify Web API if configured
    if (token) {
      const resp = await fetch(
        `https://api.spotify.com/v1/search?q=${encodeURIComponent(q)}&type=${searchType}&limit=12`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (resp.ok) {
        const json = (await resp.json()) as {
          tracks?: {
            items?: Array<{
              id: string;
              name: string;
              duration_ms?: number;
              preview_url?: string | null;
              artists?: Array<{ name?: string }>;
              album?: { name?: string; images?: Array<{ url?: string }> };
              external_urls?: { spotify?: string };
            }>;
          };
          albums?: {
            items?: Array<{
              id: string;
              name: string;
              artists?: Array<{ name?: string }>;
              images?: Array<{ url?: string }>;
              external_urls?: { spotify?: string };
            }>;
          };
          playlists?: {
            items?: Array<{
              id: string;
              name: string;
              owner?: { display_name?: string };
              images?: Array<{ url?: string }>;
              external_urls?: { spotify?: string };
            } | null>;
          };
        };

        if (searchType === 'track') {
          const items = (json.tracks?.items || []).map((t) => ({
            id: t.id,
            type: 'track' as const,
            title: t.name,
            artist: (t.artists || []).map((a) => a.name).filter(Boolean).join(', ') || 'Spotify',
            album: t.album?.name || '',
            durationSec: Math.round((t.duration_ms || 0) / 1000),
            artworkUrl: t.album?.images?.[0]?.url || '',
            url: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
            embedUrl: `https://open.spotify.com/embed/track/${t.id}?utm_source=generator&theme=0`,
            previewUrl: t.preview_url || '',
            sourceMode: 'spotify-api' as const,
          }));
          res.json({ spotifyApiConfigured: true, mode: 'search', results: items });
          return;
        }
        if (searchType === 'album') {
          const items = (json.albums?.items || []).map((a) => ({
            id: a.id,
            type: 'album' as const,
            title: a.name,
            artist: (a.artists || []).map((x) => x.name).filter(Boolean).join(', ') || 'Spotify',
            album: 'Album',
            durationSec: 0,
            artworkUrl: a.images?.[0]?.url || '',
            url: a.external_urls?.spotify || `https://open.spotify.com/album/${a.id}`,
            embedUrl: `https://open.spotify.com/embed/album/${a.id}?utm_source=generator&theme=0`,
            previewUrl: '',
            sourceMode: 'spotify-api' as const,
          }));
          res.json({ spotifyApiConfigured: true, mode: 'search', results: items });
          return;
        }
        const items = (json.playlists?.items || [])
          .filter((p): p is NonNullable<typeof p> => Boolean(p && p.id))
          .map((p) => ({
            id: p.id,
            type: 'playlist' as const,
            title: p.name,
            artist: p.owner?.display_name || 'Spotify Playlist',
            album: 'Playlist',
            durationSec: 0,
            artworkUrl: p.images?.[0]?.url || '',
            url: p.external_urls?.spotify || `https://open.spotify.com/playlist/${p.id}`,
            embedUrl: `https://open.spotify.com/embed/playlist/${p.id}?utm_source=generator&theme=0`,
            previewUrl: '',
            sourceMode: 'spotify-api' as const,
          }));
        res.json({ spotifyApiConfigured: true, mode: 'search', results: items });
        return;
      }
    }

    // 3. Fallback when Spotify API Client ID / Secret is not yet stored in SQLite
    const entity = searchType === 'album' ? 'album' : 'song';
    const fallbackResp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=${entity}&limit=12`
    );
    const fbJson = (await fallbackResp.json()) as {
      results?: Array<{
        trackId?: number;
        collectionId?: number;
        trackName?: string;
        collectionName?: string;
        artistName?: string;
        previewUrl?: string;
        artworkUrl100?: string;
        trackTimeMillis?: number;
      }>;
    };
    const items = (fbJson.results || [])
      .filter((r) => Boolean(r.trackName || r.collectionName))
      .map((r, idx) => {
        const title = String(r.trackName || r.collectionName || 'Unbekannt').slice(0, 200);
        const artist = String(r.artistName || 'Unbekannter Interpret').slice(0, 120);
        return {
          id: String(r.trackId || r.collectionId || `fb_${idx}`),
          type: searchType === 'album' ? ('album' as const) : ('track' as const),
          title,
          artist,
          album: String(r.collectionName || '').slice(0, 120),
          durationSec: Math.max(60, Math.round((r.trackTimeMillis || 210000) / 1000)),
          artworkUrl: String(r.artworkUrl100 || '').replace('100x100bb', '300x300bb'),
          url: `https://open.spotify.com/search/${encodeURIComponent(`${artist} ${title}`)}`,
          embedUrl: '',
          previewUrl: '',
          sourceMode: 'catalog-fallback' as const,
        };
      });
    res.json({ spotifyApiConfigured: false, mode: 'search', results: items });
  } catch {
    res.status(502).json({ error: 'Spotify-Katalogsuche derzeit nicht erreichbar.' });
  }
});

// --- Streaming Media Upload (Max 2 GB) & Uploaded Media Browser (SQLite) ---
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB (2,147,483,648 Bytes)
const ALLOWED_UPLOAD_EXTS: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
};

function buildSignedUploadItem(record: UploadedMediaRecord) {
  const exp = Math.floor(Date.now() / 1000) + 86400; // 24h signed stream token
  const sig = signMediaToken(record.id, exp);
  return {
    id: record.id,
    originalName: record.originalName,
    title: record.title,
    artist: record.artist,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    durationSec: record.durationSec,
    uploadedByUid: record.uploadedByUid,
    uploadedByName: record.uploadedByName,
    createdAt: record.createdAt,
    streamUrl: `/api/media/files/${encodeURIComponent(record.id)}?exp=${exp}&sig=${sig}`,
  };
}

app.get('/api/media/uploads', requireAuth, (req: AuthedRequest, res) => {
  const q = String(req.query.q || '').trim().slice(0, 120);
  const items = listUploadedMedia(q).map(buildSignedUploadItem);
  const stats = getUploadStorageStats();
  res.json({
    items,
    stats: {
      ...stats,
      maxFileSizeBytes: MAX_UPLOAD_BYTES,
    },
  });
});

let activeUploadCount = 0;
const MAX_CONCURRENT_UPLOADS = 4;

function safeDecodeHeader(value: string | string[] | undefined, fallback = ''): string {
  const raw = Array.isArray(value) ? value[0] : String(value || '');
  if (!raw) return fallback;
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function isValidMediaSignature(head: Buffer): boolean {
  if (head.length < 4) return false;
  // Block obvious scripts / HTML / executables disguised with audio extensions
  const asciiPrefix = head.subarray(0, Math.min(head.length, 32)).toString('latin1').trimStart().toLowerCase();
  if (
    asciiPrefix.startsWith('<!doctype') ||
    asciiPrefix.startsWith('<html') ||
    asciiPrefix.startsWith('<script') ||
    asciiPrefix.startsWith('<?php') ||
    asciiPrefix.startsWith('#!/') ||
    (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) || // ELF
    (head[0] === 0x4d && head[1] === 0x5a) // MZ / PE EXE
  ) {
    return false;
  }
  const b0 = head[0];
  const b1 = head[1];
  const b2 = head[2];
  const b3 = head[3];
  // ID3v2 (MP3), fLaC, OggS, RIFF (WAV), EBML (WEBM/MKV), MPEG/ADTS frame sync (0xFF 0xE0+)
  if (b0 === 0x49 && b1 === 0x44 && b2 === 0x33) return true; // ID3
  if (b0 === 0x66 && b1 === 0x4c && b2 === 0x61 && b3 === 0x43) return true; // fLaC
  if (b0 === 0x4f && b1 === 0x67 && b2 === 0x67 && b3 === 0x53) return true; // OggS
  if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46) return true; // RIFF
  if (b0 === 0x1a && b1 === 0x45 && b2 === 0xdf && b3 === 0xa3) return true; // EBML (MKV/WEBM)
  if (b0 === 0xff && (b1 & 0xe0) === 0xe0) return true; // MP3/AAC ADTS sync
  // MP4 / M4A / MOV ISO Base Media ('ftyp' / 'moov' / 'wide' / 'mdat' at offset 4)
  if (head.length >= 8) {
    const box = head.subarray(4, 8).toString('ascii');
    if (box === 'ftyp' || box === 'moov' || box === 'wide' || box === 'mdat' || box === 'free') {
      return true;
    }
  }
  return false;
}

app.post('/api/media/upload', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (user.status === 'muted') {
    res.status(403).json({ error: 'Stummgeschaltete Nutzer können keine Dateien hochladen.' });
    return;
  }
  if (user.role === 'listener' && !botState.allowListenerRequests) {
    res.status(403).json({ error: 'Uploads sind aktuell ab der Rolle Moderator/DJ freigegeben.' });
    return;
  }
  if (activeUploadCount >= MAX_CONCURRENT_UPLOADS) {
    res.status(429).json({ error: 'Zu viele gleichzeitige Uploads. Bitte kurz warten.' });
    return;
  }

  const rawFileName = safeDecodeHeader(req.headers['x-file-name'], 'upload.mp3');
  const baseName = path.basename(rawFileName).replace(/[\x00-\x1f]/g, '').slice(0, 180) || 'upload.mp3';
  const ext = path.extname(baseName).toLowerCase();
  const safeMime = ALLOWED_UPLOAD_EXTS[ext];
  if (!safeMime) {
    res.status(400).json({
      error: `Dateiformat "${ext || 'unbekannt'}" wird nicht unterstützt. Erlaubt: MP3, FLAC, WAV, OGG, OPUS, M4A, AAC, MP4, WEBM, MKV, MOV.`,
    });
    return;
  }

  const declaredLen = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_UPLOAD_BYTES) {
    res.status(413).json({ error: 'Datei überschreitet das Upload-Limit von maximal 2 GB.' });
    return;
  }

  const rawTitle = safeDecodeHeader(req.headers['x-track-title'], '');
  const rawArtist = safeDecodeHeader(req.headers['x-track-artist'], '');
  const durationSec = Math.max(0, Math.min(86400, Math.round(Number(req.headers['x-duration-sec'] || 0))));

  const mediaId = `med_${crypto.randomBytes(8).toString('hex')}`;
  const storedFilename = `${mediaId}${ext}`;
  const targetPath = path.resolve(UPLOADS_DIR, storedFilename);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    res.status(400).json({ error: 'Ungültiger Dateipfad.' });
    return;
  }

  activeUploadCount += 1;
  let slotReleased = false;
  const releaseUploadSlot = () => {
    if (!slotReleased) {
      slotReleased = true;
      activeUploadCount = Math.max(0, activeUploadCount - 1);
    }
  };

  const writeStream = fs.createWriteStream(targetPath, { mode: 0o600 });
  let receivedBytes = 0;
  let aborted = false;
  let headerSample = Buffer.alloc(0);
  let signatureChecked = false;

  const cleanupPartial = () => {
    aborted = true;
    releaseUploadSlot();
    writeStream.destroy();
    if (fs.existsSync(targetPath)) {
      fs.unlink(targetPath, () => {});
    }
  };

  req.on('data', (chunk: Buffer) => {
    if (aborted) return;
    receivedBytes += chunk.byteLength;
    if (receivedBytes > MAX_UPLOAD_BYTES) {
      cleanupPartial();
      if (!res.headersSent) {
        res.status(413).json({ error: 'Datei überschreitet das maximale Upload-Limit von 2 GB.' });
      }
      req.destroy();
      return;
    }
    if (!signatureChecked) {
      headerSample = Buffer.concat([headerSample, chunk.subarray(0, Math.max(0, 64 - headerSample.length))]);
      if (headerSample.length >= 12) {
        signatureChecked = true;
        if (!isValidMediaSignature(headerSample)) {
          cleanupPartial();
          if (!res.headersSent) {
            res.status(400).json({
              error: 'Ungültiger Dateiinhalt: Die Datei enthält keine gültige Audio- oder Video-Signatur.',
            });
          }
          req.destroy();
          return;
        }
      }
    }
    if (!writeStream.write(chunk)) {
      req.pause();
    }
  });

  writeStream.on('drain', () => {
    if (!aborted) req.resume();
  });

  req.on('aborted', () => {
    cleanupPartial();
  });

  req.on('error', () => {
    cleanupPartial();
    if (!res.headersSent) {
      res.status(500).json({ error: 'Fehler während der Dateiübertragung.' });
    }
  });

  writeStream.on('error', () => {
    cleanupPartial();
    if (!res.headersSent) {
      res.status(500).json({ error: 'Datei konnte nicht auf dem Server gespeichert werden.' });
    }
  });

  req.on('end', () => {
    if (aborted) return;
    writeStream.end(() => {
      if (aborted) return;
      if (receivedBytes <= 0 || (!signatureChecked && !isValidMediaSignature(headerSample))) {
        cleanupPartial();
        if (!res.headersSent) {
          res.status(400).json({ error: 'Leere oder ungültige Mediendatei kann nicht hochgeladen werden.' });
        }
        return;
      }
      releaseUploadSlot();
      const fallbackTitle = baseName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Audio Upload';
      const saved = insertUploadedMedia({
        id: mediaId,
        storedFilename,
        originalName: baseName,
        title: (rawTitle || fallbackTitle).slice(0, 200),
        artist: (rawArtist || user.displayName).slice(0, 120),
        mimeType: safeMime,
        sizeBytes: receivedBytes,
        durationSec,
        uploadedByUid: user.uid,
        uploadedByName: user.displayName,
        createdAt: new Date().toISOString(),
      });
      res.status(201).json({ ok: true, item: buildSignedUploadItem(saved) });
    });
  });
});

app.delete('/api/media/uploads/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = String(req.params.id || '').trim();
  if (!/^med_[a-f0-9]{16}$/.test(id)) {
    res.status(400).json({ error: 'Ungültige Medien-ID.' });
    return;
  }
  const existing = getUploadedMediaById(id);
  if (!existing) {
    res.status(404).json({ error: 'Datei nicht gefunden.' });
    return;
  }
  const user = req.authUser!;
  if (
    existing.uploadedByUid !== user.uid &&
    user.role !== 'admin' &&
    user.role !== 'moderator'
  ) {
    res.status(403).json({ error: 'Keine Berechtigung zum Löschen dieser Datei.' });
    return;
  }
  deleteUploadedMediaRecord(id);
  res.json({ ok: true });
});

// Range-Enabled Streaming Endpoint for Uploaded Audio/Video (supports seeking in 2 GB files)
app.get('/api/media/files/:id', (req, res) => {
  const id = String(req.params.id || '').trim();
  const exp = Number(req.query.exp || 0);
  const sig = String(req.query.sig || '');
  if (!/^med_[a-f0-9]{16}$/.test(id) || !verifyMediaToken(id, exp, sig)) {
    res.status(403).json({ error: 'Ungültiger oder abgelaufener Stream-Link.' });
    return;
  }

  const record = getUploadedMediaById(id);
  if (!record) {
    res.status(404).json({ error: 'Mediendatei nicht gefunden.' });
    return;
  }

  const filePath = path.resolve(UPLOADS_DIR, record.storedFilename);
  if (!filePath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Datei auf dem Datenträger nicht gefunden.' });
    return;
  }

  const stat = fs.statSync(filePath);
  const totalSize = stat.size;
  const rangeHeader = req.headers.range;

  res.setHeader('Content-Type', record.mimeType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=3600');

  if (rangeHeader) {
    const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(totalSize - 1, Number(match[2])) : Math.min(totalSize - 1, start + 1024 * 1024 - 1);
    if (start >= totalSize || start > end) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    res.setHeader('Content-Length', String(end - start + 1));
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.setHeader('Content-Length', String(totalSize));
  fs.createReadStream(filePath).pipe(res);
});

// Authoritative Bot Control Endpoint (RBAC enforced server-side)
app.post('/api/bot/control', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const effectiveRole = getEffectivePlaybackRole(user);
  const action = String(req.body?.action || '');

  if (user.status === 'muted' && action !== 'voteSkip') {
    res.status(403).json({ error: 'Du bist aktuell stummgeschaltet und kannst die Wiedergabe nicht steuern.' });
    return;
  }

  if (!hasControlPermission(effectiveRole, action)) {
    res.status(403).json({
      error: `Deine Rolle (${effectiveRole}) hat keine Berechtigung für diese Aktion.`,
    });
    return;
  }

  try {
    switch (action) {
      case 'enqueue': {
        if (botState.queue.length >= botState.maxQueueLength) {
          res.status(400).json({ error: `Warteschlange voll (Limit: ${botState.maxQueueLength}).` });
          return;
        }
        const inputTrack = req.body?.track as Partial<QueueTrack> | undefined;
        let resolved: ResolvedMediaResult;
        const localFileMatch = String(inputTrack?.url || req.body?.url || '').match(
          /^\/api\/media\/files\/(med_[a-f0-9]{16})/
        );

        if (localFileMatch) {
          const uploaded = getUploadedMediaById(localFileMatch[1]);
          if (!uploaded) {
            res.status(404).json({ error: 'Hochgeladene Datei wurde nicht in SQLite gefunden.' });
            return;
          }
          const signed = buildSignedUploadItem(uploaded);
          resolved = {
            title: uploaded.title,
            artist: uploaded.artist || uploaded.uploadedByName,
            url: signed.streamUrl,
            sourcePlatform: 'direct',
            playbackMode: 'direct-audio',
            streamUrl: signed.streamUrl,
            embedUrl: '',
            artworkUrl: '',
            durationSec: uploaded.durationSec,
            isLive: false,
          };
        } else if (inputTrack?.url && inputTrack.title && inputTrack.playbackMode) {
          await assertSafePublicUrl(inputTrack.url);
          const safeEmbedPrefixes = [
            'https://www.youtube-nocookie.com/embed/',
            'https://w.soundcloud.com/player/',
            'https://open.spotify.com/embed/',
            'https://player.vimeo.com/video/',
            'https://player-widget.mixcloud.com/widget/iframe/',
          ];
          let safeStreamUrl = '';
          if (inputTrack.streamUrl && !isPreviewSnippetUrl(String(inputTrack.streamUrl))) {
            await assertSafePublicUrl(String(inputTrack.streamUrl));
            safeStreamUrl = String(inputTrack.streamUrl).slice(0, 1000);
          }
          const rawEmbed = String(inputTrack.embedUrl || '');
          let safeEmbedUrl = safeEmbedPrefixes.some((p) => rawEmbed.startsWith(p))
            ? rawEmbed.slice(0, 1000)
            : '';
          const rawArt = String(inputTrack.artworkUrl || '');
          const safeArtworkUrl =
            /^https?:\/\//i.test(rawArt) || rawArt.startsWith('/src/assets/')
              ? rawArt.slice(0, 1000)
              : '';
          const platform = (inputTrack.sourcePlatform || 'other') as MediaPlatform;
          let playbackMode: PlaybackMode = inputTrack.playbackMode;
          let durationSec = Math.max(0, Math.min(86400, Number(inputTrack.durationSec || 0)));
          const isLive = Boolean(inputTrack.isLive);

          // Never play Spotify 30-second embeds or 30s preview URLs — resolve full YouTube playback instead!
          if (platform === 'spotify' || safeEmbedUrl.startsWith('https://open.spotify.com/embed/')) {
            safeStreamUrl = '';
            if (!isLive && durationSec > 0 && durationSec <= 45) {
              durationSec = 210;
            }
            if (!safeEmbedUrl.startsWith('https://www.youtube-nocookie.com/embed/')) {
              const ytMatch = await searchYouTubeBestFullMatch(
                String(inputTrack.artist || ''),
                String(inputTrack.title || ''),
                durationSec
              );
              if (ytMatch) {
                safeEmbedUrl = ytMatch.embedUrl;
                playbackMode = 'youtube-embed';
                if (durationSec < 60 && ytMatch.durationSec >= 60) {
                  durationSec = ytMatch.durationSec;
                }
              } else {
                safeEmbedUrl = '';
                playbackMode = 'external-worker';
              }
            }
          }

          resolved = {
            title: String(inputTrack.title).slice(0, 200),
            artist: String(inputTrack.artist || '').slice(0, 120),
            url: String(inputTrack.url).slice(0, 1000),
            sourcePlatform: platform,
            playbackMode,
            streamUrl: safeStreamUrl,
            embedUrl: safeEmbedUrl,
            artworkUrl: safeArtworkUrl,
            durationSec: !isLive && platform === 'spotify' && durationSec < 60 ? 210 : durationSec,
            isLive,
          };
        } else {
          const rawUrl = String(req.body?.url || '').trim();
          resolved = await resolveUniversalMedia(rawUrl);
        }

        const track: QueueTrack = {
          id: `trk_${crypto.randomBytes(6).toString('hex')}`,
          ...resolved,
          requestedByUid: user.uid,
          requestedByName: user.displayName,
          requestedByRole: user.role,
          addedAt: Date.now(),
        };

        const playNow =
          Boolean(req.body?.playNow) &&
          (effectiveRole === 'admin' || effectiveRole === 'dj' || effectiveRole === 'user');
        if (!botState.currentTrack || playNow) {
          if (botState.currentTrack) {
            botState.history = [botState.currentTrack, ...botState.history.slice(0, 29)];
          }
          botState.currentTrack = track;
          botState.positionSec = 0;
          botState.isPlaying = true;
          botState.voteSkips = [];
          triggerDiscordAudioForCurrentTrack();
          if (botState.outputTargets.ts3 && botState.ts3Bridge.configured) {
            void relayToTs3AudioBot(`/api/bot/use/0/(/play/${encodeURIComponent(track.url)})`);
          }
        } else {
          botState.queue.push(track);
        }
        broadcastState('queue:updated');
        res.json({ ok: true, track, state: botState });
        return;
      }

      case 'enqueueBatch': {
        const items = Array.isArray(req.body?.tracks) ? req.body.tracks.slice(0, 50) : [];
        const safeEmbedPrefixes = [
          'https://www.youtube-nocookie.com/embed/',
          'https://w.soundcloud.com/player/',
          'https://player.vimeo.com/video/',
          'https://player-widget.mixcloud.com/widget/iframe/',
        ];
        let added = 0;
        for (const item of items) {
          if (botState.queue.length >= botState.maxQueueLength) break;
          if (!item?.url) continue;
          try {
            const rawUrl = String(item.url).trim();
            await assertSafePublicUrl(rawUrl);
            let track: QueueTrack;

            if (item.title && item.sourcePlatform) {
              const platform = String(item.sourcePlatform) as MediaPlatform;
              const isSpotify = platform === 'spotify';
              const rawStream = String(item.streamUrl || '');
              const safeStreamUrl =
                !isSpotify && rawStream && !isPreviewSnippetUrl(rawStream)
                  ? rawStream.slice(0, 1000)
                  : '';
              if (safeStreamUrl) {
                await assertSafePublicUrl(safeStreamUrl);
              }
              const rawEmbed = String(item.embedUrl || '');
              const safeEmbedUrl =
                !isSpotify && safeEmbedPrefixes.some((p) => rawEmbed.startsWith(p))
                  ? rawEmbed.slice(0, 1000)
                  : '';
              const rawArt = String(item.artworkUrl || '');
              const safeArt =
                /^https?:\/\//i.test(rawArt) || rawArt.startsWith('/src/assets/')
                  ? rawArt.slice(0, 1000)
                  : '';
              const rawDur = Math.max(0, Math.min(86400, Number(item.durationSec || 0)));
              const isLive = Boolean(item.isLive);
              track = {
                id: `trk_${crypto.randomBytes(6).toString('hex')}`,
                title: String(item.title).slice(0, 200),
                artist: String(item.artist || '').slice(0, 120),
                url: rawUrl.slice(0, 1000),
                sourcePlatform: platform,
                playbackMode: isSpotify
                  ? 'external-worker'
                  : ((item.playbackMode || 'external-worker') as PlaybackMode),
                streamUrl: safeStreamUrl,
                embedUrl: safeEmbedUrl,
                artworkUrl: safeArt,
                durationSec: !isLive && isSpotify && rawDur < 60 ? 210 : rawDur,
                isLive,
                requestedByUid: user.uid,
                requestedByName: user.displayName,
                requestedByRole: user.role,
                addedAt: Date.now(),
              };
            } else {
              const resolved = await resolveUniversalMedia(rawUrl);
              track = {
                id: `trk_${crypto.randomBytes(6).toString('hex')}`,
                ...resolved,
                title: item.title ? String(item.title).slice(0, 200) : resolved.title,
                artist: item.artist ? String(item.artist).slice(0, 120) : resolved.artist,
                artworkUrl: item.artworkUrl ? String(item.artworkUrl).slice(0, 1000) : resolved.artworkUrl,
                requestedByUid: user.uid,
                requestedByName: user.displayName,
                requestedByRole: user.role,
                addedAt: Date.now(),
              };
            }

            if (!botState.currentTrack) {
              botState.currentTrack = track;
              botState.positionSec = 0;
              botState.isPlaying = true;
              if (track.sourcePlatform === 'spotify') {
                void enrichSpotifyTrackWithFullPlayback(track);
              }
              triggerDiscordAudioForCurrentTrack();
            } else {
              botState.queue.push(track);
            }
            added += 1;
          } catch {
            // skip invalid item
          }
        }
        broadcastState('queue:updated');
        res.json({ ok: true, added, state: botState });
        return;
      }

      case 'play':
        if (botState.currentTrack) {
          botState.isPlaying = true;
          const st = discordRuntime.getStatus();
          if (st.playerStatus === 'paused') {
            discordRuntime.resumeAudio();
          } else {
            triggerDiscordAudioForCurrentTrack();
          }
          void relayToTs3AudioBot('/api/bot/use/0/(/pause)');
        } else if (botState.queue.length > 0) {
          advanceTrack(false);
        }
        break;

      case 'pause':
        botState.isPlaying = false;
        discordRuntime.pauseAudio();
        void relayToTs3AudioBot('/api/bot/use/0/(/pause)');
        break;

      case 'toggle':
        if (!botState.currentTrack && botState.queue.length > 0) {
          advanceTrack(false);
        } else if (botState.currentTrack) {
          botState.isPlaying = !botState.isPlaying;
          if (botState.isPlaying) {
            const st = discordRuntime.getStatus();
            if (st.playerStatus === 'paused') {
              discordRuntime.resumeAudio();
            } else {
              triggerDiscordAudioForCurrentTrack();
            }
          } else {
            discordRuntime.pauseAudio();
          }
          void relayToTs3AudioBot('/api/bot/use/0/(/pause)');
        }
        break;

      case 'stop':
        botState.currentTrack = null;
        botState.isPlaying = false;
        botState.positionSec = 0;
        botState.voteSkips = [];
        discordRuntime.stopAudio();
        void relayToTs3AudioBot('/api/bot/use/0/(/stop)');
        break;

      case 'skip':
        advanceTrack(true);
        break;

      case 'previous':
        if (botState.positionSec > 5 && botState.currentTrack) {
          botState.positionSec = 0;
          triggerDiscordAudioForCurrentTrack();
        } else if (botState.history.length > 0) {
          const prev = botState.history.shift()!;
          if (botState.currentTrack) {
            botState.queue.unshift(botState.currentTrack);
          }
          botState.currentTrack = prev;
          botState.positionSec = 0;
          botState.isPlaying = true;
          botState.voteSkips = [];
          triggerDiscordAudioForCurrentTrack();
        }
        break;

      case 'seek': {
        const sec = Math.max(0, Math.floor(Number(req.body?.positionSec || 0)));
        if (botState.currentTrack && !botState.currentTrack.isLive) {
          const maxSec = botState.currentTrack.durationSec || sec;
          botState.positionSec = Math.min(sec, maxSec);
        }
        break;
      }

      case 'volume': {
        const activeSrv = getActiveDiscordManagedServer();
        const maxCap = effectiveRole === 'admin' ? 100 : (activeSrv?.maxVolume ?? 100);
        const vol = Math.max(0, Math.min(maxCap, Math.round(Number(req.body?.volume ?? botState.volume))));
        botState.volume = vol;
        botState.muted = vol === 0;
        discordRuntime.setVolume(botState.volume, botState.muted);
        void relayToTs3AudioBot(`/api/bot/use/0/(/volume/${vol})`);
        break;
      }

      case 'mute':
        botState.muted = !botState.muted;
        discordRuntime.setVolume(botState.volume, botState.muted);
        void relayToTs3AudioBot(`/api/bot/use/0/(/volume/${botState.muted ? 0 : botState.volume})`);
        break;

      case 'repeat': {
        const mode = req.body?.repeatMode as RepeatMode;
        if (['off', 'track', 'queue'].includes(mode)) {
          botState.repeatMode = mode;
        }
        break;
      }

      case 'shuffle':
        botState.shuffle = !botState.shuffle;
        break;

      case 'filter': {
        const filter = req.body?.audioFilter as AudioFilter;
        if (['flat', 'bassboost', 'nightcore', 'vocal', 'vaporwave', 'radio'].includes(filter)) {
          botState.audioFilter = filter;
          if (botState.currentTrack && botState.isPlaying) {
            triggerDiscordAudioForCurrentTrack();
          }
        }
        break;
      }

      case 'remove': {
        const trackId = String(req.body?.trackId || '');
        botState.queue = botState.queue.filter((t) => t.id !== trackId);
        break;
      }

      case 'move': {
        const fromIdx = Number(req.body?.fromIndex);
        const toIdx = Number(req.body?.toIndex);
        if (
          Number.isInteger(fromIdx) &&
          Number.isInteger(toIdx) &&
          fromIdx >= 0 &&
          toIdx >= 0 &&
          fromIdx < botState.queue.length &&
          toIdx < botState.queue.length
        ) {
          const [item] = botState.queue.splice(fromIdx, 1);
          botState.queue.splice(toIdx, 0, item);
        }
        break;
      }

      case 'clear':
        botState.queue = [];
        break;

      case 'voteSkip': {
        if (!botState.currentTrack) break;
        if (!botState.voteSkips.includes(user.uid)) {
          botState.voteSkips.push(user.uid);
        }
        const activeCount = Math.max(1, botState.connectedUsers.length);
        const needed = Math.max(1, Math.ceil(activeCount * botState.voteSkipRatio));
        if (botState.voteSkips.length >= needed) {
          advanceTrack(true);
        }
        break;
      }

      case 'targets': {
        if (typeof req.body?.discord === 'boolean') {
          botState.outputTargets.discord = req.body.discord;
          if (!botState.outputTargets.discord) {
            discordRuntime.stopAudio();
          } else if (botState.currentTrack && botState.isPlaying) {
            triggerDiscordAudioForCurrentTrack();
          }
        }
        if (typeof req.body?.ts3 === 'boolean') {
          botState.outputTargets.ts3 = req.body.ts3;
        }
        break;
      }

      case 'syncSettings': {
        if (user.role !== 'admin') {
          res.status(403).json({ error: 'Nur Administratoren dürfen Bot-Einstellungen synchronisieren.' });
          return;
        }
        if (typeof req.body?.maxQueueLength === 'number') {
          botState.maxQueueLength = Math.max(1, Math.min(500, req.body.maxQueueLength));
        }
        if (typeof req.body?.voteSkipRatio === 'number') {
          botState.voteSkipRatio = Math.max(0.1, Math.min(1, req.body.voteSkipRatio));
        }
        if (typeof req.body?.allowListenerRequests === 'boolean') {
          botState.allowListenerRequests = req.body.allowListenerRequests;
        }
        if (typeof req.body?.defaultVolume === 'number') {
          botState.volume = Math.max(0, Math.min(100, Math.round(req.body.defaultVolume)));
        }
        if (typeof req.body?.discordEnabled === 'boolean') {
          botState.outputTargets.discord = req.body.discordEnabled;
        }
        if (typeof req.body?.ts3Enabled === 'boolean') {
          botState.outputTargets.ts3 = req.body.ts3Enabled;
        }
        if (typeof req.body?.discordServerLabel === 'string') {
          botState.discordBridge.serverLabel = req.body.discordServerLabel.slice(0, 120);
        }
        if (typeof req.body?.discordChannelLabel === 'string') {
          botState.discordBridge.channelLabel = req.body.discordChannelLabel.slice(0, 120);
        }
        if (typeof req.body?.ts3ServerLabel === 'string') {
          botState.ts3Bridge.serverLabel = req.body.ts3ServerLabel.slice(0, 120);
        }
        if (typeof req.body?.ts3ChannelLabel === 'string') {
          botState.ts3Bridge.channelLabel = req.body.ts3ChannelLabel.slice(0, 120);
        }
        break;
      }

      default:
        res.status(400).json({ error: 'Unbekannte Steuerungsaktion.' });
        return;
    }

    broadcastState(`control:${action}`);
    res.json({ ok: true, state: botState });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Steuerungsbefehl fehlgeschlagen.';
    res.status(400).json({ error: message });
  }
});

// Clear cached role after an Admin modifies someone's role in Firestore
app.post('/api/bot/role-cache-invalidate', requireAuth, (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren erlaubt.' });
    return;
  }
  const targetUid = String(req.body?.uid || '');
  if (targetUid) {
    roleCache.delete(targetUid);
  } else {
    roleCache.clear();
  }
  res.json({ ok: true });
});

// =========================================================================
// DISCORD OAUTH2 LOGIN ("Anmeldung mit Discord" - AI Studio Popup Flow)
// =========================================================================
const DISCORD_SESSION_COOKIE = 'sonora_dc_session';
const discordOAuthStates = new Map<string, { createdAt: number; redirectUri: string }>();

function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function getEffectiveDiscordOAuthCredentials(): { clientId: string; clientSecret: string } {
  const secrets = getRuntimeSecrets();
  const dcStatus = discordRuntime.getStatus();
  const clientId = (secrets.discordClientId || dcStatus.applicationId || '').trim();
  const clientSecret = (secrets.discordOAuthSecret || '').trim();
  return { clientId, clientSecret };
}

function resolveOAuthBaseUrl(req: express.Request): string {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && /^https?:\/\//i.test(envUrl) && !envUrl.includes('MY_APP_URL')) {
    return envUrl;
  }
  const reqOrigin = String(req.query.origin || '').trim().replace(/\/+$/, '');
  if (reqOrigin) {
    try {
      const parsed = new URL(reqOrigin);
      const host = parsed.hostname.toLowerCase();
      if (
        (parsed.protocol === 'https:' && host.endsWith('.run.app')) ||
        host === 'localhost' ||
        host === '127.0.0.1'
      ) {
        return parsed.origin;
      }
    } catch {
      // ignore invalid origin
    }
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`)
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function escapeJsonForScript(obj: unknown): string {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function renderOAuthPopupHtml(payload: Record<string, unknown>, message: string): string {
  const safeJson = escapeJsonForScript(payload);
  const safeMsg = message.replace(/[<>&"]/g, '');
  return `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="utf-8" />
  <title>SonoraDeck · Discord Anmeldung</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #08090C; color: #F5F5F4; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
    .card { max-width: 380px; background: #10131B; border: 1px solid rgba(255,255,255,0.1); border-radius: 16px; padding: 24px; }
    h1 { font-size: 16px; margin: 0 0 8px; }
    p { font-size: 13px; color: #A8A29E; margin: 0; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>SonoraDeck · Discord</h1>
    <p>${safeMsg}</p>
  </div>
  <script>
    (function() {
      var data = ${safeJson};
      if (window.opener) {
        try { window.opener.postMessage(data, '*'); } catch (e) {}
        setTimeout(function() { window.close(); }, 180);
      } else {
        setTimeout(function() { window.location.href = '/'; }, 800);
      }
    })();
  </script>
</body>
</html>`;
}

app.get('/api/auth/discord/status', (req, res) => {
  const { clientId, clientSecret } = getEffectiveDiscordOAuthCredentials();
  const baseUrl = resolveOAuthBaseUrl(req);
  const redirectUri = `${baseUrl}/auth/discord/callback`;
  res.json({
    configured: Boolean(clientId && clientSecret),
    clientIdConfigured: Boolean(clientId),
    secretConfigured: Boolean(clientSecret),
    redirectUri,
  });
});

app.get('/api/auth/discord/url', (req, res) => {
  const { clientId, clientSecret } = getEffectiveDiscordOAuthCredentials();
  const baseUrl = resolveOAuthBaseUrl(req);
  const redirectUri = `${baseUrl}/auth/discord/callback`;

  if (!clientId || !clientSecret) {
    res.status(503).json({
      error: !clientId
        ? 'Discord Client ID ist noch nicht hinterlegt. Bitte im Einrichtungsassistenten (Schritt 2) oder per Umgebungsvariable eintragen.'
        : 'Discord OAuth2 Client Secret ist noch nicht hinterlegt. Bitte im Einrichtungsassistenten (Schritt 2 → Discord-Login) oder als DISCORD_CLIENT_SECRET hinterlegen.',
      redirectUri,
    });
    return;
  }

  // Prune stale CSRF states (> 10 minutes)
  const now = Date.now();
  for (const [key, entry] of discordOAuthStates.entries()) {
    if (now - entry.createdAt > 10 * 60_000) {
      discordOAuthStates.delete(key);
    }
  }
  if (discordOAuthStates.size > 500) {
    discordOAuthStates.clear();
  }

  const state = crypto.randomBytes(24).toString('hex');
  discordOAuthStates.set(state, { createdAt: now, redirectUri });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'identify email guilds',
    state,
    prompt: 'consent',
  });

  res.json({
    url: `https://discord.com/oauth2/authorize?${params.toString()}`,
    redirectUri,
  });
});

app.get(['/auth/discord/callback', '/auth/discord/callback/'], async (req, res) => {
  const oauthError = String(req.query.error || '').trim();
  if (oauthError) {
    res
      .status(400)
      .type('html')
      .send(
        renderOAuthPopupHtml(
          {
            type: 'DISCORD_OAUTH_ERROR',
            error:
              oauthError === 'access_denied'
                ? 'Discord-Anmeldung wurde abgebrochen.'
                : `Discord OAuth Fehler: ${oauthError}`,
          },
          'Anmeldung wurde abgebrochen. Dieses Fenster schließt sich automatisch.'
        )
      );
    return;
  }

  const code = String(req.query.code || '').trim();
  const state = String(req.query.state || '').trim();
  const stateEntry = state ? discordOAuthStates.get(state) : undefined;
  if (state) discordOAuthStates.delete(state);

  if (!code || !stateEntry || Date.now() - stateEntry.createdAt > 10 * 60_000) {
    res
      .status(400)
      .type('html')
      .send(
        renderOAuthPopupHtml(
          {
            type: 'DISCORD_OAUTH_ERROR',
            error: 'Ungültige oder abgelaufene OAuth-Anfrage. Bitte erneut versuchen.',
          },
          'Ungültige Sitzung. Bitte starte die Anmeldung erneut.'
        )
      );
    return;
  }

  const { clientId, clientSecret } = getEffectiveDiscordOAuthCredentials();
  if (!clientId || !clientSecret) {
    res
      .status(503)
      .type('html')
      .send(
        renderOAuthPopupHtml(
          {
            type: 'DISCORD_OAUTH_ERROR',
            error: 'Discord OAuth ist serverseitig nicht vollständig konfiguriert.',
          },
          'Discord OAuth nicht konfiguriert.'
        )
      );
    return;
  }

  try {
    // 1. Exchange authorization code for access token
    const tokenResp = await fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: stateEntry.redirectUri,
      }).toString(),
    });

    if (!tokenResp.ok) {
      res
        .status(401)
        .type('html')
        .send(
          renderOAuthPopupHtml(
            {
              type: 'DISCORD_OAUTH_ERROR',
              error:
                'Discord Token-Austausch fehlgeschlagen. Prüfe Client Secret und Redirect-URI im Discord Developer Portal.',
            },
            'Token-Austausch fehlgeschlagen.'
          )
        );
      return;
    }

    const tokenJson = (await tokenResp.json()) as { access_token?: string };
    const accessToken = String(tokenJson.access_token || '');
    if (!accessToken) {
      throw new Error('Missing access_token');
    }

    // 2. Fetch Discord user profile & owned guilds
    const [meResp, guildsResp] = await Promise.all([
      fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
      fetch('https://discord.com/api/v10/users/@me/guilds', {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
    ]);

    if (!meResp.ok) {
      throw new Error('Failed to load Discord user profile');
    }

    const me = (await meResp.json()) as {
      id: string;
      username: string;
      global_name?: string | null;
      email?: string | null;
      verified?: boolean;
      avatar?: string | null;
    };

    let ownedGuildIds: string[] = [];
    if (guildsResp.ok) {
      const guilds = (await guildsResp.json()) as Array<{ id?: string; owner?: boolean }>;
      if (Array.isArray(guilds)) {
        ownedGuildIds = guilds
          .filter((g) => Boolean(g.owner && g.id))
          .map((g) => String(g.id))
          .slice(0, 60);
      }
    }

    const discordId = String(me.id || '').replace(/[^0-9]/g, '');
    const displayName = String(me.global_name || me.username || 'Discord Nutzer').slice(0, 80);
    const username = String(me.username || '').slice(0, 64);
    const email = String(me.email || '').trim().toLowerCase();
    const emailVerified = Boolean(me.verified && email);
    const photoURL = me.avatar
      ? `https://cdn.discordapp.com/avatars/${discordId}/${me.avatar}.png?size=128`
      : '';
    const uid = `dc_${discordId}`;

    const sessionToken = signDiscordSessionToken({
      uid,
      discordId,
      displayName,
      username,
      email,
      emailVerified,
      photoURL,
      ownedGuildIds,
    });

    const isOwner =
      isGlobalOwnerMatch({ uid, email, emailVerified, discordUserId: discordId }) ||
      (emailVerified && email === BOOTSTRAP_ADMIN_EMAIL.toLowerCase());
    const globalRole: UserRole = isOwner ? 'admin' : 'listener';

    upsertDirectoryUser({
      uid,
      displayName,
      email,
      globalRole,
      status: 'active',
    });

    // Explicitly expire any legacy auto-login cookie; Discord session token stays strictly in client memory
    res.setHeader(
      'Set-Cookie',
      `${DISCORD_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
    );

    const profilePayload = {
      uid,
      discordId,
      displayName,
      username,
      email,
      photoURL,
      role: globalRole,
      status: 'active' as const,
      assignedDiscordTag: username,
      assignedTs3Uid: '',
    };

    res
      .status(200)
      .type('html')
      .send(
        renderOAuthPopupHtml(
          {
            type: 'DISCORD_OAUTH_SUCCESS',
            token: sessionToken,
            profile: profilePayload,
          },
          'Erfolgreich mit Discord angemeldet! Dieses Fenster schließt sich automatisch.'
        )
      );
  } catch {
    res
      .status(502)
      .type('html')
      .send(
        renderOAuthPopupHtml(
          {
            type: 'DISCORD_OAUTH_ERROR',
            error: 'Discord-Anmeldung fehlgeschlagen. Bitte erneut versuchen.',
          },
          'Discord-Anmeldung fehlgeschlagen.'
        )
      );
  }
});

app.get('/api/auth/discord/session', (_req, res) => {
  // Automatic login is disabled — expire any legacy cookie and require explicit login per session
  res.setHeader(
    'Set-Cookie',
    `${DISCORD_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
  );
  res.json({ authenticated: false });
});

app.post('/api/auth/activity', requireAuth, (req: AuthedRequest, res) => {
  if (req.sessionKey) {
    sessionLastActiveAt.set(req.sessionKey, Date.now());
  }
  res.json({ ok: true, idleTimeoutMs: SESSION_IDLE_TIMEOUT_MS });
});

// Public non-sensitive runtime status so logged-out users can see that the music bot keeps running
app.get('/api/bot/public-status', (_req, res) => {
  const dc = discordRuntime.getStatus();
  res.json({
    isPlaying: Boolean(botState.isPlaying),
    discordGatewayConnected: Boolean(dc.gatewayConnected),
    discordVoiceConnected: Boolean(dc.voiceConnected),
    ts3Connected: Boolean(botState.ts3Bridge.connected),
    activeChannelLabel: dc.activeVoiceChannelName || (botState.ts3Bridge.connected ? botState.ts3Bridge.channelLabel : ''),
    currentTrackTitle: botState.currentTrack?.title || '',
    currentTrackArtist: botState.currentTrack?.artist || '',
    isLive: Boolean(botState.currentTrack?.isLive),
    queueCount: botState.queue.length,
  });
});

app.post('/api/auth/logout', async (req: AuthedRequest, res) => {
  // IMPORTANT: Logging out of the webinterface ONLY ends the browser session.
  // Server-side Discord/TS3 music playback, queue auto-advance, and voice connections stay active!
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const user = await verifyFirebaseIdToken(token);
    if (user) {
      revokeSessionByKey(deriveSessionKey(token, user.uid), token);
    } else {
      verifiedTokenCache.delete(token);
    }
  }
  res.setHeader(
    'Set-Cookie',
    `${DISCORD_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
  );
  const dc = discordRuntime.getStatus();
  res.json({
    ok: true,
    botRunningInBackground: Boolean(botState.isPlaying || dc.voiceConnected || botState.ts3Bridge.connected),
  });
});

app.put('/api/users/directory/:uid/role', requireAuth, (req: AuthedRequest, res) => {
  const actor = req.authUser!;
  if (!isUserGlobalAdmin(actor)) {
    res.status(403).json({ error: 'Nur Administratoren können globale Rollen ändern.' });
    return;
  }
  const targetUid = String(req.params.uid || '').trim();
  if (!targetUid || targetUid === actor.uid) {
    res.status(400).json({ error: 'Ungültige Nutzer-ID oder eigene Rolle nicht änderbar.' });
    return;
  }
  const body = (req.body || {}) as { role?: string; status?: string };
  const validRoles: UserRole[] = ['admin', 'dj', 'moderator', 'user', 'listener'];
  const nextRole = validRoles.includes(body.role as UserRole) ? (body.role as UserRole) : null;
  if (!nextRole) {
    res.status(400).json({ error: 'Ungültige Rolle.' });
    return;
  }
  const nextStatus =
    body.status && ['active', 'muted', 'banned'].includes(body.status)
      ? (body.status as UserStatus)
      : undefined;
  const updated = updateDirectoryUserRole(targetUid, nextRole, nextStatus);
  if (!updated) {
    res.status(404).json({ error: 'Nutzer nicht im Verzeichnis gefunden.' });
    return;
  }
  roleCache.delete(targetUid);
  verifiedTokenCache.clear();
  res.json({ ok: true, user: updated, users: listDirectoryUsers() });
});

app.post('/api/auth/discord/logout', async (req: AuthedRequest, res) => {
  // Webinterface session logout only — Discord/TS3 music bot continues running uninterrupted.
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const user = await verifyFirebaseIdToken(token);
    if (user) {
      revokeSessionByKey(deriveSessionKey(token, user.uid), token);
    }
  }
  res.setHeader(
    'Set-Cookie',
    `${DISCORD_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
  );
  const dc = discordRuntime.getStatus();
  res.json({
    ok: true,
    botRunningInBackground: Boolean(botState.isPlaying || dc.voiceConnected || botState.ts3Bridge.connected),
  });
});

// =========================================================================
// MULTI-OWNER, MULTI-SERVER & PUBLIC BOT GOVERNANCE API (SQLite RBAC)
// =========================================================================
app.get('/api/auth/access', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const isGlobalOwner = isUserGlobalOwner(user);
  const isGlobalAdmin = isUserGlobalAdmin(user);
  const serverRoles = listUserServerRoles({
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    discordUserId: user.discordId,
    ownedDiscordGuildIds: user.ownedDiscordGuildIds,
  });
  const canManageAnyServer =
    isGlobalAdmin ||
    Object.values(serverRoles).some((r) => r === 'owner' || r === 'admin');
  res.json({
    access: {
      uid: user.uid,
      email: user.email,
      discordId: user.discordId || '',
      globalRole: user.role,
      isGlobalOwner,
      isGlobalAdmin,
      canManageGlobalBot: isGlobalAdmin,
      canManageAnyServer,
      serverRoles,
    },
  });
});

app.get('/api/bot/public-invite', requireAuth, (_req, res) => {
  const cfg = getPublicSetupConfig();
  const dc = discordRuntime.getStatus();
  const clientId = (dc.applicationId || cfg.discord.clientId || '').trim();
  // Permissions: View Channels (1024) + Send Messages (2048) + Embed Links (16384) + Connect (1048576) + Speak (2097152) + Use VAD (33554432) = 36719616
  const permissions = '36719616';
  const inviteUrl = clientId
    ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&permissions=${permissions}&scope=bot%20applications.commands`
    : '';
  res.json({
    clientId,
    inviteUrl,
    botUsername: dc.botUsername || cfg.discord.botNickname,
    botPublic: dc.botPublic,
    botRequireCodeGrant: dc.botRequireCodeGrant,
    connectedGuildCount: dc.guildCount,
    managedServerCount: listManagedServers().length,
  });
});

app.get('/api/owners', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!isUserGlobalAdmin(user)) {
    res.status(403).json({ error: 'Nur Plattform-Inhaber und Globale Admins können die Inhaberliste einsehen.' });
    return;
  }
  res.json({
    owners: listGlobalOwners(),
    canModifyOwners: isUserGlobalOwner(user),
  });
});

app.post('/api/owners', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!isUserGlobalOwner(user)) {
    res.status(403).json({ error: 'Nur Plattform-Inhaber können weitere Mit-Inhaber hinzufügen.' });
    return;
  }
  try {
    const body = (req.body || {}) as {
      label?: string;
      email?: string;
      uid?: string;
      discordUserId?: string;
    };
    const created = addGlobalOwner({
      label: String(body.label || ''),
      email: body.email,
      uid: body.uid,
      discordUserId: body.discordUserId,
      addedBy: user.displayName || user.email || user.uid,
    });
    roleCache.clear();
    verifiedTokenCache.clear();
    res.json({ ok: true, owner: created, owners: listGlobalOwners() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Mit-Inhaber konnte nicht hinzugefügt werden.',
    });
  }
});

app.delete('/api/owners/:id', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!isUserGlobalOwner(user)) {
    res.status(403).json({ error: 'Nur Plattform-Inhaber können Mit-Inhaber entfernen.' });
    return;
  }
  try {
    const removed = removeGlobalOwner(String(req.params.id || ''));
    if (!removed) {
      res.status(404).json({ error: 'Inhaber-Eintrag nicht gefunden.' });
      return;
    }
    roleCache.clear();
    verifiedTokenCache.clear();
    res.json({ ok: true, owners: listGlobalOwners() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Inhaber konnte nicht entfernt werden.',
    });
  }
});

app.get('/api/users/directory', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const isGlobal = isUserGlobalAdmin(user);
  const serverRoles = listUserServerRoles({
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    discordUserId: user.discordId,
    ownedDiscordGuildIds: user.ownedDiscordGuildIds,
  });
  const isAnyServerManager =
    isGlobal || Object.values(serverRoles).some((r) => r === 'owner' || r === 'admin');
  if (!isAnyServerManager) {
    res.status(403).json({ error: 'Keine Berechtigung für das Nutzerverzeichnis.' });
    return;
  }
  const users = listDirectoryUsers().map((u) => ({
    ...u,
    // Keep full email only for global owners/admins; mask email for server-scoped managers
    email: isGlobal ? u.email : u.email ? `${u.email.slice(0, 2)}***@${u.email.split('@')[1] || ''}` : '',
  }));
  res.json({ users });
});

function listManagedServersForUser(user: VerifiedUser) {
  const isGlobalOwner = isUserGlobalOwner(user);
  const isGlobalAdmin = isUserGlobalAdmin(user);
  const serverRoles = listUserServerRoles({
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    discordUserId: user.discordId,
    ownedDiscordGuildIds: user.ownedDiscordGuildIds,
  });
  return listManagedServers().map((srv) => ({
    ...srv,
    myRole: isGlobalOwner
      ? ('global_owner' as const)
      : isGlobalAdmin
      ? ('global_admin' as const)
      : serverRoles[srv.id] || null,
  }));
}

app.get('/api/servers', requireAuth, (req: AuthedRequest, res) => {
  res.json({ servers: listManagedServersForUser(req.authUser!) });
});

app.post('/api/servers', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!isUserGlobalAdmin(user)) {
    res.status(403).json({ error: 'Nur Plattform-Inhaber oder Globale Admins können neue Server hinzufügen.' });
    return;
  }
  try {
    const body = (req.body || {}) as Partial<UpsertManagedServerInput>;
    const platform: 'discord' | 'ts3' = body.platform === 'ts3' ? 'ts3' : 'discord';
    if (!String(body.name || '').trim()) {
      res.status(400).json({ error: 'Bitte einen Server-Namen angeben.' });
      return;
    }
    if (platform === 'ts3' && body.ts3AudioBotUrl?.trim()) {
      await assertSafePublicUrl(body.ts3AudioBotUrl.trim());
    }
    const created = createManagedServer({
      name: String(body.name || ''),
      platform,
      enabled: body.enabled !== false,
      isPublic: body.isPublic !== false,
      guildId: body.guildId,
      voiceChannelId: body.voiceChannelId,
      channelLabel: body.channelLabel,
      ownerDiscordId: body.ownerDiscordId,
      ts3Host: body.ts3Host,
      ts3QueryPort: body.ts3QueryPort !== undefined ? Number(body.ts3QueryPort) : undefined,
      ts3ServerPort: body.ts3ServerPort !== undefined ? Number(body.ts3ServerPort) : undefined,
      ts3Username: body.ts3Username,
      ts3Password: body.ts3Password,
      ts3ChannelId: body.ts3ChannelId,
      ts3AudioBotUrl: body.ts3AudioBotUrl,
      botNickname: body.botNickname,
      commandPrefix: body.commandPrefix,
      adminDiscordRoleId: body.adminDiscordRoleId,
      djDiscordRoleId: body.djDiscordRoleId,
      modDiscordRoleId: body.modDiscordRoleId,
      djOnlyMode: body.djOnlyMode,
      stay247: body.stay247,
      autoDisconnectMin: body.autoDisconnectMin !== undefined ? Number(body.autoDisconnectMin) : undefined,
      maxVolume: body.maxVolume !== undefined ? Number(body.maxVolume) : undefined,
      maxTrackDurationMin:
        body.maxTrackDurationMin !== undefined ? Number(body.maxTrackDurationMin) : undefined,
      maxTracksPerUser: body.maxTracksPerUser !== undefined ? Number(body.maxTracksPerUser) : undefined,
      requestChannelId: body.requestChannelId,
      sameVoiceChannelOnly: body.sameVoiceChannelOnly,
      announceNowPlaying: body.announceNowPlaying,
      blacklistedTerms: Array.isArray(body.blacklistedTerms) ? body.blacklistedTerms : undefined,
    });
    res.json({ ok: true, server: created, servers: listManagedServersForUser(user) });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Server konnte nicht gespeichert werden.',
    });
  }
});

app.put('/api/servers/:id', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const serverId = String(req.params.id || '');
  if (!canUserManageServer(user, serverId)) {
    res.status(403).json({
      error: 'Nur Plattform-Inhaber, Globale Admins sowie Inhaber/Admins dieses Servers können ihn bearbeiten.',
    });
    return;
  }
  try {
    const body = (req.body || {}) as Partial<UpsertManagedServerInput>;
    if (body.ts3AudioBotUrl?.trim()) {
      await assertSafePublicUrl(body.ts3AudioBotUrl.trim());
    }
    const sanitizedPatch: Partial<UpsertManagedServerInput> = {
      ...(body.name !== undefined ? { name: String(body.name) } : {}),
      ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
      ...(body.isPublic !== undefined ? { isPublic: Boolean(body.isPublic) } : {}),
      ...(body.guildId !== undefined ? { guildId: String(body.guildId) } : {}),
      ...(body.voiceChannelId !== undefined ? { voiceChannelId: String(body.voiceChannelId) } : {}),
      ...(body.channelLabel !== undefined ? { channelLabel: String(body.channelLabel) } : {}),
      ...(body.ts3Host !== undefined ? { ts3Host: String(body.ts3Host) } : {}),
      ...(body.ts3QueryPort !== undefined ? { ts3QueryPort: Number(body.ts3QueryPort) } : {}),
      ...(body.ts3ServerPort !== undefined ? { ts3ServerPort: Number(body.ts3ServerPort) } : {}),
      ...(body.ts3Username !== undefined ? { ts3Username: String(body.ts3Username) } : {}),
      ...(body.ts3Password !== undefined ? { ts3Password: String(body.ts3Password) } : {}),
      ...(body.ts3ChannelId !== undefined ? { ts3ChannelId: String(body.ts3ChannelId) } : {}),
      ...(body.ts3AudioBotUrl !== undefined ? { ts3AudioBotUrl: String(body.ts3AudioBotUrl) } : {}),
      ...(body.botNickname !== undefined ? { botNickname: String(body.botNickname) } : {}),
      ...(body.commandPrefix !== undefined ? { commandPrefix: String(body.commandPrefix) } : {}),
      ...(body.adminDiscordRoleId !== undefined ? { adminDiscordRoleId: String(body.adminDiscordRoleId) } : {}),
      ...(body.djDiscordRoleId !== undefined ? { djDiscordRoleId: String(body.djDiscordRoleId) } : {}),
      ...(body.modDiscordRoleId !== undefined ? { modDiscordRoleId: String(body.modDiscordRoleId) } : {}),
      ...(body.djOnlyMode !== undefined ? { djOnlyMode: Boolean(body.djOnlyMode) } : {}),
      ...(body.stay247 !== undefined ? { stay247: Boolean(body.stay247) } : {}),
      ...(body.autoDisconnectMin !== undefined ? { autoDisconnectMin: Number(body.autoDisconnectMin) } : {}),
      ...(body.maxVolume !== undefined ? { maxVolume: Number(body.maxVolume) } : {}),
      ...(body.maxTrackDurationMin !== undefined
        ? { maxTrackDurationMin: Number(body.maxTrackDurationMin) }
        : {}),
      ...(body.maxTracksPerUser !== undefined ? { maxTracksPerUser: Number(body.maxTracksPerUser) } : {}),
      ...(body.requestChannelId !== undefined ? { requestChannelId: String(body.requestChannelId) } : {}),
      ...(body.sameVoiceChannelOnly !== undefined
        ? { sameVoiceChannelOnly: Boolean(body.sameVoiceChannelOnly) }
        : {}),
      ...(body.announceNowPlaying !== undefined
        ? { announceNowPlaying: Boolean(body.announceNowPlaying) }
        : {}),
      ...(Array.isArray(body.blacklistedTerms) ? { blacklistedTerms: body.blacklistedTerms } : {}),
      // Only Server Owners or Global Owners/Admins may reassign the guild owner Discord ID
      ...(body.ownerDiscordId !== undefined && canUserManageServerLeaders(user, serverId)
        ? { ownerDiscordId: String(body.ownerDiscordId) }
        : {}),
    };
    const updated = updateManagedServer(serverId, sanitizedPatch);
    if (!updated) {
      res.status(404).json({ error: 'Server wurde nicht gefunden.' });
      return;
    }
    res.json({ ok: true, server: updated, servers: listManagedServersForUser(user) });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Server konnte nicht aktualisiert werden.',
    });
  }
});

// Live hot-update of Discord Command Text-Channel WITHOUT resetting or restarting the bot
app.patch('/api/servers/:id/command-channel', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const serverId = String(req.params.id || '');
  if (!canUserManageServer(user, serverId)) {
    res.status(403).json({
      error: 'Nur Plattform-Inhaber, Globale Admins sowie Inhaber/Admins dieses Servers dürfen den Command-Kanal ändern.',
    });
    return;
  }

  const existing = getManagedServerById(serverId);
  if (!existing) {
    res.status(404).json({ error: 'Server wurde nicht gefunden.' });
    return;
  }

  const body = (req.body || {}) as { channelId?: unknown };
  const rawInput = typeof body.channelId === 'string' ? body.channelId.trim() : '';
  const cleanedChannelId = rawInput.replace(/^<#/, '').replace(/>$/, '').replace(/[^0-9]/g, '');

  if (rawInput && (cleanedChannelId.length < 16 || cleanedChannelId.length > 22)) {
    res.status(400).json({
      error: 'Bitte eine gültige Discord Textkanal-ID (16–22 Ziffern) auswählen oder leer lassen für alle Kanäle.',
    });
    return;
  }

  const updated = updateManagedServer(serverId, { requestChannelId: cleanedChannelId });
  if (!updated) {
    res.status(404).json({ error: 'Server konnte nicht aktualisiert werden.' });
    return;
  }

  const channelName =
    cleanedChannelId && updated.guildId
      ? discordRuntime.getLiveTextChannelName(updated.guildId, cleanedChannelId)
      : '';

  res.json({
    ok: true,
    botRestarted: false,
    channelId: updated.requestChannelId,
    channelName,
    server: updated,
    servers: listManagedServersForUser(user),
    message: updated.requestChannelId
      ? `Command-Kanal für „${updated.name}“ live auf ${channelName ? `#${channelName}` : updated.requestChannelId} festgelegt (kein Bot-Neustart).`
      : `Command-Kanal für „${updated.name}“ freigegeben — alle Textkanäle erlaubt (kein Bot-Neustart).`,
  });
});

app.delete('/api/servers/:id', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const serverId = String(req.params.id || '');
  if (!canUserManageServerLeaders(user, serverId)) {
    res.status(403).json({ error: 'Nur Plattform-Inhaber, Globale Admins oder Server-Inhaber können diesen Server entfernen.' });
    return;
  }
  const removed = deleteManagedServer(serverId);
  if (!removed) {
    res.status(404).json({ error: 'Server wurde nicht gefunden.' });
    return;
  }
  res.json({ ok: true, servers: listManagedServersForUser(user) });
});

app.get('/api/servers/:id/members', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const serverId = String(req.params.id || '');
  const server = getManagedServerById(serverId);
  if (!server) {
    res.status(404).json({ error: 'Server nicht gefunden.' });
    return;
  }
  const srvRole = getUserServerRole(user, serverId);
  if (!isUserGlobalAdmin(user) && !srvRole) {
    res.status(403).json({ error: 'Kein Zugriff auf das Team dieses Servers.' });
    return;
  }
  res.json({
    server,
    members: listServerMemberships(serverId),
    canManageMembers: canUserManageServer(user, serverId),
    canManageOwnersAndAdmins: canUserManageServerLeaders(user, serverId),
  });
});

app.post('/api/servers/:id/members', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const serverId = String(req.params.id || '');
  if (!canUserManageServer(user, serverId)) {
    res.status(403).json({ error: 'Keine Berechtigung, Team-Mitglieder auf diesem Server hinzuzufügen.' });
    return;
  }
  try {
    const body = (req.body || {}) as {
      role?: StoredServerRole;
      label?: string;
      email?: string;
      uid?: string;
      discordUserId?: string;
      ts3Uid?: string;
    };
    const requestedRole: StoredServerRole =
      body.role && ['owner', 'admin', 'dj', 'moderator'].includes(body.role) ? body.role : 'admin';

    // Server Admins may add DJs/Moderators; Server Owners & Global Owners/Admins may add Owners & Admins
    if (
      (requestedRole === 'owner' || requestedRole === 'admin') &&
      !canUserManageServerLeaders(user, serverId)
    ) {
      res.status(403).json({
        error: 'Nur Server-Inhaber oder Plattform-Inhaber können weitere Inhaber oder Server-Admins ernennen.',
      });
      return;
    }

    const member = upsertServerMembership({
      serverId,
      role: requestedRole,
      label: String(body.label || ''),
      email: body.email,
      uid: body.uid,
      discordUserId: body.discordUserId,
      ts3Uid: body.ts3Uid,
      addedBy: user.displayName || user.email || user.uid,
    });
    res.json({
      ok: true,
      member,
      members: listServerMemberships(serverId),
      servers: listManagedServersForUser(user),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Team-Mitglied konnte nicht gespeichert werden.',
    });
  }
});

app.put('/api/servers/:id/members/:memberId', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const serverId = String(req.params.id || '');
  const memberId = String(req.params.memberId || '');
  if (!canUserManageServer(user, serverId)) {
    res.status(403).json({ error: 'Keine Berechtigung für diesen Server.' });
    return;
  }
  const existing = getServerMembershipById(memberId);
  if (!existing || existing.serverId !== serverId) {
    res.status(404).json({ error: 'Team-Mitglied auf diesem Server nicht gefunden.' });
    return;
  }
  const body = (req.body || {}) as { role?: StoredServerRole; label?: string };
  const nextRole: StoredServerRole =
    body.role && ['owner', 'admin', 'dj', 'moderator'].includes(body.role) ? body.role : existing.role;

  if (
    (existing.role === 'owner' || existing.role === 'admin' || nextRole === 'owner' || nextRole === 'admin') &&
    !canUserManageServerLeaders(user, serverId)
  ) {
    res.status(403).json({
      error: 'Nur Server-Inhaber oder Plattform-Inhaber können Inhaber- und Admin-Rollen ändern.',
    });
    return;
  }

  const updated = updateServerMembershipRole(memberId, nextRole, body.label);
  res.json({
    ok: true,
    member: updated,
    members: listServerMemberships(serverId),
    servers: listManagedServersForUser(user),
  });
});

app.delete('/api/servers/:id/members/:memberId', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const serverId = String(req.params.id || '');
  const memberId = String(req.params.memberId || '');
  if (!canUserManageServer(user, serverId)) {
    res.status(403).json({ error: 'Keine Berechtigung für diesen Server.' });
    return;
  }
  const existing = getServerMembershipById(memberId);
  if (!existing || existing.serverId !== serverId) {
    res.status(404).json({ error: 'Team-Mitglied auf diesem Server nicht gefunden.' });
    return;
  }
  if (
    (existing.role === 'owner' || existing.role === 'admin') &&
    !canUserManageServerLeaders(user, serverId)
  ) {
    res.status(403).json({
      error: 'Nur Server-Inhaber oder Plattform-Inhaber können Inhaber oder Server-Admins entfernen.',
    });
    return;
  }
  deleteServerMembership(memberId);
  res.json({
    ok: true,
    members: listServerMemberships(serverId),
    servers: listManagedServersForUser(user),
  });
});

app.post('/api/servers/:id/activate', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const serverId = String(req.params.id || '');
  const srvRole = getUserServerRole(user, serverId);
  const allowed =
    isUserGlobalAdmin(user) ||
    user.role === 'dj' ||
    srvRole === 'owner' ||
    srvRole === 'admin' ||
    srvRole === 'dj';
  if (!allowed) {
    res.status(403).json({ error: 'Nur Inhaber, Admins oder DJs dieses Servers können ihn aktivieren.' });
    return;
  }
  try {
    const activated = activateManagedServer(serverId, user.uid);
    if (!activated) {
      res.status(404).json({ error: 'Server wurde nicht gefunden.' });
      return;
    }

    syncBotStateFromSqlite();
    let voiceMessage = '';
    if (activated.platform === 'discord') {
      await probeDiscordConnection();
      if (activated.guildId && activated.voiceChannelId) {
        const joinRes = await discordRuntime.joinVoice(activated.guildId, activated.voiceChannelId);
        if (joinRes.ok) {
          voiceMessage = `Verbunden mit „${joinRes.channelName}“ auf ${joinRes.guildName}.`;
          if (botState.isPlaying && botState.currentTrack) {
            triggerDiscordAudioForCurrentTrack();
          }
        } else if (joinRes.error) {
          voiceMessage = joinRes.error;
        }
      }
      applyDiscordRuntimeToBotState();
    } else {
      await probeTs3Connection();
    }

    broadcastState('servers:activated');
    res.json({
      ok: true,
      server: activated,
      servers: listManagedServersForUser(user),
      state: botState,
      message: voiceMessage || `Server „${activated.name}“ ist jetzt aktiv.`,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Serverwechsel fehlgeschlagen.',
    });
  }
});

// =========================================================================
// COMMANDS & GRANULAR PERMISSION MANAGEMENT API (SQLite + Discord Slash Sync)
// =========================================================================
app.get('/api/commands', requireAuth, (_req, res) => {
  res.json({ commands: listBotCommands() });
});

app.post('/api/commands', requireAuth, async (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren können neue Commands erstellen.' });
    return;
  }
  try {
    const body = (req.body || {}) as {
      name?: string;
      description?: string;
      allowedRoles?: StoredUserRole[];
      allowedDiscordRoleIds?: string[];
      cooldownSec?: number;
      platforms?: StoredCommandPlatform[];
      customAction?: 'reply' | 'play_url' | 'set_filter';
      customPayload?: string;
    };
    if (body.customAction === 'play_url' && body.customPayload?.trim()) {
      await assertSafePublicUrl(body.customPayload.trim());
    }
    const created = createCustomCommand({
      name: String(body.name || ''),
      description: String(body.description || ''),
      allowedRoles: Array.isArray(body.allowedRoles) ? body.allowedRoles : ['admin', 'dj'],
      allowedDiscordRoleIds: Array.isArray(body.allowedDiscordRoleIds) ? body.allowedDiscordRoleIds : [],
      cooldownSec: Number(body.cooldownSec || 0),
      platforms: Array.isArray(body.platforms) ? body.platforms : ['discord', 'ts3', 'web'],
      customAction: body.customAction || 'reply',
      customPayload: String(body.customPayload || ''),
    });
    res.json({ ok: true, command: created, commands: listBotCommands() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Command konnte nicht erstellt werden.',
    });
  }
});

app.put('/api/commands/:id', requireAuth, async (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren können Command-Rechte bearbeiten.' });
    return;
  }
  try {
    const body = (req.body || {}) as {
      description?: string;
      enabled?: boolean;
      allowedRoles?: StoredUserRole[];
      allowedDiscordRoleIds?: string[];
      cooldownSec?: number;
      platforms?: StoredCommandPlatform[];
      customAction?: 'reply' | 'play_url' | 'set_filter';
      customPayload?: string;
    };
    if (body.customAction === 'play_url' && body.customPayload?.trim()) {
      await assertSafePublicUrl(body.customPayload.trim());
    }
    const updated = updateBotCommand(String(req.params.id || ''), body);
    if (!updated) {
      res.status(404).json({ error: 'Command wurde nicht gefunden.' });
      return;
    }
    res.json({ ok: true, command: updated, commands: listBotCommands() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Command konnte nicht gespeichert werden.',
    });
  }
});

app.delete('/api/commands/:id', requireAuth, (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren können eigene Commands löschen.' });
    return;
  }
  try {
    const deleted = deleteCustomCommand(String(req.params.id || ''));
    if (!deleted) {
      res.status(404).json({ error: 'Command wurde nicht gefunden.' });
      return;
    }
    res.json({ ok: true, commands: listBotCommands() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Command konnte nicht gelöscht werden.',
    });
  }
});

app.post('/api/commands/sync-discord', requireAuth, async (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren können Discord Slash-Commands synchronisieren.' });
    return;
  }
  const cfg = getPublicSetupConfig();
  const creds = getActiveCredentials();
  const result = await discordRuntime.registerSlashCommands(
    listBotCommands(),
    creds.discordToken,
    cfg.discord.clientId
  );
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Discord-Synchronisierung fehlgeschlagen.', ...result });
    return;
  }
  res.json(result);
});

app.post('/api/commands/execute', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (user.status === 'muted') {
    res.status(403).json({ error: 'Stummgeschaltete Konten dürfen keine Bot-Commands ausführen.' });
    return;
  }
  const rawInput = String(req.body?.input || '').trim();
  if (!rawInput) {
    res.status(400).json({ error: 'Bitte einen Command eingeben (z. B. /nowplaying oder /radio chillhop).' });
    return;
  }
  const cleaned = rawInput.replace(/^[/!]+/, '').trim();
  const spaceIdx = cleaned.indexOf(' ');
  const commandName = spaceIdx === -1 ? cleaned : cleaned.slice(0, spaceIdx);
  const args = spaceIdx === -1 ? '' : cleaned.slice(spaceIdx + 1).trim();

  const result = await executeBotCommand({
    commandName,
    args,
    actorId: user.uid,
    actorName: user.displayName,
    role: user.role,
    source: 'web',
  });

  if (!result.ok) {
    res.status(result.statusCode).json({ ok: false, error: result.message });
    return;
  }
  res.json({
    ok: true,
    command: result.command,
    message: result.message,
    state: botState,
    commands: listBotCommands(),
  });
});

// Downloadable Self-Hosted Discord Voice + TeamSpeak 3 + yt-dlp Audio Worker Script
app.get('/api/bot/worker-script', requireAuth, (req: AuthedRequest, res) => {
  if (req.authUser!.role !== 'admin') {
    res.status(403).json({ error: 'Nur Administratoren können das Bot-Worker-Skript exportieren.' });
    return;
  }
  const appUrl = process.env.APP_URL || `http://localhost:${PORT}`;
  const wsUrl = appUrl.replace(/^http/, 'ws').replace(/\/+$/, '') + '/ws';

  const script = `#!/usr/bin/env node
/**
 * SonoraDeck Discord & TeamSpeak 3 Audio-Bridge Worker (yt-dlp Universal Engine)
 * Unterstützt über 1.800 Medien-Seiten (YouTube, SoundCloud, Spotify, Twitch, Bandcamp, TikTok, Vimeo, Webradio, ...)
 *
 * Installation auf deinem Server / VPS (inkl. Discord DAVE E2EE & AEAD):
 *   npm init -y
 *   npm install ws discord.js@latest @discordjs/voice@latest @snazzah/davey @noble/ciphers opusscript prism-media
 *   # Stelle sicher, dass yt-dlp und ffmpeg im PATH installiert sind.
 *   # Hinweis: Discord verlangt zwingend das DAVE E2EE-Protokoll (@snazzah/davey) & AEAD (@noble/ciphers).
 *
 * Start:
 *   DISCORD_BOT_TOKEN="..." DISCORD_GUILD_ID="..." DISCORD_VOICE_CHANNEL_ID="..." \\
 *   TS3_AUDIOBOT_URL="http://127.0.0.1:58913" \\
 *   BOT_WORKER_SECRET="dein-secret" \\
 *   node sonoradeck-bridge-worker.mjs
 */

import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const WS_ENDPOINT = process.env.SONORADECK_WS_URL || ${JSON.stringify(wsUrl)};
const WORKER_SECRET = process.env.BOT_WORKER_SECRET || '';
const TS3_AUDIOBOT_URL = process.env.TS3_AUDIOBOT_URL || '';

let currentTrackId = null;
let ytdlpProcess = null;

async function relayTs3(path) {
  if (!TS3_AUDIOBOT_URL) return;
  try {
    await fetch(TS3_AUDIOBOT_URL.replace(/\\/+$/, '') + path);
  } catch (err) {
    console.error('[TS3 Bridge] Fehler:', err.message);
  }
}

function stopCurrentStream() {
  if (ytdlpProcess) {
    ytdlpProcess.kill('SIGTERM');
    ytdlpProcess = null;
  }
}

function startUniversalStream(track) {
  stopCurrentStream();
  console.log('[SonoraDeck Worker] Starte Stream:', track.title, '(', track.sourcePlatform, ')');

  // 1. TeamSpeak 3 via TS3AudioBot API
  if (TS3_AUDIOBOT_URL) {
    relayTs3('/api/bot/use/0/(/play/' + encodeURIComponent(track.url) + ')');
  }

  // 2. Universal yt-dlp -> PCM/Opus Pipe für Discord Voice (@discordjs/voice)
  ytdlpProcess = spawn('yt-dlp', [
    '-f', 'bestaudio/best',
    '-o', '-',
    '--no-playlist',
    '--quiet',
    track.url
  ], { stdio: ['ignore', 'pipe', 'inherit'] });

  ytdlpProcess.on('exit', () => {
    ytdlpProcess = null;
  });
}

function connect() {
  const ws = new WebSocket(WS_ENDPOINT);

  ws.on('open', () => {
    console.log('[SonoraDeck Worker] Verbunden mit', WS_ENDPOINT);
    ws.send(JSON.stringify({
      type: 'worker:hello',
      secret: WORKER_SECRET,
      platforms: {
        discord: Boolean(process.env.DISCORD_BOT_TOKEN),
        ts3: Boolean(TS3_AUDIOBOT_URL)
      }
    }));
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (!msg.state) return;
      const track = msg.state.currentTrack;
      if (track && track.id !== currentTrackId && msg.state.isPlaying) {
        currentTrackId = track.id;
        startUniversalStream(track);
      } else if (!track || !msg.state.isPlaying) {
        stopCurrentStream();
        if (!track) currentTrackId = null;
      }
    } catch (err) {
      console.error('[SonoraDeck Worker] Parse-Fehler:', err.message);
    }
  });

  ws.on('close', () => {
    console.log('[SonoraDeck Worker] Verbindung getrennt, Neuverbindung in 3s…');
    setTimeout(connect, 3000);
  });
}

connect();
`;

  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sonoradeck-bridge-worker.mjs"');
  res.send(script);
});

// Global Express error handler (safe JSON errors without stack traces)
app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const isJsonSyntax =
      err instanceof SyntaxError &&
      'status' in err &&
      (err as { status?: number }).status === 400;
    if (isJsonSyntax) {
      res.status(400).json({ error: 'Ungültiges JSON-Format in der Anfrage.' });
      return;
    }
    console.error(`[HTTP ${req.method} ${req.path}] Unhandled error:`, err instanceof Error ? err.message : 'Unknown');
    res.status(500).json({ error: 'Interner Serverfehler. Bitte erneut versuchen.' });
  }
);

// Process-level stability guards: prevent transient stream/network rejections from crashing the bot
process.on('unhandledRejection', (reason) => {
  console.error(
    '[Stability] Unhandled promise rejection intercepted:',
    reason instanceof Error ? reason.message : String(reason)
  );
});

process.on('uncaughtException', (err) => {
  console.error('[Stability] Uncaught exception intercepted:', err.message);
});

// --- Start HTTP + WebSocket Server + Vite / Static Serving ---
async function startServer(): Promise<void> {
  syncBotStateFromSqlite();
  await Promise.all([probeDiscordConnection(), probeTs3Connection()]);

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: 32 * 1024, // 32 KB max frame size prevents memory exhaustion
  });

  // WebSocket heartbeat, unauthenticated timeout & 30-min inactivity sweep (every 30s)
  const wsHeartbeatTimer = setInterval(() => {
    const now = Date.now();
    pruneSessionActivityMaps(now);
    let evictedAnyBrowser = false;
    for (const s of wsSessions) {
      const isAuthed = (s.kind === 'browser' && Boolean(s.user)) || s.kind === 'worker';
      if (!isAuthed && now - s.connectedAt > 20_000) {
        try {
          s.ws.close(4001, 'Auth timeout');
        } catch {
          // ignore
        }
        wsSessions.delete(s);
        continue;
      }
      if (s.kind === 'browser' && s.user && s.sessionKey) {
        const lastActive = sessionLastActiveAt.get(s.sessionKey);
        const revokedUntil = revokedSessionKeys.get(s.sessionKey);
        const isRevoked = Boolean(revokedUntil && revokedUntil > now);
        const isIdleExpired =
          lastActive !== undefined && now - lastActive > SESSION_IDLE_TIMEOUT_MS;
        if (isRevoked || isIdleExpired) {
          if (isIdleExpired) {
            revokedSessionKeys.set(s.sessionKey, now + 12 * 3600_000);
            sessionLastActiveAt.delete(s.sessionKey);
          }
          try {
            s.ws.close(4002, 'Inactivity timeout');
          } catch {
            // ignore
          }
          wsSessions.delete(s);
          evictedAnyBrowser = true;
          continue;
        }
      }
      if (!s.isAlive) {
        try {
          s.ws.terminate();
        } catch {
          // ignore
        }
        wsSessions.delete(s);
        continue;
      }
      s.isAlive = false;
      try {
        s.ws.ping();
      } catch {
        wsSessions.delete(s);
      }
    }
    if (evictedAnyBrowser) {
      broadcastState('presence:left');
    }
  }, 30_000);
  wsHeartbeatTimer.unref();

  wss.on('connection', (ws, req) => {
    const ip = getClientIp(req);
    let perIpCount = 0;
    for (const existing of wsSessions) {
      if (existing.ip === ip) perIpCount += 1;
    }
    if (wsSessions.size >= MAX_WS_TOTAL || perIpCount >= MAX_WS_PER_IP) {
      try {
        ws.close(1013, 'Zu viele Verbindungen');
      } catch {
        // ignore
      }
      return;
    }

    const session: ClientSession = {
      ws,
      kind: 'browser',
      ip,
      isAlive: true,
      connectedAt: Date.now(),
    };
    wsSessions.add(session);

    ws.on('pong', () => {
      session.isAlive = true;
    });

    ws.on('error', () => {
      wsSessions.delete(session);
    });

    ws.on('message', async (raw) => {
      session.isAlive = true;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          token?: string;
          secret?: string;
          platforms?: { discord?: boolean; ts3?: boolean };
        };

        if (msg.type === 'auth:hello' && msg.token) {
          const verified = await verifyFirebaseIdToken(msg.token);
          if (verified && verified.status !== 'banned') {
            const now = Date.now();
            const sessionKey = deriveSessionKey(msg.token, verified.uid);
            const revokedUntil = revokedSessionKeys.get(sessionKey);
            const lastActive = sessionLastActiveAt.get(sessionKey);
            if (
              (revokedUntil && revokedUntil > now) ||
              (lastActive !== undefined && now - lastActive > SESSION_IDLE_TIMEOUT_MS)
            ) {
              ws.send(
                JSON.stringify({
                  type: 'auth:error',
                  code: 'SESSION_IDLE_TIMEOUT',
                  error: 'Sitzung nach 30 Minuten Inaktivität abgelaufen.',
                })
              );
              try {
                ws.close(4002, 'Inactivity timeout');
              } catch {
                // ignore
              }
              return;
            }
            if (lastActive === undefined) {
              sessionLastActiveAt.set(sessionKey, now);
            }
            session.kind = 'browser';
            session.sessionKey = sessionKey;
            session.user = {
              uid: verified.uid,
              displayName: verified.displayName,
              role: verified.role,
            };
            broadcastState('presence:joined');
          } else {
            ws.send(JSON.stringify({ type: 'auth:error', error: 'Sitzung ungültig' }));
          }
          return;
        }

        if (msg.type === 'worker:hello') {
          const now = Date.now();
          const failRec = workerAuthFailures.get(ip);
          if (failRec && failRec.lockedUntil > now) {
            ws.send(JSON.stringify({ type: 'worker:error', error: 'Zu viele Fehlversuche. Temporär gesperrt.' }));
            return;
          }
          const expectedSecret = getActiveCredentials().workerSecret;
          const provided = String(msg.secret || '');
          const secretOk =
            expectedSecret.length > 0 &&
            provided.length === expectedSecret.length &&
            crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expectedSecret));
          if (secretOk) {
            workerAuthFailures.delete(ip);
            session.kind = 'worker';
            session.workerPlatforms = {
              discord: Boolean(msg.platforms?.discord),
              ts3: Boolean(msg.platforms?.ts3),
            };
            broadcastState('worker:connected');
          } else {
            const nextCount = (failRec?.count || 0) + 1;
            workerAuthFailures.set(ip, {
              count: nextCount,
              lockedUntil: nextCount >= 10 ? now + 5 * 60_000 : 0,
            });
            ws.send(JSON.stringify({ type: 'worker:error', error: 'Worker-Secret ungültig oder nicht in SQLite hinterlegt' }));
          }
        }
      } catch {
        // Ignore malformed websocket frames
      }
    });

    ws.on('close', () => {
      const wasAuthed = Boolean(session.user) || session.kind === 'worker';
      wsSessions.delete(session);
      if (wasAuthed) {
        broadcastState('presence:left');
      }
    });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Shutdown] Received ${signal}, cleaning up cleanly…`);
    clearInterval(wsHeartbeatTimer);
    clearInterval(RATE_CLEANUP_TIMER);
    for (const s of wsSessions) {
      try {
        s.ws.close(1001, 'Server wird neu gestartet');
      } catch {
        // ignore
      }
    }
    wsSessions.clear();
    try {
      await discordRuntime.disconnect();
    } catch {
      // ignore
    }
    try {
      closeSqliteDatabase();
    } catch {
      // ignore
    }
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`SonoraDeck server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
