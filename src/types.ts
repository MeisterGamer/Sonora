export type UserRole = 'admin' | 'dj' | 'moderator' | 'user' | 'listener';
export type UserStatus = 'active' | 'muted' | 'banned';

export type MediaPlatform =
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

export type PlaybackMode =
  | 'direct-audio'
  | 'youtube-embed'
  | 'soundcloud-embed'
  | 'spotify-embed'
  | 'vimeo-embed'
  | 'mixcloud-embed'
  | 'external-worker';

export type RepeatMode = 'off' | 'track' | 'queue';
export type AudioFilter = 'flat' | 'bassboost' | 'nightcore' | 'vocal' | 'vaporwave' | 'radio';

export interface UserProfile {
  uid: string;
  displayName: string;
  photoURL?: string;
  role: UserRole;
  status: UserStatus;
  assignedDiscordTag?: string;
  assignedTs3Uid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface QueueTrack {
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

export interface ConnectedPresence {
  uid: string;
  displayName: string;
  role: UserRole;
}

export interface BridgeRuntimeInfo {
  configured: boolean;
  connected: boolean;
  botIdentity: string;
  serverLabel: string;
  channelLabel: string;
  workerOnline: boolean;
}

export interface BotRuntimeState {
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

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  ownerId: string;
  ownerName: string;
  visibility: 'shared' | 'private';
  platformScope: 'both' | 'discord' | 'ts3';
  trackCount: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PlaylistTrack {
  id: string;
  playlistId: string;
  ownerId: string;
  visibility: 'shared' | 'private';
  title: string;
  artist?: string;
  url: string;
  sourcePlatform: MediaPlatform;
  durationSec: number;
  artworkUrl?: string;
  addedByUid: string;
  addedByName: string;
  createdAt?: unknown;
}

export interface BotConfig {
  id: 'discord' | 'ts3' | 'global';
  platform: 'discord' | 'ts3' | 'global';
  botNickname: string;
  targetServerLabel?: string;
  targetChannelLabel?: string;
  defaultVolume: number;
  maxQueueLength: number;
  voteSkipRatio: number;
  autoDisconnectMin: number;
  allowListenerRequests: boolean;
  enabled: boolean;
  allowedPlatforms: string[];
  setupCompleted?: boolean;
  discordClientId?: string;
  updatedByUid: string;
  updatedAt?: unknown;
}

export interface SetupDiagnostics {
  webServerOnline: boolean;
  firebaseConfigured: boolean;
  sqliteReady: boolean;
  sqliteFile: string;
  setupCompleted: boolean;
  discordTokenSet: boolean;
  discordConnected: boolean;
  discordBotIdentity: string;
  ts3Configured: boolean;
  ts3Connected: boolean;
  ts3Identity: string;
  workerSecretSet: boolean;
  connectedWorkers: number;
  wsEndpoint: string;
  checkedAt: number;
}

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

export interface DiscordGuildInfo {
  id: string;
  name: string;
  iconUrl: string;
  memberCount: number;
  ownerId?: string;
  roles?: DiscordRoleInfo[];
  voiceChannels: DiscordVoiceChannelInfo[];
  textChannels?: DiscordTextChannelInfo[];
}

export interface DiscordInspection {
  valid: boolean;
  error?: string;
  botId: string;
  botUsername: string;
  applicationId: string;
  botPublic: boolean;
  botRequireCodeGrant: boolean;
  gatewayConnected: boolean;
  voiceConnected: boolean;
  voiceState?: string;
  playerStatus?: string;
  lastAudioError?: string;
  daveProtocolReady?: boolean;
  activeGuildId: string;
  activeGuildName: string;
  activeVoiceChannelId: string;
  activeVoiceChannelName: string;
  guilds: DiscordGuildInfo[];
}

export interface SqliteSetupConfig {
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
    oauthSecretConfigured?: boolean;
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

export interface UploadedMediaItem {
  id: string;
  originalName: string;
  title: string;
  artist: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  uploadedByUid: string;
  uploadedByName: string;
  createdAt: string;
  streamUrl: string;
}

export interface YouTubeBrowserItem {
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

export interface SpotifyBrowserItem {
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

export interface AuditLog {
  id: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  target?: string;
  platform: 'discord' | 'ts3' | 'both' | 'system';
  createdAt?: unknown;
}

export interface SearchTrackResult {
  id: string;
  title: string;
  artist: string;
  album: string;
  url: string;
  streamUrl: string;
  artworkUrl: string;
  durationSec: number;
  sourcePlatform: MediaPlatform;
  playbackMode: PlaybackMode;
  isLive: boolean;
}

export interface DiscordRoleInfo {
  id: string;
  name: string;
  color: number;
}

export type ServerRole = 'owner' | 'admin' | 'dj' | 'moderator';

export interface GlobalOwnerRecord {
  id: string;
  label: string;
  email: string;
  uid: string;
  discordUserId: string;
  isPrimary: boolean;
  addedBy: string;
  createdAt: string;
}

export interface ServerMembershipRecord {
  id: string;
  serverId: string;
  role: ServerRole;
  label: string;
  email: string;
  uid: string;
  discordUserId: string;
  ts3Uid: string;
  addedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DirectoryUserRecord {
  uid: string;
  displayName: string;
  email: string;
  globalRole: UserRole;
  status: UserStatus;
  lastSeenAt: string;
}

export interface UserAccessSummary {
  uid: string;
  email: string;
  globalRole: UserRole;
  isGlobalOwner: boolean;
  isGlobalAdmin: boolean;
  canManageGlobalBot: boolean;
  canManageAnyServer: boolean;
  serverRoles: Record<string, ServerRole>;
}

export interface ManagedServer {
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
  ownerCount?: number;
  adminCount?: number;
  memberCount?: number;
  myRole?: ServerRole | 'global_owner' | 'global_admin' | null;
  createdAt: string;
  updatedAt: string;
}

export type CommandCategory = 'playback' | 'queue' | 'voice' | 'audio' | 'info' | 'custom';
export type CustomCommandAction = 'reply' | 'play_url' | 'set_filter';

export interface BotCommandConfig {
  id: string;
  name: string;
  description: string;
  category: CommandCategory;
  isBuiltin: boolean;
  enabled: boolean;
  allowedRoles: UserRole[];
  allowedDiscordRoleIds: string[];
  cooldownSec: number;
  platforms: Array<'discord' | 'ts3' | 'web'>;
  customAction: CustomCommandAction;
  customPayload: string;
  usageCount: number;
  updatedAt: string;
}

export interface RoleCapabilities {
  label: string;
  shortLabel: string;
  description: string;
  canControlPlayback: boolean;
  canStartStopPlayback: boolean;
  canManageVolumeAndDsp: boolean;
  canForceSkip: boolean;
  canRemoveQueue: boolean;
  canClearQueue: boolean;
  canEnqueue: boolean;
  canManagePlaylists: boolean;
  canManageBotConfig: boolean;
  canManageRoles: boolean;
}

export const ROLE_MATRIX: Record<UserRole, RoleCapabilities> = {
  admin: {
    label: 'Administrator',
    shortLabel: 'Admin',
    description: 'Vollzugriff auf Discord & TS3 Instanzen, Rollenvergabe, Sicherheit, Wiedergabe und Playlists.',
    canControlPlayback: true,
    canStartStopPlayback: true,
    canManageVolumeAndDsp: true,
    canForceSkip: true,
    canRemoveQueue: true,
    canClearQueue: true,
    canEnqueue: true,
    canManagePlaylists: true,
    canManageBotConfig: true,
    canManageRoles: true,
  },
  dj: {
    label: 'DJ / Deck-Master',
    shortLabel: 'DJ',
    description: 'Volle Kontrolle über Wiedergabe, Lautstärke, DSP-Audiofilter, Warteschlange und Playlists.',
    canControlPlayback: true,
    canStartStopPlayback: true,
    canManageVolumeAndDsp: true,
    canForceSkip: true,
    canRemoveQueue: true,
    canClearQueue: true,
    canEnqueue: true,
    canManagePlaylists: true,
    canManageBotConfig: false,
    canManageRoles: false,
  },
  moderator: {
    label: 'Moderator',
    shortLabel: 'Mod',
    description: 'Kann Titel einreihen, unpassende Einträge aus der Warteschlange entfernen und Tracks überspringen.',
    canControlPlayback: false,
    canStartStopPlayback: false,
    canManageVolumeAndDsp: false,
    canForceSkip: true,
    canRemoveQueue: true,
    canClearQueue: false,
    canEnqueue: true,
    canManagePlaylists: true,
    canManageBotConfig: false,
    canManageRoles: false,
  },
  user: {
    label: 'User (Musik-Panel)',
    shortLabel: 'User',
    description: 'Darf im User-Panel nur Musik suchen, abspielen, in die Queue einreihen sowie Start/Pause und Stop steuern.',
    canControlPlayback: false,
    canStartStopPlayback: true,
    canManageVolumeAndDsp: false,
    canForceSkip: false,
    canRemoveQueue: false,
    canClearQueue: false,
    canEnqueue: true,
    canManagePlaylists: false,
    canManageBotConfig: false,
    canManageRoles: false,
  },
  listener: {
    label: 'Zuhörer',
    shortLabel: 'Zuhörer',
    description: 'Kann Live-Wiedergabe verfolgen, per Vote-Skip abstimmen und bei Freigabe Musikwünsche einreichen.',
    canControlPlayback: false,
    canStartStopPlayback: false,
    canManageVolumeAndDsp: false,
    canForceSkip: false,
    canRemoveQueue: false,
    canClearQueue: false,
    canEnqueue: true,
    canManagePlaylists: false,
    canManageBotConfig: false,
    canManageRoles: false,
  },
};
