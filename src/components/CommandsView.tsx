import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Hash,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { STUDIO_ASSETS } from '../lib/mediaPlatforms';
import { syncSettingsToFirestore } from '../lib/settingsCloudSync';
import type {
  AudioFilter,
  BotCommandConfig,
  CommandCategory,
  CustomCommandAction,
  DiscordInspection,
  ManagedServer,
  RoleCapabilities,
  UserRole,
} from '../types';

interface CommandsViewProps {
  capabilities: RoleCapabilities;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

interface ConsoleEntry {
  id: string;
  input: string;
  output: string;
  ok: boolean;
  at: string;
}

const ALL_ROLES: Array<{ id: UserRole; label: string }> = [
  { id: 'admin', label: 'Admin' },
  { id: 'dj', label: 'DJ' },
  { id: 'moderator', label: 'Mod' },
  { id: 'user', label: 'User' },
  { id: 'listener', label: 'Zuhörer' },
];

const CATEGORY_TABS: Array<{ id: 'all' | CommandCategory; label: string }> = [
  { id: 'all', label: 'Alle' },
  { id: 'playback', label: 'Wiedergabe' },
  { id: 'queue', label: 'Warteschlange' },
  { id: 'audio', label: 'Audio' },
  { id: 'voice', label: 'Voice' },
  { id: 'info', label: 'Info' },
  { id: 'custom', label: 'Eigene' },
];

const DSP_FILTERS: AudioFilter[] = ['flat', 'bassboost', 'nightcore', 'vocal', 'vaporwave', 'radio'];

export function CommandsView({ capabilities, onNotify }: CommandsViewProps) {
  const { firebaseUser, getIdToken, writeAuditLog, accessInfo } = useAuth();
  const [commands, setCommands] = useState<BotCommandConfig[]>([]);
  const [servers, setServers] = useState<ManagedServer[]>([]);
  const [discordInspection, setDiscordInspection] = useState<DiscordInspection | null>(null);
  const [savingChannelServerId, setSavingChannelServerId] = useState<string | null>(null);
  const [manualChannelDrafts, setManualChannelDrafts] = useState<Record<string, string>>({});
  const [refreshingChannels, setRefreshingChannels] = useState(false);
  const [loading, setLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<'all' | CommandCategory>('all');
  const [syncingDiscord, setSyncingDiscord] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingDiscordRolesId, setEditingDiscordRolesId] = useState<string | null>(null);
  const [discordRolesDraft, setDiscordRolesDraft] = useState('');

  // Live Command Tester state
  const [consoleInput, setConsoleInput] = useState('/nowplaying');
  const [executing, setExecuting] = useState(false);
  const [consoleLog, setConsoleLog] = useState<ConsoleEntry[]>([]);

  // Custom Command Creation Form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newAction, setNewAction] = useState<CustomCommandAction>('reply');
  const [newPayload, setNewPayload] = useState('');
  const [newCooldown, setNewCooldown] = useState(3);
  const [newRoles, setNewRoles] = useState<UserRole[]>(['admin', 'dj', 'moderator', 'listener']);
  const [newPlatforms, setNewPlatforms] = useState<Array<'discord' | 'ts3' | 'web'>>([
    'discord',
    'ts3',
    'web',
  ]);
  const [newDiscordRoleIds, setNewDiscordRoleIds] = useState('');

  const loadCommands = useCallback(async () => {
    const token = await getIdToken();
    if (!token) return;
    try {
      const [cmdResp, srvResp, dcResp] = await Promise.all([
        fetch('/api/commands', { headers: { Authorization: `Bearer ${token}` } }),
        fetch('/api/servers', { headers: { Authorization: `Bearer ${token}` } }),
        fetch('/api/discord/status', { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      if (cmdResp.ok) {
        const data = (await cmdResp.json()) as { commands: BotCommandConfig[] };
        setCommands(data.commands || []);
      }
      if (srvResp.ok) {
        const data = (await srvResp.json()) as { servers?: ManagedServer[] };
        setServers(data.servers || []);
      }
      if (dcResp.ok) {
        const data = (await dcResp.json()) as { inspection?: DiscordInspection | null };
        if (data.inspection) setDiscordInspection(data.inspection);
      }
    } finally {
      setLoading(false);
    }
  }, [getIdToken]);

  useEffect(() => {
    void loadCommands();
  }, [loadCommands]);

  const canManageServerChannel = (srv: ManagedServer) =>
    capabilities.canManageBotConfig ||
    Boolean(accessInfo?.isGlobalOwner) ||
    srv.myRole === 'owner' ||
    srv.myRole === 'admin';

  const handleRefreshDiscordChannels = async () => {
    const token = await getIdToken();
    if (!token) return;
    setRefreshingChannels(true);
    try {
      const [srvResp, dcResp] = await Promise.all([
        fetch('/api/servers', { headers: { Authorization: `Bearer ${token}` } }),
        fetch('/api/discord/status', { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      if (srvResp.ok) {
        const data = (await srvResp.json()) as { servers?: ManagedServer[] };
        setServers(data.servers || []);
      }
      if (dcResp.ok) {
        const data = (await dcResp.json()) as { inspection?: DiscordInspection | null };
        if (data.inspection) setDiscordInspection(data.inspection);
      }
      onNotify('Discord-Textkanäle aktualisiert.');
    } finally {
      setRefreshingChannels(false);
    }
  };

  const handleSetCommandChannel = async (srv: ManagedServer, channelId: string) => {
    if (!canManageServerChannel(srv)) return;
    const token = await getIdToken();
    if (!token) return;
    setSavingChannelServerId(srv.id);
    try {
      const resp = await fetch(`/api/servers/${encodeURIComponent(srv.id)}/command-channel`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ channelId: channelId.trim() }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        servers?: ManagedServer[];
        message?: string;
        channelName?: string;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        onNotify(data.error || 'Command-Kanal konnte nicht gespeichert werden.', 'error');
        return;
      }
      if (data.servers) setServers(data.servers);
      setManualChannelDrafts((prev) => ({ ...prev, [srv.id]: channelId.trim() }));
      onNotify(
        data.message ||
          (channelId.trim()
            ? `Command-Kanal für „${srv.name}“ live festgelegt (ohne Bot-Neustart).`
            : `Alle Textkanäle für „${srv.name}“ freigegeben (ohne Bot-Neustart).`)
      );
      void writeAuditLog(
        'Command-Kanal live geändert',
        `${srv.name}: ${channelId.trim() ? `#${data.channelName || channelId.trim()}` : 'Alle Textkanäle'}`,
        'discord'
      );
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
    } finally {
      setSavingChannelServerId(null);
    }
  };

  const handleUpdateCommand = async (
    cmd: BotCommandConfig,
    patch: Partial<{
      enabled: boolean;
      allowedRoles: UserRole[];
      allowedDiscordRoleIds: string[];
      cooldownSec: number;
      platforms: Array<'discord' | 'ts3' | 'web'>;
    }>
  ) => {
    if (!capabilities.canManageBotConfig) return;
    const token = await getIdToken();
    if (!token) return;
    setBusyId(cmd.id);
    try {
      const resp = await fetch(`/api/commands/${encodeURIComponent(cmd.id)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(patch),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        commands?: BotCommandConfig[];
        error?: string;
      };
      if (!resp.ok) {
        onNotify(data.error || 'Command konnte nicht gespeichert werden.', 'error');
        return;
      }
      if (data.commands) setCommands(data.commands);
      onNotify(`Berechtigungen für /${cmd.name} gespeichert.`);
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
    } finally {
      setBusyId(null);
    }
  };

  const toggleRoleOnCommand = (cmd: BotCommandConfig, role: UserRole) => {
    if (!capabilities.canManageBotConfig) return;
    if (role === 'admin' && cmd.allowedRoles.includes('admin')) {
      onNotify('Administratoren behalten immer Zugriff auf Commands.');
      return;
    }
    const next = cmd.allowedRoles.includes(role)
      ? cmd.allowedRoles.filter((r) => r !== role)
      : [...cmd.allowedRoles, role];
    void handleUpdateCommand(cmd, { allowedRoles: next.length > 0 ? next : ['admin'] });
  };

  const handleSyncDiscord = async () => {
    if (!capabilities.canManageBotConfig) return;
    const token = await getIdToken();
    if (!token) return;
    setSyncingDiscord(true);
    try {
      const resp = await fetch('/api/commands/sync-discord', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        syncedGuilds?: number;
        commandCount?: number;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        onNotify(data.error || 'Discord-Synchronisierung fehlgeschlagen.', 'error');
        return;
      }
      onNotify(
        `${data.commandCount || 0} Slash-Commands sofort auf ${data.syncedGuilds || 0} Discord-Server(n) registriert.`
      );
      void writeAuditLog(
        'Discord Slash-Commands synchronisiert',
        `${data.commandCount || 0} Commands auf ${data.syncedGuilds || 0} Servern`,
        'discord'
      );
    } finally {
      setSyncingDiscord(false);
    }
  };

  const handleCreateCustomCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!capabilities.canManageBotConfig) return;
    const token = await getIdToken();
    if (!token) return;
    setCreating(true);
    try {
      const discordIds = newDiscordRoleIds
        .split(/[\s,;]+/)
        .map((s) => s.replace(/[^0-9]/g, ''))
        .filter((s) => s.length >= 16);

      const resp = await fetch('/api/commands', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: newName,
          description: newDesc || `Eigener Command /${newName}`,
          customAction: newAction,
          customPayload: newAction === 'set_filter' ? newPayload || 'bassboost' : newPayload,
          cooldownSec: Number(newCooldown) || 0,
          allowedRoles: newRoles.length > 0 ? newRoles : ['admin'],
          allowedDiscordRoleIds: discordIds,
          platforms: newPlatforms.length > 0 ? newPlatforms : ['discord', 'web'],
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        command?: BotCommandConfig;
        commands?: BotCommandConfig[];
        error?: string;
      };
      if (!resp.ok) {
        onNotify(data.error || 'Command konnte nicht erstellt werden.', 'error');
        return;
      }
      if (data.commands) setCommands(data.commands);
      onNotify(
        `Command /${data.command?.name || newName} in SQLite erstellt. Klicke „Auf Discord synchronisieren“, um ihn live in Discord verfügbar zu machen.`
      );
      void writeAuditLog('Eigener Command erstellt', `/${data.command?.name || newName}`, 'both');
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
      setNewName('');
      setNewDesc('');
      setNewPayload('');
      setNewDiscordRoleIds('');
      setShowCreateForm(false);
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteCustomCommand = async (cmd: BotCommandConfig) => {
    if (!capabilities.canManageBotConfig || cmd.isBuiltin) return;
    const token = await getIdToken();
    if (!token) return;
    setBusyId(cmd.id);
    try {
      const resp = await fetch(`/api/commands/${encodeURIComponent(cmd.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json()) as { ok?: boolean; commands?: BotCommandConfig[]; error?: string };
      if (!resp.ok) {
        onNotify(data.error || 'Command konnte nicht gelöscht werden.', 'error');
        return;
      }
      if (data.commands) setCommands(data.commands);
      onNotify(`Eigener Command /${cmd.name} entfernt.`);
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRunCommand = async (overrideInput?: string) => {
    const input = (overrideInput ?? consoleInput).trim();
    if (!input) return;
    const token = await getIdToken();
    if (!token) return;
    setExecuting(true);
    try {
      const resp = await fetch('/api/commands/execute', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ input }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
        commands?: BotCommandConfig[];
      };
      if (data.commands) setCommands(data.commands);
      const entry: ConsoleEntry = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        input,
        output: resp.ok ? data.message || 'Ausgeführt.' : data.error || 'Fehlgeschlagen.',
        ok: resp.ok,
        at: new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      };
      setConsoleLog((prev) => [entry, ...prev.slice(0, 11)]);
      if (!resp.ok) {
        onNotify(entry.output, 'error');
      } else {
        onNotify(entry.output);
      }
    } finally {
      setExecuting(false);
    }
  };

  const filteredCommands =
    categoryFilter === 'all'
      ? commands
      : commands.filter((c) => c.category === categoryFilter);

  const activeCount = commands.filter((c) => c.enabled).length;
  const customCount = commands.filter((c) => !c.isBuiltin).length;

  return (
    <div className="space-y-6">
      {/* Editorial Studio Header Banner */}
      <section className="relative rounded-2xl overflow-hidden border border-stone-200/90 dark:border-white/[0.08] bg-[#0B0D12]">
        <img
          src={STUDIO_ASSETS.clubTechnoCover}
          alt="SonoraDeck Bot Commands und Rechtemanagement"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-40"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#08090C]/95 via-[#08090C]/85 to-[#08090C]/45" />
        <div className="relative z-10 p-6 flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <p className="text-xs font-mono text-amber-400">
              Discord Slash-Commands · TeamSpeak 3 · Granulares Rollen- & Rechtemanagement
            </p>
            <h2 className="font-display text-2xl font-bold text-white leading-tight">
              Bot-Commands & Rechte-Matrix
            </h2>
            <p className="text-xs text-stone-300 leading-relaxed">
              Lege für jeden Musik-Befehl exakt fest, welche Rollen (Admin, DJ, Moderator, Zuhörer)
              oder Discord-Rollen-IDs ihn ausführen dürfen, erstelle eigene Commands und synchronisiere
              sie direkt auf alle verbundenen Discord-Server.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="px-3.5 py-2 rounded-xl bg-white/10 backdrop-blur-md border border-white/15 text-xs text-white font-mono tabular-nums">
              {activeCount} / {commands.length} aktiv · {customCount} eigene
            </div>
            {capabilities.canManageBotConfig && (
              <>
                <button
                  type="button"
                  onClick={() => setShowCreateForm((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold backdrop-blur-md border border-white/20 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Eigener Command</span>
                </button>
                <button
                  type="button"
                  disabled={syncingDiscord}
                  onClick={() => void handleSyncDiscord()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingDiscord ? 'animate-spin' : ''}`} />
                  <span>{syncingDiscord ? 'Synchronisiere…' : 'Auf Discord synchronisieren'}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Live Command-Kanal Panel (Hot-Update without Bot Restart) */}
      {servers.some((s) => s.platform === 'discord') && (
        <section className="rounded-2xl border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
                <Hash className="w-4 h-4 text-amber-500" />
                <span>Command-Kanal festlegen (Live · ohne Bot-Neustart)</span>
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400">
                Wähle pro Discord-Server einen festen Textkanal für Bot-Commands. Änderungen gelten sofort im
                laufenden Betrieb — ohne Reset, ohne Trennung und ohne Musik-Unterbrechung. Admins &amp; Inhaber
                können den Kanal auch direkt in Discord mit <span className="font-mono text-amber-600 dark:text-amber-400">/setchannel</span> wechseln.
              </p>
            </div>
            <button
              type="button"
              disabled={refreshingChannels}
              onClick={() => void handleRefreshDiscordChannels()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200/90 dark:border-white/[0.1] text-xs font-medium text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-white/[0.05] cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingChannels ? 'animate-spin' : ''}`} />
              <span>Kanäle neu laden</span>
            </button>
          </div>

          <div className="divide-y divide-stone-200/80 dark:divide-white/[0.06] rounded-xl border border-stone-200/80 dark:border-white/[0.08] overflow-hidden">
            {servers
              .filter((s) => s.platform === 'discord')
              .map((srv) => {
                const guild = discordInspection?.guilds.find((g) => g.id === srv.guildId) || null;
                const textChannels = guild?.textChannels || [];
                const editable = canManageServerChannel(srv);
                const savingThis = savingChannelServerId === srv.id;
                const currentCh = textChannels.find((c) => c.id === srv.requestChannelId);
                const draftVal =
                  manualChannelDrafts[srv.id] !== undefined
                    ? manualChannelDrafts[srv.id]
                    : srv.requestChannelId || '';

                return (
                  <div
                    key={srv.id}
                    className="p-3.5 bg-[#F6F5F2]/50 dark:bg-[#08090C]/60 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-stone-900 dark:text-stone-100 truncate">
                          {srv.name}
                        </span>
                        {srv.isActive && (
                          <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                            · Aktiv
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-stone-500 dark:text-stone-400 font-mono">
                        Aktuell:{' '}
                        {srv.requestChannelId ? (
                          <span className="text-amber-600 dark:text-amber-400 font-semibold">
                            {currentCh ? `#${currentCh.name}` : `Kanal-ID ${srv.requestChannelId}`}
                          </span>
                        ) : (
                          <span className="text-stone-600 dark:text-stone-300">
                            Alle Textkanäle erlaubt
                          </span>
                        )}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {textChannels.length > 0 ? (
                        <select
                          disabled={!editable || savingThis}
                          value={srv.requestChannelId || ''}
                          onChange={(e) => void handleSetCommandChannel(srv, e.target.value)}
                          aria-label={`Command-Kanal für ${srv.name}`}
                          className="min-w-[230px] px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219] text-stone-900 dark:text-stone-100 disabled:opacity-60"
                        >
                          <option value="">Alle Textkanäle erlaubt</option>
                          {srv.requestChannelId && !currentCh && (
                            <option value={srv.requestChannelId}>
                              Gespeicherte ID ({srv.requestChannelId})
                            </option>
                          )}
                          {textChannels.map((ch) => (
                            <option key={ch.id} value={ch.id}>
                              #{ch.name}
                              {ch.parentName ? ` (${ch.parentName})` : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            disabled={!editable || savingThis}
                            placeholder="Discord Textkanal-ID (leer = alle)"
                            value={draftVal}
                            onChange={(e) =>
                              setManualChannelDrafts((prev) => ({
                                ...prev,
                                [srv.id]: e.target.value,
                              }))
                            }
                            className="w-56 px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219] disabled:opacity-60"
                          />
                          {editable && (
                            <button
                              type="button"
                              disabled={savingThis}
                              onClick={() => void handleSetCommandChannel(srv, draftVal)}
                              className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                            >
                              {savingThis ? '…' : 'Speichern'}
                            </button>
                          )}
                        </div>
                      )}

                      {editable && srv.requestChannelId && (
                        <button
                          type="button"
                          disabled={savingThis}
                          onClick={() => void handleSetCommandChannel(srv, '')}
                          className="px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-white/[0.06] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          Alle Kanäle
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        </section>
      )}

      {/* Custom Command Builder (Admin Only) */}
      {capabilities.canManageBotConfig && showCreateForm && (
        <form
          onSubmit={(e) => void handleCreateCustomCommand(e)}
          className="rounded-2xl border border-amber-500/35 bg-white dark:bg-[#0F1219] p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-stone-200/80 dark:border-white/[0.08] pb-3">
            <div>
              <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100">
                Neuen eigenen Command erstellen
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400">
                Wird dauerhaft in SQLite gespeichert und bei Synchronisierung als Discord Slash-Command verfügbar.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="block space-y-1">
              <span className="text-xs text-stone-500 dark:text-stone-400">Command-Name (ohne /)</span>
              <input
                type="text"
                required
                placeholder="z. B. chillradio oder regeln"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
              />
            </label>
            <label className="block space-y-1 md:col-span-2">
              <span className="text-xs text-stone-500 dark:text-stone-400">Beschreibung (erscheint in Discord)</span>
              <input
                type="text"
                required
                placeholder="Kurze Erklärung, was der Befehl ausführt"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="block space-y-1">
              <span className="text-xs text-stone-500 dark:text-stone-400">Aktionstyp</span>
              <select
                value={newAction}
                onChange={(e) => {
                  const val = e.target.value as CustomCommandAction;
                  setNewAction(val);
                  if (val === 'set_filter' && !DSP_FILTERS.includes(newPayload as AudioFilter)) {
                    setNewPayload('bassboost');
                  }
                }}
                className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
              >
                <option value="reply">Text-Antwort senden</option>
                <option value="play_url">Audio-URL / Radio abspielen</option>
                <option value="set_filter">Audio-DSP Filter setzen</option>
              </select>
            </label>

            <label className="block space-y-1 md:col-span-2">
              <span className="text-xs text-stone-500 dark:text-stone-400">
                {newAction === 'reply'
                  ? 'Antwort-Nachricht'
                  : newAction === 'play_url'
                  ? 'Direkte Audio- / Stream- / YouTube-URL'
                  : 'Ziel-Audio-Filter'}
              </span>
              {newAction === 'set_filter' ? (
                <select
                  value={newPayload || 'bassboost'}
                  onChange={(e) => setNewPayload(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                >
                  {DSP_FILTERS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={newAction === 'play_url' ? 'url' : 'text'}
                  required
                  placeholder={
                    newAction === 'play_url'
                      ? 'https://streams.fluxfm.de/Chillhop/mp3-320/streams.fluxfm.de/'
                      : 'Willkommen auf unserem Musik-Server!'
                  }
                  value={newPayload}
                  onChange={(e) => setNewPayload(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              )}
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <span className="text-xs text-stone-500 dark:text-stone-400 block">Erlaubte Rollen</span>
              <div className="flex flex-wrap gap-1.5">
                {ALL_ROLES.map((r) => {
                  const active = newRoles.includes(r.id);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() =>
                        setNewRoles((prev) =>
                          prev.includes(r.id)
                            ? prev.length > 1
                              ? prev.filter((x) => x !== r.id)
                              : prev
                            : [...prev, r.id]
                        )
                      }
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium border cursor-pointer ${
                        active
                          ? 'bg-amber-600 border-amber-600 text-white'
                          : 'border-stone-200 dark:border-slate-700 text-stone-500'
                      }`}
                    >
                      {r.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-xs text-stone-500 dark:text-stone-400">
                Optionale Discord-Rollen-IDs (kommagetrennt)
              </span>
              <input
                type="text"
                placeholder="z. B. 123456789012345678"
                value={newDiscordRoleIds}
                onChange={(e) => setNewDiscordRoleIds(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs text-stone-500 dark:text-stone-400">Cooldown (Sek.)</span>
                <input
                  type="number"
                  min={0}
                  max={300}
                  value={newCooldown}
                  onChange={(e) => setNewCooldown(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </label>
              <div className="space-y-1">
                <span className="text-xs text-stone-500 dark:text-stone-400 block">Plattformen</span>
                <div className="flex flex-wrap gap-1">
                  {(['discord', 'ts3', 'web'] as const).map((plat) => {
                    const active = newPlatforms.includes(plat);
                    return (
                      <button
                        key={plat}
                        type="button"
                        onClick={() =>
                          setNewPlatforms((prev) =>
                            prev.includes(plat)
                              ? prev.length > 1
                                ? prev.filter((p) => p !== plat)
                                : prev
                              : [...prev, plat]
                          )
                        }
                        className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer ${
                          active
                            ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 border-transparent'
                            : 'border-stone-200 dark:border-slate-700 text-stone-500'
                        }`}
                      >
                        {plat}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="px-3.5 py-2 rounded-lg border border-stone-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{creating ? 'Speichere…' : 'Command speichern'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Live Command Console / Tester */}
      <section className="rounded-2xl border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-amber-500" />
            <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100">
              Live Command-Konsole
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {['/nowplaying', '/queue', '/radio chillhop', '/volume 70', '/filter bassboost'].map(
              (sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => {
                    setConsoleInput(sample);
                    void handleRunCommand(sample);
                  }}
                  className="px-2.5 py-1 rounded-lg border border-stone-200/90 dark:border-white/[0.08] hover:border-amber-500/50 text-[11px] font-mono text-stone-600 dark:text-stone-300 cursor-pointer"
                >
                  {sample}
                </button>
              )
            )}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRunCommand();
          }}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <input
            type="text"
            value={consoleInput}
            onChange={(e) => setConsoleInput(e.target.value)}
            placeholder="/play <URL oder Song>, /radio chillhop, /volume 60, /skip …"
            className="flex-1 px-3.5 py-2.5 rounded-xl border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] font-mono text-sm text-stone-900 dark:text-stone-100"
          />
          <button
            type="submit"
            disabled={executing}
            className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{executing ? 'Führe aus…' : 'Ausführen'}</span>
          </button>
        </form>

        {consoleLog.length > 0 && (
          <div className="rounded-xl bg-[#08090C] border border-white/[0.07] p-3.5 font-mono text-xs space-y-2 max-h-48 overflow-y-auto">
            {consoleLog.map((entry) => (
              <div key={entry.id} className="space-y-0.5">
                <div className="flex items-center justify-between text-stone-400">
                  <span className="text-amber-400">{entry.input}</span>
                  <span className="text-[10px] tabular-nums">{entry.at}</span>
                </div>
                <p
                  className={`whitespace-pre-wrap ${
                    entry.ok ? 'text-emerald-300' : 'text-red-400'
                  }`}
                >
                  {entry.output}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Command & Role Permission Matrix */}
      <section className="rounded-2xl border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] overflow-hidden">
        <div className="p-5 border-b border-stone-200/80 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-500" />
              Befehls- & Berechtigungsmatrix
            </h3>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
              Jeder Klick speichert sofort in SQLite und gilt serverseitig für Webinterface & Discord Slash-Commands.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  categoryFilter === tab.id
                    ? 'bg-amber-600 text-white'
                    : 'text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-white/[0.05]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-stone-500">Lade Commands aus SQLite…</div>
        ) : (
          <div className="divide-y divide-stone-200/80 dark:divide-white/[0.06]">
            {filteredCommands.map((cmd) => {
              const isBusy = busyId === cmd.id;
              const editingIds = editingDiscordRolesId === cmd.id;
              return (
                <div
                  key={cmd.id}
                  className={`p-4 lg:px-5 flex flex-col gap-3 transition-opacity ${
                    cmd.enabled ? '' : 'opacity-55'
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    {/* Command Title & Meta */}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-amber-600 dark:text-amber-400">
                          /{cmd.name}
                        </span>
                        <span className="text-[11px] text-stone-400">
                          {cmd.isBuiltin ? 'Standard' : `Eigen · ${cmd.customAction}`}
                        </span>
                        <span className="text-[11px] text-stone-400">·</span>
                        <span className="text-[11px] font-mono text-stone-400">
                          {cmd.platforms.join(' · ')}
                        </span>
                        <span className="text-[11px] text-stone-400">·</span>
                        <span className="text-[11px] font-mono tabular-nums text-stone-400">
                          {cmd.usageCount}× genutzt
                        </span>
                      </div>
                      <p className="text-xs text-stone-600 dark:text-stone-300">
                        {cmd.description}
                      </p>
                      {!cmd.isBuiltin && cmd.customPayload && (
                        <p className="text-[11px] font-mono text-stone-400 truncate max-w-xl">
                          Ziel: {cmd.customPayload}
                        </p>
                      )}
                    </div>

                    {/* Interactive Role Matrix + Cooldown + Enable/Delete */}
                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <div className="flex items-center gap-1">
                        {ALL_ROLES.map((r) => {
                          const allowed = cmd.allowedRoles.includes(r.id);
                          return (
                            <button
                              key={r.id}
                              type="button"
                              disabled={!capabilities.canManageBotConfig || isBusy}
                              onClick={() => toggleRoleOnCommand(cmd, r.id)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer disabled:cursor-default ${
                                allowed
                                  ? 'bg-amber-600/15 border-amber-500/45 text-amber-700 dark:text-amber-300'
                                  : 'border-stone-200/80 dark:border-white/[0.08] text-stone-400 hover:text-stone-600 dark:hover:text-stone-200'
                              }`}
                            >
                              {r.label}
                            </button>
                          );
                        })}
                      </div>

                      {capabilities.canManageBotConfig && (
                        <>
                          <label className="inline-flex items-center gap-1 text-[11px] text-stone-500">
                            <input
                              type="number"
                              min={0}
                              max={300}
                              disabled={isBusy}
                              defaultValue={cmd.cooldownSec}
                              onBlur={(e) => {
                                const nextVal = Math.max(0, Math.min(300, Number(e.target.value) || 0));
                                if (nextVal !== cmd.cooldownSec) {
                                  void handleUpdateCommand(cmd, { cooldownSec: nextVal });
                                }
                              }}
                              className="w-14 px-2 py-1 rounded-lg border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] font-mono text-xs tabular-nums text-stone-800 dark:text-stone-200"
                            />
                            <span>s</span>
                          </label>

                          <button
                            type="button"
                            onClick={() => {
                              if (editingIds) {
                                setEditingDiscordRolesId(null);
                              } else {
                                setEditingDiscordRolesId(cmd.id);
                                setDiscordRolesDraft(cmd.allowedDiscordRoleIds.join(', '));
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg border border-stone-200/90 dark:border-white/[0.1] text-[11px] font-medium text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-white/[0.05] cursor-pointer whitespace-nowrap"
                          >
                            Discord-IDs ({cmd.allowedDiscordRoleIds.length})
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleUpdateCommand(cmd, { enabled: !cmd.enabled })}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer whitespace-nowrap ${
                              cmd.enabled
                                ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400 bg-emerald-500/10'
                                : 'border-stone-300 dark:border-slate-700 text-stone-500'
                            }`}
                          >
                            {cmd.enabled ? 'Aktiv' : 'Aus'}
                          </button>

                          {!cmd.isBuiltin && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteCustomCommand(cmd)}
                              title="Eigenen Command löschen"
                              className="p-1.5 rounded-lg text-stone-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Inline Discord Role IDs Editor */}
                  {editingIds && capabilities.canManageBotConfig && (
                    <div className="pt-2 border-t border-stone-200/70 dark:border-white/[0.06] flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <input
                        type="text"
                        value={discordRolesDraft}
                        onChange={(e) => setDiscordRolesDraft(e.target.value)}
                        placeholder="Discord Rollen-IDs (z. B. 123456789012345678, 987654321098765432)"
                        className="flex-1 px-3 py-1.5 text-xs font-mono rounded-lg border border-stone-200 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                      />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const ids = discordRolesDraft
                              .split(/[\s,;]+/)
                              .map((s) => s.replace(/[^0-9]/g, ''))
                              .filter((s) => s.length >= 16);
                            void handleUpdateCommand(cmd, { allowedDiscordRoleIds: ids });
                            setEditingDiscordRolesId(null);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer"
                        >
                          Speichern
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingDiscordRolesId(null)}
                          className="px-3 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 text-xs cursor-pointer"
                        >
                          Abbrechen
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
