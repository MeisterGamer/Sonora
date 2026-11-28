import type { MediaPlatform } from '../types';

export const STUDIO_ASSETS = {
  studioBoothHero: '/src/assets/images/hero_studio_booth_1795553247356.jpg',
  liveDeckBanner: '/src/assets/images/banner_live_deck_1795553247856.jpg',
  chillhopCover: '/src/assets/images/cover_chillhop_lofi_1795553247217.jpg',
  clubTechnoCover: '/src/assets/images/cover_club_techno_1795553247030.jpg',
  loungeJazzCover: '/src/assets/images/cover_lounge_jazz_1795553246466.jpg',
  ambientCover: '/src/assets/images/cover_studio_ambient_1795548210020.jpg',
  synthCover: '/src/assets/images/cover_electronic_synth_1795548210431.jpg',
  radioCover: '/src/assets/images/cover_radio_broadcast_1795548209993.jpg',
  consoleBanner: '/src/assets/images/banner_audio_console_1795548210842.jpg',
} as const;

export interface PlatformCatalogItem {
  id: MediaPlatform;
  name: string;
  domains: string;
  capabilities: string;
  exampleUrl: string;
}

export const MEDIA_PLATFORM_CATALOG: PlatformCatalogItem[] = [
  {
    id: 'youtube',
    name: 'YouTube & YouTube Music',
    domains: 'youtube.com · youtu.be · music.youtube.com',
    capabilities: 'Einzelvideos, Shorts, Livestreams & oEmbed-Vorschau',
    exampleUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  },
  {
    id: 'soundcloud',
    name: 'SoundCloud',
    domains: 'soundcloud.com · on.soundcloud.com',
    capabilities: 'Tracks, DJ-Sets, Remixe & Live-Widget-Monitor',
    exampleUrl: 'https://soundcloud.com/lofi_girl/sets/lofi-hip-hop-beats',
  },
  {
    id: 'spotify',
    name: 'Spotify',
    domains: 'open.spotify.com',
    capabilities: 'Tracks, Alben, Playlists & Episoden (Metadaten + Vollstream)',
    exampleUrl: 'https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b',
  },
  {
    id: 'twitch',
    name: 'Twitch',
    domains: 'twitch.tv',
    capabilities: 'Live-Kanäle, Musik-Streams & VODs via Worker-Bridge',
    exampleUrl: 'https://www.twitch.tv/monstercat',
  },
  {
    id: 'bandcamp',
    name: 'Bandcamp',
    domains: '*.bandcamp.com',
    capabilities: 'Indie-Releases, Alben & direkte Audio-Metadaten',
    exampleUrl: 'https://chillhop.bandcamp.com',
  },
  {
    id: 'mixcloud',
    name: 'Mixcloud',
    domains: 'mixcloud.com',
    capabilities: 'Lange DJ-Mixe, Radio-Shows & Widget-Wiedergabe',
    exampleUrl: 'https://www.mixcloud.com/NTSRadio/',
  },
  {
    id: 'vimeo',
    name: 'Vimeo',
    domains: 'vimeo.com',
    capabilities: 'HD-Musikvideos & Live-Auftritte',
    exampleUrl: 'https://vimeo.com/1084537',
  },
  {
    id: 'tiktok',
    name: 'TikTok & Dailymotion',
    domains: 'tiktok.com · dailymotion.com',
    capabilities: 'Kurzvideos, virale Audio-Clips & Extraktion via yt-dlp',
    exampleUrl: 'https://www.dailymotion.com',
  },
  {
    id: 'radio',
    name: 'Webradio & HLS-Streams',
    domains: 'Icecast · Shoutcast · .m3u8',
    capabilities: '24/7 Direkt-Streaming mit Echtzeit-DSP & Equalizer',
    exampleUrl: 'https://streams.fluxfm.de/Chillhop/mp3-320/audio/',
  },
  {
    id: 'direct',
    name: 'Direkte Audio-Dateien & 1.800+ weitere Seiten',
    domains: '.mp3 · .ogg · .flac · .wav · .opus · Apple Music · Deezer · Tidal · PeerTube · Reddit',
    capabilities: 'Universeller OpenGraph-Resolver + yt-dlp Audio-Pipeline',
    exampleUrl: 'https://streams.ilovemusic.de/iloveradio1.mp3',
  },
];

export interface PublicRadioStation {
  id: string;
  title: string;
  artist: string;
  genre: string;
  bitrate: string;
  url: string;
  artworkUrl: string;
}

export const PUBLIC_RADIO_STATIONS: PublicRadioStation[] = [
  {
    id: 'fluxfm-chillhop',
    title: 'FluxFM Chillhop',
    artist: 'Lofi & Instrumental Hip-Hop 24/7',
    genre: 'Chillhop',
    bitrate: '320 kbps MP3',
    url: 'https://streams.fluxfm.de/Chillhop/mp3-320/audio/',
    artworkUrl: STUDIO_ASSETS.chillhopCover,
  },
  {
    id: 'fluxfm-clubradio',
    title: 'FluxFM Clubradio',
    artist: 'House, Techno & Electronic Beats',
    genre: 'Club & Techno',
    bitrate: '320 kbps MP3',
    url: 'https://streams.fluxfm.de/Clubradio/mp3-320/audio/',
    artworkUrl: STUDIO_ASSETS.clubTechnoCover,
  },
  {
    id: 'ilove-radio',
    title: 'I Love Radio',
    artist: 'Charts, Pop & Dance 24/7',
    genre: 'Charts',
    bitrate: '128 kbps MP3',
    url: 'https://streams.ilovemusic.de/iloveradio1.mp3',
    artworkUrl: STUDIO_ASSETS.synthCover,
  },
  {
    id: 'ilove-2dance',
    title: 'I Love 2 Dance',
    artist: 'EDM, Club & Festival Mix',
    genre: 'Dance',
    bitrate: '128 kbps MP3',
    url: 'https://streams.ilovemusic.de/iloveradio2.mp3',
    artworkUrl: STUDIO_ASSETS.ambientCover,
  },
  {
    id: 'antenne-chillout',
    title: 'Antenne Bayern Chillout',
    artist: 'Ambient, Jazz & Lounge Beats',
    genre: 'Lounge',
    bitrate: '128 kbps MP3',
    url: 'https://stream.antenne.de/chillout/stream/mp3',
    artworkUrl: STUDIO_ASSETS.loungeJazzCover,
  },
  {
    id: 'dlf-live',
    title: 'Deutschlandfunk Live',
    artist: 'Öffentlich-Rechtlicher Livestream',
    genre: 'Broadcast',
    bitrate: '128 kbps MP3',
    url: 'https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3',
    artworkUrl: STUDIO_ASSETS.radioCover,
  },
];

export function formatPlatformLabel(platform: MediaPlatform): string {
  const labels: Record<MediaPlatform, string> = {
    youtube: 'YouTube',
    soundcloud: 'SoundCloud',
    spotify: 'Spotify',
    twitch: 'Twitch',
    vimeo: 'Vimeo',
    bandcamp: 'Bandcamp',
    tiktok: 'TikTok',
    mixcloud: 'Mixcloud',
    dailymotion: 'Dailymotion',
    radio: 'Webradio',
    direct: 'Direkt-Audio',
    other: 'Universal-Media',
  };
  return labels[platform] || 'Universal-Media';
}

export function formatDuration(seconds: number, isLive = false): string {
  if (isLive || !Number.isFinite(seconds) || seconds <= 0) {
    return isLive ? 'LIVE' : '00:00';
  }
  const s = Math.floor(seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getDefaultCover(platform: MediaPlatform): string {
  if (platform === 'radio') return STUDIO_ASSETS.radioCover;
  if (platform === 'soundcloud' || platform === 'mixcloud' || platform === 'twitch') {
    return STUDIO_ASSETS.clubTechnoCover;
  }
  if (platform === 'spotify') return STUDIO_ASSETS.loungeJazzCover;
  if (platform === 'youtube') return STUDIO_ASSETS.chillhopCover;
  return STUDIO_ASSETS.ambientCover;
}
