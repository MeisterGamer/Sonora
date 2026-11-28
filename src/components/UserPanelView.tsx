import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ClipboardPaste,
  Link2,
  ListMusic,
  ListPlus,
  Pause,
  Play,
  Plus,
  Search,
  Square,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatDuration, formatPlatformLabel, getDefaultCover } from '../lib/mediaPlatforms';
import type {
  BotRuntimeState,
  RoleCapabilities,
  SpotifyBrowserItem,
  YouTubeBrowserItem,
} from '../types';

interface UserPanelViewProps {
  state: BotRuntimeState;
  positionSec: number;
  capabilities: RoleCapabilities;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  onControl: (
    action: string,
    payload?: Record<string, unknown>
  ) => Promise<{ ok: boolean; error?: string }>;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

type SearchSourceTab = 'youtube' | 'spotify' | 'query';

const QUICK_SEARCH_SUGGESTIONS = [
  'Lofi Hip Hop',
  'Gaming Music Mix',
  'Techno & House',
  'Deutschrap Hits',
  'Rock Classics',
];

export function UserPanelView({
  state,
  positionSec,
  capabilities,
  searchInputRef,
  onControl,
  onNotify,
}: UserPanelViewProps) {
  const { getIdToken } = useAuth();

  const [sourceTab, setSourceTab] = useState<SearchSourceTab>('youtube');

  // YouTube search state
  const [ytQuery, setYtQuery] = useState('');
  const [ytLoading, setYtLoading] = useState(false);
  const [ytResults, setYtResults] = useState<YouTubeBrowserItem[]>([]);
  const [ytMode, setYtMode] = useState<'search' | 'video' | 'playlist'>('search');
  const [ytPlaylistTitle, setYtPlaylistTitle] = useState('');
  const [ytDetectedPlaylistId, setYtDetectedPlaylistId] = useState<string | null>(null);
  const [ytEnqueuingAll, setYtEnqueuingAll] = useState(false);
  const ytInitialLoaded = useRef(false);

  // Spotify search state
  const [spQuery, setSpQuery] = useState('');
  const [spType, setSpType] = useState<'track' | 'album' | 'playlist'>('track');
  const [spLoading, setSpLoading] = useState(false);
  const [spResults, setSpResults] = useState<SpotifyBrowserItem[]>([]);
  const [spMode, setSpMode] = useState<'search' | 'track' | 'album' | 'playlist' | 'artist'>('search');
  const [spCollectionTitle, setSpCollectionTitle] = useState('');
  const [spEnqueuingAll, setSpEnqueuingAll] = useState(false);

  // Direct URL / Query state
  const [directInput, setDirectInput] = useState('');
  const [directSubmitting, setDirectSubmitting] = useState(false);
  const [busyItemKey, setBusyItemKey] = useState<string | null>(null);
  const [transportBusy, setTransportBusy] = useState(false);

  const canStartStop = capabilities.canStartStopPlayback || capabilities.canControlPlayback;
  const canEnqueue = capabilities.canEnqueue;

  const track = state.currentTrack;
  const maxSec = track && !track.isLive && track.durationSec > 0 ? track.durationSec : 100;
  const currentSec = track ? (track.isLive ? positionSec : Math.min(positionSec, maxSec)) : 0;
  const progressPct = track
    ? track.isLive
      ? 100
      : Math.max(0, Math.min(100, (currentSec / Math.max(1, maxSec)) * 100))
    : 0;

  const totalQueueSec = state.queue.reduce(
    (sum, item) => sum + (item.isLive ? 0 : Math.max(0, item.durationSec || 0)),
    0
  );

  // --- YouTube Search / URL Resolver ---
  const searchYouTube = useCallback(
    async (queryText: string, options?: { forcePlaylist?: boolean; silent?: boolean }) => {
      const q = queryText.trim();
      if (!q) return;
      const token = await getIdToken();
      if (!token) return;
      setYtLoading(true);
      try {
        const extra = options?.forcePlaylist ? '&playlist=1' : '';
        const resp = await fetch(`/api/browser/youtube?q=${encodeURIComponent(q)}${extra}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await resp.json()) as {
          mode?: 'search' | 'video' | 'playlist';
          playlistTitle?: string;
          detectedPlaylistId?: string;
          results?: YouTubeBrowserItem[];
          error?: string;
        };
        if (!resp.ok) {
          if (!options?.silent) {
            onNotify(data.error || 'YouTube-Suche fehlgeschlagen.', 'error');
          }
        } else {
          setYtMode(data.mode || 'search');
          setYtPlaylistTitle(data.playlistTitle || '');
          setYtDetectedPlaylistId(data.detectedPlaylistId || null);
          setYtResults(data.results || []);
          if (!options?.silent) {
            if (data.mode === 'video' && data.results?.[0]) {
              onNotify(`YouTube-URL erkannt: „${data.results[0].title}“`);
            } else if (data.mode === 'playlist') {
              onNotify(
                `Playlist „${data.playlistTitle || 'YouTube'}“ geladen (${data.results?.length || 0} Titel).`
              );
            }
          }
        }
      } catch {
        if (!options?.silent) {
          onNotify('YouTube-Suche derzeit nicht erreichbar.', 'error');
        }
      } finally {
        setYtLoading(false);
      }
    },
    [getIdToken, onNotify]
  );

  // --- Spotify Search / URL Resolver ---
  const searchSpotify = useCallback(
    async (queryText: string, type: 'track' | 'album' | 'playlist') => {
      const q = queryText.trim();
      if (!q) return;
      const token = await getIdToken();
      if (!token) return;
      setSpLoading(true);
      try {
        const resp = await fetch(
          `/api/browser/spotify?q=${encodeURIComponent(q)}&type=${encodeURIComponent(type)}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        const data = (await resp.json()) as {
          mode?: 'search' | 'track' | 'album' | 'playlist' | 'artist';
          collectionTitle?: string;
          results?: SpotifyBrowserItem[];
          error?: string;
        };
        if (!resp.ok) {
          onNotify(data.error || 'Spotify-Suche fehlgeschlagen.', 'error');
        } else {
          setSpMode(data.mode || 'search');
          setSpCollectionTitle(data.collectionTitle || '');
          setSpResults(data.results || []);
          if (data.mode && data.mode !== 'search') {
            const count = data.results?.length || 0;
            onNotify(
              count > 1
                ? `Spotify ${data.mode === 'album' ? 'Album' : data.mode === 'playlist' ? 'Playlist' : 'Auswahl'} geladen (${count} Titel).`
                : `Spotify-Link erkannt: „${data.results?.[0]?.title || data.collectionTitle || 'Track'}“`
            );
          }
        }
      } catch {
        onNotify('Spotify-Suche derzeit nicht erreichbar.', 'error');
      } finally {
        setSpLoading(false);
      }
    },
    [getIdToken, onNotify]
  );

  // Initial curated suggestions load on YouTube tab so the panel feels alive immediately
  useEffect(() => {
    if (!ytInitialLoaded.current) {
      ytInitialLoaded.current = true;
      void searchYouTube('Lofi Hip Hop Radio', { silent: true });
    }
  }, [searchYouTube]);

  // --- Playback Start / Pause / Stop ---
  const handleTogglePlayback = async () => {
    if (!canStartStop || transportBusy) return;
    setTransportBusy(true);
    try {
      await onControl('toggle');
    } finally {
      setTransportBusy(false);
    }
  };

  const handleStopPlayback = async () => {
    if (!canStartStop || transportBusy) return;
    setTransportBusy(true);
    try {
      const res = await onControl('stop');
      if (res.ok) {
        onNotify('Wiedergabe gestoppt.');
      }
    } finally {
      setTransportBusy(false);
    }
  };

  // --- Enqueue / Play Helpers ---
  const handleYouTubeAction = async (item: YouTubeBrowserItem, playNow: boolean) => {
    if (!canEnqueue) return;
    const key = `yt:${item.videoId}:${playNow ? 'play' : 'queue'}`;
    setBusyItemKey(key);
    try {
      const res = await onControl('enqueue', {
        playNow,
        track: {
          title: item.title,
          artist: item.channel,
          url: item.url,
          sourcePlatform: 'youtube',
          playbackMode: 'youtube-embed',
          streamUrl: '',
          embedUrl: item.embedUrl,
          artworkUrl: item.thumbnailUrl,
          durationSec: item.durationSec,
          isLive: item.isLive,
        },
      });
      if (res.ok) {
        onNotify(
          playNow
            ? `Spiele jetzt: ${item.title}`
            : `Zur Warteschlange hinzugefügt: ${item.title}`
        );
      }
    } finally {
      setBusyItemKey(null);
    }
  };

  const handleEnqueueAllYouTube = async () => {
    if (!canEnqueue || ytResults.length === 0 || ytEnqueuingAll) return;
    setYtEnqueuingAll(true);
    try {
      const tracks = ytResults.slice(0, 50).map((item) => ({
        title: item.title,
        artist: item.channel,
        url: item.url,
        sourcePlatform: 'youtube',
        playbackMode: 'youtube-embed',
        streamUrl: '',
        embedUrl: item.embedUrl,
        artworkUrl: item.thumbnailUrl,
        durationSec: item.durationSec,
        isLive: item.isLive,
      }));
      const res = await onControl('enqueueBatch', { tracks });
      if (res.ok) {
        onNotify(`${tracks.length} YouTube-Titel zur Warteschlange hinzugefügt.`);
      }
    } finally {
      setYtEnqueuingAll(false);
    }
  };

  const handleSpotifyAction = async (item: SpotifyBrowserItem, playNow: boolean) => {
    if (!canEnqueue) return;
    const key = `sp:${item.id}:${playNow ? 'play' : 'queue'}`;
    setBusyItemKey(key);
    try {
      const res = await onControl('enqueue', {
        playNow,
        track: {
          title: item.title,
          artist: item.artist,
          url: item.url,
          sourcePlatform: 'spotify',
          playbackMode: 'external-worker',
          streamUrl: '',
          embedUrl: '',
          artworkUrl: item.artworkUrl,
          durationSec: item.durationSec >= 60 ? item.durationSec : 210,
          isLive: false,
        },
      });
      if (res.ok) {
        onNotify(
          playNow
            ? `Spiele jetzt (Vollversion): ${item.title}`
            : `Zur Warteschlange hinzugefügt: ${item.title}`
        );
      }
    } finally {
      setBusyItemKey(null);
    }
  };

  const handleEnqueueAllSpotify = async () => {
    if (!canEnqueue || spResults.length === 0 || spEnqueuingAll) return;
    setSpEnqueuingAll(true);
    try {
      const tracks = spResults.slice(0, 50).map((item) => ({
        title: item.title,
        artist: item.artist,
        url: item.url,
        sourcePlatform: 'spotify',
        playbackMode: 'external-worker',
        streamUrl: '',
        embedUrl: '',
        artworkUrl: item.artworkUrl,
        durationSec: item.durationSec >= 60 ? item.durationSec : 210,
        isLive: false,
      }));
      const res = await onControl('enqueueBatch', { tracks });
      if (res.ok) {
        onNotify(`${tracks.length} Spotify-Titel zur Warteschlange hinzugefügt.`);
      }
    } finally {
      setSpEnqueuingAll(false);
    }
  };

  const handleDirectQuerySubmit = async (playNow: boolean) => {
    const raw = directInput.trim();
    if (!raw || !canEnqueue || directSubmitting) return;
    setDirectSubmitting(true);
    try {
      // If user pasted a Spotify album/playlist link, resolve via Spotify browser tab
      if (
        /(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?(?:playlist|album|artist)\/|spotify:(?:playlist|album|artist):)/i.test(
          raw
        )
      ) {
        setSourceTab('spotify');
        setSpQuery(raw);
        setDirectInput('');
        await searchSpotify(raw, spType);
        return;
      }

      // If user pasted a YouTube playlist URL, resolve via YouTube tab
      if (/(?:youtube\.com\/playlist\?list=|[?&]list=)/i.test(raw) && !raw.includes('watch?v=')) {
        setSourceTab('youtube');
        setYtQuery(raw);
        setDirectInput('');
        await searchYouTube(raw, { forcePlaylist: true });
        return;
      }

      // If it's a direct URL (YouTube, Spotify track, SoundCloud, Webradio, MP3/FLAC/M3U8, etc.)
      if (/^https?:\/\//i.test(raw) || /^spotify:track:/i.test(raw)) {
        const trackUriMatch = raw.match(/spotify:track:([a-zA-Z0-9]{22})/i);
        const targetUrl = trackUriMatch?.[1]
          ? `https://open.spotify.com/track/${trackUriMatch[1]}`
          : raw;
        const res = await onControl('enqueue', { url: targetUrl, playNow });
        if (res.ok) {
          setDirectInput('');
          onNotify(playNow ? 'Titel wird jetzt abgespielt.' : 'Titel zur Warteschlange hinzugefügt.');
        }
        return;
      }

      // Plain text query -> search YouTube and play/queue top match directly
      const token = await getIdToken();
      if (!token) return;
      const resp = await fetch(`/api/browser/youtube?q=${encodeURIComponent(raw)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json()) as { results?: YouTubeBrowserItem[]; error?: string };
      const top = data.results?.[0];
      if (!resp.ok || !top) {
        onNotify(data.error || `Kein Treffer für „${raw}“ gefunden.`, 'error');
        return;
      }
      await handleYouTubeAction(top, playNow);
      setDirectInput('');
    } finally {
      setDirectSubmitting(false);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        onNotify('Zwischenablage ist leer.', 'info');
        return;
      }
      if (sourceTab === 'youtube') {
        setYtQuery(text);
        void searchYouTube(text);
      } else if (sourceTab === 'spotify') {
        setSpQuery(text);
        void searchSpotify(text, spType);
      } else {
        setDirectInput(text);
      }
    } catch {
      onNotify(
        'Zugriff auf die Zwischenablage blockiert — füge den Link direkt mit Strg+V ein.',
        'info'
      );
    }
  };

  const handleYouTubeFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = ytQuery.trim();
    if (!q) return;
    if (/(?:open\.spotify\.com|spotify:(?:track|album|playlist|artist):)/i.test(q)) {
      setSourceTab('spotify');
      setSpQuery(q);
      void searchSpotify(q, spType);
      return;
    }
    void searchYouTube(q);
  };

  const handleSpotifyFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = spQuery.trim();
    if (!q) return;
    void searchSpotify(q, spType);
  };

  return (
    <div className="space-y-6">
      {/* 1. Now Playing + Start / Pause / Stop Control Header */}
      <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 lg:p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
          <div className="flex items-center gap-4 min-w-0 flex-1">
            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden bg-stone-200 dark:bg-stone-800 shrink-0 border border-stone-200/90 dark:border-white/[0.1]">
              <img
                src={track?.artworkUrl || getDefaultCover(track?.sourcePlatform || 'direct')}
                alt={track ? track.title : 'Kein aktiver Titel'}
                referrerPolicy="no-referrer"
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).src = getDefaultCover(
                    track?.sourcePlatform || 'direct'
                  );
                }}
                className="w-full h-full object-cover"
              />
            </div>

            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wider text-amber-700 dark:text-amber-400">
                {track ? (state.isPlaying ? 'Läuft gerade' : 'Pausiert') : 'Bereit'}
              </p>
              <h2 className="font-display text-lg sm:text-xl font-bold text-stone-900 dark:text-stone-50 truncate">
                {track ? track.title : 'Keine aktive Wiedergabe'}
              </h2>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-stone-400">
                {track ? (
                  <>
                    <span className="truncate max-w-xs">{track.artist || 'Unbekannt'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-stone-700 dark:text-stone-300 font-medium">
                      {formatPlatformLabel(track.sourcePlatform)}
                    </span>
                    {track.requestedByName && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Gewünscht von {track.requestedByName}</span>
                      </>
                    )}
                  </>
                ) : (
                  <span>Suche unten einen Song oder füge eine Musik-URL hinzu, um zu starten.</span>
                )}
              </div>

              {/* Read-only Progress Indicator */}
              <div className="pt-1.5 flex items-center gap-2.5 max-w-xl">
                <span className="font-mono text-[11px] tabular-nums text-stone-500 dark:text-stone-400 w-10">
                  {track ? formatDuration(currentSec, false) : '00:00'}
                </span>
                <div className="flex-1 h-1.5 rounded-full bg-stone-200 dark:bg-white/[0.08] overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-amber-600 to-amber-400 rounded-full transition-all duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <span className="font-mono text-[11px] tabular-nums text-stone-500 dark:text-stone-400 w-10 text-right">
                  {track ? formatDuration(track.durationSec, track.isLive) : '00:00'}
                </span>
              </div>
            </div>
          </div>

          {/* Strict Start/Pause + Stop Buttons Only */}
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={!canStartStop || transportBusy || (!track && state.queue.length === 0)}
              onClick={() => void handleTogglePlayback()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
            >
              {state.isPlaying ? (
                <>
                  <Pause className="w-4 h-4" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  <span>Start</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={!canStartStop || transportBusy || !track}
              onClick={() => void handleStopPlayback()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/[0.12] bg-[#F6F5F2] dark:bg-[#08090C] hover:border-red-500/50 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40 disabled:cursor-not-allowed text-stone-700 dark:text-stone-200 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Stop</span>
            </button>
          </div>
        </div>
      </section>

      {/* Main Split: Search / Query Left (7 cols) + Live Queue Right (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* 2. Music Search & URL/Query Panel */}
        <section className="lg:col-span-7 border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-stone-200/90 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100">
                Musik suchen & abspielen
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                Suche auf YouTube oder Spotify, oder füge direkt eine URL / Suchanfrage ein.
              </p>
            </div>

            {/* Source Switcher */}
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#F6F5F2] dark:bg-[#08090C] border border-stone-200/80 dark:border-white/[0.06]">
              {(
                [
                  { id: 'youtube', label: 'YouTube' },
                  { id: 'spotify', label: 'Spotify' },
                  { id: 'query', label: 'URL / Query' },
                ] as const
              ).map((tab) => {
                const active = sourceTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSourceTab(tab.id)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-white dark:bg-[#171C28] text-stone-900 dark:text-stone-50 shadow-xs'
                        : 'text-stone-500 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-5 space-y-4">
            {/* YouTube Tab */}
            {sourceTab === 'youtube' && (
              <>
                <form onSubmit={handleYouTubeFormSubmit} className="flex flex-wrap sm:flex-nowrap gap-2">
                  <div className="relative flex-1 min-w-0">
                    <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={ytQuery}
                      onChange={(e) => setYtQuery(e.target.value)}
                      placeholder="Songtitel, Künstler oder YouTube-URL / Playlist einfügen…"
                      className="w-full pl-10 pr-3 py-2.5 text-sm rounded-xl border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] text-stone-900 dark:text-stone-100 placeholder:text-stone-400 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePasteClipboard()}
                    title="Aus Zwischenablage einfügen"
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] hover:border-amber-500/50 text-stone-600 dark:text-stone-300 text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    <ClipboardPaste className="w-4 h-4" />
                    <span className="hidden sm:inline">Einfügen</span>
                  </button>
                  <button
                    type="submit"
                    disabled={ytLoading || !ytQuery.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{ytLoading ? 'Suche…' : 'Suchen'}</span>
                  </button>
                </form>

                {/* Quick search prompts */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-stone-500 dark:text-stone-400">
                  <span>Schnellsuche:</span>
                  {QUICK_SEARCH_SUGGESTIONS.map((term) => (
                    <button
                      key={term}
                      type="button"
                      onClick={() => {
                        setYtQuery(term);
                        void searchYouTube(term);
                      }}
                      className="text-stone-600 dark:text-stone-300 hover:text-amber-600 dark:hover:text-amber-400 underline underline-offset-2 decoration-stone-300 dark:decoration-white/15 cursor-pointer"
                    >
                      {term}
                    </button>
                  ))}
                </div>

                {/* Playlist banner if detected */}
                {ytMode === 'playlist' && ytResults.length > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs">
                    <span className="text-amber-950 dark:text-amber-200 font-medium">
                      YouTube-Playlist „{ytPlaylistTitle || 'Playlist'}“ · {ytResults.length} Titel
                    </span>
                    <button
                      type="button"
                      disabled={!canEnqueue || ytEnqueuingAll}
                      onClick={() => void handleEnqueueAllYouTube()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-semibold cursor-pointer"
                    >
                      <ListPlus className="w-3.5 h-3.5" />
                      <span>{ytEnqueuingAll ? 'Füge hinzu…' : 'Alle in Queue'}</span>
                    </button>
                  </div>
                )}

                {ytMode === 'video' && ytDetectedPlaylistId && (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl border border-stone-200/80 dark:border-white/[0.08] bg-[#F6F5F2] dark:bg-[#08090C] text-xs">
                    <span className="text-stone-600 dark:text-stone-300">
                      Dieser Link gehört zu einer YouTube-Playlist.
                    </span>
                    <button
                      type="button"
                      onClick={() => void searchYouTube(ytQuery, { forcePlaylist: true })}
                      className="font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      Ganze Playlist laden
                    </button>
                  </div>
                )}

                {/* YouTube Results List */}
                <div className="divide-y divide-stone-100 dark:divide-white/[0.06] border-t border-stone-100 dark:border-white/[0.06]">
                  {ytLoading && ytResults.length === 0 ? (
                    <p className="py-8 text-center text-xs text-stone-500 dark:text-stone-400">
                      Suche auf YouTube…
                    </p>
                  ) : ytResults.length === 0 ? (
                    <p className="py-8 text-center text-xs text-stone-500 dark:text-stone-400">
                      Gib oben einen Songnamen oder eine YouTube-URL ein.
                    </p>
                  ) : (
                    ytResults.map((item) => {
                      const playBusy = busyItemKey === `yt:${item.videoId}:play`;
                      const queueBusy = busyItemKey === `yt:${item.videoId}:queue`;
                      return (
                        <div
                          key={item.videoId}
                          className="py-3 flex items-center gap-3.5 group"
                        >
                          <img
                            src={item.thumbnailUrl || getDefaultCover('youtube')}
                            alt={item.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).src = getDefaultCover('youtube');
                            }}
                            className="w-12 h-12 rounded-lg object-cover shrink-0 bg-stone-200 dark:bg-stone-800 border border-stone-200/80 dark:border-white/[0.08]"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-stone-900 dark:text-stone-100 truncate">
                              {item.title}
                            </p>
                            <div className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                              <span className="truncate">{item.channel}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums shrink-0">
                                {formatDuration(item.durationSec, item.isLive)}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={!canEnqueue || playBusy}
                              onClick={() => void handleYouTubeAction(item, true)}
                              title="Sofort abspielen"
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                            >
                              <Play className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Abspielen</span>
                            </button>
                            <button
                              type="button"
                              disabled={!canEnqueue || queueBusy}
                              onClick={() => void handleYouTubeAction(item, false)}
                              title="Zur Warteschlange hinzufügen"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] hover:border-amber-500/50 disabled:opacity-40 text-stone-700 dark:text-stone-200 text-xs font-medium cursor-pointer whitespace-nowrap"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Queue</span>
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {/* Spotify Tab */}
            {sourceTab === 'spotify' && (
              <>
                <form onSubmit={handleSpotifyFormSubmit} className="flex flex-wrap sm:flex-nowrap gap-2">
                  <div className="relative flex-1 min-w-0">
                    <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={spQuery}
                      onChange={(e) => setSpQuery(e.target.value)}
                      placeholder="Spotify-Song, Album, Playlist-Link oder URI einfügen…"
                      className="w-full pl-10 pr-3 py-2.5 text-sm rounded-xl border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] text-stone-900 dark:text-stone-100 placeholder:text-stone-400 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                  <select
                    value={spType}
                    onChange={(e) => setSpType(e.target.value as 'track' | 'album' | 'playlist')}
                    aria-label="Spotify-Suchtyp"
                    className="px-2.5 py-2.5 text-xs rounded-xl border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] text-stone-700 dark:text-stone-200"
                  >
                    <option value="track">Tracks</option>
                    <option value="album">Alben</option>
                    <option value="playlist">Playlists</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void handlePasteClipboard()}
                    title="Aus Zwischenablage einfügen"
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] hover:border-amber-500/50 text-stone-600 dark:text-stone-300 text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    <ClipboardPaste className="w-4 h-4" />
                    <span className="hidden sm:inline">Einfügen</span>
                  </button>
                  <button
                    type="submit"
                    disabled={spLoading || !spQuery.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{spLoading ? 'Suche…' : 'Suchen'}</span>
                  </button>
                </form>

                {spMode !== 'search' && spResults.length > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs">
                    <span className="text-amber-950 dark:text-amber-200 font-medium">
                      Spotify „{spCollectionTitle || 'Sammlung'}“ · {spResults.length} Titel
                    </span>
                    <button
                      type="button"
                      disabled={!canEnqueue || spEnqueuingAll}
                      onClick={() => void handleEnqueueAllSpotify()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-semibold cursor-pointer"
                    >
                      <ListPlus className="w-3.5 h-3.5" />
                      <span>{spEnqueuingAll ? 'Füge hinzu…' : 'Alle in Queue'}</span>
                    </button>
                  </div>
                )}

                <div className="divide-y divide-stone-100 dark:divide-white/[0.06] border-t border-stone-100 dark:border-white/[0.06]">
                  {spLoading && spResults.length === 0 ? (
                    <p className="py-8 text-center text-xs text-stone-500 dark:text-stone-400">
                      Suche auf Spotify…
                    </p>
                  ) : spResults.length === 0 ? (
                    <p className="py-8 text-center text-xs text-stone-500 dark:text-stone-400">
                      Suche nach einem Song oder füge eine Spotify-URL / Playlist ein.
                    </p>
                  ) : (
                    spResults.map((item) => {
                      const playBusy = busyItemKey === `sp:${item.id}:play`;
                      const queueBusy = busyItemKey === `sp:${item.id}:queue`;
                      return (
                        <div key={item.id} className="py-3 flex items-center gap-3.5">
                          <img
                            src={item.artworkUrl || getDefaultCover('spotify')}
                            alt={item.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).src = getDefaultCover('spotify');
                            }}
                            className="w-12 h-12 rounded-lg object-cover shrink-0 bg-stone-200 dark:bg-stone-800 border border-stone-200/80 dark:border-white/[0.08]"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-stone-900 dark:text-stone-100 truncate">
                              {item.title}
                            </p>
                            <div className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                              <span className="truncate">{item.artist}</span>
                              {item.durationSec > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono tabular-nums shrink-0">
                                    {formatDuration(item.durationSec, false)}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={!canEnqueue || playBusy}
                              onClick={() => void handleSpotifyAction(item, true)}
                              title="Sofort abspielen"
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                            >
                              <Play className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Abspielen</span>
                            </button>
                            <button
                              type="button"
                              disabled={!canEnqueue || queueBusy}
                              onClick={() => void handleSpotifyAction(item, false)}
                              title="Zur Warteschlange hinzufügen"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] hover:border-amber-500/50 disabled:opacity-40 text-stone-700 dark:text-stone-200 text-xs font-medium cursor-pointer whitespace-nowrap"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Queue</span>
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {/* Direct URL / Free-Text Query Tab */}
            {sourceTab === 'query' && (
              <div className="space-y-4">
                <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                  Füge einen beliebigen Link ein (YouTube, Spotify, SoundCloud, Bandcamp, Webradio-Stream) oder gib direkt eine Suchanfrage wie „Daft Punk Instant Crush“ ein.
                </p>

                <div className="flex flex-wrap sm:flex-nowrap gap-2">
                  <div className="relative flex-1 min-w-0">
                    <Link2 className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={directInput}
                      onChange={(e) => setDirectInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleDirectQuerySubmit(false);
                        }
                      }}
                      placeholder="https://… oder Song-Suchbegriff (Query) eingeben"
                      className="w-full pl-10 pr-3 py-2.5 text-sm rounded-xl border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] text-stone-900 dark:text-stone-100 placeholder:text-stone-400 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePasteClipboard()}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] hover:border-amber-500/50 text-stone-600 dark:text-stone-300 text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    <ClipboardPaste className="w-4 h-4" />
                    <span>Einfügen</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={!canEnqueue || directSubmitting || !directInput.trim()}
                    onClick={() => void handleDirectQuerySubmit(true)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{directSubmitting ? 'Lade…' : 'Sofort abspielen'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!canEnqueue || directSubmitting || !directInput.trim()}
                    onClick={() => void handleDirectQuerySubmit(false)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-stone-200/90 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] hover:border-amber-500/50 disabled:opacity-40 text-stone-800 dark:text-stone-100 text-xs font-semibold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>In Warteschlange (Queue)</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 3. Live Read-Only Queue ("Warteschlange / Query") */}
        <section className="lg:col-span-5 border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-stone-200/90 dark:border-white/[0.08] flex items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
                <ListMusic className="w-4 h-4 text-amber-500" />
                <span>Warteschlange (Queue)</span>
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                Alle anstehenden Titel in Abspielreihenfolge
              </p>
            </div>
            <div className="text-right font-mono text-xs tabular-nums text-stone-500 dark:text-stone-400 shrink-0">
              <p>{state.queue.length} Titel</p>
              {totalQueueSec > 0 && (
                <p className="text-[11px] text-stone-400">{formatDuration(totalQueueSec, false)}</p>
              )}
            </div>
          </div>

          {state.queue.length === 0 ? (
            <div className="p-8 text-center space-y-1.5">
              <p className="text-sm font-medium text-stone-700 dark:text-stone-300">
                Warteschlange ist leer
              </p>
              <p className="text-xs text-stone-500 dark:text-stone-400">
                Suche links einen Song und klicke auf „Queue“, um Titel einzureihen.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-stone-100 dark:divide-white/[0.06] max-h-[560px] overflow-y-auto">
              {state.queue.map((item, idx) => (
                <div key={item.id} className="px-5 py-3 flex items-center gap-3">
                  <span className="font-mono text-xs tabular-nums text-stone-400 w-6 text-right shrink-0">
                    #{idx + 1}
                  </span>
                  <img
                    src={item.artworkUrl || getDefaultCover(item.sourcePlatform)}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = getDefaultCover(
                        item.sourcePlatform
                      );
                    }}
                    className="w-10 h-10 rounded-lg object-cover shrink-0 bg-stone-200 dark:bg-stone-800 border border-stone-200/80 dark:border-white/[0.08]"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-stone-900 dark:text-stone-100 truncate">
                      {item.title}
                    </p>
                    <div className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400 mt-0.5 truncate">
                      <span className="truncate">{item.artist || 'Unbekannt'}</span>
                      {item.requestedByName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="shrink-0">{item.requestedByName}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-stone-500 dark:text-stone-400 shrink-0">
                    {formatDuration(item.durationSec, item.isLive)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
