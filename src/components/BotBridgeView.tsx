import React, { useCallback, useEffect, useState } from 'react';
import { doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  Check,
  Copy,
  Database,
  Download,
  ExternalLink,
  Globe,
  Pencil,
  Plus,
  Power,
  Save,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  Users,
  Volume2,
  Wrench,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { STUDIO_ASSETS } from '../lib/mediaPlatforms';
import { syncSettingsToFirestore } from '../lib/settingsCloudSync';
import type {
  BotConfig,
  BotRuntimeState,
  DiscordInspection,
  ManagedServer,
  RoleCapabilities,
  ServerRole,
  SqliteSetupConfig,
} from '../types';

interface BotBridgeViewProps {
  state: BotRuntimeState;
  capabilities: RoleCapabilities;
  onControl: (action: string, payload?: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onOpenSetup: () => void;
}

const ALL_PLATFORM_IDS = [
  'youtube',
  'soundcloud',
  'spotify',
  'twitch',
  'bandcamp',
  'mixcloud',
  'vimeo',
  'tiktok',
  'radio',
  'direct',
  'other',
];

const SERVER_ROLE_LABELS: Record<ServerRole | 'global_owner' | 'global_admin', string> = {
  global_owner: 'Plattform-Inhaber',
  global_admin: 'Globaler Admin',
  owner: 'Server-Inhaber',
  admin: 'Server-Admin',
  dj: 'Server-DJ',
  moderator: 'Server-Mod',
};

export function BotBridgeView({
  state,
  capabilities,
  onControl,
  onNotify,
  onOpenSetup,
}: BotBridgeViewProps) {
  const { firebaseUser, isAuthenticated, accessInfo, getIdToken, writeAuditLog } = useAuth();
  const [saving, setSaving] = useState(false);
  const [sqliteConfig, setSqliteConfig] = useState<SqliteSetupConfig | null>(null);
  const [discordInspection, setDiscordInspection] = useState<DiscordInspection | null>(null);
  const [joiningVoice, setJoiningVoice] = useState(false);

  // Public Bot Invite Info
  const [publicInviteUrl, setPublicInviteUrl] = useState('');
  const [publicGuildCount, setPublicGuildCount] = useState(0);
  const [botPublicFlag, setBotPublicFlag] = useState(true);
  const [botTag, setBotTag] = useState('');
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Multi-Server Manager State (SQLite)
  const [servers, setServers] = useState<ManagedServer[]>([]);
  const [serverBusyId, setServerBusyId] = useState<string | null>(null);
  const [showServerForm, setShowServerForm] = useState(false);
  const [editingServerId, setEditingServerId] = useState<string | null>(null);
  const [editingCanSave, setEditingCanSave] = useState(false);
  const [srvPlatform, setSrvPlatform] = useState<'discord' | 'ts3'>('discord');
  const [srvName, setSrvName] = useState('');
  const [srvGuildId, setSrvGuildId] = useState('');
  const [srvVoiceChannelId, setSrvVoiceChannelId] = useState('');
  const [srvChannelLabel, setSrvChannelLabel] = useState('');
  const [srvBotNickname, setSrvBotNickname] = useState('SonoraDeck Bot');
  const [srvPrefix, setSrvPrefix] = useState('!');
  const [srvAdminRoleId, setSrvAdminRoleId] = useState('');
  const [srvDjRoleId, setSrvDjRoleId] = useState('');
  const [srvModRoleId, setSrvModRoleId] = useState('');
  const [srvIsPublic, setSrvIsPublic] = useState(true);
  const [srvDjOnlyMode, setSrvDjOnlyMode] = useState(false);
  const [srvStay247, setSrvStay247] = useState(false);
  const [srvAutoDisconnectMin, setSrvAutoDisconnectMin] = useState(10);
  const [srvMaxVolume, setSrvMaxVolume] = useState(100);
  const [srvMaxTrackDurationMin, setSrvMaxTrackDurationMin] = useState(180);
  const [srvMaxTracksPerUser, setSrvMaxTracksPerUser] = useState(10);
  const [srvRequestChannelId, setSrvRequestChannelId] = useState('');
  const [srvSameVoiceOnly, setSrvSameVoiceOnly] = useState(true);
  const [srvAnnounceNowPlaying, setSrvAnnounceNowPlaying] = useState(true);
  const [srvBlacklistText, setSrvBlacklistText] = useState('');
  const [srvTs3Host, setSrvTs3Host] = useState('');
  const [srvTs3ServerPort, setSrvTs3ServerPort] = useState(9987);
  const [srvTs3QueryPort, setSrvTs3QueryPort] = useState(10011);
  const [srvTs3Username, setSrvTs3Username] = useState('serveradmin');
  const [srvTs3Password, setSrvTs3Password] = useState('');
  const [srvTs3ChannelId, setSrvTs3ChannelId] = useState('');
  const [srvTs3AudioBotUrl, setSrvTs3AudioBotUrl] = useState('');
  const [savingServer, setSavingServer] = useState(false);

  const [discordName, setDiscordName] = useState('SonoraDeck Discord');
  const [discordServer, setDiscordServer] = useState(state.discordBridge.serverLabel);
  const [discordChannel, setDiscordChannel] = useState(state.discordBridge.channelLabel);

  const [ts3Name, setTs3Name] = useState('SonoraDeck TS3');
  const [ts3Server, setTs3Server] = useState(state.ts3Bridge.serverLabel);
  const [ts3Channel, setTs3Channel] = useState(state.ts3Bridge.channelLabel);

  const [defaultVolume, setDefaultVolume] = useState(72);
  const [maxQueueLength, setMaxQueueLength] = useState(100);
  const [voteSkipRatio, setVoteSkipRatio] = useState(0.5);
  const [autoDisconnectMin, setAutoDisconnectMin] = useState(10);
  const [allowListenerRequests, setAllowListenerRequests] = useState(true);
  const [allowedPlatforms, setAllowedPlatforms] = useState<string[]>(ALL_PLATFORM_IDS);

  const refreshBridgeData = useCallback(async () => {
    const token = await getIdToken();
    if (!token) return;
    try {
      const [resp, dcResp, srvResp, inviteResp] = await Promise.all([
        fetch('/api/setup/config', { headers: { Authorization: `Bearer ${token}` } }),
        fetch('/api/discord/status', { headers: { Authorization: `Bearer ${token}` } }),
        fetch('/api/servers', { headers: { Authorization: `Bearer ${token}` } }),
        fetch('/api/bot/public-invite', { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      if (resp.ok) {
        const data = (await resp.json()) as { config: SqliteSetupConfig };
        setSqliteConfig(data.config);
        setDiscordName(data.config.discord.botNickname);
        setDiscordServer(data.config.discord.serverLabel);
        setDiscordChannel(data.config.discord.channelLabel);
        setTs3Name(data.config.ts3.botNickname);
        setTs3Server(data.config.ts3.serverLabel);
        setTs3Channel(data.config.ts3.channelLabel);
        setDefaultVolume(data.config.media.defaultVolume);
        setMaxQueueLength(data.config.media.maxQueueLength);
        setVoteSkipRatio(data.config.media.voteSkipRatio);
        setAutoDisconnectMin(data.config.media.autoDisconnectMin);
        setAllowListenerRequests(data.config.media.allowListenerRequests);
        if (data.config.media.allowedPlatforms.length > 0) {
          setAllowedPlatforms(data.config.media.allowedPlatforms);
        }
      }
      if (dcResp.ok) {
        const dcData = (await dcResp.json()) as { inspection?: DiscordInspection | null };
        if (dcData.inspection) setDiscordInspection(dcData.inspection);
      }
      if (srvResp.ok) {
        const srvData = (await srvResp.json()) as { servers?: ManagedServer[] };
        if (srvData.servers) setServers(srvData.servers);
      }
      if (inviteResp.ok) {
        const invData = (await inviteResp.json()) as {
          inviteUrl?: string;
          connectedGuildCount?: number;
          botPublic?: boolean;
          botUsername?: string;
        };
        setPublicInviteUrl(invData.inviteUrl || '');
        setPublicGuildCount(Number(invData.connectedGuildCount || 0));
        setBotPublicFlag(invData.botPublic !== false);
        setBotTag(invData.botUsername || '');
      }
    } catch {
      // fallback to firestore snapshot
    }
  }, [getIdToken]);

  useEffect(() => {
    void refreshBridgeData();
  }, [refreshBridgeData]);

  const canEditServer = (srv: ManagedServer) =>
    capabilities.canManageBotConfig ||
    Boolean(accessInfo?.isGlobalOwner) ||
    srv.myRole === 'owner' ||
    srv.myRole === 'admin';

  const canDeleteServer = (srv: ManagedServer) =>
    capabilities.canManageBotConfig ||
    Boolean(accessInfo?.isGlobalOwner) ||
    srv.myRole === 'owner';

  const resetServerForm = (platform: 'discord' | 'ts3' = 'discord') => {
    setEditingServerId(null);
    setEditingCanSave(capabilities.canManageBotConfig || Boolean(accessInfo?.isGlobalOwner));
    setSrvPlatform(platform);
    setSrvName('');
    setSrvGuildId('');
    setSrvVoiceChannelId('');
    setSrvChannelLabel(platform === 'discord' ? 'Musik-Lounge' : 'Musik-Channel');
    setSrvBotNickname(platform === 'discord' ? 'SonoraDeck Discord' : 'SonoraDeck TS3');
    setSrvPrefix('!');
    setSrvAdminRoleId('');
    setSrvDjRoleId('');
    setSrvModRoleId('');
    setSrvIsPublic(true);
    setSrvDjOnlyMode(false);
    setSrvStay247(false);
    setSrvAutoDisconnectMin(10);
    setSrvMaxVolume(100);
    setSrvMaxTrackDurationMin(180);
    setSrvMaxTracksPerUser(10);
    setSrvRequestChannelId('');
    setSrvSameVoiceOnly(true);
    setSrvAnnounceNowPlaying(true);
    setSrvBlacklistText('');
    setSrvTs3Host('');
    setSrvTs3ServerPort(9987);
    setSrvTs3QueryPort(10011);
    setSrvTs3Username('serveradmin');
    setSrvTs3Password('');
    setSrvTs3ChannelId('');
    setSrvTs3AudioBotUrl('');
  };

  const openEditServer = (srv: ManagedServer) => {
    setEditingServerId(srv.id);
    setEditingCanSave(canEditServer(srv));
    setSrvPlatform(srv.platform);
    setSrvName(srv.name);
    setSrvGuildId(srv.guildId);
    setSrvVoiceChannelId(srv.voiceChannelId);
    setSrvChannelLabel(srv.channelLabel);
    setSrvBotNickname(srv.botNickname);
    setSrvPrefix(srv.commandPrefix || '!');
    setSrvAdminRoleId(srv.adminDiscordRoleId || '');
    setSrvDjRoleId(srv.djDiscordRoleId || '');
    setSrvModRoleId(srv.modDiscordRoleId || '');
    setSrvIsPublic(srv.isPublic !== false);
    setSrvDjOnlyMode(Boolean(srv.djOnlyMode));
    setSrvStay247(Boolean(srv.stay247));
    setSrvAutoDisconnectMin(typeof srv.autoDisconnectMin === 'number' ? srv.autoDisconnectMin : 10);
    setSrvMaxVolume(typeof srv.maxVolume === 'number' ? srv.maxVolume : 100);
    setSrvMaxTrackDurationMin(
      typeof srv.maxTrackDurationMin === 'number' ? srv.maxTrackDurationMin : 180
    );
    setSrvMaxTracksPerUser(typeof srv.maxTracksPerUser === 'number' ? srv.maxTracksPerUser : 10);
    setSrvRequestChannelId(srv.requestChannelId || '');
    setSrvSameVoiceOnly(srv.sameVoiceChannelOnly !== false);
    setSrvAnnounceNowPlaying(srv.announceNowPlaying !== false);
    setSrvBlacklistText(Array.isArray(srv.blacklistedTerms) ? srv.blacklistedTerms.join(', ') : '');
    setSrvTs3Host(srv.ts3Host);
    setSrvTs3ServerPort(srv.ts3ServerPort || 9987);
    setSrvTs3QueryPort(srv.ts3QueryPort || 10011);
    setSrvTs3Username(srv.ts3Username || 'serveradmin');
    setSrvTs3Password('');
    setSrvTs3ChannelId(srv.ts3ChannelId);
    setSrvTs3AudioBotUrl(srv.ts3AudioBotUrl);
    setShowServerForm(true);
  };

  const handleCopyInvite = async () => {
    const url =
      publicInviteUrl ||
      (discordInspection?.applicationId || sqliteConfig?.discord.clientId
        ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(
            discordInspection?.applicationId || sqliteConfig?.discord.clientId || ''
          )}&permissions=36719616&integration_type=0&scope=bot%20applications.commands&disable_guild_select=false`
        : '');
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedInvite(true);
      onNotify('Öffentlicher Bot-Einladungslink kopiert.');
      window.setTimeout(() => setCopiedInvite(false), 2500);
    } catch {
      onNotify('Link konnte nicht automatisch kopiert werden.', 'error');
    }
  };

  const handleSaveManagedServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCanSave && !capabilities.canManageBotConfig && !accessInfo?.isGlobalOwner) return;
    const token = await getIdToken();
    if (!token) return;
    setSavingServer(true);
    try {
      const endpoint = editingServerId
        ? `/api/servers/${encodeURIComponent(editingServerId)}`
        : '/api/servers';
      const method = editingServerId ? 'PUT' : 'POST';
      const blacklistedTerms = srvBlacklistText
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const resp = await fetch(endpoint, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: srvName,
          platform: srvPlatform,
          guildId: srvGuildId,
          voiceChannelId: srvVoiceChannelId,
          channelLabel: srvChannelLabel,
          botNickname: srvBotNickname,
          commandPrefix: srvPrefix,
          adminDiscordRoleId: srvAdminRoleId,
          djDiscordRoleId: srvDjRoleId,
          modDiscordRoleId: srvModRoleId,
          isPublic: srvIsPublic,
          djOnlyMode: srvDjOnlyMode,
          stay247: srvStay247,
          autoDisconnectMin: Math.max(0, Math.min(240, Number(srvAutoDisconnectMin) || 0)),
          maxVolume: Math.max(10, Math.min(100, Number(srvMaxVolume) || 100)),
          maxTrackDurationMin: Math.max(1, Math.min(720, Number(srvMaxTrackDurationMin) || 180)),
          maxTracksPerUser: Math.max(1, Math.min(100, Number(srvMaxTracksPerUser) || 10)),
          requestChannelId: srvRequestChannelId.trim(),
          sameVoiceChannelOnly: srvSameVoiceOnly,
          announceNowPlaying: srvAnnounceNowPlaying,
          blacklistedTerms,
          ts3Host: srvTs3Host,
          ts3ServerPort: Number(srvTs3ServerPort) || 9987,
          ts3QueryPort: Number(srvTs3QueryPort) || 10011,
          ts3Username: srvTs3Username,
          ...(srvTs3Password.trim() ? { ts3Password: srvTs3Password.trim() } : {}),
          ts3ChannelId: srvTs3ChannelId,
          ts3AudioBotUrl: srvTs3AudioBotUrl,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        servers?: ManagedServer[];
        error?: string;
      };
      if (!resp.ok) {
        onNotify(data.error || 'Server konnte nicht gespeichert werden.', 'error');
        return;
      }
      if (data.servers) setServers(data.servers);
      onNotify(
        editingServerId
          ? `Server „${srvName}“ & Public-Regeln aktualisiert.`
          : `Neuer ${srvPlatform === 'discord' ? 'Discord' : 'TeamSpeak 3'}-Server „${srvName}“ gespeichert.`
      );
      void writeAuditLog(
        editingServerId ? 'Server bearbeitet' : 'Neuer Server hinzugefügt',
        `${srvName} (${srvPlatform})`,
        srvPlatform
      );
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
      setShowServerForm(false);
      resetServerForm();
    } finally {
      setSavingServer(false);
    }
  };

  const handleActivateServer = async (srv: ManagedServer) => {
    const token = await getIdToken();
    if (!token) return;
    setServerBusyId(srv.id);
    try {
      const resp = await fetch(`/api/servers/${encodeURIComponent(srv.id)}/activate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        servers?: ManagedServer[];
        message?: string;
        error?: string;
      };
      if (!resp.ok) {
        onNotify(data.error || 'Server konnte nicht aktiviert werden.', 'error');
        return;
      }
      if (data.servers) setServers(data.servers);
      onNotify(data.message || `Server „${srv.name}“ aktiviert.`);
      void writeAuditLog('Aktiver Server gewechselt', `${srv.name} (${srv.platform})`, srv.platform);
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
      void refreshBridgeData();
    } finally {
      setServerBusyId(null);
    }
  };

  const handleQuickCommandChannel = async (srv: ManagedServer, nextChannelId: string) => {
    if (!canEditServer(srv)) return;
    const token = await getIdToken();
    if (!token) return;
    setServerBusyId(srv.id);
    try {
      const resp = await fetch(`/api/servers/${encodeURIComponent(srv.id)}/command-channel`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ channelId: nextChannelId.trim() }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        servers?: ManagedServer[];
        message?: string;
        channelName?: string;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        onNotify(data.error || 'Command-Kanal konnte nicht geändert werden.', 'error');
        return;
      }
      if (data.servers) setServers(data.servers);
      onNotify(data.message || `Command-Kanal für „${srv.name}“ live aktualisiert (kein Neustart).`);
      void writeAuditLog(
        'Command-Kanal live geändert',
        `${srv.name}: ${nextChannelId.trim() ? `#${data.channelName || nextChannelId.trim()}` : 'Alle Textkanäle'}`,
        'discord'
      );
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
    } finally {
      setServerBusyId(null);
    }
  };

  const handleDeleteServer = async (srv: ManagedServer) => {
    if (!canDeleteServer(srv)) return;
    const token = await getIdToken();
    if (!token) return;
    setServerBusyId(srv.id);
    try {
      const resp = await fetch(`/api/servers/${encodeURIComponent(srv.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json()) as { ok?: boolean; servers?: ManagedServer[]; error?: string };
      if (!resp.ok) {
        onNotify(data.error || 'Server konnte nicht gelöscht werden.', 'error');
        return;
      }
      if (data.servers) setServers(data.servers);
      onNotify(`Server „${srv.name}“ aus SQLite entfernt.`);
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
    } finally {
      setServerBusyId(null);
    }
  };

  const selectedDiscoveredGuild =
    discordInspection?.guilds.find((g) => g.id === srvGuildId) || null;

  useEffect(() => {
    if (!firebaseUser) return;
    const unsubDiscord = onSnapshot(
      doc(db, 'botConfigs', 'discord'),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data() as BotConfig;
          setDiscordName(d.botNickname);
          if (d.targetServerLabel) setDiscordServer(d.targetServerLabel);
          if (d.targetChannelLabel) setDiscordChannel(d.targetChannelLabel);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'botConfigs/discord')
    );

    const unsubTs3 = onSnapshot(
      doc(db, 'botConfigs', 'ts3'),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data() as BotConfig;
          setTs3Name(d.botNickname);
          if (d.targetServerLabel) setTs3Server(d.targetServerLabel);
          if (d.targetChannelLabel) setTs3Channel(d.targetChannelLabel);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'botConfigs/ts3')
    );

    const unsubGlobal = onSnapshot(
      doc(db, 'botConfigs', 'global'),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data() as BotConfig;
          setDefaultVolume(d.defaultVolume);
          setMaxQueueLength(d.maxQueueLength);
          setVoteSkipRatio(d.voteSkipRatio);
          setAutoDisconnectMin(d.autoDisconnectMin);
          setAllowListenerRequests(d.allowListenerRequests);
          if (Array.isArray(d.allowedPlatforms) && d.allowedPlatforms.length > 0) {
            setAllowedPlatforms(d.allowedPlatforms);
          }
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'botConfigs/global')
    );

    return () => {
      unsubDiscord();
      unsubTs3();
      unsubGlobal();
    };
  }, [firebaseUser]);

  const togglePlatform = (id: string) => {
    if (!capabilities.canManageBotConfig) return;
    setAllowedPlatforms((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  const handleSaveConfigs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated || !capabilities.canManageBotConfig) return;
    setSaving(true);
    try {
      const common = {
        defaultVolume: Math.max(0, Math.min(100, Number(defaultVolume))),
        maxQueueLength: Math.max(1, Math.min(500, Number(maxQueueLength))),
        voteSkipRatio: Math.max(0.1, Math.min(1, Number(voteSkipRatio))),
        autoDisconnectMin: Math.max(0, Math.min(120, Number(autoDisconnectMin))),
        allowListenerRequests,
        allowedPlatforms: allowedPlatforms.slice(0, 15),
        updatedByUid: firebaseUser?.uid || 'discord-admin',
        updatedAt: serverTimestamp(),
      };

      if (firebaseUser) {
        await setDoc(doc(db, 'botConfigs', 'discord'), {
          id: 'discord',
          platform: 'discord',
          botNickname: (discordName.trim() || 'SonoraDeck Discord').slice(0, 64),
          targetServerLabel: discordServer.trim().slice(0, 120),
          targetChannelLabel: discordChannel.trim().slice(0, 120),
          enabled: state.outputTargets.discord,
          ...common,
        });

        await setDoc(doc(db, 'botConfigs', 'ts3'), {
          id: 'ts3',
          platform: 'ts3',
          botNickname: (ts3Name.trim() || 'SonoraDeck TS3').slice(0, 64),
          targetServerLabel: ts3Server.trim().slice(0, 120),
          targetChannelLabel: ts3Channel.trim().slice(0, 120),
          enabled: state.outputTargets.ts3,
          ...common,
        });

        await setDoc(doc(db, 'botConfigs', 'global'), {
          id: 'global',
          platform: 'global',
          botNickname: 'SonoraDeck Core',
          targetServerLabel: '',
          targetChannelLabel: '',
          enabled: true,
          ...common,
        });
      }

      const token = await getIdToken();
      if (token) {
        const resp = await fetch('/api/setup/config', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            discord: {
              enabled: state.outputTargets.discord,
              botNickname: (discordName.trim() || 'SonoraDeck Discord').slice(0, 64),
              serverLabel: discordServer.trim().slice(0, 120),
              channelLabel: discordChannel.trim().slice(0, 120),
            },
            ts3: {
              enabled: state.outputTargets.ts3,
              botNickname: (ts3Name.trim() || 'SonoraDeck TS3').slice(0, 64),
              serverLabel: ts3Server.trim().slice(0, 120),
              channelLabel: ts3Channel.trim().slice(0, 120),
            },
            media: {
              defaultVolume: common.defaultVolume,
              maxQueueLength: common.maxQueueLength,
              voteSkipRatio: common.voteSkipRatio,
              autoDisconnectMin: common.autoDisconnectMin,
              allowListenerRequests: common.allowListenerRequests,
              allowedPlatforms: common.allowedPlatforms,
            },
          }),
        });
        if (resp.ok) {
          const savedData = (await resp.json()) as { config?: SqliteSetupConfig };
          if (savedData.config) setSqliteConfig(savedData.config);
        }
      }

      await onControl('syncSettings', {
        maxQueueLength: common.maxQueueLength,
        voteSkipRatio: common.voteSkipRatio,
        allowListenerRequests: common.allowListenerRequests,
        discordServerLabel: discordServer.trim(),
        discordChannelLabel: discordChannel.trim(),
        ts3ServerLabel: ts3Server.trim(),
        ts3ChannelLabel: ts3Channel.trim(),
      });

      onNotify('Discord- & TS3-Konfiguration in SQLite gespeichert und synchronisiert.');
      void writeAuditLog('Bot-Konfiguration aktualisiert', 'Discord & TS3 SQLite Einstellungen', 'both');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'botConfigs');
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadWorker = async () => {
    const token = await getIdToken();
    if (!token) return;
    const resp = await fetch('/api/bot/worker-script', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) {
      onNotify('Nur Administratoren können das Worker-Skript herunterladen.', 'error');
      return;
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sonoradeck-bridge-worker.mjs';
    a.click();
    URL.revokeObjectURL(url);
    onNotify('Bot-Worker Skript (sonoradeck-bridge-worker.mjs) heruntergeladen.');
  };

  return (
    <div className="space-y-6">
      {/* Photographic Studio Bridge Header */}
      <section className="relative rounded-2xl overflow-hidden border border-stone-200/90 dark:border-white/[0.08] bg-[#0B0D12]">
        <img
          src={STUDIO_ASSETS.studioBoothHero}
          alt="Discord und TeamSpeak 3 Studio-Audio-Bridge"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-45"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#08090C]/95 via-[#08090C]/80 to-[#08090C]/35" />
        <div className="relative z-10 p-6 flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <p className="text-xs font-mono text-amber-400">
              Discord DAVE E2EE Voice · TeamSpeak 3 Bridge · SQLite Speicher
            </p>
            <h2 className="font-display text-2xl font-bold text-white leading-tight">
              Discord & TeamSpeak 3 Live-Steuerung
            </h2>
            <p className="text-xs text-stone-300 leading-relaxed">
              Verbinde Sprachkanäle direkt, sende einen 1-Klick-Audio-Testton in Discord Voice und
              verwalte Bot-Regeln verschlüsselt in SQLite.
            </p>
          </div>
        </div>
      </section>

      {/* Public Server Bot Invite & Auto-Onboarding Strip */}
      {(publicInviteUrl || sqliteConfig?.discord.clientId || discordInspection?.applicationId) && (
        <section className="rounded-2xl border border-amber-500/35 bg-gradient-to-r from-amber-500/[0.08] via-white to-white dark:from-amber-500/[0.09] dark:via-[#0F1219] dark:to-[#0F1219] p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <p className="text-[11px] font-mono text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5" />
              <span>
                Öffentlicher Multi-Server Bot · {publicGuildCount || discordInspection?.guilds.length || 0} verbundene Discord-Server
                {botTag ? ` · ${botTag}` : ''}
              </span>
            </p>
            <h2 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100">
              Öffentlicher Bot-Einladungslink & Auto-Registrierung
            </h2>
            <p className="text-xs text-stone-600 dark:text-stone-400 leading-relaxed">
              Teile diesen Link für öffentliche Community-Server: Sobald der Bot beitritt, werden
              Server-Profil, Slash-Commands und der jeweilige Discord-Server-Inhaber automatisch
              eingerichtet.
              {!botPublicFlag &&
                ' Hinweis: Aktiviere im Discord Developer Portal „Public Bot“, damit fremde Server ihn einladen können.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopyInvite()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-stone-300 dark:border-white/[0.12] bg-white dark:bg-[#08090C] text-xs font-semibold text-stone-800 dark:text-stone-100 hover:bg-stone-100 dark:hover:bg-white/[0.05] cursor-pointer"
            >
              {copiedInvite ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedInvite ? 'Link kopiert' : 'Einladungslink kopieren'}</span>
            </button>
            <a
              href={
                publicInviteUrl ||
                `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(
                  discordInspection?.applicationId || sqliteConfig?.discord.clientId || ''
                )}&permissions=36719616&integration_type=0&scope=bot%20applications.commands&disable_guild_select=false`
              }
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Auf Server einladen</span>
            </a>
          </div>
        </section>
      )}

      {/* Multi-Server Manager (Discord & TeamSpeak 3 Server Profiles in SQLite) */}
      <section className="rounded-2xl border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-200/80 dark:border-white/[0.08] pb-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
              <Server className="w-4 h-4 text-amber-500" />
              Server-Verwaltung & Public-Bot Regeln
            </h2>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
              Jeder Discord- oder TS3-Server hat eigene Inhaber, Admins, DJ/Mod-Rollen, 24/7-Modus,
              Lautstärke-Limits und Schutzregeln.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(capabilities.canManageBotConfig || accessInfo?.isGlobalOwner) && (
              <button
                type="button"
                onClick={() => {
                  if (showServerForm && !editingServerId) {
                    setShowServerForm(false);
                  } else {
                    resetServerForm('discord');
                    setShowServerForm(true);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Neuen Server hinzufügen</span>
              </button>
            )}
          </div>
        </div>

        {/* Add / Edit Server Form (Global Admins/Owners OR Server Owners/Admins editing their own server) */}
        {showServerForm && (editingCanSave || capabilities.canManageBotConfig || accessInfo?.isGlobalOwner) && (
          <form
            onSubmit={(e) => void handleSaveManagedServer(e)}
            className="rounded-xl border border-amber-500/35 bg-[#F6F5F2] dark:bg-[#08090C] p-4 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                {editingServerId
                  ? 'Server-Profil & Public-Regeln bearbeiten'
                  : 'Neuen Ziel-Server anlegen'}
              </h3>
              {!editingServerId && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSrvPlatform('discord')}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                      srvPlatform === 'discord'
                        ? 'bg-amber-600 text-white'
                        : 'border border-stone-300 dark:border-slate-700 text-stone-500'
                    }`}
                  >
                    Discord Server
                  </button>
                  <button
                    type="button"
                    onClick={() => setSrvPlatform('ts3')}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                      srvPlatform === 'ts3'
                        ? 'bg-amber-600 text-white'
                        : 'border border-stone-300 dark:border-slate-700 text-stone-500'
                    }`}
                  >
                    TeamSpeak 3 Server
                  </button>
                </div>
              )}
            </div>

            {srvPlatform === 'discord' ? (
              <div className="space-y-4">
                {discordInspection && discordInspection.guilds.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-xs text-stone-500 dark:text-stone-400 block">
                      Direkt aus verbundenen Discord-Servern übernehmen:
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {discordInspection.guilds.map((g) => (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => {
                            setSrvName(g.name);
                            setSrvGuildId(g.id);
                            if (g.voiceChannels[0]) {
                              setSrvVoiceChannelId(g.voiceChannels[0].id);
                              setSrvChannelLabel(g.voiceChannels[0].name);
                            }
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
                            srvGuildId === g.id
                              ? 'bg-amber-600/15 border-amber-500 text-amber-700 dark:text-amber-300'
                              : 'border-stone-200 dark:border-slate-700 text-stone-600 dark:text-stone-300'
                          }`}
                        >
                          {g.name} ({g.voiceChannels.length} Voice-Kanäle)
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Server-Name</span>
                    <input
                      type="text"
                      required
                      placeholder="z. B. Clan Gaming Server"
                      value={srvName}
                      onChange={(e) => setSrvName(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Discord Server-ID (Guild ID)</span>
                    <input
                      type="text"
                      required
                      placeholder="18-19 stellige ID"
                      value={srvGuildId}
                      onChange={(e) => setSrvGuildId(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Sprachkanal</span>
                    {selectedDiscoveredGuild && selectedDiscoveredGuild.voiceChannels.length > 0 ? (
                      <select
                        value={srvVoiceChannelId}
                        onChange={(e) => {
                          const ch = selectedDiscoveredGuild.voiceChannels.find(
                            (c) => c.id === e.target.value
                          );
                          setSrvVoiceChannelId(e.target.value);
                          if (ch) setSrvChannelLabel(ch.name);
                        }}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                      >
                        {selectedDiscoveredGuild.voiceChannels.map((ch) => (
                          <option key={ch.id} value={ch.id}>
                            {ch.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        placeholder="Voice Channel ID"
                        value={srvVoiceChannelId}
                        onChange={(e) => setSrvVoiceChannelId(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                      />
                    )}
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Kanal-Bezeichnung</span>
                    <input
                      type="text"
                      value={srvChannelLabel}
                      onChange={(e) => setSrvChannelLabel(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Prefix</span>
                    <input
                      type="text"
                      maxLength={4}
                      value={srvPrefix}
                      onChange={(e) => setSrvPrefix(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Server-Admin Rolle</span>
                    {selectedDiscoveredGuild?.roles && selectedDiscoveredGuild.roles.length > 0 ? (
                      <select
                        value={srvAdminRoleId}
                        onChange={(e) => setSrvAdminRoleId(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                      >
                        <option value="">Keine Extra-Rolle</option>
                        {selectedDiscoveredGuild.roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            @{r.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        placeholder="Discord Admin Rollen-ID"
                        value={srvAdminRoleId}
                        onChange={(e) => setSrvAdminRoleId(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                      />
                    )}
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">DJ Discord-Rolle</span>
                    {selectedDiscoveredGuild?.roles && selectedDiscoveredGuild.roles.length > 0 ? (
                      <select
                        value={srvDjRoleId}
                        onChange={(e) => setSrvDjRoleId(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                      >
                        <option value="">Keine DJ-Rolle</option>
                        {selectedDiscoveredGuild.roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            @{r.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        placeholder="Für /skip, /volume, …"
                        value={srvDjRoleId}
                        onChange={(e) => setSrvDjRoleId(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                      />
                    )}
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Mod Discord-Rolle</span>
                    {selectedDiscoveredGuild?.roles && selectedDiscoveredGuild.roles.length > 0 ? (
                      <select
                        value={srvModRoleId}
                        onChange={(e) => setSrvModRoleId(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                      >
                        <option value="">Keine Mod-Rolle</option>
                        {selectedDiscoveredGuild.roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            @{r.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        placeholder="Für /skip, /radio, …"
                        value={srvModRoleId}
                        onChange={(e) => setSrvModRoleId(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                      />
                    )}
                  </label>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">TS3 Server-Name</span>
                    <input
                      type="text"
                      required
                      placeholder="z. B. Clan TeamSpeak"
                      value={srvName}
                      onChange={(e) => setSrvName(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Host / IP</span>
                    <input
                      type="text"
                      required
                      placeholder="ts.mein-server.de"
                      value={srvTs3Host}
                      onChange={(e) => setSrvTs3Host(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">TS3AudioBot URL (optional)</span>
                    <input
                      type="url"
                      placeholder="https://ts3bot.mein-server.de"
                      value={srvTs3AudioBotUrl}
                      onChange={(e) => setSrvTs3AudioBotUrl(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Server-Port</span>
                    <input
                      type="number"
                      value={srvTs3ServerPort}
                      onChange={(e) => setSrvTs3ServerPort(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Query-Port</span>
                    <input
                      type="number"
                      value={srvTs3QueryPort}
                      onChange={(e) => setSrvTs3QueryPort(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Channel-ID / Name</span>
                    <input
                      type="text"
                      value={srvChannelLabel}
                      onChange={(e) => setSrvChannelLabel(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Query-Benutzer</span>
                    <input
                      type="text"
                      value={srvTs3Username}
                      onChange={(e) => setSrvTs3Username(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-stone-500 dark:text-stone-400">Passwort (verschlüsselt)</span>
                    <input
                      type="password"
                      placeholder={editingServerId ? 'Unverändert lassen' : 'Optional'}
                      value={srvTs3Password}
                      onChange={(e) => setSrvTs3Password(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* Public-Server Governance & Anti-Abuse Settings (per Server) */}
            <div className="pt-3 border-t border-stone-200/80 dark:border-white/[0.08] space-y-3">
              <p className="text-xs font-semibold text-stone-800 dark:text-stone-200 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
                <span>Öffentlicher Server-Betrieb, Limits & Schutzregeln</span>
              </p>

              <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-stone-700 dark:text-stone-300">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={srvIsPublic}
                    onChange={(e) => setSrvIsPublic(e.target.checked)}
                    className="accent-amber-600"
                  />
                  <span>Öffentlicher Community-Server</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={srvStay247}
                    onChange={(e) => setSrvStay247(e.target.checked)}
                    className="accent-amber-600"
                  />
                  <span>24/7 Modus (bleibt dauerhaft im Voice)</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={srvDjOnlyMode}
                    onChange={(e) => setSrvDjOnlyMode(e.target.checked)}
                    className="accent-amber-600"
                  />
                  <span>DJ-Only Modus (nur DJs/Admins steuern)</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={srvSameVoiceOnly}
                    onChange={(e) => setSrvSameVoiceOnly(e.target.checked)}
                    className="accent-amber-600"
                  />
                  <span>Nur im gleichen Sprachkanal</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={srvAnnounceNowPlaying}
                    onChange={(e) => setSrvAnnounceNowPlaying(e.target.checked)}
                    className="accent-amber-600"
                  />
                  <span>Now-Playing Embeds anzeigen</span>
                </label>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                <label className="block space-y-1">
                  <span className="text-[11px] text-stone-500 dark:text-stone-400">Max. Lautstärke (%)</span>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    value={srvMaxVolume}
                    onChange={(e) => setSrvMaxVolume(Number(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-stone-500 dark:text-stone-400">Max. Titel-Länge (Min)</span>
                  <input
                    type="number"
                    min={1}
                    max={720}
                    value={srvMaxTrackDurationMin}
                    onChange={(e) => setSrvMaxTrackDurationMin(Number(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-stone-500 dark:text-stone-400">Max. Titel / Nutzer</span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={srvMaxTracksPerUser}
                    onChange={(e) => setSrvMaxTracksPerUser(Number(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-stone-500 dark:text-stone-400">Auto-Leave (Min)</span>
                  <input
                    type="number"
                    min={0}
                    max={240}
                    value={srvAutoDisconnectMin}
                    onChange={(e) => setSrvAutoDisconnectMin(Number(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-stone-500 dark:text-stone-400">
                    Command-Kanal (Live)
                  </span>
                  {selectedDiscoveredGuild?.textChannels &&
                  selectedDiscoveredGuild.textChannels.length > 0 ? (
                    <select
                      value={srvRequestChannelId}
                      onChange={(e) => setSrvRequestChannelId(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    >
                      <option value="">Alle Textkanäle erlaubt</option>
                      {srvRequestChannelId &&
                        !selectedDiscoveredGuild.textChannels.some(
                          (c) => c.id === srvRequestChannelId
                        ) && (
                          <option value={srvRequestChannelId}>ID: {srvRequestChannelId}</option>
                        )}
                      {selectedDiscoveredGuild.textChannels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          #{ch.name}
                          {ch.parentName ? ` (${ch.parentName})` : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      placeholder="Optional (alle Kanäle)"
                      value={srvRequestChannelId}
                      onChange={(e) => setSrvRequestChannelId(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                    />
                  )}
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-stone-500 dark:text-stone-400">Wort-Blacklist</span>
                  <input
                    type="text"
                    placeholder="wort1, wort2"
                    value={srvBlacklistText}
                    onChange={(e) => setSrvBlacklistText(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                  />
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowServerForm(false);
                  resetServerForm();
                }}
                className="px-3.5 py-2 rounded-lg border border-stone-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                Abbrechen
              </button>
              <button
                type="submit"
                disabled={savingServer}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{savingServer ? 'Speichere…' : 'Server in SQLite speichern'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Saved Server Cards Grid */}
        {servers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-stone-300 dark:border-white/[0.12] p-6 text-center text-xs text-stone-500">
            Noch keine Server-Profile angelegt. Klicke auf „Neuen Server hinzufügen“, um weitere
            Discord- oder TeamSpeak-3-Server zu verbinden.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {servers.map((srv) => {
              const busy = serverBusyId === srv.id;
              const editable = canEditServer(srv);
              const deletable = canDeleteServer(srv);
              const canSwitch = capabilities.canControlPlayback || Boolean(srv.myRole);
              return (
                <div
                  key={srv.id}
                  className={`rounded-xl border p-4 flex flex-col justify-between gap-4 transition-colors ${
                    srv.isActive
                      ? 'border-amber-500/60 bg-amber-500/[0.06] dark:bg-amber-500/[0.07]'
                      : 'border-stone-200/90 dark:border-white/[0.08] bg-[#F6F5F2]/60 dark:bg-[#08090C]/70'
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[11px] font-mono text-amber-600 dark:text-amber-400">
                          {srv.platform === 'discord' ? 'Discord' : 'TeamSpeak 3'}
                          {srv.isActive ? ' · Aktiv' : ''}
                          {srv.isPublic ? ' · Öffentlich' : ' · Privat'}
                        </p>
                        <h3 className="font-display text-sm font-semibold text-stone-900 dark:text-stone-100 truncate">
                          {srv.name}
                        </h3>
                      </div>
                      {(editable || deletable) && (
                        <div className="flex items-center gap-1 shrink-0">
                          {editable && (
                            <button
                              type="button"
                              onClick={() => openEditServer(srv)}
                              title="Server & Regeln bearbeiten"
                              className="p-1.5 rounded-lg text-stone-400 hover:text-stone-900 dark:hover:text-white hover:bg-stone-200/70 dark:hover:bg-white/[0.08] cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {deletable && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDeleteServer(srv)}
                              title="Entfernen"
                              className="p-1.5 rounded-lg text-stone-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="text-xs text-stone-500 dark:text-stone-400 space-y-1 font-mono">
                      {srv.platform === 'discord' ? (
                        <>
                          <p className="truncate">Voice: {srv.channelLabel || srv.voiceChannelId || '—'}</p>
                          <p className="truncate text-[11px]">Guild-ID: {srv.guildId || '—'}</p>
                          {(() => {
                            const matchedGuild = discordInspection?.guilds.find(
                              (g) => g.id === srv.guildId
                            );
                            const textChs = matchedGuild?.textChannels || [];
                            const activeCmdCh = textChs.find((c) => c.id === srv.requestChannelId);
                            return editable && textChs.length > 0 ? (
                              <div className="pt-1 font-sans">
                                <label className="block space-y-1">
                                  <span className="text-[11px] text-stone-500 dark:text-stone-400">
                                    Command-Kanal (live, kein Neustart)
                                  </span>
                                  <select
                                    disabled={busy}
                                    value={srv.requestChannelId || ''}
                                    onChange={(e) =>
                                      void handleQuickCommandChannel(srv, e.target.value)
                                    }
                                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219] text-stone-800 dark:text-stone-100 disabled:opacity-60"
                                  >
                                    <option value="">Alle Textkanäle erlaubt</option>
                                    {srv.requestChannelId && !activeCmdCh && (
                                      <option value={srv.requestChannelId}>
                                        ID: {srv.requestChannelId}
                                      </option>
                                    )}
                                    {textChs.map((ch) => (
                                      <option key={ch.id} value={ch.id}>
                                        #{ch.name}
                                        {ch.parentName ? ` (${ch.parentName})` : ''}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              </div>
                            ) : (
                              <p className="truncate text-[11px] text-amber-600 dark:text-amber-400">
                                Commands:{' '}
                                {srv.requestChannelId
                                  ? activeCmdCh
                                    ? `#${activeCmdCh.name}`
                                    : srv.requestChannelId
                                  : 'Alle Textkanäle'}
                              </p>
                            );
                          })()}
                          {(srv.adminDiscordRoleId || srv.djDiscordRoleId || srv.modDiscordRoleId) && (
                            <p className="truncate text-[11px] text-emerald-600 dark:text-emerald-400">
                              Rollen:{' '}
                              {[
                                srv.adminDiscordRoleId ? 'Admin' : '',
                                srv.djDiscordRoleId ? 'DJ' : '',
                                srv.modDiscordRoleId ? 'Mod' : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          )}
                        </>
                      ) : (
                        <>
                          <p className="truncate">
                            Host: {srv.ts3Host ? `${srv.ts3Host}:${srv.ts3ServerPort}` : '—'}
                          </p>
                          <p className="truncate text-[11px]">
                            Channel: {srv.channelLabel || srv.ts3ChannelId || '—'}
                          </p>
                          {srv.ts3AudioBotUrl && (
                            <p className="truncate text-[11px] text-emerald-600 dark:text-emerald-400">
                              API: {srv.ts3AudioBotUrl}
                            </p>
                          )}
                        </>
                      )}
                    </div>

                    <div className="pt-2 border-t border-stone-200/70 dark:border-white/[0.06] space-y-1 text-[11px] text-stone-500 dark:text-stone-400">
                      <p className="font-mono tabular-nums">
                        {srv.stay247 ? '24/7 aktiv' : `Auto-Leave ${srv.autoDisconnectMin ?? 10} Min`}
                        {' · '}
                        Max. {srv.maxVolume ?? 100}% Vol
                        {srv.djOnlyMode ? ' · DJ-Only' : ''}
                      </p>
                      <p className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1">
                          <Users className="w-3 h-3 text-amber-500" />
                          <span>
                            {srv.ownerCount ?? 0} Inhaber · {srv.adminCount ?? 0} Admins
                          </span>
                        </span>
                        {srv.myRole && (
                          <span className="text-amber-600 dark:text-amber-400 font-medium">
                            {SERVER_ROLE_LABELS[srv.myRole]}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  {canSwitch && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleActivateServer(srv)}
                      className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                        srv.isActive
                          ? 'bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40 hover:bg-emerald-600/25'
                          : 'bg-amber-600 hover:bg-amber-500 text-white'
                      }`}
                    >
                      <Power className="w-3.5 h-3.5" />
                      <span>
                        {busy
                          ? 'Verbinde…'
                          : srv.isActive
                          ? 'Neu verbinden'
                          : 'Aktivieren & Verbinden'}
                      </span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Live Connection Overview */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Discord Voice Bridge
            </h2>
            <span
              className={`text-xs font-medium ${
                state.discordBridge.connected || state.discordBridge.workerOnline
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {state.discordBridge.connected || state.discordBridge.workerOnline
                ? 'Verbunden'
                : 'Wartet auf SQLite-Token / Worker'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Identität: <span className="text-slate-800 dark:text-slate-200 font-medium">{state.discordBridge.botIdentity}</span>
            <br />
            Ziel: {discordServer} · {discordChannel}
          </p>
          <p className="text-[11px] font-mono text-slate-400">
            SQLite-Status:{' '}
            {sqliteConfig?.discord.tokenConfigured
              ? `Token verschlüsselt gespeichert (${sqliteConfig.discord.tokenHint})`
              : 'Kein Bot-Token in SQLite hinterlegt'}
          </p>
          {(sqliteConfig?.discord.clientId || discordInspection?.applicationId) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <a
                href={`https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(
                  discordInspection?.applicationId || sqliteConfig?.discord.clientId || ''
                )}&permissions=36703232&integration_type=0&scope=bot+applications.commands&disable_guild_select=false`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Bot einladen</span>
              </a>
              {capabilities.canControlPlayback && sqliteConfig?.discord.guildId && sqliteConfig?.discord.voiceChannelId && (
                <button
                  type="button"
                  disabled={joiningVoice}
                  onClick={async () => {
                    const token = await getIdToken();
                    if (!token) return;
                    setJoiningVoice(true);
                    try {
                      const resp = await fetch('/api/discord/voice', {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          Authorization: `Bearer ${token}`,
                        },
                        body: JSON.stringify({
                          action: discordInspection?.voiceConnected ? 'leave' : 'join',
                          guildId: sqliteConfig.discord.guildId,
                          voiceChannelId: sqliteConfig.discord.voiceChannelId,
                        }),
                      });
                      const data = (await resp.json()) as { ok?: boolean; error?: string };
                      if (!resp.ok) {
                        onNotify(data.error || 'Voice-Aktion fehlgeschlagen.', 'error');
                      } else {
                        onNotify(
                          discordInspection?.voiceConnected
                            ? 'Bot hat den Sprachkanal verlassen.'
                            : 'Bot ist dem Discord Sprachkanal beigetreten.'
                        );
                        const dcResp = await fetch('/api/discord/status', {
                          headers: { Authorization: `Bearer ${token}` },
                        });
                        if (dcResp.ok) {
                          const dcData = (await dcResp.json()) as { inspection?: DiscordInspection | null };
                          if (dcData.inspection) setDiscordInspection(dcData.inspection);
                        }
                      }
                    } finally {
                      setJoiningVoice(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>
                    {discordInspection?.voiceConnected ? 'Voice verlassen' : 'Voice beitreten'}
                  </span>
                </button>
              )}
              {capabilities.canControlPlayback && (
                <button
                  type="button"
                  disabled={joiningVoice}
                  onClick={async () => {
                    const token = await getIdToken();
                    if (!token) return;
                    const resp = await fetch('/api/discord/test-tone', {
                      method: 'POST',
                      headers: { Authorization: `Bearer ${token}` },
                    });
                    const data = (await resp.json()) as { ok?: boolean; error?: string };
                    if (!resp.ok) {
                      onNotify(data.error || 'Test-Ton fehlgeschlagen.', 'error');
                    } else {
                      onNotify('3-Sekunden Test-Ton wird jetzt im Discord-Sprachkanal abgespielt.');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 text-xs font-medium hover:bg-emerald-500/10 cursor-pointer"
                >
                  <span>Test-Ton senden</span>
                </button>
              )}
            </div>
          )}
        </section>

        <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              TeamSpeak 3 Bridge
            </h2>
            <span
              className={`text-xs font-medium ${
                state.ts3Bridge.connected || state.ts3Bridge.workerOnline
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {state.ts3Bridge.connected || state.ts3Bridge.workerOnline
                ? 'Verbunden'
                : 'Wartet auf TS3AudioBot / Worker'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Instanz: <span className="text-slate-800 dark:text-slate-200 font-medium">{state.ts3Bridge.botIdentity}</span>
            <br />
            Ziel: {ts3Server} · {ts3Channel}
          </p>
          <p className="text-[11px] font-mono text-slate-400">
            SQLite-Ziel:{' '}
            {sqliteConfig?.ts3.audiobotUrl || sqliteConfig?.ts3.host || 'Noch nicht in SQLite eingerichtet'}
          </p>
        </section>
      </div>

      {/* Operational Bot Configuration Form (Admin Editable) */}
      <form
        onSubmit={(e) => void handleSaveConfigs(e)}
        className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 space-y-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-200/90 dark:border-white/[0.08] pb-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Database className="w-4 h-4 text-amber-500" />
              Betriebs- & Kanal-Einstellungen (SQLite)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Alle Bot-Tokens, Zugangsdaten und Limits liegen verschlüsselt in{' '}
              <span className="font-mono">{sqliteConfig?.sqliteFile || 'data/sonoradeck.sqlite'}</span> — keine .env nötig.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {capabilities.canManageBotConfig && (
              <button
                type="button"
                onClick={onOpenSetup}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span>Einrichtungsassistent öffnen</span>
              </button>
            )}
            {capabilities.canManageBotConfig ? (
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{saving ? 'Speichere…' : 'In SQLite speichern'}</span>
              </button>
            ) : (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Nur Administratoren können Änderungen speichern
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Discord Fields */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Discord Ziel-Routing
            </h3>
            <label className="block space-y-1">
              <span className="text-xs text-slate-500 dark:text-slate-400">Bot-Anzeigename</span>
              <input
                type="text"
                disabled={!capabilities.canManageBotConfig}
                value={discordName}
                onChange={(e) => setDiscordName(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-slate-500 dark:text-slate-400">Server-Bezeichnung</span>
              <input
                type="text"
                disabled={!capabilities.canManageBotConfig}
                value={discordServer}
                onChange={(e) => setDiscordServer(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-slate-500 dark:text-slate-400">Standard-Sprachkanal</span>
              <input
                type="text"
                disabled={!capabilities.canManageBotConfig}
                value={discordChannel}
                onChange={(e) => setDiscordChannel(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
              />
            </label>
          </div>

          {/* TS3 Fields */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              TeamSpeak 3 Ziel-Routing
            </h3>
            <label className="block space-y-1">
              <span className="text-xs text-slate-500 dark:text-slate-400">TS3 Bot-Nickname</span>
              <input
                type="text"
                disabled={!capabilities.canManageBotConfig}
                value={ts3Name}
                onChange={(e) => setTs3Name(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-slate-500 dark:text-slate-400">TS3 Server-Bezeichnung</span>
              <input
                type="text"
                disabled={!capabilities.canManageBotConfig}
                value={ts3Server}
                onChange={(e) => setTs3Server(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-slate-500 dark:text-slate-400">Standard-Channel</span>
              <input
                type="text"
                disabled={!capabilities.canManageBotConfig}
                value={ts3Channel}
                onChange={(e) => setTs3Channel(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
              />
            </label>
          </div>
        </div>

        {/* Global Playback & Moderation Limits */}
        <div className="border-t border-stone-200/90 dark:border-white/[0.08] pt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <label className="block space-y-1">
            <span className="text-xs text-slate-500 dark:text-slate-400">Start-Lautstärke (%)</span>
            <input
              type="number"
              min={0}
              max={100}
              disabled={!capabilities.canManageBotConfig}
              value={defaultVolume}
              onChange={(e) => setDefaultVolume(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-slate-500 dark:text-slate-400">Max. Warteschlange</span>
            <input
              type="number"
              min={1}
              max={500}
              disabled={!capabilities.canManageBotConfig}
              value={maxQueueLength}
              onChange={(e) => setMaxQueueLength(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-slate-500 dark:text-slate-400">Vote-Skip Quote (0.1–1.0)</span>
            <input
              type="number"
              step={0.1}
              min={0.1}
              max={1}
              disabled={!capabilities.canManageBotConfig}
              value={voteSkipRatio}
              onChange={(e) => setVoteSkipRatio(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-slate-500 dark:text-slate-400">Auto-Disconnect (Min.)</span>
            <input
              type="number"
              min={0}
              max={120}
              disabled={!capabilities.canManageBotConfig}
              value={autoDisconnectMin}
              onChange={(e) => setAutoDisconnectMin(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] disabled:opacity-60"
            />
          </label>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-t border-stone-200/90 dark:border-white/[0.08] pt-4">
          <label className="inline-flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              disabled={!capabilities.canManageBotConfig}
              checked={allowListenerRequests}
              onChange={(e) => setAllowListenerRequests(e.target.checked)}
              className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
            />
            <span>Zuhörer dürfen Titel zur Warteschlange hinzufügen</span>
          </label>
        </div>

        <div className="space-y-2 border-t border-stone-200/90 dark:border-white/[0.08] pt-4">
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Freigegebene Medien-Quellen ({allowedPlatforms.length} aktiv)
          </span>
          <div className="flex flex-wrap gap-1.5">
            {ALL_PLATFORM_IDS.map((pid) => {
              const selected = allowedPlatforms.includes(pid);
              return (
                <button
                  key={pid}
                  type="button"
                  disabled={!capabilities.canManageBotConfig}
                  onClick={() => togglePlatform(pid)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-60 ${
                    selected
                      ? 'bg-amber-600 border-amber-600 text-white'
                      : 'border-stone-200/90 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {pid}
                </button>
              );
            })}
          </div>
        </div>
      </form>

      {/* Self-Host Discord + TS3 + yt-dlp Worker Bridge Export */}
      <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Server className="w-4 h-4 text-amber-500" />
              Self-Hosted Discord Voice & TS3 Audio-Worker (yt-dlp Pipeline)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Lade das vorkonfigurierte Node.js Worker-Skript herunter, um auf deinem eigenen Linux-Server
              oder PC echte Discord-Voice-Streams (Opus via @discordjs/voice) und TeamSpeak-3-Streams
              (via TS3AudioBot) für über 1.800 yt-dlp-Medien-Seiten direkt mit diesem Webinterface zu koppeln.
            </p>
          </div>
          {capabilities.canManageBotConfig && (
            <button
              type="button"
              onClick={() => void handleDownloadWorker()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Worker-Skript herunterladen</span>
            </button>
          )}
        </div>

        <div className="rounded-lg bg-slate-950 text-slate-200 p-4 font-mono text-xs overflow-x-auto space-y-1">
          <div className="flex items-center gap-2 text-amber-400 pb-1">
            <Terminal className="w-3.5 h-3.5" />
            <span>Startbefehl auf deinem Bot-Host</span>
          </div>
          <pre className="whitespace-pre-wrap break-all text-slate-300">
{`npm install ws discord.js@latest @discordjs/voice@latest @snazzah/davey @noble/ciphers opusscript prism-media
DISCORD_BOT_TOKEN="..." TS3_AUDIOBOT_URL="http://127.0.0.1:58913" BOT_WORKER_SECRET="..." node sonoradeck-bridge-worker.mjs`}
          </pre>
        </div>
      </section>
    </div>
  );
}
