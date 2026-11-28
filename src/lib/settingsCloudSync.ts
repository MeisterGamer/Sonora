import type { User } from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { SqliteSetupConfig } from '../types';

export interface CloudOperationalSnapshot {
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
  managedServers: Array<Record<string, unknown>>;
  globalOwners: Array<Record<string, unknown>>;
  serverMemberships: Array<Record<string, unknown>>;
  botCommands: Array<Record<string, unknown>>;
  directoryRoles: Array<Record<string, unknown>>;
}

export interface CloudSyncStatusResult {
  exists: boolean;
  updatedAtIso: string | null;
  serverCount: number;
  commandCount: number;
  setupCompleted: boolean;
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  return value;
}

function hasMeaningfulSettings(snapshot: Partial<CloudOperationalSnapshot> | null | undefined): boolean {
  if (!snapshot || typeof snapshot !== 'object') return false;
  if (snapshot.setupCompleted) return true;
  if (snapshot.discord?.guildId || snapshot.discord?.clientId) return true;
  if (snapshot.ts3?.host) return true;
  if (
    Array.isArray(snapshot.managedServers) &&
    snapshot.managedServers.some((s) => Boolean(s && (s.guildId || s.ts3Host)))
  ) {
    return true;
  }
  return false;
}

export async function fetchLocalSnapshot(
  getIdToken: () => Promise<string | null>
): Promise<CloudOperationalSnapshot | null> {
  const token = await getIdToken();
  if (!token) return null;
  const resp = await fetch('/api/setup/snapshot', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) return null;
  const data = (await resp.json()) as { snapshot?: CloudOperationalSnapshot };
  return data.snapshot || null;
}

export async function getCloudBackupStatus(
  firebaseUser: User | null
): Promise<CloudSyncStatusResult | null> {
  if (!firebaseUser || !firebaseUser.emailVerified) return null;
  try {
    const snap = await getDoc(doc(db, 'adminSettings', 'workspace'));
    if (!snap.exists()) {
      return {
        exists: false,
        updatedAtIso: null,
        serverCount: 0,
        commandCount: 0,
        setupCompleted: false,
      };
    }
    const data = snap.data() as Record<string, unknown>;
    let updatedAtIso: string | null = null;
    const rawTs = data.updatedAt as { toDate?: () => Date } | undefined;
    if (rawTs && typeof rawTs.toDate === 'function') {
      updatedAtIso = rawTs.toDate().toISOString();
    }
    return {
      exists: true,
      updatedAtIso,
      serverCount: Array.isArray(data.managedServers) ? data.managedServers.length : 0,
      commandCount: Array.isArray(data.botCommands) ? data.botCommands.length : 0,
      setupCompleted: Boolean(data.setupCompleted),
    };
  } catch {
    return null;
  }
}

export async function syncSettingsToFirestore(
  firebaseUser: User | null,
  getIdToken: () => Promise<string | null>
): Promise<{ synced: boolean; reason: string; serverCount?: number }> {
  if (!firebaseUser || !firebaseUser.emailVerified) {
    return { synced: false, reason: 'not_verified_firebase_user' };
  }
  try {
    const snapshot = await fetchLocalSnapshot(getIdToken);
    if (!snapshot || !hasMeaningfulSettings(snapshot)) {
      return { synced: false, reason: 'local_not_configured' };
    }

    const sanitized = stripUndefinedDeep({
      id: 'workspace',
      version: 1,
      setupCompleted: Boolean(snapshot.setupCompleted),
      platformMode:
        snapshot.platformMode === 'discord' || snapshot.platformMode === 'ts3'
          ? snapshot.platformMode
          : 'both',
      discord: {
        enabled: Boolean(snapshot.discord?.enabled ?? true),
        botNickname: String(snapshot.discord?.botNickname || 'SonoraDeck Discord').slice(0, 64),
        clientId: String(snapshot.discord?.clientId || '').slice(0, 32),
        guildId: String(snapshot.discord?.guildId || '').slice(0, 32),
        voiceChannelId: String(snapshot.discord?.voiceChannelId || '').slice(0, 32),
        serverLabel: String(snapshot.discord?.serverLabel || 'Haupt-Discord-Server').slice(0, 120),
        channelLabel: String(snapshot.discord?.channelLabel || 'Musik-Lounge').slice(0, 120),
      },
      ts3: {
        enabled: Boolean(snapshot.ts3?.enabled ?? true),
        botNickname: String(snapshot.ts3?.botNickname || 'SonoraDeck TS3').slice(0, 64),
        host: String(snapshot.ts3?.host || '').slice(0, 160),
        queryPort: Number(snapshot.ts3?.queryPort || 10011),
        serverPort: Number(snapshot.ts3?.serverPort || 9987),
        username: String(snapshot.ts3?.username || 'serveradmin').slice(0, 64),
        channelId: String(snapshot.ts3?.channelId || '').slice(0, 64),
        audiobotUrl: String(snapshot.ts3?.audiobotUrl || '').slice(0, 300),
        serverLabel: String(snapshot.ts3?.serverLabel || 'TeamSpeak 3 Hauptserver').slice(0, 120),
        channelLabel: String(snapshot.ts3?.channelLabel || 'Musik-Channel').slice(0, 120),
      },
      media: {
        defaultVolume: Number(snapshot.media?.defaultVolume ?? 72),
        maxQueueLength: Number(snapshot.media?.maxQueueLength ?? 100),
        voteSkipRatio: Number(snapshot.media?.voteSkipRatio ?? 0.5),
        autoDisconnectMin: Number(snapshot.media?.autoDisconnectMin ?? 10),
        allowListenerRequests: Boolean(snapshot.media?.allowListenerRequests ?? true),
        allowedPlatforms: Array.isArray(snapshot.media?.allowedPlatforms)
          ? snapshot.media.allowedPlatforms.slice(0, 15)
          : [],
        spotifyClientId: String(snapshot.media?.spotifyClientId || '').slice(0, 64),
      },
      managedServers: Array.isArray(snapshot.managedServers)
        ? snapshot.managedServers.slice(0, 100)
        : [],
      globalOwners: Array.isArray(snapshot.globalOwners)
        ? snapshot.globalOwners.slice(0, 50)
        : [],
      serverMemberships: Array.isArray(snapshot.serverMemberships)
        ? snapshot.serverMemberships.slice(0, 200)
        : [],
      botCommands: Array.isArray(snapshot.botCommands)
        ? snapshot.botCommands.slice(0, 200)
        : [],
      directoryRoles: Array.isArray(snapshot.directoryRoles)
        ? snapshot.directoryRoles.slice(0, 500)
        : [],
      updatedByUid: firebaseUser.uid,
    });

    await setDoc(doc(db, 'adminSettings', 'workspace'), {
      ...sanitized,
      updatedAt: serverTimestamp(),
    });

    return {
      synced: true,
      reason: 'synced',
      serverCount: sanitized.managedServers.length,
    };
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.WRITE, 'adminSettings/workspace');
    } catch {
      // swallow so background backup never crashes the UI
    }
    return { synced: false, reason: 'firestore_write_failed' };
  }
}

export async function restoreSettingsFromFirestore(
  firebaseUser: User | null,
  getIdToken: () => Promise<string | null>,
  onlyIfEmpty: boolean
): Promise<{
  restored: boolean;
  reason: string;
  config?: SqliteSetupConfig;
}> {
  if (!firebaseUser || !firebaseUser.emailVerified) {
    return { restored: false, reason: 'not_verified_firebase_user' };
  }
  try {
    const snap = await getDoc(doc(db, 'adminSettings', 'workspace'));
    if (!snap.exists()) {
      return { restored: false, reason: 'no_cloud_backup' };
    }
    const cloudData = snap.data() as Partial<CloudOperationalSnapshot>;
    if (!hasMeaningfulSettings(cloudData)) {
      return { restored: false, reason: 'cloud_backup_empty' };
    }
    const token = await getIdToken();
    if (!token) return { restored: false, reason: 'missing_token' };

    const resp = await fetch('/api/setup/snapshot/restore', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        snapshot: {
          version: Number(cloudData.version || 1),
          setupCompleted: Boolean(cloudData.setupCompleted),
          platformMode: cloudData.platformMode || 'both',
          discord: cloudData.discord,
          ts3: cloudData.ts3,
          media: cloudData.media,
          managedServers: cloudData.managedServers || [],
          globalOwners: cloudData.globalOwners || [],
          serverMemberships: cloudData.serverMemberships || [],
          botCommands: cloudData.botCommands || [],
          directoryRoles: cloudData.directoryRoles || [],
        },
        onlyIfEmpty,
      }),
    });

    if (!resp.ok) {
      return { restored: false, reason: 'restore_request_failed' };
    }
    const result = (await resp.json()) as {
      restored?: boolean;
      reason?: string;
      config?: SqliteSetupConfig;
    };
    return {
      restored: Boolean(result.restored),
      reason: result.reason || 'unknown',
      config: result.config,
    };
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.GET, 'adminSettings/workspace');
    } catch {
      // swallow so auto-restore never crashes the UI
    }
    return { restored: false, reason: 'firestore_read_failed' };
  }
}

export async function autoSyncOrRestoreSettingsOnAdminLogin(
  firebaseUser: User | null,
  getIdToken: () => Promise<string | null>,
  onNotify?: (msg: string, tone?: 'info' | 'error') => void
): Promise<{ action: 'restored' | 'backed_up' | 'noop'; config?: SqliteSetupConfig }> {
  if (!firebaseUser || !firebaseUser.emailVerified) {
    return { action: 'noop' };
  }
  const localSnapshot = await fetchLocalSnapshot(getIdToken);
  if (!localSnapshot) {
    return { action: 'noop' };
  }

  // Case 1: Fresh/empty container SQLite -> auto-restore from Firestore cloud backup!
  if (!hasMeaningfulSettings(localSnapshot)) {
    const res = await restoreSettingsFromFirestore(firebaseUser, getIdToken, true);
    if (res.restored) {
      const tokenHint =
        res.config?.discord.enabled && !res.config.discord.tokenConfigured
          ? ' Hinweis: Secret-Tokens ggf. einmalig in AI Studio unter Settings → Secrets hinterlegen.'
          : '';
      onNotify?.(
        `Deine gespeicherten Einstellungen wurden automatisch aus der Firestore-Cloud wiederhergestellt.${tokenHint}`
      );
      return { action: 'restored', config: res.config };
    }
    return { action: 'noop' };
  }

  // Case 2: Local SQLite is configured -> silently back up to Firestore so cold restarts never lose it!
  const syncRes = await syncSettingsToFirestore(firebaseUser, getIdToken);
  return { action: syncRes.synced ? 'backed_up' : 'noop' };
}
