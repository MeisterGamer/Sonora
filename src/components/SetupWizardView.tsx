import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Copy,
  Database,
  Download,
  ExternalLink,
  KeyRound,
  Link2,
  Play,
  Radio,
  RefreshCw,
  Save,
  Server,
  Shield,
  Sliders,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { MEDIA_PLATFORM_CATALOG, PUBLIC_RADIO_STATIONS } from '../lib/mediaPlatforms';
import {
  getCloudBackupStatus,
  restoreSettingsFromFirestore,
  syncSettingsToFirestore,
  type CloudSyncStatusResult,
} from '../lib/settingsCloudSync';
import type {
  BotRuntimeState,
  DiscordInspection,
  RoleCapabilities,
  SetupDiagnostics,
  SqliteSetupConfig,
} from '../types';

interface SetupWizardViewProps {
  state: BotRuntimeState;
  capabilities: RoleCapabilities;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onSetupSaved: (config: SqliteSetupConfig) => void;
  onFinishToDeck: () => void;
}

const STEPS = [
  { id: 1, title: 'System & SQLite', short: '1. System' },
  { id: 2, title: 'Discord Bot', short: '2. Discord' },
  { id: 3, title: 'TeamSpeak 3', short: '3. TS3' },
  { id: 4, title: 'Medien & Spotify API', short: '4. Medien' },
  { id: 5, title: 'Rollen & Starter', short: '5. Rollen' },
  { id: 6, title: 'Worker & Abschluss', short: '6. Abschluss' },
] as const;

const DISCORD_PERMISSIONS = [
  { bit: 1024n, label: 'Kanäle ansehen (View Channels)' },
  { bit: 2048n, label: 'Nachrichten senden (Send Messages)' },
  { bit: 1048576n, label: 'Sprachkanal beitreten (Connect)' },
  { bit: 2097152n, label: 'Sprechen / Audio senden (Speak)' },
  { bit: 33554432n, label: 'Sprachaktivierung (Use VAD)' },
] as const;

const ALL_PLATFORM_IDS = [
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

export function SetupWizardView({
  state,
  capabilities,
  onNotify,
  onSetupSaved,
  onFinishToDeck,
}: SetupWizardViewProps) {
  const { firebaseUser, isAuthenticated, profile, getIdToken, writeAuditLog } = useAuth();

  const [step, setStep] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [rechecking, setRechecking] = useState<boolean>(false);
  const [diagnostics, setDiagnostics] = useState<SetupDiagnostics | null>(null);
  const [config, setConfig] = useState<SqliteSetupConfig | null>(null);
  const [cloudStatus, setCloudStatus] = useState<CloudSyncStatusResult | null>(null);
  const [cloudBusy, setCloudBusy] = useState<'backup' | 'restore' | null>(null);

  // Step 1
  const [platformMode, setPlatformMode] = useState<'both' | 'discord' | 'ts3'>('both');

  // Step 2: Discord (stored in SQLite)
  const [discordEnabled, setDiscordEnabled] = useState(true);
  const [discordNickname, setDiscordNickname] = useState('SonoraDeck Discord');
  const [discordClientId, setDiscordClientId] = useState('');
  const [discordGuildId, setDiscordGuildId] = useState('');
  const [discordVoiceChannelId, setDiscordVoiceChannelId] = useState('');
  const [discordServerLabel, setDiscordServerLabel] = useState('Haupt-Discord-Server');
  const [discordChannelLabel, setDiscordChannelLabel] = useState('Musik-Lounge');
  const [discordBotTokenInput, setDiscordBotTokenInput] = useState('');
  const [clearDiscordToken, setClearDiscordToken] = useState(false);
  const [discordOAuthSecretInput, setDiscordOAuthSecretInput] = useState('');
  const [clearDiscordOAuthSecret, setClearDiscordOAuthSecret] = useState(false);
  const [discordConnecting, setDiscordConnecting] = useState(false);
  const [discordJoiningVoice, setDiscordJoiningVoice] = useState(false);
  const [discordInspection, setDiscordInspection] = useState<DiscordInspection | null>(null);
  const [selectedDiscordPermBits, setSelectedDiscordPermBits] = useState<bigint[]>([
    1024n,
    2048n,
    1048576n,
    2097152n,
    33554432n,
  ]);

  // Step 3: TeamSpeak 3 (stored in SQLite)
  const [ts3Enabled, setTs3Enabled] = useState(true);
  const [ts3Nickname, setTs3Nickname] = useState('SonoraDeck TS3');
  const [ts3Host, setTs3Host] = useState('');
  const [ts3ServerPort, setTs3ServerPort] = useState(9987);
  const [ts3QueryPort, setTs3QueryPort] = useState(10011);
  const [ts3Username, setTs3Username] = useState('serveradmin');
  const [ts3PasswordInput, setTs3PasswordInput] = useState('');
  const [clearTs3Password, setClearTs3Password] = useState(false);
  const [ts3ChannelId, setTs3ChannelId] = useState('');
  const [ts3AudiobotUrl, setTs3AudiobotUrl] = useState('');
  const [ts3ServerLabel, setTs3ServerLabel] = useState('TeamSpeak 3 Hauptserver');
  const [ts3ChannelLabel, setTs3ChannelLabel] = useState('Musik-Channel');

  // Step 4: Media, Spotify API & Limits (stored in SQLite)
  const [allowedPlatforms, setAllowedPlatforms] = useState<string[]>(ALL_PLATFORM_IDS);
  const [defaultVolume, setDefaultVolume] = useState(72);
  const [maxQueueLength, setMaxQueueLength] = useState(100);
  const [voteSkipRatio, setVoteSkipRatio] = useState(0.5);
  const [autoDisconnectMin, setAutoDisconnectMin] = useState(10);
  const [spotifyClientId, setSpotifyClientId] = useState('');
  const [spotifySecretInput, setSpotifySecretInput] = useState('');
  const [clearSpotifySecret, setClearSpotifySecret] = useState(false);

  // Live Media Resolver test
  const [testMediaUrl, setTestMediaUrl] = useState('https://www.youtube.com/watch?v=jfKfPfyJRdk');
  const [testingMedia, setTestingMedia] = useState(false);
  const [testMediaResult, setTestMediaResult] = useState<{
    title: string;
    artist: string;
    sourcePlatform: string;
    playbackMode: string;
  } | null>(null);

  // Step 5: Roles & Starter Playlist
  const [allowListenerRequests, setAllowListenerRequests] = useState(true);
  const [adminDiscordTag, setAdminDiscordTag] = useState(profile?.assignedDiscordTag || '');
  const [adminTs3Uid, setAdminTs3Uid] = useState(profile?.assignedTs3Uid || '');
  const [createStarterPlaylist, setCreateStarterPlaylist] = useState(false);

  // Step 6: Worker Secret (generated in SQLite)
  const [generatingSecret, setGeneratingSecret] = useState(false);
  const [generatedWorkerSecret, setGeneratedWorkerSecret] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const hydrateFromConfig = useCallback((cfg: SqliteSetupConfig) => {
    setConfig(cfg);
    setPlatformMode(cfg.platformMode);
    setDiscordEnabled(cfg.discord.enabled);
    setDiscordNickname(cfg.discord.botNickname);
    setDiscordClientId(cfg.discord.clientId);
    setDiscordGuildId(cfg.discord.guildId);
    setDiscordVoiceChannelId(cfg.discord.voiceChannelId);
    setDiscordServerLabel(cfg.discord.serverLabel);
    setDiscordChannelLabel(cfg.discord.channelLabel);

    setTs3Enabled(cfg.ts3.enabled);
    setTs3Nickname(cfg.ts3.botNickname);
    setTs3Host(cfg.ts3.host);
    setTs3ServerPort(cfg.ts3.serverPort);
    setTs3QueryPort(cfg.ts3.queryPort);
    setTs3Username(cfg.ts3.username);
    setTs3ChannelId(cfg.ts3.channelId);
    setTs3AudiobotUrl(cfg.ts3.audiobotUrl);
    setTs3ServerLabel(cfg.ts3.serverLabel);
    setTs3ChannelLabel(cfg.ts3.channelLabel);

    setDefaultVolume(cfg.media.defaultVolume);
    setMaxQueueLength(cfg.media.maxQueueLength);
    setVoteSkipRatio(cfg.media.voteSkipRatio);
    setAutoDisconnectMin(cfg.media.autoDisconnectMin);
    setAllowListenerRequests(cfg.media.allowListenerRequests);
    setAllowedPlatforms(
      cfg.media.allowedPlatforms.length > 0 ? cfg.media.allowedPlatforms : ALL_PLATFORM_IDS
    );
    setSpotifyClientId(cfg.media.spotifyClientId);
  }, []);

  useEffect(() => {
    setAdminDiscordTag(profile?.assignedDiscordTag || '');
    setAdminTs3Uid(profile?.assignedTs3Uid || '');
  }, [profile?.assignedDiscordTag, profile?.assignedTs3Uid]);

  const loadSetupData = useCallback(async () => {
    const token = await getIdToken();
    if (!token) return;
    setLoading(true);
    try {
      const [cfgRes, diagRes, discordRes] = await Promise.all([
        fetch('/api/setup/config', { headers: { Authorization: `Bearer ${token}` } }),
        fetch('/api/setup/diagnostics', { headers: { Authorization: `Bearer ${token}` } }),
        fetch('/api/discord/status', { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      if (cfgRes.ok) {
        const data = (await cfgRes.json()) as { config: SqliteSetupConfig };
        hydrateFromConfig(data.config);
        onSetupSaved(data.config);
      }
      if (diagRes.ok) {
        const data = (await diagRes.json()) as { diagnostics: SetupDiagnostics };
        setDiagnostics(data.diagnostics);
      }
      if (discordRes.ok) {
        const data = (await discordRes.json()) as {
          inspection?: DiscordInspection | null;
          config?: SqliteSetupConfig;
        };
        if (data.inspection) {
          setDiscordInspection(data.inspection);
          if (data.inspection.applicationId) {
            setDiscordClientId(data.inspection.applicationId);
          }
        }
        if (data.config) {
          hydrateFromConfig(data.config);
        }
      }
      if (firebaseUser?.emailVerified) {
        const st = await getCloudBackupStatus(firebaseUser);
        setCloudStatus(st);
      }
    } catch {
      onNotify('Einrichtungsdaten konnten nicht geladen werden.', 'error');
    } finally {
      setLoading(false);
    }
  }, [firebaseUser, getIdToken, hydrateFromConfig, onNotify, onSetupSaved]);

  const handleManualCloudBackup = async () => {
    if (!firebaseUser?.emailVerified) {
      onNotify('Bitte mit deinem verifizierten Google-Admin-Konto anmelden, um in die Cloud zu sichern.', 'error');
      return;
    }
    setCloudBusy('backup');
    try {
      const res = await syncSettingsToFirestore(firebaseUser, getIdToken);
      if (res.synced) {
        const st = await getCloudBackupStatus(firebaseUser);
        setCloudStatus(st);
        onNotify('Alle Einstellungen wurden dauerhaft in Firestore gesichert.');
      } else if (res.reason === 'local_not_configured') {
        onNotify('Noch keine konfigurierten Einstellungen zum Sichern vorhanden.', 'error');
      } else {
        onNotify('Cloud-Sicherung fehlgeschlagen.', 'error');
      }
    } finally {
      setCloudBusy(null);
    }
  };

  const handleManualCloudRestore = async () => {
    if (!firebaseUser?.emailVerified) {
      onNotify('Bitte mit deinem verifizierten Google-Admin-Konto anmelden.', 'error');
      return;
    }
    setCloudBusy('restore');
    try {
      const res = await restoreSettingsFromFirestore(firebaseUser, getIdToken, false);
      if (res.restored) {
        await loadSetupData();
        onNotify('Einstellungen erfolgreich aus der Firestore-Cloud wiederhergestellt.');
      } else if (res.reason === 'no_cloud_backup') {
        onNotify('Es ist noch keine Cloud-Sicherung in Firestore vorhanden.', 'error');
      } else {
        onNotify('Wiederherstellung aus der Cloud fehlgeschlagen.', 'error');
      }
    } finally {
      setCloudBusy(null);
    }
  };

  const handleConnectDiscordNow = async () => {
    const token = await getIdToken();
    if (!token) return;
    setDiscordConnecting(true);
    try {
      const resp = await fetch('/api/discord/connect', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(discordBotTokenInput.trim() ? { botToken: discordBotTokenInput.trim() } : {}),
          guildId: discordGuildId,
          voiceChannelId: discordVoiceChannelId,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        inspection?: DiscordInspection;
        config?: SqliteSetupConfig;
        diagnostics?: SetupDiagnostics;
      };
      if (!resp.ok) {
        onNotify(data.error || 'Discord-Verbindung fehlgeschlagen.', 'error');
        if (data.inspection) setDiscordInspection(data.inspection);
        return;
      }
      setDiscordBotTokenInput('');
      setClearDiscordToken(false);
      if (data.config) {
        hydrateFromConfig(data.config);
        onSetupSaved(data.config);
      }
      if (data.diagnostics) setDiagnostics(data.diagnostics);
      if (data.inspection) {
        setDiscordInspection(data.inspection);
        if (data.inspection.applicationId) {
          setDiscordClientId(data.inspection.applicationId);
        }
        if (data.inspection.guilds.length > 0 && !discordGuildId) {
          const firstGuild = data.inspection.guilds[0];
          setDiscordGuildId(firstGuild.id);
          setDiscordServerLabel(firstGuild.name);
          if (firstGuild.voiceChannels.length > 0) {
            setDiscordVoiceChannelId(firstGuild.voiceChannels[0].id);
            setDiscordChannelLabel(firstGuild.voiceChannels[0].name);
          }
        }
        onNotify(
          `Bot „${data.inspection.botUsername}“ ist online (${data.inspection.guilds.length} Server erkannt).`
        );
      }
      if (firebaseUser?.emailVerified) {
        void syncSettingsToFirestore(firebaseUser, getIdToken).then(async (res) => {
          if (res.synced) {
            setCloudStatus(await getCloudBackupStatus(firebaseUser));
          }
        });
      }
    } finally {
      setDiscordConnecting(false);
    }
  };

  const handleRefreshDiscordGuilds = async () => {
    const token = await getIdToken();
    if (!token) return;
    setDiscordConnecting(true);
    try {
      const resp = await fetch('/api/discord/status', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json()) as {
        configured?: boolean;
        inspection?: DiscordInspection | null;
      };
      if (data.inspection) {
        setDiscordInspection(data.inspection);
        if (data.inspection.applicationId) setDiscordClientId(data.inspection.applicationId);
        onNotify(`${data.inspection.guilds.length} Discord-Server gefunden.`);
      } else {
        onNotify('Bitte zuerst einen Bot-Token eingeben und verbinden.', 'error');
      }
    } finally {
      setDiscordConnecting(false);
    }
  };

  const handleDiscordVoice = async (action: 'join' | 'leave') => {
    const token = await getIdToken();
    if (!token) return;
    setDiscordJoiningVoice(true);
    try {
      const resp = await fetch('/api/discord/voice', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action,
          guildId: discordGuildId,
          voiceChannelId: discordVoiceChannelId,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        channelName?: string;
        guildName?: string;
      };
      if (!resp.ok) {
        onNotify(data.error || 'Voice-Steuerung fehlgeschlagen.', 'error');
      } else {
        onNotify(
          action === 'join'
            ? `Bot ist dem Sprachkanal „${data.channelName || discordChannelLabel}“ beigetreten.`
            : 'Bot hat den Discord Sprachkanal verlassen.'
        );
        await handleRefreshDiscordGuilds();
      }
    } finally {
      setDiscordJoiningVoice(false);
    }
  };

  useEffect(() => {
    void loadSetupData();
  }, [loadSetupData]);

  const handlePlatformModeChange = (mode: 'both' | 'discord' | 'ts3') => {
    setPlatformMode(mode);
    setDiscordEnabled(mode === 'both' || mode === 'discord');
    setTs3Enabled(mode === 'both' || mode === 'ts3');
  };

  const handleRecheck = async () => {
    if (!capabilities.canManageBotConfig) return;
    const token = await getIdToken();
    if (!token) return;
    setRechecking(true);
    try {
      const resp = await fetch('/api/setup/recheck', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json()) as { diagnostics?: SetupDiagnostics; error?: string };
      if (!resp.ok) {
        onNotify(data.error || 'Systemprüfung fehlgeschlagen.', 'error');
      } else if (data.diagnostics) {
        setDiagnostics(data.diagnostics);
        onNotify('Systemstatus und Bot-Verbindungen erfolgreich geprüft.');
      }
    } finally {
      setRechecking(false);
    }
  };

  const discordInviteUrl = useMemo(() => {
    const cleanId = (discordInspection?.applicationId || discordClientId).replace(/[^0-9]/g, '');
    if (cleanId.length < 16) return '';
    const bitmask = selectedDiscordPermBits.reduce((acc, b) => acc | b, 0n);
    const params = new URLSearchParams({
      client_id: cleanId,
      permissions: bitmask.toString(),
      integration_type: '0',
      scope: 'bot applications.commands',
      disable_guild_select: 'false',
    });
    const cleanGuild = discordGuildId.replace(/[^0-9]/g, '');
    if (cleanGuild.length >= 16) {
      params.set('guild_id', cleanGuild);
    }
    return `https://discord.com/oauth2/authorize?${params.toString()}`;
  }, [discordInspection?.applicationId, discordClientId, discordGuildId, selectedDiscordPermBits]);

  const selectedDiscordGuild = useMemo(
    () => discordInspection?.guilds.find((g) => g.id === discordGuildId) || null,
    [discordInspection?.guilds, discordGuildId]
  );

  const toggleDiscordPerm = (bit: bigint) => {
    setSelectedDiscordPermBits((prev) =>
      prev.includes(bit) ? prev.filter((b) => b !== bit) : [...prev, bit]
    );
  };

  const toggleAllowedPlatform = (id: string) => {
    setAllowedPlatforms((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
      onNotify('In die Zwischenablage kopiert.');
    } catch {
      onNotify('Kopieren fehlgeschlagen.', 'error');
    }
  };

  const handleTestMediaResolver = async () => {
    const trimmed = testMediaUrl.trim();
    if (!trimmed) return;
    const token = await getIdToken();
    if (!token) return;
    setTestingMedia(true);
    setTestMediaResult(null);
    try {
      const resp = await fetch('/api/media/resolve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await resp.json()) as {
        media?: { title: string; artist: string; sourcePlatform: string; playbackMode: string };
        error?: string;
      };
      if (!resp.ok || !data.media) {
        onNotify(data.error || 'URL konnte nicht aufgelöst werden.', 'error');
      } else {
        setTestMediaResult(data.media);
        onNotify(`Erkannt: ${data.media.title} (${data.media.sourcePlatform})`);
      }
    } finally {
      setTestingMedia(false);
    }
  };

  const handleGenerateWorkerSecret = async () => {
    if (!capabilities.canManageBotConfig) return;
    const token = await getIdToken();
    if (!token) return;
    setGeneratingSecret(true);
    try {
      const resp = await fetch('/api/setup/generate-worker-secret', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json()) as {
        secret?: string;
        config?: SqliteSetupConfig;
        diagnostics?: SetupDiagnostics;
        error?: string;
      };
      if (!resp.ok || !data.secret) {
        onNotify(data.error || 'Worker-Secret konnte nicht erzeugt werden.', 'error');
      } else {
        setGeneratedWorkerSecret(data.secret);
        if (data.config) {
          hydrateFromConfig(data.config);
          onSetupSaved(data.config);
        }
        if (data.diagnostics) setDiagnostics(data.diagnostics);
        onNotify('Neues Worker-Secret erzeugt und verschlüsselt in SQLite gespeichert.');
      }
    } finally {
      setGeneratingSecret(false);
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
    onNotify('Worker-Skript (sonoradeck-bridge-worker.mjs) heruntergeladen.');
  };

  const persistSetup = async (markCompleted: boolean) => {
    if (!capabilities.canManageBotConfig || !isAuthenticated) return;
    const token = await getIdToken();
    if (!token) return;
    setSaving(true);
    try {
      const cleanClientId = discordClientId.replace(/[^0-9]/g, '').slice(0, 32);
      const payload = {
        setupCompleted: markCompleted ? true : config?.setupCompleted ?? false,
        platformMode,
        discord: {
          enabled: discordEnabled,
          botNickname: discordNickname.trim() || 'SonoraDeck Discord',
          clientId: cleanClientId,
          guildId: discordGuildId.replace(/[^0-9]/g, '').slice(0, 32),
          voiceChannelId: discordVoiceChannelId.replace(/[^0-9]/g, '').slice(0, 32),
          serverLabel: discordServerLabel.trim() || 'Haupt-Discord-Server',
          channelLabel: discordChannelLabel.trim() || 'Musik-Lounge',
          ...(discordBotTokenInput.trim() ? { botToken: discordBotTokenInput.trim() } : {}),
          ...(clearDiscordToken ? { clearBotToken: true } : {}),
          ...(discordOAuthSecretInput.trim()
            ? { oauthClientSecret: discordOAuthSecretInput.trim() }
            : {}),
          ...(clearDiscordOAuthSecret ? { clearOAuthClientSecret: true } : {}),
        },
        ts3: {
          enabled: ts3Enabled,
          botNickname: ts3Nickname.trim() || 'SonoraDeck TS3',
          host: ts3Host.trim(),
          serverPort: Number(ts3ServerPort) || 9987,
          queryPort: Number(ts3QueryPort) || 10011,
          username: ts3Username.trim() || 'serveradmin',
          ...(ts3PasswordInput.trim() ? { password: ts3PasswordInput.trim() } : {}),
          ...(clearTs3Password ? { clearPassword: true } : {}),
          channelId: ts3ChannelId.trim(),
          audiobotUrl: ts3AudiobotUrl.trim(),
          serverLabel: ts3ServerLabel.trim() || 'TeamSpeak 3 Hauptserver',
          channelLabel: ts3ChannelLabel.trim() || 'Musik-Channel',
        },
        media: {
          defaultVolume: Math.max(0, Math.min(100, Number(defaultVolume))),
          maxQueueLength: Math.max(1, Math.min(500, Number(maxQueueLength))),
          voteSkipRatio: Math.max(0.1, Math.min(1, Number(voteSkipRatio))),
          autoDisconnectMin: Math.max(0, Math.min(120, Number(autoDisconnectMin))),
          allowListenerRequests,
          allowedPlatforms: allowedPlatforms.length > 0 ? allowedPlatforms : ALL_PLATFORM_IDS,
          spotifyClientId: spotifyClientId.trim(),
          ...(spotifySecretInput.trim() ? { spotifyClientSecret: spotifySecretInput.trim() } : {}),
          ...(clearSpotifySecret ? { clearSpotifySecret: true } : {}),
        },
      };

      const resp = await fetch('/api/setup/config', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      const data = (await resp.json()) as {
        ok?: boolean;
        config?: SqliteSetupConfig;
        diagnostics?: SetupDiagnostics;
        error?: string;
      };

      if (!resp.ok || !data.config) {
        onNotify(data.error || 'Speichern in SQLite fehlgeschlagen.', 'error');
        return;
      }

      // Reset transient secret inputs once saved into SQLite
      setDiscordBotTokenInput('');
      setClearDiscordToken(false);
      setDiscordOAuthSecretInput('');
      setClearDiscordOAuthSecret(false);
      setTs3PasswordInput('');
      setClearTs3Password(false);
      setSpotifySecretInput('');
      setClearSpotifySecret(false);

      hydrateFromConfig(data.config);
      onSetupSaved(data.config);
      if (data.diagnostics) setDiagnostics(data.diagnostics);

      // Sync non-secret operational settings to Firestore botConfigs when signed in with Firebase
      if (firebaseUser) try {
        const commonFs = {
          defaultVolume: data.config.media.defaultVolume,
          maxQueueLength: data.config.media.maxQueueLength,
          voteSkipRatio: data.config.media.voteSkipRatio,
          autoDisconnectMin: data.config.media.autoDisconnectMin,
          allowListenerRequests: data.config.media.allowListenerRequests,
          allowedPlatforms: data.config.media.allowedPlatforms.slice(0, 15),
          setupCompleted: data.config.setupCompleted,
          discordClientId: cleanClientId,
          updatedByUid: firebaseUser.uid,
          updatedAt: serverTimestamp(),
        };

        await Promise.all([
          setDoc(doc(db, 'botConfigs', 'discord'), {
            id: 'discord',
            platform: 'discord',
            botNickname: data.config.discord.botNickname.slice(0, 64),
            targetServerLabel: data.config.discord.serverLabel.slice(0, 120),
            targetChannelLabel: data.config.discord.channelLabel.slice(0, 120),
            enabled: data.config.discord.enabled,
            ...commonFs,
          }),
          setDoc(doc(db, 'botConfigs', 'ts3'), {
            id: 'ts3',
            platform: 'ts3',
            botNickname: data.config.ts3.botNickname.slice(0, 64),
            targetServerLabel: data.config.ts3.serverLabel.slice(0, 120),
            targetChannelLabel: data.config.ts3.channelLabel.slice(0, 120),
            enabled: data.config.ts3.enabled,
            ...commonFs,
          }),
          setDoc(doc(db, 'botConfigs', 'global'), {
            id: 'global',
            platform: 'global',
            botNickname: 'SonoraDeck Core',
            targetServerLabel: '',
            targetChannelLabel: '',
            enabled: true,
            ...commonFs,
          }),
        ]);

        // Update Admin's own Discord Handle / TS3 UID in Firestore user profile
        if (
          adminDiscordTag.trim() !== (profile?.assignedDiscordTag || '') ||
          adminTs3Uid.trim() !== (profile?.assignedTs3Uid || '')
        ) {
          await updateDoc(doc(db, 'users', firebaseUser.uid), {
            assignedDiscordTag: adminDiscordTag.trim().slice(0, 64),
            assignedTs3Uid: adminTs3Uid.trim().slice(0, 64),
            updatedAt: serverTimestamp(),
          });
        }

        // Optional Starter Playlist on final completion
        if (markCompleted && createStarterPlaylist) {
          const starterId = `pl_starter_${Date.now()}`;
          const starterTracks = PUBLIC_RADIO_STATIONS.slice(0, 4);
          await setDoc(doc(db, 'playlists', starterId), {
            id: starterId,
            name: 'Team Starter-Mix (24/7 Webradio)',
            description: 'Automatisch über den Einrichtungsassistenten angelegte Starter-Playlist.',
            ownerId: firebaseUser.uid,
            ownerName: (profile?.displayName || 'Admin').slice(0, 80),
            visibility: 'shared',
            platformScope: platformMode,
            trackCount: starterTracks.length,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          await Promise.all(
            starterTracks.map((station, index) => {
              const tid = `trk_${Date.now()}_${index}`;
              return setDoc(doc(db, 'playlists', starterId, 'tracks', tid), {
                id: tid,
                playlistId: starterId,
                ownerId: firebaseUser.uid,
                visibility: 'shared',
                title: station.title,
                artist: station.artist,
                url: station.url,
                sourcePlatform: 'radio',
                durationSec: 0,
                artworkUrl: station.artworkUrl,
                addedByUid: firebaseUser.uid,
                addedByName: (profile?.displayName || 'Admin').slice(0, 80),
                createdAt: serverTimestamp(),
              });
            })
          );
          setCreateStarterPlaylist(false);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'botConfigs');
      }

      if (firebaseUser?.emailVerified) {
        const cloudRes = await syncSettingsToFirestore(firebaseUser, getIdToken);
        if (cloudRes.synced) {
          setCloudStatus(await getCloudBackupStatus(firebaseUser));
        }
      }

      void writeAuditLog(
        markCompleted ? 'Einrichtungsassistent abgeschlossen' : 'SQLite-Konfiguration aktualisiert',
        `Modus: ${platformMode} · Discord ${data.config.discord.enabled ? 'an' : 'aus'} · TS3 ${data.config.ts3.enabled ? 'an' : 'aus'}`,
        platformMode
      );

      if (markCompleted) {
        onNotify('Einrichtung abgeschlossen und vollständig in SQLite gespeichert.');
        onFinishToDeck();
      } else {
        onNotify('Zwischenstand sicher in SQLite gespeichert.');
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-8 text-center">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Lade SQLite-Konfiguration und Systemdiagnose…
        </p>
      </div>
    );
  }

  // Read-only overview for non-admins
  if (!capabilities.canManageBotConfig) {
    return (
      <div className="space-y-6">
        <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                Einrichtungsstatus (Nur Lesezugriff)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Nur Administratoren können Bot-Tokens, SQLite-Zugangsdaten und Server-Einstellungen ändern.
              </p>
            </div>
            <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
              {config?.setupCompleted ? 'Abgeschlossen' : 'Ausstehend'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-t border-stone-200/90 dark:border-white/[0.08] pt-4 text-xs">
            <div className="space-y-1">
              <p className="text-slate-400">SQLite-Speicher</p>
              <p className="font-medium text-slate-800 dark:text-slate-200 font-mono">
                {diagnostics?.sqliteReady ? 'Aktiv' : 'Nicht bereit'} · {config?.sqliteFile}
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-slate-400">Discord Bot</p>
              <p className="font-medium text-slate-800 dark:text-slate-200">
                {state.discordBridge.botIdentity} · {config?.discord.serverLabel}
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-slate-400">TeamSpeak 3</p>
              <p className="font-medium text-slate-800 dark:text-slate-200">
                {state.ts3Bridge.botIdentity} · {config?.ts3.serverLabel}
              </p>
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Stepper */}
      <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100">
              Vollständiger Einrichtungsassistent
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Alle Bot-Tokens, TeamSpeak-Zugangsdaten, Spotify-API-Keys und Limits werden verschlüsselt in SQLite (<span className="font-mono">{config?.sqliteFile || 'data/sonoradeck.sqlite'}</span>) gespeichert — keine <span className="font-mono">.env</span> erforderlich.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void persistSetup(false)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Speichere…' : 'Zwischenstand sichern'}</span>
            </button>
          </div>
        </div>

        {/* Clickable 6-Step Progress Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 border-t border-stone-200/90 dark:border-white/[0.08] pt-4">
          {STEPS.map((item) => {
            const isActive = step === item.id;
            const isPast = step > item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStep(item.id)}
                className={`text-left px-3 py-2.5 rounded-lg border transition-colors cursor-pointer ${
                  isActive
                    ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : isPast
                    ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
                    : 'border-stone-200/90 dark:border-white/[0.08] text-slate-500 dark:text-slate-400 hover:bg-[#F6F5F2] dark:hover:bg-slate-800/40'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[11px] font-mono tabular-nums">
                  <span>Schritt {item.id}</span>
                  {isPast && <Check className="w-3.5 h-3.5" />}
                </div>
                <p className="text-xs font-semibold truncate mt-0.5">{item.title}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Step Content */}
      <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-6 space-y-6">
        {/* STEP 1: System & SQLite Diagnostics */}
        {step === 1 && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-200/90 dark:border-white/[0.08] pb-4">
              <div>
                <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Database className="w-4 h-4 text-amber-500" />
                  Schritt 1 · Systemprüfung & Plattform-Modus
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Prüfe die lokalen SQLite-Komponenten und wähle aus, welche Plattformen aktiv sein sollen.
                </p>
              </div>
              <button
                type="button"
                disabled={rechecking}
                onClick={() => void handleRecheck()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rechecking ? 'animate-spin' : ''}`} />
                <span>Systemstatus neu prüfen</span>
              </button>
            </div>

            {/* Live Checklist */}
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-stone-200/90 dark:border-white/[0.08] rounded-lg">
              {[
                {
                  label: 'SQLite Datenbank-Engine',
                  ok: Boolean(diagnostics?.sqliteReady),
                  detail: diagnostics?.sqliteFile || 'data/sonoradeck.sqlite (AES-256-GCM)',
                },
                {
                  label: 'Webserver & WebSocket-Sync',
                  ok: Boolean(diagnostics?.webServerOnline),
                  detail: diagnostics?.wsEndpoint || '/ws',
                },
                {
                  label: 'Firebase Rollen-Login',
                  ok: Boolean(diagnostics?.firebaseConfigured),
                  detail: 'Google Auth & RBAC-Regeln aktiv',
                },
                {
                  label: 'Discord Bot Verbindung',
                  ok: Boolean(diagnostics?.discordConnected || state.discordBridge.workerOnline),
                  detail: diagnostics?.discordBotIdentity || 'Token im nächsten Schritt hinterlegen',
                },
                {
                  label: 'TeamSpeak 3 Bridge',
                  ok: Boolean(diagnostics?.ts3Connected || state.ts3Bridge.workerOnline),
                  detail: diagnostics?.ts3Identity || 'TS3-Host oder TS3AudioBot in Schritt 3 hinterlegen',
                },
                {
                  label: 'Worker-Bridge Authentifizierung',
                  ok: Boolean(diagnostics?.workerSecretSet),
                  detail: diagnostics?.workerSecretSet
                    ? `Secret in SQLite gespeichert · ${diagnostics.connectedWorkers} Worker aktiv`
                    : 'Noch kein Worker-Secret in SQLite generiert',
                },
              ].map((row) => (
                <div
                  key={row.label}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5">
                    <p className="font-medium text-slate-900 dark:text-slate-100">{row.label}</p>
                    <p className="text-slate-500 dark:text-slate-400 font-mono text-[11px]">
                      {row.detail}
                    </p>
                  </div>
                  <span
                    className={`font-medium ${
                      row.ok
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {row.ok ? 'Bereit' : 'Konfiguration ausstehend'}
                  </span>
                </div>
              ))}
            </div>

            {/* Persistent Cloud Backup (Firestore) */}
            <div className="border border-stone-200/90 dark:border-white/[0.08] bg-[#F6F5F2]/70 dark:bg-[#0B0E14] rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <Cloud className="w-4 h-4 text-emerald-500" />
                    Dauerhafte Cloud-Sicherung (Firestore)
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed max-w-2xl">
                    Server, Channels, Commands, Rollen und Medien-Einstellungen werden automatisch in Firestore
                    gesichert und nach einem Server-Neustart beim Admin-Login selbstständig wiederhergestellt.
                    Geheime Tokens (<span className="font-mono">DISCORD_BOT_TOKEN</span>,{' '}
                    <span className="font-mono">DISCORD_CLIENT_SECRET</span>,{' '}
                    <span className="font-mono">SPOTIFY_CLIENT_SECRET</span>,{' '}
                    <span className="font-mono">TS3_PASSWORD</span>) bleiben am sichersten dauerhaft erhalten,
                    wenn du sie zusätzlich einmalig in AI Studio unter <strong>Settings → Secrets</strong> hinterlegst.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={cloudBusy !== null || !firebaseUser?.emailVerified}
                    onClick={() => void handleManualCloudBackup()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#131823] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{cloudBusy === 'backup' ? 'Sichere…' : 'Jetzt in Cloud sichern'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={cloudBusy !== null || !firebaseUser?.emailVerified || !cloudStatus?.exists}
                    onClick={() => void handleManualCloudRestore()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#131823] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{cloudBusy === 'restore' ? 'Stelle wieder her…' : 'Aus Cloud wiederherstellen'}</span>
                  </button>
                </div>
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 pt-2 border-t border-stone-200/80 dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                <span>
                  {cloudStatus?.exists
                    ? `Cloud-Backup aktiv · ${cloudStatus.serverCount} Server · ${cloudStatus.commandCount} Commands`
                    : firebaseUser?.emailVerified
                    ? 'Noch kein Cloud-Backup vorhanden – wird beim Speichern oder Klick automatisch erstellt.'
                    : 'Für Cloud-Sicherung bitte über Google-Admin-Login anmelden.'}
                </span>
                {cloudStatus?.updatedAtIso && (
                  <span>
                    Letzte Sicherung: {new Date(cloudStatus.updatedAtIso).toLocaleString('de-DE')}
                  </span>
                )}
              </div>
            </div>

            {/* Platform Mode Selection */}
            <div className="space-y-3">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Aktive Plattformen wählen
              </p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  {
                    id: 'both' as const,
                    title: 'Discord & TeamSpeak 3',
                    desc: 'Simultaner Betrieb mit synchroner Warteschlange auf beiden Plattformen.',
                  },
                  {
                    id: 'discord' as const,
                    title: 'Nur Discord',
                    desc: 'Fokussiert auf Discord-Sprachkanäle und Slash-Bot-Betrieb.',
                  },
                  {
                    id: 'ts3' as const,
                    title: 'Nur TeamSpeak 3',
                    desc: 'Direkte Anbindung an TeamSpeak 3 ServerQuery oder TS3AudioBot.',
                  },
                ].map((opt) => {
                  const selected = platformMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handlePlatformModeChange(opt.id)}
                      className={`text-left p-4 rounded-lg border transition-colors cursor-pointer ${
                        selected
                          ? 'border-amber-500 bg-amber-500/10'
                          : 'border-stone-200/90 dark:border-white/[0.08] hover:bg-[#F6F5F2] dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {opt.title}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: Discord Bot (SQLite) */}
        {step === 2 && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-200/90 dark:border-white/[0.08] pb-4">
              <div>
                <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Radio className="w-4 h-4 text-amber-500" />
                  Schritt 2 · Discord Bot einrichten (SQLite)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Bot-Token und IDs werden AES-256-GCM verschlüsselt in SQLite gespeichert und direkt gegen die Discord API geprüft.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={discordEnabled}
                  onChange={(e) => setDiscordEnabled(e.target.checked)}
                  className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span>Discord Ausgabe aktivieren</span>
              </label>
            </div>

            {/* Guided Setup Steps */}
            <div className="rounded-lg border border-stone-200/90 dark:border-white/[0.08] bg-[#F6F5F2] dark:bg-[#08090C] p-4 space-y-2 text-xs text-slate-600 dark:text-slate-300">
              <p className="font-semibold text-slate-900 dark:text-slate-100">
                Kurzanleitung (Discord Developer Portal)
              </p>
              <ol className="list-decimal list-inside space-y-1">
                <li>
                  Öffne{' '}
                  <a
                    href="https://discord.com/developers/applications"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-amber-600 dark:text-amber-400 underline inline-flex items-center gap-1"
                  >
                    discord.com/developers/applications
                    <ExternalLink className="w-3 h-3" />
                  </a>{' '}
                  → wähle deine App → <strong>Bot</strong> → <strong>Reset Token</strong> und kopiere den Token hier hinein.
                </li>
                <li>
                  Stelle im Tab <strong>Bot</strong> sicher, dass <strong>Requires OAuth2 Code Grant</strong> <u>ausgeschaltet</u> ist (sonst fügt Discord den Bot beim Einladen nicht zum Server hinzu).
                </li>
                <li>
                  Klicke auf <strong>„Token speichern & Bot online starten“</strong> — die Application ID wird automatisch erkannt und der Bot geht direkt online. Lade ihn anschließend mit <strong>„Bot einladen“</strong> auf deinen Server ein.
                </li>
              </ol>
            </div>

            {/* Primary Token + Instant Connect Bar */}
            <div className="rounded-lg border border-stone-200/90 dark:border-white/[0.08] p-4 space-y-3">
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex-1 min-w-[240px] block space-y-1">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    1. Discord Bot-Token (verschlüsselt in SQLite)
                  </span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      config?.discord.tokenConfigured
                        ? `Gespeichert (${config.discord.tokenHint}) — leer lassen zum Behalten`
                        : 'Bot-Token aus Discord Developer Portal einfügen…'
                    }
                    value={discordBotTokenInput}
                    onChange={(e) => {
                      setDiscordBotTokenInput(e.target.value);
                      if (e.target.value) setClearDiscordToken(false);
                    }}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>

                <button
                  type="button"
                  disabled={discordConnecting || (!discordBotTokenInput.trim() && !config?.discord.tokenConfigured)}
                  onClick={() => void handleConnectDiscordNow()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${discordConnecting ? 'animate-spin' : ''}`} />
                  <span>
                    {discordConnecting ? 'Verbinde Bot…' : 'Token speichern & Bot online starten'}
                  </span>
                </button>
              </div>

              {config?.discord.tokenConfigured && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span
                    className={
                      discordInspection?.gatewayConnected
                        ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                        : 'text-amber-600 dark:text-amber-400 font-medium'
                    }
                  >
                    {discordInspection?.valid
                      ? `${discordInspection.botUsername} · ${
                          discordInspection.gatewayConnected ? 'Online im Discord Gateway' : 'Token gültig'
                        } · ${discordInspection.guilds.length} Server verbunden`
                      : `Token gespeichert (${config.discord.tokenHint})`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setClearDiscordToken((prev) => !prev);
                      setDiscordBotTokenInput('');
                    }}
                    className="text-red-500 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{clearDiscordToken ? 'Wird beim Speichern gelöscht' : 'Token entfernen'}</span>
                  </button>
                </div>
              )}

              {/* Automatic OAuth2 Code Grant & Public Bot Diagnostics */}
              {discordInspection?.valid && discordInspection.botRequireCodeGrant && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                  <strong>Ursache gefunden:</strong> In deinem Discord Developer Portal ist unter{' '}
                  <strong>Bot → Authorization Flow</strong> die Option{' '}
                  <strong>„Requires OAuth2 Code Grant“</strong> aktiviert. Deaktiviere diese Option, speichere dort und klicke erneut auf „Bot einladen“ — sonst erscheint der Bot nicht auf dem Server.
                </div>
              )}
              {discordInspection?.valid && !discordInspection.botPublic && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-200">
                  Hinweis: <strong>Public Bot</strong> ist deaktiviert. Nur du als Besitzer der Discord-Application kannst den Bot auf Server einladen.
                </div>
              )}
            </div>

            {/* Live Discord Bot Invite Link Generator */}
            <div className="rounded-lg border border-stone-200/90 dark:border-white/[0.08] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Link2 className="w-4 h-4 text-amber-500" />
                  2. Bot auf Discord-Server einladen (Guild-Install)
                </h4>
                <span className="text-[11px] font-mono text-slate-400">
                  Client ID: {discordInspection?.applicationId || discordClientId || '—'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {DISCORD_PERMISSIONS.map((perm) => (
                  <label
                    key={perm.bit.toString()}
                    className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selectedDiscordPermBits.includes(perm.bit)}
                      onChange={() => toggleDiscordPerm(perm.bit)}
                      className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                    />
                    <span>{perm.label}</span>
                  </label>
                ))}
              </div>

              {discordInviteUrl ? (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={discordInviteUrl}
                    className="flex-1 min-w-[240px] px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] text-slate-700 dark:text-slate-200"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText('discord-invite', discordInviteUrl)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{copiedKey === 'discord-invite' ? 'Kopiert' : 'Kopieren'}</span>
                  </button>
                  <a
                    href={discordInviteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Bot einladen</span>
                  </a>
                  <button
                    type="button"
                    disabled={discordConnecting}
                    onClick={() => void handleRefreshDiscordGuilds()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${discordConnecting ? 'animate-spin' : ''}`} />
                    <span>Serverliste prüfen</span>
                  </button>
                </div>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Speichere oben deinen Bot-Token (oder gib unten manuell deine Application ID ein), damit der exakte Server-Einladungslink erzeugt wird.
                </p>
              )}

              {/* Live Joined Servers & Voice Channel Picker */}
              {discordInspection?.valid && (
                <div className="border-t border-stone-200/90 dark:border-white/[0.08] pt-3 space-y-3">
                  {discordInspection.guilds.length === 0 ? (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      Der Bot ist aktuell noch auf <strong>0 Servern</strong>. Klicke oben auf <strong>„Bot einladen“</strong>, wähle im Discord-Fenster deinen Server aus, bestätige mit „Autorisieren“ und klicke anschließend auf <strong>„Serverliste prüfen“</strong>.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <label className="block space-y-1">
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            3. Verbundenen Discord-Server wählen ({discordInspection.guilds.length} gefunden)
                          </span>
                          <select
                            value={discordGuildId}
                            onChange={(e) => {
                              const gid = e.target.value;
                              setDiscordGuildId(gid);
                              const g = discordInspection.guilds.find((x) => x.id === gid);
                              if (g) {
                                setDiscordServerLabel(g.name);
                                if (g.voiceChannels.length > 0) {
                                  setDiscordVoiceChannelId(g.voiceChannels[0].id);
                                  setDiscordChannelLabel(g.voiceChannels[0].name);
                                } else {
                                  setDiscordVoiceChannelId('');
                                }
                              }
                            }}
                            className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                          >
                            <option value="">— Server auswählen —</option>
                            {discordInspection.guilds.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name} ({g.voiceChannels.length} Sprachkanäle)
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="block space-y-1">
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            Sprachkanal (Voice Channel)
                          </span>
                          <select
                            value={discordVoiceChannelId}
                            onChange={(e) => {
                              const cid = e.target.value;
                              setDiscordVoiceChannelId(cid);
                              const ch = selectedDiscordGuild?.voiceChannels.find((x) => x.id === cid);
                              if (ch) setDiscordChannelLabel(ch.name);
                            }}
                            className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                          >
                            <option value="">— Sprachkanal wählen —</option>
                            {(selectedDiscordGuild?.voiceChannels || []).map((ch) => (
                              <option key={ch.id} value={ch.id}>
                                {ch.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={discordJoiningVoice || !discordGuildId || !discordVoiceChannelId}
                          onClick={() => void handleDiscordVoice('join')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                          <span>
                            {discordJoiningVoice ? 'Trete bei…' : 'Voice-Channel jetzt beitreten'}
                          </span>
                        </button>
                        {discordInspection.voiceConnected && (
                          <button
                            type="button"
                            disabled={discordJoiningVoice}
                            onClick={() => void handleDiscordVoice('leave')}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <VolumeX className="w-3.5 h-3.5" />
                            <span>Voice verlassen</span>
                          </button>
                        )}
                        {discordInspection.voiceConnected && (
                          <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                            Aktiv im Kanal: {discordInspection.activeGuildName} · {discordInspection.activeVoiceChannelName}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Manual IDs & Display Labels */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Application / Client ID (wird per Token automatisch ausgefüllt)
                </span>
                <input
                  type="text"
                  placeholder="z. B. 1234567890123456789"
                  value={discordClientId}
                  onChange={(e) => setDiscordClientId(e.target.value.replace(/[^0-9]/g, '').slice(0, 32))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">Bot-Anzeigename</span>
                <input
                  type="text"
                  value={discordNickname}
                  onChange={(e) => setDiscordNickname(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>
            </div>

            {/* Discord OAuth2 Login ("Mit Discord anmelden") */}
            <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/[0.04] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-indigo-500" />
                    Anmeldung mit Discord (OAuth2)
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Hinterlege das OAuth2 Client Secret aus dem Discord Developer Portal (Tab „OAuth2“ → Client Secret) und füge die Callback-URL dort unter „Redirects“ hinzu.
                  </p>
                </div>
                <span
                  className={`text-[11px] font-semibold ${
                    config?.discord.oauthSecretConfigured
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {config?.discord.oauthSecretConfigured ? 'OAuth2 Secret aktiv' : 'Noch nicht hinterlegt'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Discord OAuth2 Client Secret (verschlüsselt in SQLite)
                  </span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={discordOAuthSecretInput}
                    onChange={(e) => {
                      setDiscordOAuthSecretInput(e.target.value);
                      if (e.target.value) setClearDiscordOAuthSecret(false);
                    }}
                    placeholder={
                      config?.discord.oauthSecretConfigured
                        ? 'Gespeichert — leer lassen zum Behalten'
                        : 'Client Secret aus Discord OAuth2 einfügen…'
                    }
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>

                <div className="space-y-1">
                  <span className="text-xs text-slate-500 dark:text-slate-400 block">
                    OAuth2 Redirect / Callback-URL (in Discord eintragen)
                  </span>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] truncate">
                      {`${window.location.origin}/auth/discord/callback`}
                    </code>
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          'discord-oauth-cb',
                          `${window.location.origin}/auth/discord/callback`
                        )
                      }
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                    >
                      {copiedKey === 'discord-oauth-cb' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>Kopieren</span>
                    </button>
                  </div>
                </div>
              </div>

              {config?.discord.oauthSecretConfigured && (
                <label className="inline-flex items-center gap-2 text-[11px] text-slate-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clearDiscordOAuthSecret}
                    onChange={(e) => setClearDiscordOAuthSecret(e.target.checked)}
                  />
                  <span>Gespeichertes OAuth2 Client Secret entfernen</span>
                </label>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">Guild ID (Server-ID)</span>
                <input
                  type="text"
                  placeholder="Optional · wird oben automatisch gewählt"
                  value={discordGuildId}
                  onChange={(e) => setDiscordGuildId(e.target.value.replace(/[^0-9]/g, '').slice(0, 32))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">Voice-Channel-ID</span>
                <input
                  type="text"
                  placeholder="Optional · wird oben automatisch gewählt"
                  value={discordVoiceChannelId}
                  onChange={(e) =>
                    setDiscordVoiceChannelId(e.target.value.replace(/[^0-9]/g, '').slice(0, 32))
                  }
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>
            </div>
          </div>
        )}

        {/* STEP 3: TeamSpeak 3 (SQLite) */}
        {step === 3 && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-200/90 dark:border-white/[0.08] pb-4">
              <div>
                <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Server className="w-4 h-4 text-amber-500" />
                  Schritt 3 · TeamSpeak 3 & TS3AudioBot (SQLite)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Verbinde deinen TeamSpeak-3-Server über TS3AudioBot HTTP-API oder ServerQuery. Passwörter werden verschlüsselt in SQLite gesichert.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ts3Enabled}
                  onChange={(e) => setTs3Enabled(e.target.checked)}
                  className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span>TeamSpeak 3 Ausgabe aktivieren</span>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">TS3 Server Host / IP</span>
                <input
                  type="text"
                  placeholder="z. B. ts.deinserver.de"
                  value={ts3Host}
                  onChange={(e) => setTs3Host(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs text-slate-500 dark:text-slate-400">Voice-Port</span>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={ts3ServerPort}
                    onChange={(e) => setTs3ServerPort(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-slate-500 dark:text-slate-400">ServerQuery-Port</span>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={ts3QueryPort}
                    onChange={(e) => setTs3QueryPort(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">ServerQuery Benutzername</span>
                <input
                  type="text"
                  value={ts3Username}
                  onChange={(e) => setTs3Username(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  ServerQuery Passwort (verschlüsselt in SQLite)
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    config?.ts3.passwordConfigured
                      ? 'Passwort gespeichert — leer lassen zum Behalten'
                      : 'Optionales Query-Passwort'
                  }
                  value={ts3PasswordInput}
                  onChange={(e) => {
                    setTs3PasswordInput(e.target.value);
                    if (e.target.value) setClearTs3Password(false);
                  }}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
                {config?.ts3.passwordConfigured && (
                  <div className="flex items-center justify-between pt-1 text-[11px]">
                    <span className="text-emerald-600 dark:text-emerald-400">
                      Passwort in SQLite gespeichert
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setClearTs3Password((prev) => !prev);
                        setTs3PasswordInput('');
                      }}
                      className="text-red-500 hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>{clearTs3Password ? 'Wird gelöscht' : 'Entfernen'}</span>
                    </button>
                  </div>
                )}
              </label>

              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  TS3AudioBot HTTP-API URL (empfohlen)
                </span>
                <input
                  type="url"
                  placeholder="https://ts3audiobot.deine-domain.de"
                  value={ts3AudiobotUrl}
                  onChange={(e) => setTs3AudiobotUrl(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">Ziel-Channel-ID</span>
                <input
                  type="text"
                  placeholder="z. B. 42"
                  value={ts3ChannelId}
                  onChange={(e) => setTs3ChannelId(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">TS3 Bot-Nickname</span>
                <input
                  type="text"
                  value={ts3Nickname}
                  onChange={(e) => setTs3Nickname(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs text-slate-500 dark:text-slate-400">Server-Label</span>
                  <input
                    type="text"
                    value={ts3ServerLabel}
                    onChange={(e) => setTs3ServerLabel(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-slate-500 dark:text-slate-400">Channel-Label</span>
                  <input
                    type="text"
                    value={ts3ChannelLabel}
                    onChange={(e) => setTs3ChannelLabel(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>
              </div>
            </div>
          </div>
        )}

        {/* STEP 4: Media Sites, Spotify API & Limits */}
        {step === 4 && (
          <div className="space-y-6">
            <div className="border-b border-stone-200/90 dark:border-white/[0.08] pb-4">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Sliders className="w-4 h-4 text-amber-500" />
                Schritt 4 · Medien-Plattformen, Spotify Web API & Limits
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Steuere erlaubte Medien-Quellen, hinterlege optional deine Spotify API Zugangsdaten in SQLite und teste den Medien-Resolver live.
              </p>
            </div>

            {/* Allowed Platforms */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Freigegebene Plattformen ({allowedPlatforms.length} von {ALL_PLATFORM_IDS.length})
              </p>
              <div className="flex flex-wrap gap-2">
                {ALL_PLATFORM_IDS.map((pid) => {
                  const active = allowedPlatforms.includes(pid);
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => toggleAllowedPlatform(pid)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                        active
                          ? 'bg-amber-600 border-amber-600 text-white'
                          : 'border-stone-200/90 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {pid}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-slate-400">
                Unterstützt {MEDIA_PLATFORM_CATALOG.length} native Plattform-Kategorien + über 1.800 Webseiten via yt-dlp Worker-Bridge.
              </p>
            </div>

            {/* Optional Spotify API Credentials (SQLite) */}
            <div className="border-t border-stone-200/90 dark:border-white/[0.08] pt-5 space-y-3">
              <div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Spotify Browser API (Optional · SQLite)
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Für native Spotify-Track-, Album- und Playlist-Suche im Medien-Browser. Ohne Schlüssel nutzt der Spotify-Browser automatisch einen freien Musik-Katalog mit Hörproben.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <label className="block space-y-1">
                  <span className="text-xs text-slate-500 dark:text-slate-400">Spotify Client ID</span>
                  <input
                    type="text"
                    placeholder="Optional · aus developer.spotify.com"
                    value={spotifyClientId}
                    onChange={(e) => setSpotifyClientId(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Spotify Client Secret (verschlüsselt in SQLite)
                  </span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      config?.media.spotifySecretConfigured
                        ? 'Gespeichert — leer lassen zum Behalten'
                        : 'Optionales Client Secret'
                    }
                    value={spotifySecretInput}
                    onChange={(e) => {
                      setSpotifySecretInput(e.target.value);
                      if (e.target.value) setClearSpotifySecret(false);
                    }}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                  {config?.media.spotifySecretConfigured && (
                    <div className="flex items-center justify-between pt-1 text-[11px]">
                      <span className="text-emerald-600 dark:text-emerald-400">
                        Spotify Secret in SQLite aktiv
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setClearSpotifySecret((prev) => !prev);
                          setSpotifySecretInput('');
                        }}
                        className="text-red-500 hover:underline cursor-pointer"
                      >
                        {clearSpotifySecret ? 'Wird gelöscht' : 'Entfernen'}
                      </button>
                    </div>
                  )}
                </label>
              </div>
            </div>

            {/* Live Resolver Tester */}
            <div className="border-t border-stone-200/90 dark:border-white/[0.08] pt-5 space-y-3">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Live Medien-Resolver testen
              </p>
              <div className="flex flex-wrap gap-2">
                <input
                  type="url"
                  value={testMediaUrl}
                  onChange={(e) => setTestMediaUrl(e.target.value)}
                  placeholder="Beliebige YouTube-, SoundCloud-, Spotify- oder Radio-URL…"
                  className="flex-1 min-w-[240px] px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
                <button
                  type="button"
                  disabled={testingMedia}
                  onClick={() => void handleTestMediaResolver()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{testingMedia ? 'Prüfe…' : 'URL testen'}</span>
                </button>
              </div>
              {testMediaResult && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400">
                  Aufgelöst: <strong>{testMediaResult.title}</strong> · {testMediaResult.artist} · Quelle:{' '}
                  <span className="font-mono">{testMediaResult.sourcePlatform}</span> ({testMediaResult.playbackMode})
                </p>
              )}
            </div>

            {/* Playback Limits */}
            <div className="border-t border-stone-200/90 dark:border-white/[0.08] pt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Start-Lautstärke ({defaultVolume}%)
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={defaultVolume}
                  onChange={(e) => setDefaultVolume(Number(e.target.value))}
                  className="w-full accent-amber-500"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">Max. Warteschlange</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={maxQueueLength}
                  onChange={(e) => setMaxQueueLength(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">Vote-Skip Quote</span>
                <input
                  type="number"
                  step={0.1}
                  min={0.1}
                  max={1}
                  value={voteSkipRatio}
                  onChange={(e) => setVoteSkipRatio(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">Auto-Disconnect (Min.)</span>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={autoDisconnectMin}
                  onChange={(e) => setAutoDisconnectMin(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>
            </div>
          </div>
        )}

        {/* STEP 5: Roles & Starter Content */}
        {step === 5 && (
          <div className="space-y-6">
            <div className="border-b border-stone-200/90 dark:border-white/[0.08] pb-4">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Shield className="w-4 h-4 text-amber-500" />
                Schritt 5 · Rollen-Regeln, Konto-Zuordnung & Starter-Playlist
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Hinterlege dein Discord-Handle und deine TS3-UID und lege fest, ob Zuhörer eigene Wünsche & Uploads (bis 2 GB) einreichen dürfen.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Dein Discord-Handle (für Admin-Zuordnung)
                </span>
                <input
                  type="text"
                  placeholder="z. B. benutzername"
                  value={adminDiscordTag}
                  onChange={(e) => setAdminDiscordTag(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Deine TeamSpeak 3 UID (eindeutige ID)
                </span>
                <input
                  type="text"
                  placeholder="z. B. xYz123AbC456="
                  value={adminTs3Uid}
                  onChange={(e) => setAdminTs3Uid(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>
            </div>

            <div className="space-y-3 border-t border-stone-200/90 dark:border-white/[0.08] pt-4">
              <label className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowListenerRequests}
                  onChange={(e) => setAllowListenerRequests(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span>
                  <strong>Zuhörer-Freigabe:</strong> Zuhörer dürfen Titel zur Warteschlange hinzufügen und Audiodateien (max. 2 GB) hochladen.
                </span>
              </label>

              <label className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createStarterPlaylist}
                  onChange={(e) => setCreateStarterPlaylist(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span>
                  <strong>Team Starter-Playlist anlegen:</strong> Beim Abschließen automatisch eine gemeinsame Playlist mit 4 sofort spielbaren 24/7 Webradio-Streams anlegen.
                </span>
              </label>
            </div>
          </div>
        )}

        {/* STEP 6: Worker Secret & Final Summary */}
        {step === 6 && (
          <div className="space-y-6">
            <div className="border-b border-stone-200/90 dark:border-white/[0.08] pb-4">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-amber-500" />
                Schritt 6 · Worker-Bridge & Einrichtung abschließen
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Erzeuge optional ein Worker-Secret in SQLite für deinen lokalen Discord/TS3/yt-dlp Audio-Worker und schließe die Einrichtung ab.
              </p>
            </div>

            {/* Worker Secret Generation */}
            <div className="rounded-lg border border-stone-200/90 dark:border-white/[0.08] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Worker-Bridge Secret (SQLite)
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {config?.media.workerSecretConfigured
                      ? `Aktiv in SQLite gespeichert (${config.media.workerSecretHint})`
                      : 'Noch kein Worker-Secret erzeugt.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={generatingSecret}
                    onClick={() => void handleGenerateWorkerSecret()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>
                      {generatingSecret ? 'Erzeuge…' : 'Worker-Secret in SQLite erzeugen'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadWorker()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Worker-Skript (.mjs)</span>
                  </button>
                </div>
              </div>

              {generatedWorkerSecret && (
                <div className="rounded-lg bg-slate-950 text-slate-100 p-3 space-y-2">
                  <p className="text-[11px] text-amber-400">
                    Einmalige Anzeige — jetzt kopieren (wird verschlüsselt in SQLite gespeichert):
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 text-xs font-mono break-all text-emerald-300">
                      {generatedWorkerSecret}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyText('worker-secret', generatedWorkerSecret)}
                      className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-white shrink-0 cursor-pointer"
                    >
                      {copiedKey === 'worker-secret' ? 'Kopiert' : 'Kopieren'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Summary Table */}
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-stone-200/90 dark:border-white/[0.08] rounded-lg text-xs">
              <div className="px-4 py-2.5 flex justify-between gap-4">
                <span className="text-slate-500">Speicherort</span>
                <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                  SQLite · {config?.sqliteFile || 'data/sonoradeck.sqlite'}
                </span>
              </div>
              <div className="px-4 py-2.5 flex justify-between gap-4">
                <span className="text-slate-500">Plattform-Modus</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {platformMode === 'both'
                    ? 'Discord & TeamSpeak 3'
                    : platformMode === 'discord'
                    ? 'Nur Discord'
                    : 'Nur TeamSpeak 3'}
                </span>
              </div>
              <div className="px-4 py-2.5 flex justify-between gap-4">
                <span className="text-slate-500">Discord Bot</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {discordEnabled ? 'Aktiv' : 'Deaktiviert'} ·{' '}
                  {discordBotTokenInput.trim() || (config?.discord.tokenConfigured && !clearDiscordToken)
                    ? 'Token gesetzt'
                    : 'Kein Token'}
                </span>
              </div>
              <div className="px-4 py-2.5 flex justify-between gap-4">
                <span className="text-slate-500">TeamSpeak 3</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {ts3Enabled ? 'Aktiv' : 'Deaktiviert'} ·{' '}
                  {ts3AudiobotUrl.trim() || ts3Host.trim() || 'Kein Ziel eingetragen'}
                </span>
              </div>
              <div className="px-4 py-2.5 flex justify-between gap-4">
                <span className="text-slate-500">Spotify Web API</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {spotifyClientId.trim() &&
                  (spotifySecretInput.trim() || (config?.media.spotifySecretConfigured && !clearSpotifySecret))
                    ? 'Konfiguriert (Native Spotify Suche)'
                    : 'Standard (Freier Katalog + Embeds)'}
                </span>
              </div>
              <div className="px-4 py-2.5 flex justify-between gap-4">
                <span className="text-slate-500">Upload-Limit & Medien</span>
                <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                  Max. 2 GB / Datei · {allowedPlatforms.length} Plattformen · Queue {maxQueueLength}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Footer Navigation */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-200/90 dark:border-white/[0.08] pt-5">
          <button
            type="button"
            disabled={step === 1}
            onClick={() => setStep((s) => Math.max(1, s - 1))}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Zurück</span>
          </button>

          <div className="flex items-center gap-2">
            {step < 6 ? (
              <button
                type="button"
                onClick={() => setStep((s) => Math.min(6, s + 1))}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium cursor-pointer"
              >
                <span>Weiter</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => void persistSetup(true)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {saving ? 'Speichere in SQLite…' : 'In SQLite speichern & Einrichtung abschließen'}
                </span>
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
