import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import {
  ActivityType,
  ChannelType,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
} from 'discord.js';
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type AudioResource,
  type VoiceConnection,
} from '@discordjs/voice';
import { Innertube, Log } from 'youtubei.js';
import {
  getUploadedMediaById,
  UPLOADS_DIR,
  type BotCommandRecord,
} from './sqliteStore.ts';

// Silence noisy YouTube.js parser warnings in server logs
Log.setLevel(Log.Level.NONE);

const IOS_YT_USER_AGENT =
  'com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)';

export interface DiscordVoiceChannelInfo {
  id: string;
  name: string;
  userLimit: number;
}

export interface DiscordTextChannelInfo {
  id: string;
  name: string;
  parentName?: string;
}

export interface DiscordRoleInfo {
  id: string;
  name: string;
  color: number;
}

export interface DiscordGuildInfo {
  id: string;
  name: string;
  iconUrl: string;
  memberCount: number;
  ownerId?: string;
  roles?: DiscordRoleInfo[];
  voiceChannels: DiscordVoiceChannelInfo[];
  textChannels: DiscordTextChannelInfo[];
}

export interface DiscordInspectionResult {
  valid: boolean;
  error?: string;
  botId: string;
  botUsername: string;
  applicationId: string;
  botPublic: boolean;
  botRequireCodeGrant: boolean;
  gatewayConnected: boolean;
  voiceConnected: boolean;
  voiceState: string;
  playerStatus: string;
  lastAudioError: string;
  daveProtocolReady: boolean;
  encryptionMode: string;
  packetsPlayed: number;
  activeGuildId: string;
  activeGuildName: string;
  activeVoiceChannelId: string;
  activeVoiceChannelName: string;
  guilds: DiscordGuildInfo[];
}

export interface DiscordRuntimeStatus {
  gatewayConnected: boolean;
  gatewayError: string;
  botId: string;
  botUsername: string;
  applicationId: string;
  botPublic: boolean;
  botRequireCodeGrant: boolean;
  guildCount: number;
  voiceConnected: boolean;
  voiceState: string;
  playerStatus: string;
  lastAudioError: string;
  daveProtocolReady: boolean;
  daveSessionReady: boolean;
  encryptionMode: string;
  packetsPlayed: number;
  activeAudioSource: string;
  activeGuildId: string;
  activeGuildName: string;
  activeVoiceChannelId: string;
  activeVoiceChannelName: string;
  voiceReconnectCount: number;
}

export interface DiscordPlayableTrack {
  id: string;
  title: string;
  artist: string;
  url: string;
  sourcePlatform: string;
  playbackMode: string;
  streamUrl: string;
  embedUrl?: string;
  durationSec?: number;
  isLive: boolean;
}

export interface DiscordSlashCommandContext {
  commandName: string;
  args: string;
  guildId: string;
  guildName: string;
  channelId: string;
  userId: string;
  username: string;
  memberVoiceChannelId: string;
  botVoiceChannelId: string;
  isGuildOwner: boolean;
  isGuildAdmin: boolean;
  memberRoleIds: string[];
}

export interface DiscordSlashCommandResult {
  ok: boolean;
  message: string;
  embedTitle?: string;
  embedColor?: number;
  embedFields?: Array<{ name: string; value: string; inline?: boolean }>;
  footerText?: string;
  ephemeral?: boolean;
}

export interface DiscoveredGuildPayload {
  guildId: string;
  guildName: string;
  ownerDiscordId: string;
  defaultVoiceChannelId: string;
  defaultVoiceChannelName: string;
}

function extractYouTubeId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    const v = u.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const match = u.pathname.match(/\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{11})/);
    if (match?.[1]) return match[1];
  } catch {
    // ignore
  }
  return null;
}

function buildFfmpegFilterArg(filter: string): string | null {
  switch (filter) {
    case 'bassboost':
      return 'bass=g=8:f=110:w=0.6';
    case 'nightcore':
      return 'asetrate=48000*1.18,aresample=48000,atempo=1.02';
    case 'vocal':
      return 'highpass=f=200,lowpass=f=3600,equalizer=f=1800:t=q:w=1.2:g=4';
    case 'vaporwave':
      return 'asetrate=48000*0.84,aresample=48000';
    case 'radio':
      return 'highpass=f=300,lowpass=f=3200,acompressor=threshold=0.1:ratio=4';
    default:
      return null;
  }
}

function isSafeRemoteStreamUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost')
    ) {
      return false;
    }
    if (net.isIP(host)) {
      if (host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
        return false;
      }
      const cleanV4 = host.startsWith('::ffff:') ? host.slice(7) : host;
      const parts = cleanV4.split('.').map(Number);
      if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
        const [a, b] = parts;
        if (
          a === 0 ||
          a === 10 ||
          a === 127 ||
          (a === 169 && b === 254) ||
          (a === 172 && b >= 16 && b <= 31) ||
          (a === 192 && b === 168) ||
          (a === 100 && b >= 64 && b <= 127)
        ) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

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

class DiscordBotRuntime {
  private client: Client | null = null;
  private activeToken = '';
  private connecting = false;
  private onStatusChange: (() => void) | null = null;
  private onTrackEnded: ((trackId: string) => void) | null = null;
  private onGuildDiscovered: ((guild: DiscoveredGuildPayload) => void) | null = null;
  private onSlashCommand: ((ctx: DiscordSlashCommandContext) => Promise<DiscordSlashCommandResult>) | null = null;
  private getCommandsProvider: (() => BotCommandRecord[]) | null = null;

  private activeConnection: VoiceConnection | null = null;
  private audioPlayer: AudioPlayer;
  private activeResource: AudioResource | null = null;
  private activeFfmpeg: ChildProcess | null = null;
  private activeAudioBuffer: PassThrough | null = null;
  private streamWatchdogTimer: NodeJS.Timeout | null = null;
  private voiceReconnectTimer: NodeJS.Timeout | null = null;
  private voiceReconnectAttempts = 0;
  private intentionalVoiceDisconnect = false;
  private desiredGuildId = '';
  private desiredVoiceChannelId = '';
  private activeTrackId = '';
  private activeTrackIsLive = false;
  private activeTrackRef: DiscordPlayableTrack | null = null;
  private activePlayOptions: {
    volume: number;
    muted: boolean;
    filter: string;
    autoGuildId?: string;
    autoVoiceChannelId?: string;
  } | null = null;
  private pendingResumeAfterReconnect: {
    track: DiscordPlayableTrack;
    options: {
      volume: number;
      muted: boolean;
      filter: string;
      autoGuildId?: string;
      autoVoiceChannelId?: string;
    };
    resumeSec: number;
  } | null = null;
  private activePlaybackStartedAtMs = 0;
  private activePlaybackOffsetSec = 0;
  private activeFfmpegExitCode: number | null = null;
  private activeRecoveryCount = 0;
  private activeFailedInputUrls = new Set<string>();
  private activeResolvedInputUrl = '';
  private playRequestSeq = 0;
  private currentVolume = 72;
  private currentMuted = false;
  private ytClientPromise: Promise<Innertube> | null = null;
  private scClientId = '';
  private scClientIdFetchedAt = 0;
  private resolvedAudioCache = new Map<
    string,
    {
      resolved: { input: string; isLocalFile: boolean; userAgent?: string; sourceLabel: string };
      expiresAt: number;
    }
  >();

  private status: DiscordRuntimeStatus = {
    gatewayConnected: false,
    gatewayError: '',
    botId: '',
    botUsername: '',
    applicationId: '',
    botPublic: true,
    botRequireCodeGrant: false,
    guildCount: 0,
    voiceConnected: false,
    voiceState: 'disconnected',
    playerStatus: 'idle',
    lastAudioError: '',
    daveProtocolReady: true,
    daveSessionReady: false,
    encryptionMode: '',
    packetsPlayed: 0,
    activeAudioSource: '',
    activeGuildId: '',
    activeGuildName: '',
    activeVoiceChannelId: '',
    activeVoiceChannelName: '',
    voiceReconnectCount: 0,
  };

  constructor() {
    this.audioPlayer = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Play,
        maxMissedFrames: 50,
      },
    });

    this.audioPlayer.on(AudioPlayerStatus.Playing, () => {
      this.clearStreamWatchdog();
      this.status.playerStatus = 'playing';
      this.status.lastAudioError = '';
      this.refreshConnectionTelemetry();
      this.emitChange();
    });

    this.audioPlayer.on(AudioPlayerStatus.Buffering, () => {
      this.status.playerStatus = 'buffering';
      this.emitChange();
    });

    this.audioPlayer.on(AudioPlayerStatus.Paused, () => {
      this.clearStreamWatchdog();
      this.status.playerStatus = 'paused';
      this.emitChange();
    });

    this.audioPlayer.on(AudioPlayerStatus.Idle, (oldState) => {
      this.clearStreamWatchdog();
      const finishedTrackId = this.activeTrackId;
      const finishedTrack = this.activeTrackRef;
      const playOpts = this.activePlayOptions;
      const wasLive = this.activeTrackIsLive;
      const wasPlaying = oldState.status === AudioPlayerStatus.Playing;
      const ffmpegExitCode = this.activeFfmpegExitCode;
      const elapsedSec =
        this.activePlaybackStartedAtMs > 0
          ? Math.max(
              0,
              Math.floor(
                this.activePlaybackOffsetSec +
                  (Date.now() - this.activePlaybackStartedAtMs) / 1000
              )
            )
          : 0;
      const failedUrl = this.activeResolvedInputUrl;

      this.activeTrackId = '';
      this.activeTrackIsLive = false;
      this.status.playerStatus = 'idle';
      this.killActiveFfmpeg();
      this.activeResource = null;
      this.refreshConnectionTelemetry();

      // Automatic self-healing recovery if stream dropped mid-song (e.g. ad break / HLS discontinuity / CDN 403/5xx)
      const expectedDur = finishedTrack?.durationSec || 0;
      const endedWayTooEarly =
        !wasLive &&
        expectedDur >= 60 &&
        elapsedSec >= 2 &&
        elapsedSec < Math.floor(expectedDur * 0.72);
      const unexpectedErrorDrop = ffmpegExitCode !== null && ffmpegExitCode !== 0 && elapsedSec >= 1;
      const shouldRecover =
        wasPlaying &&
        Boolean(finishedTrack) &&
        Boolean(playOpts) &&
        this.activeRecoveryCount < 2 &&
        (wasLive || endedWayTooEarly || unexpectedErrorDrop);

      if (shouldRecover && finishedTrack && playOpts) {
        this.activeRecoveryCount += 1;
        if (!wasLive && failedUrl) {
          this.activeFailedInputUrls.add(failedUrl);
        }
        this.status.lastAudioError = 'Stream-Unterbrechung erkannt — stelle Wiedergabe automatisch wieder her…';
        this.emitChange();
        const resumeAtSec = wasLive ? 0 : Math.max(0, elapsedSec);
        void this.playTrackInternal(finishedTrack, playOpts, resumeAtSec, true);
        return;
      }

      this.emitChange();
      if (wasPlaying && finishedTrackId && !wasLive && this.onTrackEnded) {
        this.onTrackEnded(finishedTrackId);
      }
    });

    this.audioPlayer.on('error', (err) => {
      this.clearStreamWatchdog();
      this.activeTrackId = '';
      this.activeTrackIsLive = false;
      this.status.playerStatus = 'idle';
      this.status.lastAudioError = `AudioPlayer: ${err.message}`;
      this.killActiveFfmpeg();
      this.activeResource = null;
      this.emitChange();
    });
  }

  private refreshConnectionTelemetry(): void {
    const conn = this.activeConnection;
    if (!conn) return;
    this.status.voiceState = conn.state.status;
    this.status.voiceConnected = conn.state.status === VoiceConnectionStatus.Ready;
    if (conn.state.status === VoiceConnectionStatus.Ready) {
      const nw = (
        conn.state as unknown as {
          networking?: {
            state?: {
              connectionData?: { encryptionMode?: string; packetsPlayed?: number };
              dave?: { protocolVersion?: number; session?: { ready?: boolean } };
            };
          };
        }
      ).networking?.state;
      if (nw?.connectionData?.encryptionMode) {
        this.status.encryptionMode = nw.connectionData.encryptionMode;
      }
      if (typeof nw?.connectionData?.packetsPlayed === 'number') {
        this.status.packetsPlayed = nw.connectionData.packetsPlayed;
      }
      if (nw?.dave) {
        this.status.daveProtocolReady = (nw.dave.protocolVersion || 0) >= 1;
        this.status.daveSessionReady = Boolean(nw.dave.session?.ready);
      }
    }
  }

  private async getYouTubeClient(): Promise<Innertube> {
    if (!this.ytClientPromise) {
      this.ytClientPromise = Innertube.create({ retrieve_player: true }).catch((err) => {
        this.ytClientPromise = null;
        throw err;
      });
    }
    return this.ytClientPromise;
  }

  private clearStreamWatchdog(): void {
    if (this.streamWatchdogTimer) {
      clearTimeout(this.streamWatchdogTimer);
      this.streamWatchdogTimer = null;
    }
  }

  private clearVoiceReconnectTimer(): void {
    if (this.voiceReconnectTimer) {
      clearTimeout(this.voiceReconnectTimer);
      this.voiceReconnectTimer = null;
    }
  }

  private scheduleVoiceSelfHeal(): void {
    if (
      this.intentionalVoiceDisconnect ||
      !this.client?.isReady() ||
      !this.desiredGuildId ||
      !this.desiredVoiceChannelId
    ) {
      return;
    }
    if (this.voiceReconnectAttempts >= 3) {
      this.status.lastAudioError =
        'Voice-Verbindung nach 3 automatischen Wiederverbindungsversuchen getrennt.';
      this.emitChange();
      return;
    }
    this.clearVoiceReconnectTimer();
    const attempt = this.voiceReconnectAttempts + 1;
    this.voiceReconnectAttempts = attempt;
    const delayMs = attempt === 1 ? 1500 : attempt === 2 ? 4000 : 9000;
    const targetGuild = this.desiredGuildId;
    const targetChannel = this.desiredVoiceChannelId;
    this.status.voiceState = 'reconnecting';
    this.emitChange();
    this.voiceReconnectTimer = setTimeout(() => {
      this.voiceReconnectTimer = null;
      if (this.intentionalVoiceDisconnect || !this.client?.isReady()) return;
      void this.joinVoice(targetGuild, targetChannel).then((res) => {
        if (res.ok) {
          this.status.voiceReconnectCount += 1;
          this.voiceReconnectAttempts = 0;
          const pending = this.pendingResumeAfterReconnect;
          this.pendingResumeAfterReconnect = null;
          this.emitChange();
          if (pending && !this.intentionalVoiceDisconnect) {
            void this.playTrackInternal(pending.track, pending.options, pending.resumeSec, true);
          }
        }
      });
    }, delayMs);
  }

  private killActiveFfmpeg(): void {
    this.clearStreamWatchdog();
    if (this.activeAudioBuffer) {
      const buf = this.activeAudioBuffer;
      this.activeAudioBuffer = null;
      try {
        buf.destroy();
      } catch {
        // ignore
      }
    }
    if (this.activeFfmpeg) {
      const proc = this.activeFfmpeg;
      this.activeFfmpeg = null;
      try {
        proc.stdout?.unpipe();
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        if (!proc.killed) {
          proc.kill('SIGTERM');
          setTimeout(() => {
            try {
              if (proc.exitCode === null && !proc.killed) {
                proc.kill('SIGKILL');
              }
            } catch {
              // ignore
            }
          }, 1200).unref();
        }
      } catch {
        // ignore
      }
    }
  }

  setStatusListener(listener: () => void): void {
    this.onStatusChange = listener;
  }

  setTrackEndedListener(listener: (trackId: string) => void): void {
    this.onTrackEnded = listener;
  }

  setGuildDiscoveredListener(listener: (guild: DiscoveredGuildPayload) => void): void {
    this.onGuildDiscovered = listener;
  }

  setCommandHandler(
    handler: (ctx: DiscordSlashCommandContext) => Promise<DiscordSlashCommandResult>,
    commandsProvider: () => BotCommandRecord[]
  ): void {
    this.onSlashCommand = handler;
    this.getCommandsProvider = commandsProvider;
  }

  private notifyGuildDiscovered(guild: Guild): void {
    if (!this.onGuildDiscovered) return;
    const firstVoice = guild.channels.cache
      .filter((ch) => ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice)
      .sort((a, b) => ('rawPosition' in a && 'rawPosition' in b ? a.rawPosition - b.rawPosition : 0))
      .first();
    this.onGuildDiscovered({
      guildId: guild.id,
      guildName: guild.name,
      ownerDiscordId: guild.ownerId || '',
      defaultVoiceChannelId: firstVoice?.id || '',
      defaultVoiceChannelName: firstVoice?.name || '',
    });
  }

  getHumanVoiceListenerCount(): number {
    if (!this.client?.isReady() || !this.status.activeGuildId || !this.status.activeVoiceChannelId) {
      return 0;
    }
    const guild = this.client.guilds.cache.get(this.status.activeGuildId);
    if (!guild) return 0;
    const botUserId = this.client.user?.id || this.status.botId;
    const humanIds = new Set<string>();
    // Primary source: guild.voiceStates.cache works reliably with GuildVoiceStates intent
    // even without the privileged GuildMembers intent (where channel.members may be empty).
    for (const vs of guild.voiceStates.cache.values()) {
      if (vs.channelId !== this.status.activeVoiceChannelId) continue;
      if (vs.id === botUserId) continue;
      if (vs.member?.user?.bot) continue;
      humanIds.add(vs.id);
    }
    // Supplement from channel.members cache if populated
    const channel = guild.channels.cache.get(this.status.activeVoiceChannelId);
    if (channel && channel.isVoiceBased()) {
      for (const member of channel.members.values()) {
        if (member.id === botUserId || member.user?.bot) continue;
        humanIds.add(member.id);
      }
    }
    return humanIds.size;
  }

  getLiveTextChannelName(guildId: string, channelId: string): string {
    const cleanGuildId = guildId.replace(/[^0-9]/g, '');
    const cleanChannelId = channelId.replace(/[^0-9]/g, '');
    if (!cleanGuildId || !cleanChannelId || !this.client?.isReady()) return '';
    const guild = this.client.guilds.cache.get(cleanGuildId);
    const channel = guild?.channels.cache.get(cleanChannelId);
    if (!channel) return '';
    return channel.name || '';
  }

  private buildSlashCommandPayload(commands: BotCommandRecord[]) {
    return commands
      .filter((cmd) => cmd.enabled && cmd.platforms.includes('discord'))
      .slice(0, 95)
      .map((cmd) => {
        const base: {
          name: string;
          description: string;
          options?: Array<Record<string, unknown>>;
        } = {
          name: cmd.name.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32),
          description: (cmd.description || `SonoraDeck Befehl /${cmd.name}`).slice(0, 100),
        };

        if (cmd.name === 'play') {
          base.options = [
            {
              name: 'query',
              description: 'YouTube-, Spotify-, SoundCloud-, Radio-URL oder Suchbegriff',
              type: 3, // STRING
              required: true,
            },
          ];
        } else if (cmd.name === 'volume') {
          base.options = [
            {
              name: 'level',
              description: 'Lautstärke von 0 bis 100 Prozent',
              type: 4, // INTEGER
              required: true,
              min_value: 0,
              max_value: 100,
            },
          ];
        } else if (cmd.name === 'filter') {
          base.options = [
            {
              name: 'mode',
              description: 'Audio-DSP Filter wählen',
              type: 3, // STRING
              required: true,
              choices: [
                { name: 'Flat (Original)', value: 'flat' },
                { name: 'Bass Boost', value: 'bassboost' },
                { name: 'Nightcore', value: 'nightcore' },
                { name: 'Vocal Boost', value: 'vocal' },
                { name: 'Vaporwave', value: 'vaporwave' },
                { name: 'Radio Vintage', value: 'radio' },
              ],
            },
          ];
        } else if (cmd.name === 'radio') {
          base.options = [
            {
              name: 'station',
              description: '24/7 Webradio-Sender wählen',
              type: 3, // STRING
              required: true,
              choices: [
                { name: 'FluxFM Chillhop', value: 'chillhop' },
                { name: 'FluxFM Clubradio', value: 'club' },
                { name: 'I Love Radio', value: 'ilove' },
                { name: 'I Love 2 Dance', value: 'dance' },
                { name: 'Antenne Chillout', value: 'chillout' },
                { name: 'Deutschlandfunk Live', value: 'dlf' },
              ],
            },
          ];
        } else if (cmd.name === 'remove') {
          base.options = [
            {
              name: 'position',
              description: 'Position des Titels in der Warteschlange (ab 1)',
              type: 4, // INTEGER
              required: true,
              min_value: 1,
              max_value: 500,
            },
          ];
        } else if (cmd.name === 'setchannel') {
          base.options = [
            {
              name: 'channel',
              description: 'Textkanal für Bot-Commands (leer = dieser Kanal)',
              type: 7, // CHANNEL
              required: false,
              channel_types: [0, 5], // GuildText & GuildAnnouncement
            },
            {
              name: 'alle',
              description: 'Einschränkung aufheben und wieder alle Textkanäle erlauben',
              type: 5, // BOOLEAN
              required: false,
            },
          ];
        }

        return base;
      })
      .filter((c) => c.name.length >= 1);
  }

  async registerSlashCommands(
    commands: BotCommandRecord[],
    explicitToken?: string,
    explicitAppId?: string
  ): Promise<{ ok: boolean; syncedGuilds: number; commandCount: number; error?: string }> {
    const token = (explicitToken || this.activeToken || '').trim();
    const appId = (explicitAppId || this.status.applicationId || this.client?.application?.id || this.client?.user?.id || '').trim();
    if (!token || !appId) {
      return {
        ok: false,
        syncedGuilds: 0,
        commandCount: 0,
        error: 'Discord Bot ist nicht verbunden oder Application-ID fehlt.',
      };
    }

    const payload = this.buildSlashCommandPayload(commands);
    const guildIds = this.client?.isReady()
      ? Array.from(this.client.guilds.cache.keys()).slice(0, 25)
      : [];

    if (guildIds.length === 0) {
      // Fallback: register globally when bot has not joined any guild yet
      try {
        const resp = await fetch(`https://discord.com/api/v10/applications/${appId}/commands`, {
          method: 'PUT',
          headers: {
            Authorization: `Bot ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });
        if (!resp.ok) {
          return {
            ok: false,
            syncedGuilds: 0,
            commandCount: payload.length,
            error: `Discord Slash-Command Sync fehlgeschlagen (HTTP ${resp.status}).`,
          };
        }
        return { ok: true, syncedGuilds: 0, commandCount: payload.length };
      } catch (err) {
        return {
          ok: false,
          syncedGuilds: 0,
          commandCount: payload.length,
          error: err instanceof Error ? err.message : 'Netzwerkfehler bei Discord API.',
        };
      }
    }

    let synced = 0;
    let lastError = '';
    for (const guildId of guildIds) {
      try {
        const resp = await fetch(
          `https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bot ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
          }
        );
        if (resp.ok) {
          synced += 1;
        } else {
          lastError = `HTTP ${resp.status} auf Server ${guildId}`;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Verbindungsfehler';
      }
    }

    return {
      ok: synced > 0,
      syncedGuilds: synced,
      commandCount: payload.length,
      ...(synced === 0 && lastError ? { error: lastError } : {}),
    };
  }

  private async handleInteraction(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!this.onSlashCommand) return;
    try {
      await interaction.deferReply();
      const guildId = interaction.guildId || '';
      const channelId = interaction.channelId || '';
      const userId = interaction.user.id;
      const username = interaction.user.username || 'Discord-Nutzer';

      let isGuildAdmin = false;
      let memberRoleIds: string[] = [];
      let memberVoiceChannelId = '';

      // Explicitly recognize the Discord Server Owner as owner/admin regardless of channel permission overrides
      const cachedGuild = interaction.guild || (guildId ? this.client?.guilds.cache.get(guildId) : null);
      const guildName = cachedGuild?.name || 'Discord Server';
      const isGuildOwner = Boolean(cachedGuild && cachedGuild.ownerId === userId);
      if (isGuildOwner) {
        isGuildAdmin = true;
      } else if (interaction.memberPermissions) {
        isGuildAdmin =
          interaction.memberPermissions.has(PermissionFlagsBits.Administrator) ||
          interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild);
      }

      const member = interaction.member as GuildMember | { roles?: string[] } | null;
      if (member && 'roles' in member) {
        if (Array.isArray(member.roles)) {
          memberRoleIds = member.roles.filter((r): r is string => typeof r === 'string');
        } else if (member.roles && 'cache' in member.roles) {
          memberRoleIds = Array.from(member.roles.cache.keys());
        }
      }
      if (member && 'voice' in member && member.voice?.channelId) {
        memberVoiceChannelId = member.voice.channelId;
      }

      // Extract primary argument from slash command options
      let args = '';
      if (interaction.commandName === 'setchannel') {
        const allowAll = interaction.options.getBoolean('alle');
        const targetChannel = interaction.options.getChannel('channel');
        if (allowAll) {
          args = 'reset';
        } else if (targetChannel?.id) {
          args = targetChannel.id;
        } else {
          args = '';
        }
      } else {
        const firstOpt = interaction.options.data[0];
        args = firstOpt?.value !== undefined ? String(firstOpt.value) : '';
      }

      const result = await this.onSlashCommand({
        commandName: interaction.commandName,
        args,
        guildId,
        guildName,
        channelId,
        userId,
        username,
        memberVoiceChannelId,
        botVoiceChannelId: this.status.activeGuildId === guildId ? this.status.activeVoiceChannelId : '',
        isGuildOwner,
        isGuildAdmin,
        memberRoleIds,
      });

      const embed = new EmbedBuilder()
        .setColor(result.embedColor ?? (result.ok ? 0xd97706 : 0xe11d48))
        .setTitle((result.embedTitle || (result.ok ? `SonoraDeck · /${interaction.commandName}` : `Hinweis · /${interaction.commandName}`)).slice(0, 256))
        .setDescription((result.message || (result.ok ? 'Ausgeführt.' : 'Aktion nicht erlaubt.')).slice(0, 3800))
        .setFooter({
          text: (result.footerText || `SonoraDeck · ${guildName}`).slice(0, 120),
        })
        .setTimestamp();

      if (Array.isArray(result.embedFields) && result.embedFields.length > 0) {
        embed.addFields(
          result.embedFields.slice(0, 10).map((f) => ({
            name: f.name.slice(0, 256),
            value: f.value.slice(0, 1024),
            inline: Boolean(f.inline),
          }))
        );
      }

      await interaction.editReply({ embeds: [embed] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Command konnte nicht ausgeführt werden.';
      const errEmbed = new EmbedBuilder()
        .setColor(0xe11d48)
        .setTitle('Fehler bei der Ausführung')
        .setDescription(msg.slice(0, 400));
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ embeds: [errEmbed] }).catch(() => {});
      } else {
        await interaction.reply({ embeds: [errEmbed], flags: 64 }).catch(() => {});
      }
    }
  }

  private emitChange(): void {
    if (this.onStatusChange) {
      this.onStatusChange();
    }
  }

  getStatus(): DiscordRuntimeStatus {
    this.refreshConnectionTelemetry();
    return { ...this.status };
  }

  async inspectTokenViaRest(token: string): Promise<DiscordInspectionResult> {
    this.refreshConnectionTelemetry();
    const cleanToken = token.trim();
    if (!cleanToken) {
      return {
        valid: false,
        error: 'Kein Discord Bot-Token angegeben.',
        botId: '',
        botUsername: '',
        applicationId: '',
        botPublic: true,
        botRequireCodeGrant: false,
        gatewayConnected: false,
        voiceConnected: false,
        voiceState: 'disconnected',
        playerStatus: this.status.playerStatus,
        lastAudioError: this.status.lastAudioError,
        daveProtocolReady: this.status.daveProtocolReady,
        encryptionMode: this.status.encryptionMode,
        packetsPlayed: this.status.packetsPlayed,
        activeGuildId: '',
        activeGuildName: '',
        activeVoiceChannelId: '',
        activeVoiceChannelName: '',
        guilds: [],
      };
    }

    try {
      const [meResp, appResp, guildsResp] = await Promise.all([
        fetch('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: `Bot ${cleanToken}` },
        }),
        fetch('https://discord.com/api/v10/oauth2/applications/@me', {
          headers: { Authorization: `Bot ${cleanToken}` },
        }),
        fetch('https://discord.com/api/v10/users/@me/guilds', {
          headers: { Authorization: `Bot ${cleanToken}` },
        }),
      ]);

      if (!meResp.ok) {
        return {
          valid: false,
          error:
            meResp.status === 401
              ? 'Discord Bot-Token ist ungültig oder wurde zurückgesetzt. Bitte im Discord Developer Portal unter Bot → Reset Token neu kopieren.'
              : `Discord API Fehler (HTTP ${meResp.status}).`,
          botId: '',
          botUsername: '',
          applicationId: '',
          botPublic: true,
          botRequireCodeGrant: false,
          gatewayConnected: false,
          voiceConnected: false,
          voiceState: 'disconnected',
          playerStatus: this.status.playerStatus,
          lastAudioError: this.status.lastAudioError,
          daveProtocolReady: this.status.daveProtocolReady,
          encryptionMode: this.status.encryptionMode,
          packetsPlayed: this.status.packetsPlayed,
          activeGuildId: '',
          activeGuildName: '',
          activeVoiceChannelId: '',
          activeVoiceChannelName: '',
          guilds: [],
        };
      }

      const me = (await meResp.json()) as {
        id?: string;
        username?: string;
        discriminator?: string;
      };
      const app = appResp.ok
        ? ((await appResp.json()) as {
            id?: string;
            bot_public?: boolean;
            bot_require_code_grant?: boolean;
          })
        : {};
      const rawGuilds = guildsResp.ok
        ? ((await guildsResp.json()) as Array<{
            id: string;
            name: string;
            icon?: string | null;
          }>)
        : [];

      const botUsername = me.username
        ? `${me.username}${me.discriminator && me.discriminator !== '0' ? `#${me.discriminator}` : ''}`
        : 'Discord Bot';
      const applicationId = String(app.id || me.id || '');
      const botPublic = app.bot_public !== false;
      const botRequireCodeGrant = Boolean(app.bot_require_code_grant);

      this.status.botId = String(me.id || '');
      this.status.botUsername = botUsername;
      this.status.applicationId = applicationId;
      this.status.botPublic = botPublic;
      this.status.botRequireCodeGrant = botRequireCodeGrant;
      this.status.guildCount = rawGuilds.length;

      const guilds: DiscordGuildInfo[] = await Promise.all(
        rawGuilds.slice(0, 25).map(async (g) => {
          const iconUrl = g.icon
            ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=64`
            : '';

          const cachedGuild = this.client?.isReady() ? this.client.guilds.cache.get(g.id) : null;
          if (cachedGuild) {
            const voiceChannels = cachedGuild.channels.cache
              .filter(
                (ch) =>
                  ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice
              )
              .sort((a, b) =>
                'rawPosition' in a && 'rawPosition' in b ? a.rawPosition - b.rawPosition : 0
              )
              .map((ch) => ({
                id: ch.id,
                name: ch.name,
                userLimit:
                  'userLimit' in ch && typeof ch.userLimit === 'number' ? ch.userLimit : 0,
              }));
            const textChannels: DiscordTextChannelInfo[] = cachedGuild.channels.cache
              .filter(
                (ch) =>
                  ch.type === ChannelType.GuildText || ch.type === ChannelType.GuildAnnouncement
              )
              .sort((a, b) => {
                const parentPosA = 'parent' in a && a.parent && 'rawPosition' in a.parent ? a.parent.rawPosition : -1;
                const parentPosB = 'parent' in b && b.parent && 'rawPosition' in b.parent ? b.parent.rawPosition : -1;
                if (parentPosA !== parentPosB) return parentPosA - parentPosB;
                return 'rawPosition' in a && 'rawPosition' in b ? a.rawPosition - b.rawPosition : 0;
              })
              .map((ch) => ({
                id: ch.id,
                name: ch.name,
                parentName: 'parent' in ch && ch.parent ? ch.parent.name : undefined,
              }))
              .slice(0, 100);
            const roles: DiscordRoleInfo[] = cachedGuild.roles.cache
              .filter((r) => r.id !== cachedGuild.id && !r.managed)
              .sort((a, b) => b.position - a.position)
              .map((r) => ({ id: r.id, name: r.name, color: r.color }))
              .slice(0, 40);
            return {
              id: g.id,
              name: cachedGuild.name,
              iconUrl: cachedGuild.iconURL({ size: 64 }) || iconUrl,
              memberCount: cachedGuild.memberCount || 0,
              ownerId: cachedGuild.ownerId || '',
              roles,
              voiceChannels,
              textChannels,
            };
          }

          let voiceChannels: DiscordVoiceChannelInfo[] = [];
          let textChannels: DiscordTextChannelInfo[] = [];
          try {
            const chResp = await fetch(`https://discord.com/api/v10/guilds/${g.id}/channels`, {
              headers: { Authorization: `Bot ${cleanToken}` },
            });
            if (chResp.ok) {
              const rawChannels = (await chResp.json()) as Array<{
                id: string;
                name: string;
                type: number;
                position?: number;
                parent_id?: string | null;
                user_limit?: number;
              }>;
              const categories = new Map<string, string>();
              for (const ch of rawChannels) {
                if (ch.type === 4) categories.set(ch.id, ch.name);
              }
              voiceChannels = rawChannels
                .filter((ch) => ch.type === 2 || ch.type === 13)
                .sort((a, b) => (a.position || 0) - (b.position || 0))
                .map((ch) => ({
                  id: ch.id,
                  name: ch.name,
                  userLimit: ch.user_limit || 0,
                }));
              textChannels = rawChannels
                .filter((ch) => ch.type === 0 || ch.type === 5)
                .sort((a, b) => (a.position || 0) - (b.position || 0))
                .map((ch) => ({
                  id: ch.id,
                  name: ch.name,
                  parentName: ch.parent_id ? categories.get(ch.parent_id) : undefined,
                }))
                .slice(0, 100);
            }
          } catch {
            // ignore
          }

          return {
            id: g.id,
            name: g.name,
            iconUrl,
            memberCount: 0,
            voiceChannels,
            textChannels,
          };
        })
      );

      return {
        valid: true,
        botId: String(me.id || ''),
        botUsername,
        applicationId,
        botPublic,
        botRequireCodeGrant,
        gatewayConnected: Boolean(this.client?.isReady()),
        voiceConnected: this.status.voiceConnected,
        voiceState: this.status.voiceState,
        playerStatus: this.status.playerStatus,
        lastAudioError: this.status.lastAudioError,
        daveProtocolReady: this.status.daveProtocolReady,
        encryptionMode: this.status.encryptionMode,
        packetsPlayed: this.status.packetsPlayed,
        activeGuildId: this.status.activeGuildId,
        activeGuildName: this.status.activeGuildName,
        activeVoiceChannelId: this.status.activeVoiceChannelId,
        activeVoiceChannelName: this.status.activeVoiceChannelName,
        guilds,
      };
    } catch {
      return {
        valid: false,
        error: 'Discord API ist derzeit nicht erreichbar.',
        botId: '',
        botUsername: '',
        applicationId: '',
        botPublic: true,
        botRequireCodeGrant: false,
        gatewayConnected: false,
        voiceConnected: false,
        voiceState: 'disconnected',
        playerStatus: this.status.playerStatus,
        lastAudioError: this.status.lastAudioError,
        daveProtocolReady: this.status.daveProtocolReady,
        encryptionMode: this.status.encryptionMode,
        packetsPlayed: this.status.packetsPlayed,
        activeGuildId: '',
        activeGuildName: '',
        activeVoiceChannelId: '',
        activeVoiceChannelName: '',
        guilds: [],
      };
    }
  }

  async syncConnection(options: {
    token: string;
    enabled: boolean;
    guildId?: string;
    voiceChannelId?: string;
    activityText?: string;
  }): Promise<void> {
    const cleanToken = options.token.trim();

    if (!options.enabled || !cleanToken) {
      await this.disconnect();
      return;
    }

    if (
      this.client &&
      this.activeToken === cleanToken &&
      (this.client.isReady() || this.connecting)
    ) {
      if (this.client.isReady()) {
        if (options.activityText) {
          this.updateActivity(options.activityText);
        }
        if (
          options.guildId &&
          options.voiceChannelId &&
          (this.status.activeVoiceChannelId !== options.voiceChannelId || !this.status.voiceConnected)
        ) {
          await this.joinVoice(options.guildId, options.voiceChannelId).catch(() => {});
        }
      }
      return;
    }

    await this.disconnect();
    this.activeToken = cleanToken;
    this.connecting = true;
    this.status.gatewayError = '';

    const inspection = await this.inspectTokenViaRest(cleanToken);
    if (!inspection.valid) {
      this.connecting = false;
      this.activeToken = '';
      this.status.gatewayConnected = false;
      this.status.gatewayError = inspection.error || 'Token ungültig';
      this.emitChange();
      return;
    }

    const client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    });
    this.client = client;

    client.once('clientReady', async () => {
      this.connecting = false;
      this.status.gatewayConnected = true;
      this.status.gatewayError = '';
      this.status.botId = client.user?.id || this.status.botId;
      this.status.botUsername =
        client.user?.tag || client.user?.username || this.status.botUsername;
      this.status.guildCount = client.guilds.cache.size;

      client.user?.setPresence({
        status: 'online',
        activities: [
          {
            name: options.activityText || 'SonoraDeck Musik-Deck',
            type: ActivityType.Listening,
          },
        ],
      });

      // Auto-register all joined guilds and their Discord Owners in SQLite
      for (const guild of client.guilds.cache.values()) {
        this.notifyGuildDiscovered(guild);
      }

      if (options.guildId && options.voiceChannelId) {
        await this.joinVoice(options.guildId, options.voiceChannelId).catch(() => {});
      }

      if (this.getCommandsProvider) {
        void this.registerSlashCommands(this.getCommandsProvider()).catch(() => {});
      }

      this.emitChange();
    });

    client.on('guildCreate', (guild) => {
      this.status.guildCount = client.guilds.cache.size;
      this.notifyGuildDiscovered(guild);
      if (this.getCommandsProvider) {
        void this.registerSlashCommands(this.getCommandsProvider()).catch(() => {});
      }
      this.emitChange();
    });

    client.on('interactionCreate', (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      void this.handleInteraction(interaction);
    });

    client.on('guildDelete', (guild) => {
      this.status.guildCount = client.guilds.cache.size;
      if (this.status.activeGuildId === guild.id) {
        this.activeConnection = null;
        this.status.voiceConnected = false;
        this.status.voiceState = 'disconnected';
        this.status.activeGuildId = '';
        this.status.activeGuildName = '';
        this.status.activeVoiceChannelId = '';
        this.status.activeVoiceChannelName = '';
      }
      this.emitChange();
    });

    client.on('error', (err) => {
      this.status.gatewayError = err.message;
      this.emitChange();
    });

    client.on('shardDisconnect', () => {
      this.status.gatewayConnected = false;
      this.emitChange();
    });

    client.on('shardReconnecting', () => {
      this.status.gatewayConnected = false;
      this.emitChange();
    });

    client.on('shardResume', () => {
      this.status.gatewayConnected = true;
      this.status.gatewayError = '';
      this.emitChange();
    });

    client.on('shardError', (err) => {
      this.status.gatewayError = `Gateway-Shard: ${err.message}`;
      this.emitChange();
    });

    try {
      await client.login(cleanToken);
    } catch (err) {
      this.connecting = false;
      this.activeToken = '';
      this.status.gatewayConnected = false;
      this.status.gatewayError =
        err instanceof Error ? err.message : 'Discord Gateway Login fehlgeschlagen.';
      try {
        client.destroy();
      } catch {
        // ignore
      }
      this.client = null;
      this.emitChange();
    }
  }

  updateActivity(text: string): void {
    if (!this.client || !this.client.isReady()) return;
    try {
      this.client.user?.setPresence({
        status: 'online',
        activities: [
          {
            name: text.slice(0, 120) || 'SonoraDeck Musik-Deck',
            type: ActivityType.Listening,
          },
        ],
      });
    } catch {
      // ignore
    }
  }

  async joinVoice(
    guildId: string,
    voiceChannelId: string
  ): Promise<{ ok: boolean; error?: string; guildName?: string; channelName?: string }> {
    if (!this.client || !this.client.isReady()) {
      return {
        ok: false,
        error:
          'Discord Bot ist noch nicht mit dem Gateway verbunden. Bitte zuerst einen gültigen Bot-Token in SQLite speichern.',
      };
    }

    const cleanGuildId = guildId.replace(/[^0-9]/g, '');
    const cleanChannelId = voiceChannelId.replace(/[^0-9]/g, '');
    if (!cleanGuildId || !cleanChannelId) {
      return { ok: false, error: 'Bitte Server (Guild) und Sprachkanal auswählen.' };
    }

    const guild = this.client.guilds.cache.get(cleanGuildId);
    if (!guild) {
      return {
        ok: false,
        error:
          'Der Bot ist diesem Discord-Server noch nicht beigetreten. Bitte zuerst über „Bot einladen“ hinzufügen.',
      };
    }

    const channel = guild.channels.cache.get(cleanChannelId);
    if (
      !channel ||
      (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)
    ) {
      return {
        ok: false,
        error:
          'Der ausgewählte Sprachkanal wurde auf dem Server nicht gefunden oder der Bot hat keine Berechtigung.',
      };
    }

    // Check explicit permissions in channel so missing Speak/Connect is surfaced immediately
    const botMemberId = this.client.user?.id;
    if (botMemberId && 'permissionsFor' in channel) {
      const perms = channel.permissionsFor(botMemberId);
      if (perms && !perms.has('Connect')) {
        return {
          ok: false,
          error: `Dem Bot fehlt im Kanal „${channel.name}“ die Berechtigung „Verbinden (Connect)“.`,
        };
      }
      if (perms && !perms.has('Speak')) {
        return {
          ok: false,
          error: `Dem Bot fehlt im Kanal „${channel.name}“ die Berechtigung „Sprechen (Speak)“ — ohne diese hört man keinen Ton.`,
        };
      }
    }

    // Reuse healthy connection if already Ready in the exact same channel
    if (
      this.activeConnection &&
      this.activeConnection.state.status === VoiceConnectionStatus.Ready &&
      this.status.activeGuildId === guild.id &&
      this.status.activeVoiceChannelId === channel.id
    ) {
      this.activeConnection.subscribe(this.audioPlayer);
      this.refreshConnectionTelemetry();
      return { ok: true, guildName: guild.name, channelName: channel.name };
    }

    try {
      // Detach activeConnection BEFORE destroying previous connection so its Destroyed callback cannot wipe new state
      const previous = this.activeConnection || getVoiceConnection(guild.id);
      this.activeConnection = null;
      if (previous && previous.state.status !== VoiceConnectionStatus.Destroyed) {
        try {
          previous.destroy();
        } catch {
          // ignore
        }
      }

      this.intentionalVoiceDisconnect = false;
      this.clearVoiceReconnectTimer();
      this.desiredGuildId = guild.id;
      this.desiredVoiceChannelId = channel.id;

      // Join with full DAVE E2EE (@snazzah/davey) + AEAD (@noble/ciphers / aes-256-gcm) support
      const connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: false,
        daveEncryption: true,
      });

      this.activeConnection = connection;
      this.status.voiceState = 'connecting';
      this.status.activeGuildId = guild.id;
      this.status.activeGuildName = guild.name;
      this.status.activeVoiceChannelId = channel.id;
      this.status.activeVoiceChannelName = channel.name;
      this.status.lastAudioError = '';

      connection.on('error', (err) => {
        if (this.activeConnection !== connection) return;
        this.status.lastAudioError = `Voice-Verbindung: ${err.message}`;
        this.emitChange();
      });

      connection.on(VoiceConnectionStatus.Ready, () => {
        if (this.activeConnection !== connection) return;
        this.voiceReconnectAttempts = 0;
        this.status.voiceConnected = true;
        this.status.voiceState = 'ready';
        this.status.lastAudioError = '';
        connection.subscribe(this.audioPlayer);
        this.refreshConnectionTelemetry();
        this.emitChange();
      });

      connection.on(VoiceConnectionStatus.Disconnected, async () => {
        if (this.activeConnection !== connection) return;
        this.status.voiceConnected = false;
        this.status.voiceState = 'reconnecting';
        this.emitChange();
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
          ]);
        } catch {
          if (this.activeConnection === connection) {
            try {
              connection.destroy();
            } catch {
              // ignore
            }
          }
        }
      });

      connection.on(VoiceConnectionStatus.Destroyed, () => {
        if (this.activeConnection !== connection) return;
        const shouldAutoResume =
          !this.intentionalVoiceDisconnect &&
          Boolean(this.activeTrackRef) &&
          Boolean(this.activePlayOptions);
        if (shouldAutoResume && this.activeTrackRef && this.activePlayOptions) {
          const elapsedSec =
            this.activePlaybackStartedAtMs > 0 && !this.activeTrackIsLive
              ? Math.max(
                  0,
                  Math.floor(
                    this.activePlaybackOffsetSec +
                      (Date.now() - this.activePlaybackStartedAtMs) / 1000
                  )
                )
              : 0;
          this.pendingResumeAfterReconnect = {
            track: this.activeTrackRef,
            options: { ...this.activePlayOptions },
            resumeSec: this.activeTrackIsLive ? 0 : elapsedSec,
          };
        }
        this.activeConnection = null;
        this.status.voiceConnected = false;
        this.status.voiceState = 'disconnected';
        this.status.activeVoiceChannelId = '';
        this.status.activeVoiceChannelName = '';
        this.stopAudio(shouldAutoResume);
        this.emitChange();
        if (!this.intentionalVoiceDisconnect) {
          this.scheduleVoiceSelfHeal();
        }
      });

      // Wait for Discord Voice + DAVE E2EE handshake to reach Ready state
      try {
        await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
        if (this.activeConnection !== connection) {
          return { ok: false, error: 'Verbindung wurde durch eine neuere Anfrage ersetzt.' };
        }
        this.status.voiceConnected = true;
        this.status.voiceState = 'ready';
        connection.subscribe(this.audioPlayer);

        // Unsuppress automatically if joined a Stage Voice Channel
        if (channel.type === ChannelType.GuildStageVoice) {
          await guild.members.me?.voice.setSuppressed(false).catch(() => {});
        }
        this.refreshConnectionTelemetry();
      } catch (handshakeErr) {
        const msg =
          handshakeErr instanceof Error ? handshakeErr.message : 'Handshake-Zeitüberschreitung';
        if (this.activeConnection === connection) {
          this.status.voiceConnected = false;
          this.status.voiceState = 'failed';
          this.status.lastAudioError = `Discord Voice/DAVE Handshake fehlgeschlagen (${msg}).`;
          this.emitChange();
        }
        return { ok: false, error: this.status.lastAudioError };
      }

      this.emitChange();
      return { ok: true, guildName: guild.name, channelName: channel.name };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Konnte dem Discord Sprachkanal nicht beitreten.',
      };
    }
  }

  private cleanSearchQuery(raw: string): string {
    return raw
      .replace(
        /\((?:official\s*(?:music\s*|hd\s*)?video|official\s*audio|offizielles\s*(?:musik)?video|lyric\s*video|lyrics|video\s*officiel|clip\s*officiel|prod\.?\s*by[^)]*|audio|hd|4k|hq|mv|live)[^)]*\)/gi,
        ' '
      )
      .replace(
        /\[(?:official\s*(?:music\s*|hd\s*)?video|official\s*audio|offizielles\s*(?:musik)?video|lyric\s*video|lyrics|video\s*officiel|clip\s*officiel|prod\.?\s*by[^\]]*|audio|hd|4k|hq|mv|live)[^\]]*\]/gi,
        ' '
      )
      .replace(/ft\.?|feat\.?/gi, ' ')
      .replace(/[|•·—–]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 110);
  }

  private cleanArtistLabel(rawArtist: string): string {
    const trimmed = rawArtist.trim();
    if (!trimmed) return '';
    if (
      /^(YouTube|Spotify|Suche|SoundCloud|Unbekannter Interpret|Various Artists)$/i.test(trimmed) ||
      /(?:vevo|records|entertainment|kontor\.tv|warner music|universal music|sony music|bangerchannel|lifeispain|385id[eé]al|ncs|trap nation|bass nation|cloudkid|proximity|spinnin'?|monstercat|channel)$/i.test(
        trimmed
      )
    ) {
      return '';
    }
    return trimmed
      .replace(/\s*-\s*topic$/i, '')
      .replace(/\s+official$/i, '')
      .replace(/\s+music$/i, '')
      .trim();
  }

  private async getSoundCloudClientId(forceRefresh = false): Promise<string> {
    if (
      !forceRefresh &&
      this.scClientId &&
      Date.now() - this.scClientIdFetchedAt < 2 * 60 * 60 * 1000
    ) {
      return this.scClientId;
    }
    try {
      const htmlResp = await fetch('https://soundcloud.com', {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      });
      if (!htmlResp.ok) return '';
      const html = await htmlResp.text();
      const scriptMatches = Array.from(
        html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g)
      ).map((m) => m[0]);

      for (const scriptUrl of scriptMatches.slice(-6).reverse()) {
        try {
          const jsResp = await fetch(scriptUrl);
          if (!jsResp.ok) continue;
          const js = await jsResp.text();
          const match = js.match(/client_id:"([a-zA-Z0-9]{20,40})"/);
          if (match?.[1]) {
            this.scClientId = match[1];
            this.scClientIdFetchedAt = Date.now();
            return this.scClientId;
          }
        } catch {
          // try next script bundle
        }
      }
    } catch {
      // ignore
    }
    return '';
  }

  private isUnencryptedSoundCloudTranscoding(
    t: {
      url?: string;
      format?: { protocol?: string; mime_type?: string };
      snipped?: boolean;
    },
    allowSnipped = false
  ): boolean {
    if (!t.url) return false;
    if (!allowSnipped && t.snipped) return false;
    const proto = (t.format?.protocol || '').toLowerCase();
    return proto === 'progressive' || proto === 'hls';
  }

  private async extractSoundCloudTranscodingUrl(
    trackObj: {
      media?: {
        transcodings?: Array<{
          url?: string;
          format?: { protocol?: string; mime_type?: string };
          snipped?: boolean;
        }>;
      };
    },
    clientId: string,
    allowSnipped = false
  ): Promise<string | null> {
    const transcodings = (trackObj.media?.transcodings || []).filter((t) =>
      this.isUnencryptedSoundCloudTranscoding(t, allowSnipped)
    );
    if (!transcodings.length) return null;

    // Strictly prefer full non-snipped progressive MP3, then non-snipped unencrypted HLS AAC/MP3
    const ordered = [
      ...transcodings.filter((t) => !t.snipped && t.format?.protocol === 'progressive'),
      ...transcodings.filter((t) => !t.snipped && t.format?.protocol === 'hls'),
      ...(allowSnipped
        ? [
            ...transcodings.filter((t) => t.snipped && t.format?.protocol === 'progressive'),
            ...transcodings.filter((t) => t.snipped && t.format?.protocol === 'hls'),
          ]
        : []),
    ];

    for (const candidate of ordered) {
      if (!candidate.url) continue;
      const sep = candidate.url.includes('?') ? '&' : '?';
      const mediaResp = await fetch(
        `${candidate.url}${sep}client_id=${encodeURIComponent(clientId)}`,
        { signal: AbortSignal.timeout(4000) }
      );
      if (!mediaResp.ok) continue;
      const mediaData = (await mediaResp.json()) as { url?: string };
      if (
        mediaData.url &&
        !/\/(?:cbcs|ctr)\//i.test(mediaData.url) &&
        isSafeRemoteStreamUrl(mediaData.url)
      ) {
        return mediaData.url;
      }
    }
    return null;
  }

  private async resolveSoundCloudDirectUrl(trackUrl: string): Promise<string | null> {
    let clientId = await this.getSoundCloudClientId(false);
    if (!clientId) return null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetch(
          `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(trackUrl)}&client_id=${encodeURIComponent(clientId)}`,
          { signal: AbortSignal.timeout(4500) }
        );
        if ((resp.status === 401 || resp.status === 403) && attempt === 0) {
          clientId = await this.getSoundCloudClientId(true);
          if (!clientId) return null;
          continue;
        }
        if (!resp.ok) return null;
        const data = (await resp.json()) as {
          kind?: string;
          policy?: string;
          duration?: number;
          media?: {
            transcodings?: Array<{
              url?: string;
              format?: { protocol?: string; mime_type?: string };
              snipped?: boolean;
            }>;
          };
          tracks?: Array<{
            policy?: string;
            duration?: number;
            media?: {
              transcodings?: Array<{
                url?: string;
                format?: { protocol?: string; mime_type?: string };
                snipped?: boolean;
              }>;
            };
          }>;
        };
        const target = data.media?.transcodings?.length ? data : data.tracks?.[0];
        if (!target) return null;
        // Reject SoundCloud Go+ 30-second snipped previews so resolver falls through to a full track
        if (target.policy === 'SNIP') return null;
        return await this.extractSoundCloudTranscodingUrl(target, clientId, false);
      } catch {
        return null;
      }
    }
    return null;
  }

  private tokenizeForMatch(raw: string): string[] {
    const noise = new Set([
      'official', 'video', 'audio', 'music', 'lyric', 'lyrics', 'hd', '4k', 'hq',
      'mv', 'feat', 'ft', 'vevo', 'topic', 'channel', 'records', 'version', 'edit',
      'single', 'full', 'song', 'track', 'original', 'prod', 'by', 'the', 'and',
      'der', 'die', 'das', 'und', 'mit', 'von', 'offizielles', 'musikvideo',
    ]);
    return this.cleanSearchQuery(raw)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !noise.has(w));
  }

  private computeBaseMatchScore(
    expectedRaw: string,
    candidateTitle: string,
    candidateArtist = ''
  ): number {
    const expectedTokens = Array.from(new Set(this.tokenizeForMatch(expectedRaw)));
    if (expectedTokens.length === 0) return 0;

    const candTokens = new Set(this.tokenizeForMatch(`${candidateTitle} ${candidateArtist}`));
    if (candTokens.size === 0) return 0;

    let hits = 0;
    for (const tok of expectedTokens) {
      if (candTokens.has(tok)) {
        hits += 1;
      } else {
        // Allow prefix match for longer words (e.g. inflected German words)
        for (const ct of candTokens) {
          if (tok.length >= 4 && ct.length >= 4 && (ct.startsWith(tok) || tok.startsWith(ct))) {
            hits += 0.75;
            break;
          }
        }
      }
    }

    const recall = hits / expectedTokens.length;
    const precision = hits / Math.max(expectedTokens.length, candTokens.size);
    return Math.max(0, Math.min(1, recall * 0.8 + precision * 0.2));
  }

  private computeVersionPenalty(
    expectedRaw: string,
    candidateTitle: string,
    candidateArtist = ''
  ): number {
    const candText = `${candidateTitle} ${candidateArtist}`.toLowerCase();
    const expectedLower = expectedRaw.toLowerCase();
    const unwantedMarkers = [
      'remix', 'nightcore', 'slowed', 'reverb', 'sped up', 'sped', 'karaoke',
      'instrumental', 'cover', 'mashup', '8d', 'type beat', 'parody', 'tribute',
      'bootleg', 'hardstyle', 'remake', 'techno', 'acoustic', 'live', 'edit',
      'bass boosted', 'snippet', 'preview', 'teaser', 'piano', 'guitar', '8-bit',
      'megamix', 'dj set', '1 hour', 'extended', 'mixtape',
    ];
    let penalty = 0;
    for (const marker of unwantedMarkers) {
      if (candText.includes(marker) && !expectedLower.includes(marker)) {
        penalty += 0.35;
      }
    }
    return Math.min(1.0, penalty);
  }

  private computeTrackMatchScore(
    expectedRaw: string,
    candidateTitle: string,
    candidateArtist = ''
  ): number {
    const base = this.computeBaseMatchScore(expectedRaw, candidateTitle, candidateArtist);
    const penalty = this.computeVersionPenalty(expectedRaw, candidateTitle, candidateArtist);
    return Math.max(0, Math.min(1, base - penalty));
  }

  private buildSearchFallbackQueries(title: string, artist: string): string[] {
    const queries: string[] = [];
    const add = (q: string) => {
      const cleaned = this.cleanSearchQuery(
        q
          .replace(/[^\p{L}\p{N}\s'&\-()[\]]/gu, ' ')
          .replace(/\b(?:4k|8k|uhd|upgrade|remastered|visualizer|trending|official)\b/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      );
      if (cleaned.length >= 3 && !queries.some((x) => x.toLowerCase() === cleaned.toLowerCase())) {
        queries.push(cleaned);
      }
    };

    const rawTitle = (title || '').trim();
    const cleanedTitle = this.cleanSearchQuery(rawTitle);
    const cleanedArtist = this.cleanArtistLabel(artist || '');
    const titleHasArtistSep = /\s[-–—]\s/.test(rawTitle);

    if (titleHasArtistSep && cleanedTitle.length >= 5) {
      add(cleanedTitle);
    } else if (cleanedArtist && cleanedTitle) {
      add(`${cleanedArtist} ${cleanedTitle}`);
    }
    if (cleanedTitle) add(cleanedTitle);
    if (cleanedArtist && cleanedTitle) add(`${cleanedArtist} ${cleanedTitle}`);

    // Handle YouTube SEO spam titles like "Pop Music 2025 ~ Top Pop Songs 2025 ~ Billboard Hot 100"
    const seoParts = rawTitle
      .split(/[~|•⚡🔥🎵🎶✨]|\/\//)
      .map((p) => p.trim())
      .filter((p) => p.length >= 4);
    if (seoParts.length > 1) {
      add(seoParts[0]);
    }
    const dashParts = rawTitle
      .split(/\s[-–—]\s/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 3);
    if (dashParts.length >= 3) {
      add(dashParts[0]);
      add(`${dashParts[0]} ${dashParts[1]}`);
    }

    // Short 5-word prefix fallback for very long YouTube video titles
    const words = cleanedTitle.split(/\s+/).filter(Boolean);
    if (words.length > 6) {
      add(words.slice(0, 5).join(' '));
    }

    return queries.slice(0, 4);
  }

  private parseDurationTextToSec(text: string): number {
    const parts = text
      .trim()
      .split(':')
      .map((p) => Number(p));
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  }

  private async searchYouTubeHtmlCandidates(
    query: string,
    expectedDurationSec?: number
  ): Promise<Array<{ id: string; title: string; author: string; durationSec: number; score: number }>> {
    const cleaned = this.cleanSearchQuery(query);
    if (!cleaned) return [];
    try {
      const resp = await fetch(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(cleaned)}&hl=en`,
        {
          signal: AbortSignal.timeout(5000),
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9,de;q=0.8',
          },
        }
      );
      if (!resp.ok) return [];
      const html = await resp.text();
      const match =
        html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/) ||
        html.match(/ytInitialData"\s*\]\s*=\s*(\{[\s\S]*?\});/);
      if (!match?.[1]) return [];
      const parsed = JSON.parse(match[1]) as unknown;
      const found: Array<{ id: string; title: string; author: string; durationSec: number }> = [];
      const seen = new Set<string>();
      const walk = (node: unknown) => {
        if (!node || typeof node !== 'object' || found.length >= 16) return;
        if (Array.isArray(node)) {
          for (const el of node) walk(el);
          return;
        }
        const obj = node as Record<string, unknown>;
        if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
          const vr = obj.videoRenderer as Record<string, unknown>;
          const vid = String(vr.videoId || '');
          if (/^[a-zA-Z0-9_-]{11}$/.test(vid) && !seen.has(vid)) {
            seen.add(vid);
            const tObj = vr.title as { simpleText?: string; runs?: Array<{ text?: string }> } | undefined;
            const title = tObj?.simpleText || tObj?.runs?.map((r) => r.text || '').join('') || '';
            const oObj = (vr.ownerText || vr.longBylineText) as
              | { simpleText?: string; runs?: Array<{ text?: string }> }
              | undefined;
            const author = oObj?.simpleText || oObj?.runs?.map((r) => r.text || '').join('') || '';
            const lObj = vr.lengthText as { simpleText?: string } | undefined;
            const durationSec = lObj?.simpleText ? this.parseDurationTextToSec(lObj.simpleText) : 0;
            found.push({ id: vid, title, author, durationSec });
          }
        }
        for (const val of Object.values(obj)) {
          if (found.length >= 16) break;
          if (val && typeof val === 'object') walk(val);
        }
      };
      walk(parsed);

      const expectedDur = expectedDurationSec && expectedDurationSec >= 60 ? expectedDurationSec : 0;
      return found
        .filter((c) => c.durationSec >= 55 && c.durationSec <= 1200)
        .map((c) => {
          let score = this.computeTrackMatchScore(cleaned, c.title, c.author);
          if (expectedDur > 0) {
            const diff = Math.abs(c.durationSec - expectedDur);
            if (diff <= 20) score += 0.12;
            else if (diff > 90) score -= 0.15;
          }
          return { ...c, score: Math.max(0, Math.min(1.2, score)) };
        })
        .filter((c) => c.score >= 0.52)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);
    } catch {
      return [];
    }
  }

  private async resolveSoundCloudSearchAudio(
    query: string,
    expectedLabel?: string,
    expectedDurationSec?: number
  ): Promise<string | null> {
    const cleaned = this.cleanSearchQuery(query);
    if (!cleaned) return null;
    const matchTarget = expectedLabel || cleaned;
    const expectedDurSec = expectedDurationSec && expectedDurationSec >= 60 ? expectedDurationSec : 0;

    let clientId = await this.getSoundCloudClientId(false);
    if (!clientId) return null;

    type ScTrack = {
      title?: string;
      user?: { username?: string };
      policy?: string;
      duration?: number;
      media?: {
        transcodings?: Array<{
          url?: string;
          format?: { protocol?: string; mime_type?: string };
          snipped?: boolean;
        }>;
      };
    };

    const searchOnce = async (
      searchTerm: string,
      minBaseScore: number,
      allowAlternateVersions: boolean
    ): Promise<Array<{ track: ScTrack; baseScore: number; totalRank: number }>> => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const resp = await fetch(
            `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(searchTerm)}&limit=25&client_id=${encodeURIComponent(clientId)}`,
            { signal: AbortSignal.timeout(4500) }
          );
          if ((resp.status === 401 || resp.status === 403) && attempt === 0) {
            clientId = await this.getSoundCloudClientId(true);
            if (!clientId) return [];
            continue;
          }
          if (!resp.ok) return [];
          const data = (await resp.json()) as { collection?: ScTrack[] };

          // Strictly reject SoundCloud Go+ 30-second previews (policy === 'SNIP', snipped === true, or < 55s)
          // Allow long DJ mixes/playlists when expectedDurSec is long (>= 900s) or unknown
          const maxDurMs =
            expectedDurSec >= 900
              ? Math.max(expectedDurSec * 1.8, 14400) * 1000
              : expectedDurSec > 0
              ? Math.max(expectedDurSec * 1.75, expectedDurSec + 90) * 1000
              : 14400 * 1000;

          return (data.collection || [])
            .filter((t) => {
              if (t.policy === 'SNIP') return false;
              const durMs = Number(t.duration || 0);
              if (durMs < 55000 || durMs > maxDurMs) return false;
              return (t.media?.transcodings || []).some((tr) =>
                this.isUnencryptedSoundCloudTranscoding(tr, false)
              );
            })
            .map((t) => {
              const baseScore = this.computeBaseMatchScore(
                matchTarget,
                t.title || '',
                t.user?.username || ''
              );
              const versionPenalty = this.computeVersionPenalty(
                matchTarget,
                t.title || '',
                t.user?.username || ''
              );
              const hasProgressive = (t.media?.transcodings || []).some(
                (tr) => !tr.snipped && tr.format?.protocol === 'progressive'
              );
              const durSec = Math.round((t.duration || 0) / 1000);
              let durationBonus = durSec >= 90 ? 0.6 : 0;
              if (expectedDurSec > 0 && expectedDurSec < 900) {
                const diff = Math.abs(durSec - expectedDurSec);
                if (diff <= 10) durationBonus += 2.6;
                else if (diff <= 25) durationBonus += 1.5;
                else if (diff <= 45) durationBonus += 0.6;
                else if (diff > 65) durationBonus -= 2.5;
              }
              // Strongly prefer clean original uploads over remixes/edits, while keeping alternate versions
              // available when SoundCloud snips all official label uploads (prevents silent NO_SOUND!)
              const totalRank =
                baseScore * 10 -
                versionPenalty * 5.5 +
                durationBonus +
                (hasProgressive ? 0.6 : 0);
              return { track: t, baseScore, versionPenalty, totalRank };
            })
            .filter((item) => {
              if (item.baseScore < minBaseScore) return false;
              if (!allowAlternateVersions && item.versionPenalty >= 0.35) return false;
              return true;
            })
            .sort((a, b) => b.totalRank - a.totalRank)
            .slice(0, 6);
        } catch {
          return [];
        }
      }
      return [];
    };

    // Pass 1: clean original full non-snipped tracks on exact query
    let candidates = await searchOnce(cleaned, 0.5, false);
    for (const item of candidates) {
      const streamUrl = await this.extractSoundCloudTranscodingUrl(item.track, clientId, false);
      if (streamUrl) return streamUrl;
    }

    // Pass 2: query with "original" to surface clean full uploads when official tracks are Go+ snipped
    const extraOrig = await searchOnce(`${cleaned} original`, 0.45, false);
    for (const item of extraOrig) {
      const streamUrl = await this.extractSoundCloudTranscodingUrl(item.track, clientId, false);
      if (streamUrl) return streamUrl;
    }

    // Pass 3: allow full-length alternate versions (e.g. remix/edit/live) if ALL official label uploads are Go+ snipped
    candidates = await searchOnce(cleaned, 0.42, true);
    for (const item of candidates) {
      const streamUrl = await this.extractSoundCloudTranscodingUrl(item.track, clientId, false);
      if (streamUrl) return streamUrl;
    }

    return null;
  }

  private async resolveHearthisFullAudio(
    query: string,
    expectedLabel?: string
  ): Promise<string | null> {
    const cleaned = this.cleanSearchQuery(query);
    if (!cleaned) return null;
    const matchTarget = expectedLabel || cleaned;
    try {
      const resp = await fetch(
        `https://api-v2.hearthis.at/search/?t=${encodeURIComponent(cleaned)}&count=10`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (!resp.ok) return null;
      const items = (await resp.json()) as Array<{
        title?: string;
        duration?: string | number;
        stream_url?: string;
        user?: { username?: string };
      }>;
      if (!Array.isArray(items)) return null;
      const best = items
        .filter((t) => Boolean(t.stream_url) && Number(t.duration || 0) >= 60)
        .map((t) => {
          const base = this.computeBaseMatchScore(
            matchTarget,
            t.title || '',
            t.user?.username || ''
          );
          const pen = this.computeVersionPenalty(
            matchTarget,
            t.title || '',
            t.user?.username || ''
          );
          return { streamUrl: String(t.stream_url), base, rank: base * 10 - pen * 3 };
        })
        .filter((t) => t.base >= 0.45)
        .sort((a, b) => b.rank - a.rank)[0];
      return best && isSafeRemoteStreamUrl(best.streamUrl) ? best.streamUrl : null;
    } catch {
      return null;
    }
  }

  private async resolveAudiusFullAudio(
    query: string,
    expectedLabel?: string,
    expectedDurationSec?: number
  ): Promise<string | null> {
    const cleaned = this.cleanSearchQuery(query);
    if (!cleaned) return null;
    const matchTarget = expectedLabel || cleaned;
    const expectedDurSec = expectedDurationSec && expectedDurationSec >= 60 ? expectedDurationSec : 0;
    try {
      const resp = await fetch(
        `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(cleaned)}&app_name=SonoraDeck`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (!resp.ok) return null;
      const data = (await resp.json()) as {
        data?: Array<{
          id?: string;
          title?: string;
          duration?: number;
          is_streamable?: boolean;
          user?: { name?: string; handle?: string };
        }>;
      };
      const best = (data.data || [])
        .filter((t) => Boolean(t.id) && t.is_streamable !== false && Number(t.duration || 0) >= 60)
        .map((t) => {
          let score = this.computeTrackMatchScore(
            matchTarget,
            t.title || '',
            t.user?.name || t.user?.handle || ''
          );
          if (expectedDurSec > 0 && t.duration) {
            const diff = Math.abs(t.duration - expectedDurSec);
            if (diff <= 20) score += 0.1;
            else if (diff > 90) score -= 0.15;
          }
          return { id: String(t.id), score };
        })
        .filter((t) => t.score >= 0.55)
        .sort((a, b) => b.score - a.score)[0];

      if (!best) return null;
      const streamUrl = `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(best.id)}/stream?app_name=SonoraDeck`;
      return isSafeRemoteStreamUrl(streamUrl) ? streamUrl : null;
    } catch {
      return null;
    }
  }

  private async fetchYouTubeOembedQuery(videoUrl: string): Promise<string> {
    try {
      const resp = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`,
        { signal: AbortSignal.timeout(3000) }
      );
      if (!resp.ok) return '';
      const data = (await resp.json()) as { title?: string; author_name?: string };
      return `${data.author_name || ''} ${data.title || ''}`.trim();
    } catch {
      return '';
    }
  }

  private async isUnboundedStreamPlayable(url: string, userAgent?: string): Promise<boolean> {
    if (!url || !isSafeRemoteStreamUrl(url)) return false;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3500);
    try {
      // Probe with an UNBOUNDED GET (no Range header), matching FFmpeg's exact request.
      // YouTube SABR/PO-token URLs return 206 for Range: bytes=0-1023 but 403 for unbounded GET!
      const resp = await fetch(url, {
        method: 'GET',
        headers: userAgent ? { 'User-Agent': userAgent } : undefined,
        signal: ac.signal,
      });
      const ok = resp.ok;
      ac.abort();
      return ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async resolveYouTubeAudioUrl(
    videoId: string
  ): Promise<{ url: string; userAgent?: string } | null> {
    const yt = await this.getYouTubeClient();

    // Primary: IOS client (returns FFmpeg-playable HTTP 200 direct audio/mp4 & HLS live streams!)
    try {
      const info = await yt.getBasicInfo(videoId, { client: 'IOS' });
      const sd = info.streaming_data;
      if (sd?.hls_manifest_url && info.basic_info?.is_live) {
        if (await this.isUnboundedStreamPlayable(sd.hls_manifest_url, IOS_YT_USER_AGENT)) {
          return { url: sd.hls_manifest_url, userAgent: IOS_YT_USER_AGENT };
        }
      }
      const audioFormats = (sd?.adaptive_formats || [])
        .filter((f) => f.has_audio && !f.has_video && Boolean(f.url))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      for (const fmt of audioFormats.slice(0, 2)) {
        if (fmt.url && (await this.isUnboundedStreamPlayable(fmt.url, IOS_YT_USER_AGENT))) {
          return { url: fmt.url, userAgent: IOS_YT_USER_AGENT };
        }
      }
      if (sd?.hls_manifest_url && (await this.isUnboundedStreamPlayable(sd.hls_manifest_url, IOS_YT_USER_AGENT))) {
        return { url: sd.hls_manifest_url, userAgent: IOS_YT_USER_AGENT };
      }
    } catch {
      // fall through
    }

    // Secondary: ANDROID_VR client — ONLY accept if unbounded GET returns HTTP 200 (never 403 SABR traps!)
    try {
      const info = await yt.getBasicInfo(videoId, { client: 'ANDROID_VR' as 'ANDROID' });
      const sd = info.streaming_data;
      const audioFormats = (sd?.adaptive_formats || [])
        .filter((f) => f.has_audio && !f.has_video && Boolean(f.url))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      if (audioFormats[0]?.url && (await this.isUnboundedStreamPlayable(audioFormats[0].url))) {
        return { url: audioFormats[0].url };
      }
      if (sd?.hls_manifest_url && (await this.isUnboundedStreamPlayable(sd.hls_manifest_url))) {
        return { url: sd.hls_manifest_url };
      }
    } catch {
      // ignore
    }

    return null;
  }

  public async resolvePlayableAudioInput(
    track: DiscordPlayableTrack,
    options?: { excludeUrls?: Set<string> }
  ): Promise<{ input: string; isLocalFile: boolean; userAgent?: string; sourceLabel: string } | null> {
    const cacheKey = track.id || track.url;
    if (!options?.excludeUrls?.size && cacheKey) {
      const cached = this.resolvedAudioCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.resolved;
      }
    }
    const resolved = await this.resolveTrackAudioInput(track, options?.excludeUrls);
    if (resolved && !options?.excludeUrls?.size && cacheKey) {
      if (this.resolvedAudioCache.size > 40) {
        const firstKey = this.resolvedAudioCache.keys().next().value;
        if (firstKey) this.resolvedAudioCache.delete(firstKey);
      }
      this.resolvedAudioCache.set(cacheKey, {
        resolved,
        expiresAt: Date.now() + 3 * 60 * 1000,
      });
    }
    return resolved;
  }

  private async resolveTrackAudioInput(
    track: DiscordPlayableTrack,
    excludeUrls?: Set<string>
  ): Promise<{ input: string; isLocalFile: boolean; userAgent?: string; sourceLabel: string } | null> {
    const isExcluded = (u: string) => Boolean(excludeUrls && excludeUrls.has(u));

    // 1. Local 2 GB SQLite Uploaded Media (/api/media/files/med_<hex16>)
    const localRef = `${track.streamUrl || ''} ${track.url || ''}`;
    const localMatch = localRef.match(/\/api\/media\/files\/(med_[a-f0-9]{16})/);
    if (localMatch?.[1]) {
      const rec = getUploadedMediaById(localMatch[1]);
      if (rec) {
        const filePath = path.resolve(UPLOADS_DIR, rec.storedFilename);
        if (filePath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(filePath)) {
          return { input: filePath, isLocalFile: true, sourceLabel: 'Upload' };
        }
      }
    }

    // 2. Direct HTTP/HTTPS Full Audio Stream (Webradio, HLS .m3u8, MP3/AAC/OGG/FLAC)
    // NEVER stream 30-second preview snippets (iTunes/Spotify/Deezer) as direct audio!
    if (
      track.sourcePlatform !== 'spotify' &&
      track.streamUrl &&
      !isPreviewSnippetUrl(track.streamUrl) &&
      !isExcluded(track.streamUrl) &&
      isSafeRemoteStreamUrl(track.streamUrl)
    ) {
      return { input: track.streamUrl, isLocalFile: false, sourceLabel: 'Direkt-Stream' };
    }

    // 3. Direct SoundCloud URL (only full non-snipped tracks)
    if (/soundcloud\.com\//i.test(track.url) && !/soundcloud\.com\/search/i.test(track.url)) {
      const scDirect = await this.resolveSoundCloudDirectUrl(track.url);
      if (scDirect && !isExcluded(scDirect)) {
        return { input: scDirect, isLocalFile: false, sourceLabel: 'SoundCloud' };
      }
    }

    // 4. Direct YouTube Video or Livestream (also checks resolved embedUrl for Spotify tracks)
    const ytId = extractYouTubeId(track.url) || extractYouTubeId(track.embedUrl || '');
    if (ytId) {
      const ytAudio = await this.resolveYouTubeAudioUrl(ytId);
      if (ytAudio && !isExcluded(ytAudio.url)) {
        return {
          input: ytAudio.url,
          isLocalFile: false,
          userAgent: ytAudio.userAgent,
          sourceLabel: track.sourcePlatform === 'spotify' ? 'Spotify → YouTube' : 'YouTube',
        };
      }
    }

    // Prepare progressive search queries (clean YouTube SEO titles, emojis, label channels)
    let queries = this.buildSearchFallbackQueries(track.title || '', track.artist || '');
    if (ytId && (queries.length === 0 || /^youtube/i.test(queries[0]))) {
      const oembedQuery = await this.fetchYouTubeOembedQuery(track.url);
      if (oembedQuery) {
        queries = this.buildSearchFallbackQueries(oembedQuery, '');
      }
    }

    if (queries.length > 0) {
      const primaryQuery = queries[0];

      // 5. For non-YouTube tracks (Spotify / /play search), try verified IOS YouTube audio first
      if (!ytId) {
        try {
          const candidates = await this.searchYouTubeHtmlCandidates(primaryQuery, track.durationSec);
          for (const cand of candidates.slice(0, 1)) {
            const ytAudio = await this.resolveYouTubeAudioUrl(cand.id);
            if (ytAudio && !isExcluded(ytAudio.url)) {
              return {
                input: ytAudio.url,
                isLocalFile: false,
                userAgent: ytAudio.userAgent,
                sourceLabel: track.sourcePlatform === 'spotify' ? 'Spotify → YouTube' : 'YouTube',
              };
            }
          }
        } catch {
          // fall through to verified full SoundCloud stream
        }
      }

      // 6. Verified Full Non-Snipped SoundCloud Stream (tries clean query + SEO-shortened fallbacks!)
      const expectedDur = track.durationSec && track.durationSec >= 60 ? track.durationSec : undefined;
      for (const q of queries) {
        const scStream = await this.resolveSoundCloudSearchAudio(q, q, expectedDur);
        if (scStream && !isExcluded(scStream)) {
          return {
            input: scStream,
            isLocalFile: false,
            sourceLabel:
              track.sourcePlatform === 'spotify'
                ? 'Spotify → SoundCloud (Voll)'
                : ytId
                ? 'YouTube → SoundCloud (Werbefrei)'
                : 'SoundCloud (Voll)',
          };
        }
      }

      // 7. Verified Full-Length Audius Stream (never 30-second previews!)
      for (const q of queries.slice(0, 2)) {
        const audiusStream = await this.resolveAudiusFullAudio(q, q, expectedDur);
        if (audiusStream && !isExcluded(audiusStream)) {
          return {
            input: audiusStream,
            isLocalFile: false,
            sourceLabel:
              track.sourcePlatform === 'spotify'
                ? 'Spotify → Audius (Voll)'
                : ytId
                ? 'YouTube → Audius (Werbefrei)'
                : 'Audius (Voll)',
          };
        }
      }

      // 8. Verified Full-Length Hearthis.at Stream (great for mixes, charts, techno, rap!)
      for (const q of queries.slice(0, 2)) {
        const htStream = await this.resolveHearthisFullAudio(q, q);
        if (htStream && !isExcluded(htStream)) {
          return {
            input: htStream,
            isLocalFile: false,
            sourceLabel:
              track.sourcePlatform === 'spotify'
                ? 'Spotify → Hearthis (Voll)'
                : ytId
                ? 'YouTube → Hearthis (Werbefrei)'
                : 'Hearthis (Voll)',
          };
        }
      }
    }

    return null;
  }

  private async ensureReadyConnection(
    autoGuildId?: string,
    autoVoiceChannelId?: string
  ): Promise<VoiceConnection | null> {
    if (!this.client || !this.client.isReady()) return null;

    let connection = this.activeConnection;
    if (
      (!connection || connection.state.status === VoiceConnectionStatus.Destroyed) &&
      autoGuildId &&
      autoVoiceChannelId
    ) {
      const joined = await this.joinVoice(autoGuildId, autoVoiceChannelId);
      if (!joined.ok) return null;
      connection = this.activeConnection;
    }
    if (!connection) return null;

    if (connection.state.status !== VoiceConnectionStatus.Ready) {
      try {
        await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
      } catch {
        this.status.lastAudioError = 'Discord Voice-Verbindung noch nicht bereit.';
        this.emitChange();
        return null;
      }
    }

    connection.subscribe(this.audioPlayer);
    return connection;
  }

  async playTestTone(
    autoGuildId?: string,
    autoVoiceChannelId?: string
  ): Promise<{ ok: boolean; error?: string; encryptionMode?: string }> {
    const connection = await this.ensureReadyConnection(autoGuildId, autoVoiceChannelId);
    if (!connection) {
      return {
        ok: false,
        error:
          this.status.lastAudioError ||
          'Bot ist in keinem Discord Sprachkanal verbunden. Bitte zuerst einem Sprachkanal beitreten.',
      };
    }

    const seq = ++this.playRequestSeq;
    this.killActiveFfmpeg();

    // Synthesize a pleasant 3-second dual-tone chord directly with FFmpeg (zero external network needed)
    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=3',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=554.37:duration=3',
        '-filter_complex',
        'amix=inputs=2:duration=shortest,volume=0.35',
        '-f',
        's16le',
        '-ar',
        '48000',
        '-ac',
        '2',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    this.activeFfmpeg = ffmpeg;
    ffmpeg.stdout.on('error', () => {});

    let stderrBuf = '';
    ffmpeg.stderr?.on('data', (d: Buffer) => {
      stderrBuf = (stderrBuf + d.toString('utf8')).slice(-240);
    });
    ffmpeg.on('error', (err) => {
      if (seq === this.playRequestSeq) {
        this.status.lastAudioError = `FFmpeg Test-Ton Fehler: ${err.message}`;
        this.emitChange();
      }
    });
    ffmpeg.on('close', (code) => {
      if (seq === this.playRequestSeq && code && code !== 0 && stderrBuf.trim()) {
        this.status.lastAudioError = stderrBuf.trim();
        this.emitChange();
      }
    });

    const resource = createAudioResource(ffmpeg.stdout, {
      inputType: StreamType.Raw,
      inlineVolume: true,
    });
    resource.volume?.setVolume(0.8);
    this.activeResource = resource;
    this.status.activeAudioSource = 'Test-Ton (440/554 Hz)';
    connection.subscribe(this.audioPlayer);
    this.audioPlayer.play(resource);
    this.refreshConnectionTelemetry();
    this.emitChange();
    return { ok: true, encryptionMode: this.status.encryptionMode };
  }

  async playTrack(
    track: DiscordPlayableTrack,
    options: {
      volume: number;
      muted: boolean;
      filter: string;
      autoGuildId?: string;
      autoVoiceChannelId?: string;
    }
  ): Promise<void> {
    this.activeRecoveryCount = 0;
    this.activeFailedInputUrls.clear();
    return this.playTrackInternal(track, options, 0, false);
  }

  private async playTrackInternal(
    track: DiscordPlayableTrack,
    options: {
      volume: number;
      muted: boolean;
      filter: string;
      autoGuildId?: string;
      autoVoiceChannelId?: string;
    },
    seekSec: number,
    isRecovery: boolean
  ): Promise<void> {
    const seq = ++this.playRequestSeq;

    // Immediately halt previous track & kill previous FFmpeg so skip/track switches never lag or overlap
    this.activeTrackId = '';
    this.activeTrackIsLive = false;
    this.activeFfmpegExitCode = null;
    this.activeResolvedInputUrl = '';
    this.activeTrackRef = track;
    this.activePlayOptions = { ...options };
    this.audioPlayer.stop(true);
    this.killActiveFfmpeg();
    this.activeResource = null;
    this.currentVolume = Math.max(0, Math.min(100, Math.round(options.volume)));
    this.currentMuted = Boolean(options.muted);

    const connection = await this.ensureReadyConnection(
      options.autoGuildId,
      options.autoVoiceChannelId
    );
    if (!connection || seq !== this.playRequestSeq) return;

    this.status.playerStatus = 'buffering';
    if (!isRecovery) {
      this.status.lastAudioError = '';
    }
    this.emitChange();

    const resolved =
      (await this.resolvePlayableAudioInput(
        track,
        isRecovery ? { excludeUrls: this.activeFailedInputUrls } : undefined
      )) || (isRecovery ? await this.resolvePlayableAudioInput(track) : null);
    if (seq !== this.playRequestSeq) return;

    if (!resolved) {
      this.killActiveFfmpeg();
      this.activeTrackRef = null;
      this.status.playerStatus = 'idle';
      this.status.lastAudioError = `Konnte keinen Audio-Stream für „${track.title}“ extrahieren.`;
      this.emitChange();
      return;
    }

    if (!resolved.isLocalFile && !isSafeRemoteStreamUrl(resolved.input)) {
      this.killActiveFfmpeg();
      this.activeTrackRef = null;
      this.status.playerStatus = 'idle';
      this.status.lastAudioError = 'Audio-Quelle wurde aus Sicherheitsgründen blockiert.';
      this.emitChange();
      return;
    }

    this.killActiveFfmpeg();
    this.activeResolvedInputUrl = resolved.input;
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
      '-probesize',
      '1000000',
      '-analyzeduration',
      '2000000',
    ];
    if (!resolved.isLocalFile) {
      if (resolved.userAgent) {
        ffmpegArgs.push('-user_agent', resolved.userAgent);
      }
      ffmpegArgs.push(
        '-thread_queue_size',
        '4096',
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
      if (track.isLive) {
        ffmpegArgs.push('-reconnect_at_eof', '1');
      }
      if (isHlsInput) {
        ffmpegArgs.push('-http_persistent', '0');
      }
    }
    if (seekSec > 0 && !track.isLive) {
      ffmpegArgs.push('-ss', String(Math.floor(seekSec)));
    }
    ffmpegArgs.push('-i', resolved.input, '-map', '0:a:0', '-vn', '-sn', '-dn');

    const af = buildFfmpegFilterArg(options.filter);
    ffmpegArgs.push('-af', af || 'aresample=48000:async=1:first_pts=0');

    ffmpegArgs.push('-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');

    const ffmpeg = spawn('ffmpeg', ffmpegArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.activeFfmpeg = ffmpeg;
    ffmpeg.stdout.on('error', () => {});

    // 1 MB PCM jitter buffer (~5.5 seconds of 48kHz stereo PCM) eliminates underruns & stuttering
    const pcmBuffer = new PassThrough({ highWaterMark: 1024 * 1024 });
    pcmBuffer.on('error', () => {});
    this.activeAudioBuffer = pcmBuffer;
    ffmpeg.stdout.pipe(pcmBuffer);

    // Stream startup watchdog: abort cleanly if upstream audio stalls >18s during buffering
    this.clearStreamWatchdog();
    this.streamWatchdogTimer = setTimeout(() => {
      if (seq === this.playRequestSeq && this.status.playerStatus === 'buffering') {
        this.status.lastAudioError = 'Audio-Stream Zeitüberschreitung (Upstream antwortet nicht).';
        this.audioPlayer.stop(true);
        this.killActiveFfmpeg();
        this.emitChange();
      }
    }, 18_000);

    let stderrBuf = '';
    ffmpeg.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-300);
    });

    ffmpeg.on('error', (err) => {
      if (seq === this.playRequestSeq) {
        this.activeFfmpegExitCode = 1;
        this.clearStreamWatchdog();
        this.status.lastAudioError = `FFmpeg Fehler: ${err.message}`;
        this.emitChange();
      }
    });

    ffmpeg.on('close', (code) => {
      if (seq === this.playRequestSeq) {
        this.activeFfmpegExitCode = code ?? 0;
        if (code && code !== 0 && stderrBuf.trim()) {
          this.clearStreamWatchdog();
          this.status.lastAudioError = `Audio-Stream beendet: ${stderrBuf.trim().slice(0, 140)}`;
          this.emitChange();
        }
      }
    });

    // Pre-roll ~250ms (48 KB PCM) into jitter buffer before playback starts so frame #1 never stutters
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pcmBuffer.off('readable', onReadable);
        ffmpeg.off('close', done);
        resolve();
      };
      const onReadable = () => {
        if (pcmBuffer.readableLength >= 48 * 1024) {
          done();
        }
      };
      const timer = setTimeout(done, 450);
      pcmBuffer.on('readable', onReadable);
      ffmpeg.once('close', done);
      if (pcmBuffer.readableLength >= 48 * 1024) done();
    });

    if (seq !== this.playRequestSeq || this.activeAudioBuffer !== pcmBuffer) return;

    const resource = createAudioResource(pcmBuffer, {
      inputType: StreamType.Raw,
      inlineVolume: true,
      silencePaddingFrames: 5,
    });

    // Apply latest live volume (preserves volume adjustments made during buffering)
    this.applyVolumeToResource(resource, this.currentVolume, this.currentMuted);

    this.activeResource = resource;
    this.activeTrackId = track.id;
    this.activeTrackIsLive = Boolean(track.isLive);
    this.activePlaybackStartedAtMs = Date.now();
    this.activePlaybackOffsetSec = seekSec;
    this.status.activeAudioSource = resolved.sourceLabel;
    connection.subscribe(this.audioPlayer);
    this.audioPlayer.play(resource);
    this.updateActivity(track.title);
    this.refreshConnectionTelemetry();
  }

  private applyVolumeToResource(resource: AudioResource | null, volume: number, muted: boolean): void {
    if (!resource?.volume) return;
    if (muted || volume <= 0) {
      resource.volume.setVolume(0);
      return;
    }
    const clamped = Math.max(0, Math.min(100, volume));
    // Logarithmic perceptual volume scaling so 10-50% is genuinely quiet in Discord Voice
    resource.volume.setVolumeLogarithmic(clamped / 100);
  }

  setVolume(volume: number, muted: boolean): void {
    this.currentVolume = Math.max(0, Math.min(100, Math.round(volume)));
    this.currentMuted = Boolean(muted);
    this.applyVolumeToResource(this.activeResource, this.currentVolume, this.currentMuted);
  }

  pauseAudio(): void {
    if (this.audioPlayer.state.status === AudioPlayerStatus.Playing) {
      this.audioPlayer.pause();
    }
  }

  resumeAudio(): void {
    if (this.audioPlayer.state.status === AudioPlayerStatus.Paused) {
      this.audioPlayer.unpause();
    }
  }

  stopAudio(preservePendingResume = false): void {
    this.playRequestSeq += 1;
    this.activeTrackId = '';
    this.activeTrackIsLive = false;
    this.activeTrackRef = null;
    this.activeRecoveryCount = 0;
    this.activeFailedInputUrls.clear();
    if (!preservePendingResume) {
      this.pendingResumeAfterReconnect = null;
    }
    this.audioPlayer.stop(true);
    this.killActiveFfmpeg();
    this.activeResource = null;
    this.status.playerStatus = 'idle';
  }

  leaveVoice(): void {
    this.intentionalVoiceDisconnect = true;
    this.pendingResumeAfterReconnect = null;
    this.clearVoiceReconnectTimer();
    this.voiceReconnectAttempts = 0;
    this.desiredGuildId = '';
    this.desiredVoiceChannelId = '';
    this.stopAudio(false);
    const conn = this.activeConnection || (this.status.activeGuildId ? getVoiceConnection(this.status.activeGuildId) : null);
    this.activeConnection = null;
    if (conn && conn.state.status !== VoiceConnectionStatus.Destroyed) {
      try {
        conn.destroy();
      } catch {
        // ignore
      }
    }
    this.status.voiceConnected = false;
    this.status.voiceState = 'disconnected';
    this.status.activeGuildId = '';
    this.status.activeGuildName = '';
    this.status.activeVoiceChannelId = '';
    this.status.activeVoiceChannelName = '';
    this.emitChange();
  }

  async disconnect(): Promise<void> {
    this.leaveVoice();
    this.connecting = false;
    this.activeToken = '';
    if (this.client) {
      try {
        this.client.destroy();
      } catch {
        // ignore
      }
      this.client = null;
    }
    this.status.gatewayConnected = false;
    this.status.guildCount = 0;
    this.status.voiceConnected = false;
    this.status.voiceState = 'disconnected';
    this.status.playerStatus = 'idle';
    this.status.activeGuildId = '';
    this.status.activeGuildName = '';
    this.status.activeVoiceChannelId = '';
    this.status.activeVoiceChannelName = '';
  }
}

export const discordRuntime = new DiscordBotRuntime();
