import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ExternalLink,
  ListMusic,
  Play,
  Plus,
  Radio,
  Search,
  SkipForward,
  Sliders,
  Trash2,
  ThumbsUp,
  Tv,
  Volume2,
  VolumeX,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { studioAudioEngine } from '../lib/audioEngine';
import {
  formatDuration,
  formatPlatformLabel,
  getDefaultCover,
  PUBLIC_RADIO_STATIONS,
  STUDIO_ASSETS,
} from '../lib/mediaPlatforms';
import { YouTubeResilientPlayer } from './YouTubeResilientPlayer';
import type {
  AudioFilter,
  BotRuntimeState,
  RoleCapabilities,
  SearchTrackResult,
} from '../types';

interface LiveDeckViewProps {
  state: BotRuntimeState;
  capabilities: RoleCapabilities;
  urlInputRef: React.RefObject<HTMLInputElement | null>;
  onControl: (action: string, payload?: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const DSP_FILTERS: Array<{ id: AudioFilter; label: string }> = [
  { id: 'flat', label: 'Linear' },
  { id: 'bassboost', label: 'Bassboost' },
  { id: 'nightcore', label: 'Nightcore' },
  { id: 'vocal', label: 'Vocal' },
  { id: 'vaporwave', label: 'Vaporwave' },
  { id: 'radio', label: 'Broadcast' },
];

const SAFE_EMBED_PREFIXES = [
  'https://www.youtube-nocookie.com/embed/',
  'https://w.soundcloud.com/player/',
  'https://open.spotify.com/embed/',
  'https://player.vimeo.com/video/',
  'https://player-widget.mixcloud.com/widget/iframe/',
];

function isSafeEmbedUrl(url: string): boolean {
  return SAFE_EMBED_PREFIXES.some((prefix) => url.startsWith(prefix));
}

export function LiveDeckView({
  state,
  capabilities,
  urlInputRef,
  onControl,
  onNotify,
}: LiveDeckViewProps) {
  const { profile, getIdToken, writeAuditLog } = useAuth();
  const [inputText, setInputText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchTrackResult[]>([]);
  const [activeListTab, setActiveListTab] = useState<'queue' | 'history'>('queue');
  const [ytViewMode, setYtViewMode] = useState<'adfree' | 'video'>('adfree');
  const [userPinnedVideo, setUserPinnedVideo] = useState(false);
  const [adFreeStreamUrl, setAdFreeStreamUrl] = useState('');
  const [adFreeLoading, setAdFreeLoading] = useState(false);
  const [adFreeMuted, setAdFreeMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [adFreeFallbackNote, setAdFreeFallbackNote] = useState('');
  const adFreeAudioRef = useRef<HTMLAudioElement | null>(null);
  const adFreeRetryRef = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const peaksRef = useRef<number[]>(Array(44).fill(0.05));

  const track = state.currentTrack;
  const hasEmbed = Boolean(track?.embedUrl && isSafeEmbedUrl(track.embedUrl));
  const ytEmbedIdMatch = track?.embedUrl?.match(
    /^https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/([a-zA-Z0-9_-]{11})/
  );
  const youtubeVideoId = ytEmbedIdMatch?.[1] || '';
  const isYouTubeBacked = Boolean(youtubeVideoId);
  const showVisualEmbed = hasEmbed && (!isYouTubeBacked || ytViewMode === 'video');

  // Reset to ad-free mode on new track unless user explicitly pinned YouTube Video mode
  useEffect(() => {
    setAutoplayBlocked(false);
    setAdFreeFallbackNote('');
    if (!userPinnedVideo) {
      setYtViewMode('adfree');
    }
  }, [track?.id, userPinnedVideo]);

  // Fetch signed ad-free server audio URL whenever a YouTube/Spotify track starts
  useEffect(() => {
    adFreeRetryRef.current = 0;
    if (!track || !isYouTubeBacked || ytViewMode !== 'adfree') {
      setAdFreeStreamUrl('');
      setAdFreeLoading(false);
      return;
    }
    let cancelled = false;
    setAdFreeLoading(true);
    (async () => {
      try {
        const token = await getIdToken();
        if (!token || cancelled) return;
        const resp = await fetch(`/api/audio/stream-token/${encodeURIComponent(track.id)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok || cancelled) {
          if (!cancelled) {
            setAdFreeStreamUrl('');
            setYtViewMode('video');
          }
          return;
        }
        const data = (await resp.json()) as { available?: boolean; streamUrl?: string };
        if (cancelled) return;
        if (data.available && data.streamUrl) {
          setAdFreeStreamUrl(data.streamUrl);
        } else {
          setAdFreeStreamUrl('');
          setAdFreeFallbackNote(
            'Direktes YouTube-Video ohne separaten Audio-Spiegel — starte stabilen YouTube-Player.'
          );
          setYtViewMode('video');
        }
      } catch {
        if (!cancelled) {
          setAdFreeStreamUrl('');
          setYtViewMode('video');
        }
      } finally {
        if (!cancelled) setAdFreeLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [track?.id, isYouTubeBacked, ytViewMode, getIdToken]);

  // Sync ad-free browser <audio> element with Play/Pause/Volume/Mute
  useEffect(() => {
    const el = adFreeAudioRef.current;
    if (!el || !adFreeStreamUrl) return;
    const clampedVol = Math.max(0, Math.min(100, state.volume)) / 100;
    el.volume = Math.pow(clampedVol, 1.660964);
    el.muted = state.muted || adFreeMuted;
    if (state.isPlaying) {
      if (el.paused) {
        void el
          .play()
          .then(() => setAutoplayBlocked(false))
          .catch(() => setAutoplayBlocked(true));
      }
    } else if (!el.paused) {
      el.pause();
    }
  }, [adFreeStreamUrl, state.isPlaying, state.volume, state.muted, adFreeMuted]);

  // Upgraded Studio Dual-Layer FFT Spectrum Visualizer with copper gradient + peak-hold caps
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || showVisualEmbed) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const draw = () => {
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const bars = 44;
      const spectrum = studioAudioEngine.getSpectrumBars(bars);
      const liveSignal = studioAudioEngine.hasLiveAnalyser();
      const gap = 4;
      const barWidth = Math.max(2, (width - gap * (bars - 1)) / bars);

      const grad = ctx.createLinearGradient(0, height, 0, 0);
      grad.addColorStop(0, '#B45309');
      grad.addColorStop(0.55, '#E58E26');
      grad.addColorStop(1, '#FCD34D');

      for (let i = 0; i < bars; i++) {
        const rawValue = liveSignal
          ? spectrum[i]
          : state.isPlaying && track
          ? 0.14 +
            0.12 * Math.sin(Date.now() / 240 + i * 0.42) +
            0.07 * Math.cos(Date.now() / 410 - i * 0.28)
          : 0.04;
        const clamped = Math.max(0.04, Math.min(1, rawValue));
        const prevPeak = peaksRef.current[i] || 0.04;
        const nextPeak = clamped > prevPeak ? clamped : Math.max(clamped, prevPeak - 0.012);
        peaksRef.current[i] = nextPeak;

        const barHeight = Math.max(4, clamped * (height - 14));
        const x = i * (barWidth + gap);
        const y = height - barHeight;

        ctx.fillStyle = liveSignal || (state.isPlaying && track) ? grad : 'rgba(148,163,184,0.28)';
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, [2, 2, 0, 0]);
        ctx.fill();

        if (liveSignal || (state.isPlaying && track)) {
          const peakY = height - Math.max(6, nextPeak * (height - 14)) - 3;
          ctx.fillStyle = 'rgba(253, 224, 71, 0.85)';
          ctx.fillRect(x, peakY, barWidth, 2);
        }
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [showVisualEmbed, state.isPlaying, track]);

  const isUrlInput = /^https?:\/\//i.test(inputText.trim());

  const handleSubmitInput = async (e: React.FormEvent, playNow = false) => {
    e.preventDefault();
    const raw = inputText.trim();
    if (!raw) return;

    setSubmitting(true);
    try {
      if (/^https?:\/\//i.test(raw)) {
        setSearchResults([]);
        const res = await onControl('enqueue', { url: raw, playNow });
        if (res.ok) {
          setInputText('');
          onNotify(playNow ? 'Wird jetzt abgespielt.' : 'Titel zur Warteschlange hinzugefügt.');
          void writeAuditLog(playNow ? 'Direktwiedergabe gestartet' : 'URL eingereiht', raw, 'both');
        }
      } else {
        const token = await getIdToken();
        if (!token) return;
        const resp = await fetch(`/api/media/search?q=${encodeURIComponent(raw)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await resp.json()) as { results?: SearchTrackResult[]; error?: string };
        if (!resp.ok) {
          onNotify(data.error || 'Suche fehlgeschlagen.', 'error');
        } else {
          setSearchResults(data.results || []);
          if (!data.results?.length) {
            onNotify(
              'Keine direkt abspielbaren Treffer gefunden. Füge alternativ eine beliebige Medien-URL ein.',
              'info'
            );
          }
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddSearchResult = async (item: SearchTrackResult, playNow: boolean) => {
    const res = await onControl('enqueue', { track: item, playNow });
    if (res.ok) {
      onNotify(
        playNow
          ? `"${item.title}" wird jetzt abgespielt.`
          : `"${item.title}" zur Warteschlange hinzugefügt.`
      );
      void writeAuditLog(
        playNow ? 'Suchtreffer abgespielt' : 'Suchtreffer eingereiht',
        `${item.artist} – ${item.title}`,
        'both'
      );
    }
  };

  const handleLaunchRadio = async (station: (typeof PUBLIC_RADIO_STATIONS)[number]) => {
    const res = await onControl('enqueue', {
      track: {
        title: station.title,
        artist: station.artist,
        url: station.url,
        streamUrl: station.url,
        embedUrl: '',
        artworkUrl: station.artworkUrl,
        sourcePlatform: 'radio',
        playbackMode: 'direct-audio',
        durationSec: 0,
        isLive: true,
      },
      playNow: capabilities.canControlPlayback,
    });
    if (res.ok) {
      onNotify(`Stream "${station.title}" gestartet.`);
      void writeAuditLog('Webradio gestartet', station.title, 'both');
    }
  };

  const activeUsersCount = Math.max(1, state.connectedUsers.length);
  const votesNeeded = Math.max(1, Math.ceil(activeUsersCount * state.voteSkipRatio));
  const hasVotedSkip = Boolean(profile && state.voteSkips.includes(profile.uid));

  const stageBackdrop = track?.artworkUrl || STUDIO_ASSETS.liveDeckBanner;

  return (
    <div className="space-y-7">
      {/* Universal Media URL & Search Command Bar */}
      <section className="rounded-2xl border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] p-5 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-semibold text-stone-900 dark:text-stone-100">
              Medien-URL starten oder Musik suchen
            </h2>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
              YouTube · Spotify · SoundCloud · Twitch · Bandcamp · Mixcloud · Vimeo · Webradio · 2-GB-Uploads
            </p>
          </div>
          {!capabilities.canEnqueue ||
          (!capabilities.canControlPlayback && !state.allowListenerRequests) ? (
            <span className="text-xs text-amber-700 dark:text-amber-400 font-medium">
              Musikwünsche für Zuhörer aktuell pausiert
            </span>
          ) : null}
        </div>

        <form
          onSubmit={(e) => void handleSubmitInput(e, false)}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={urlInputRef}
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Beliebige Medien-URL einfügen (https://...) oder Song/Interpret suchen…"
              className="w-full pl-10 pr-4 py-2.5 text-sm rounded-xl border border-stone-200 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] text-stone-900 dark:text-stone-100 placeholder:text-stone-400 focus:outline-none focus:border-amber-500 transition-colors"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || !inputText.trim()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isUrlInput ? <Plus className="w-4 h-4" /> : <Search className="w-4 h-4" />}
            <span>{submitting ? 'Lade…' : isUrlInput ? 'In Warteschlange' : 'Suchen'}</span>
          </button>

          {isUrlInput && capabilities.canControlPlayback && (
            <button
              type="button"
              disabled={submitting}
              onClick={(e) => void handleSubmitInput(e, true)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-stone-300 dark:border-white/[0.12] hover:bg-stone-100 dark:hover:bg-white/[0.06] text-stone-800 dark:text-stone-100 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-4 h-4" />
              <span>Sofort spielen</span>
            </button>
          )}
        </form>

        {/* Live Search Results Panel */}
        {searchResults.length > 0 && (
          <div className="border-t border-stone-200 dark:border-white/[0.08] pt-4 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-stone-500 dark:text-stone-400">
                Suchergebnisse ({searchResults.length}) · Volle Titel
              </p>
              <button
                type="button"
                onClick={() => setSearchResults([])}
                className="text-xs text-stone-500 hover:text-stone-900 dark:hover:text-stone-200 cursor-pointer"
              >
                Schließen
              </button>
            </div>
            <div className="divide-y divide-stone-200/80 dark:divide-white/[0.06]">
              {searchResults.map((item) => (
                <div
                  key={item.id}
                  className="py-2.5 flex items-center justify-between gap-3 hover:bg-stone-50 dark:hover:bg-white/[0.03] px-2 rounded-lg transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={item.artworkUrl || getDefaultCover('direct')}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 rounded-lg object-cover shrink-0 bg-stone-200 dark:bg-stone-800"
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-stone-900 dark:text-stone-100 truncate">
                        {item.title}
                      </p>
                      <p className="text-xs text-stone-500 dark:text-stone-400 truncate">
                        {item.artist} {item.album ? `· ${item.album}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-xs tabular-nums text-stone-500 dark:text-stone-400">
                      {formatDuration(item.durationSec)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleAddSearchResult(item, false)}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-stone-200 dark:border-white/[0.12] hover:bg-stone-100 dark:hover:bg-white/[0.06] text-stone-700 dark:text-stone-200 whitespace-nowrap cursor-pointer"
                    >
                      + Queue
                    </button>
                    {capabilities.canControlPlayback && (
                      <button
                        type="button"
                        onClick={() => void handleAddSearchResult(item, true)}
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 hover:bg-amber-500 text-white whitespace-nowrap cursor-pointer"
                      >
                        Abspielen
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Main 2-Column Studio Stage: Cinema Now-Playing Stage (7) + Routing & DSP Console (5) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Focal Cinema Playback Stage with Real Photography Backdrop */}
        <section className="lg:col-span-7 relative rounded-2xl overflow-hidden border border-stone-200/90 dark:border-white/[0.08] bg-[#0B0D12] text-stone-100 flex flex-col justify-between min-h-[340px]">
          {/* Ambient Full-Bleed Photographic Backdrop + Measured Contrast Scrim */}
          <img
            src={stageBackdrop}
            alt={track ? track.title : 'SonoraDeck Plattenspieler & Mischpult'}
            referrerPolicy="no-referrer"
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).src = STUDIO_ASSETS.liveDeckBanner;
            }}
            className={`absolute inset-0 w-full h-full object-cover pointer-events-none select-none ${
              track ? 'opacity-30 scale-105 blur-md' : 'opacity-65'
            }`}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#08090C] via-[#08090C]/80 to-[#08090C]/35 pointer-events-none" />

          <div className="relative z-10 p-6 flex-1 flex flex-col justify-between gap-6">
            {track ? (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-5 min-w-0">
                    {/* Framed Album Cover + Subtle Vinyl Edge when Playing */}
                    <div className="relative shrink-0">
                      <div
                        className={`hidden sm:block absolute top-1.5 -right-3 w-20 h-20 rounded-full bg-gradient-to-tr from-stone-950 via-stone-800 to-stone-900 border border-white/15 ${
                          state.isPlaying ? 'animate-vinyl-spin' : ''
                        }`}
                      >
                        <div className="absolute inset-7 rounded-full bg-amber-500/80 border border-stone-900" />
                      </div>
                      <img
                        src={track.artworkUrl || getDefaultCover(track.sourcePlatform)}
                        alt={track.title}
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src = getDefaultCover(
                            track.sourcePlatform
                          );
                        }}
                        className="relative w-24 h-24 rounded-xl object-cover shadow-2xl border border-white/15 bg-stone-900"
                      />
                    </div>

                    <div className="min-w-0 space-y-1.5 pl-0 sm:pl-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-stone-300">
                        <span className="font-semibold text-amber-400">
                          {state.isPlaying ? 'Wiedergabe aktiv' : 'Pausiert'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatPlatformLabel(track.sourcePlatform)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-stone-200">
                          {formatDuration(track.durationSec, track.isLive)}
                        </span>
                      </div>
                      <h3 className="font-display text-2xl font-bold text-white leading-tight truncate">
                        {track.title}
                      </h3>
                      <p className="text-xs text-stone-300 truncate">
                        {track.artist || 'Unbekannter Interpret'} · Angefordert von{' '}
                        <span className="text-white font-medium">{track.requestedByName}</span>
                      </p>
                    </div>
                  </div>

                  <a
                    href={track.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Originalquelle öffnen"
                    className="p-2 rounded-lg text-stone-300 hover:text-white hover:bg-white/10 shrink-0 transition-colors"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                </div>

                {/* Mode Switcher for YouTube/Spotify Tracks: Ad-Free Audio (Default) vs Resilient Video Player */}
                {isYouTubeBacked && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.1] bg-[#08090C]/70 px-3.5 py-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setUserPinnedVideo(false);
                          setYtViewMode('adfree');
                        }}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                          ytViewMode === 'adfree'
                            ? 'bg-amber-600 text-white'
                            : 'text-stone-300 hover:bg-white/[0.08]'
                        }`}
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>Werbefrei (Audio)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUserPinnedVideo(true);
                          setYtViewMode('video');
                        }}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                          ytViewMode === 'video'
                            ? 'bg-amber-600 text-white'
                            : 'text-stone-300 hover:bg-white/[0.08]'
                        }`}
                      >
                        <Tv className="w-3.5 h-3.5" />
                        <span>YouTube Video</span>
                      </button>
                    </div>
                    {ytViewMode === 'adfree' && (
                      <div className="flex items-center gap-2">
                        {autoplayBlocked && adFreeStreamUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              setAdFreeMuted(false);
                              const el = adFreeAudioRef.current;
                              if (el) {
                                el.muted = false;
                                void el.play().then(() => setAutoplayBlocked(false)).catch(() => {});
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-stone-950 text-xs font-semibold cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                            <span>Ton starten</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setAdFreeMuted((prev) => !prev)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 hover:bg-white/[0.08] text-xs text-stone-200 cursor-pointer"
                        >
                          {adFreeMuted ? (
                            <>
                              <VolumeX className="w-3.5 h-3.5 text-stone-400" />
                              <span>Browser stumm</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                              <span>Browser-Ton aktiv</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Embedded Player (Resilient YouTube API or other platform) OR Ad-Free Audio + Copper Studio FFT Visualizer */}
                {showVisualEmbed ? (
                  isYouTubeBacked ? (
                    <YouTubeResilientPlayer
                      videoId={youtubeVideoId}
                      title={track.title}
                      isPlaying={state.isPlaying}
                      volume={state.volume}
                      muted={state.muted}
                      onFallbackToAudio={() => {
                        setAdFreeFallbackNote(
                          'YouTube-Embed blockiert oder abgestürzt — wechsle auf werbefreien Audio-Stream.'
                        );
                        setYtViewMode('adfree');
                      }}
                    />
                  ) : (
                    <div className="w-full aspect-video rounded-xl overflow-hidden border border-white/12 bg-black">
                      <iframe
                        key={`${track.id}:${track.embedUrl}`}
                        src={track.embedUrl}
                        title={track.title}
                        allow="autoplay; encrypted-media; picture-in-picture"
                        className="w-full h-full border-0"
                      />
                    </div>
                  )
                ) : (
                  <div className="rounded-xl border border-white/[0.1] bg-[#08090C]/75 backdrop-blur-md p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs text-stone-400">
                      <span>
                        {isYouTubeBacked
                          ? adFreeLoading
                            ? 'Lade werbefreien Audio-Stream…'
                            : 'Werbefreier Voll-Stream · Keine YouTube-Werbung & kein Abbruch'
                          : track.playbackMode === 'direct-audio'
                          ? 'Studio Echtzeit-Spektrum · WebAudio & Discord Voice'
                          : 'Discord Voice Audio-Stream (DAVE E2EE)'}
                      </span>
                      <span className="font-mono tabular-nums text-amber-300/90 shrink-0">
                        DSP: {DSP_FILTERS.find((f) => f.id === state.audioFilter)?.label || 'Linear'}
                      </span>
                    </div>
                    {adFreeFallbackNote && (
                      <p className="text-[11px] text-amber-300/90">{adFreeFallbackNote}</p>
                    )}
                    {isYouTubeBacked && adFreeStreamUrl && (
                      <audio
                        ref={adFreeAudioRef}
                        key={adFreeStreamUrl}
                        src={adFreeStreamUrl}
                        controls
                        autoPlay={state.isPlaying}
                        muted={state.muted || adFreeMuted}
                        onError={() => {
                          if (adFreeRetryRef.current < 1) {
                            adFreeRetryRef.current += 1;
                            const sep = adFreeStreamUrl.includes('?') ? '&' : '?';
                            setAdFreeStreamUrl(`${adFreeStreamUrl}${sep}r=${Date.now()}`);
                          } else {
                            setAdFreeFallbackNote(
                              'Für dieses Video ist kein separater Audio-Spiegel verfügbar — starte YouTube Video-Player.'
                            );
                            setYtViewMode('video');
                          }
                        }}
                        className="w-full h-9 accent-amber-500"
                      />
                    )}
                    <canvas
                      ref={canvasRef}
                      width={620}
                      height={104}
                      className="w-full h-24 block"
                    />
                  </div>
                )}

                {/* Vote-Skip & Quick Actions Rail */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-white/[0.1]">
                  <div className="flex items-center gap-3 text-xs text-stone-300">
                    <span className="font-mono tabular-nums">
                      Vote-Skip: {state.voteSkips.length} / {votesNeeded}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{state.connectedUsers.length} aktiv im Webinterface</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={hasVotedSkip}
                      onClick={() => void onControl('voteSkip')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-50 text-xs font-medium text-white transition-colors cursor-pointer"
                    >
                      <ThumbsUp className="w-3.5 h-3.5" />
                      <span>{hasVotedSkip ? 'Abgestimmt' : 'Vote-Skip'}</span>
                    </button>
                    {capabilities.canForceSkip && (
                      <button
                        type="button"
                        onClick={() => {
                          void onControl('skip');
                          void writeAuditLog('Titel übersprungen', track.title, 'both');
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold transition-colors cursor-pointer"
                      >
                        <SkipForward className="w-3.5 h-3.5" />
                        <span>Überspringen</span>
                      </button>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col justify-end gap-5 pt-12">
                <div className="space-y-2 max-w-lg">
                  <p className="text-xs font-mono text-amber-400">
                    SonoraDeck Live-Deck · Bereit für Discord & TS3
                  </p>
                  <h3 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight [text-wrap:balance]">
                    Starte deinen ersten Track oder Live-Sender
                  </h3>
                  <p className="text-sm text-stone-300 leading-relaxed">
                    Füge oben eine YouTube-, Spotify- oder SoundCloud-URL ein oder wähle direkt
                    einen der kuratierten 24/7-Sender unten aus.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2.5">
                  {PUBLIC_RADIO_STATIONS.slice(0, 3).map((station) => (
                    <button
                      key={station.id}
                      type="button"
                      onClick={() => void handleLaunchRadio(station)}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-white/15 bg-white/10 hover:bg-amber-600 hover:border-amber-500 backdrop-blur-md text-xs font-semibold text-white transition-colors cursor-pointer"
                    >
                      <Radio className="w-3.5 h-3.5" />
                      <span>{station.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Right Column: Dual Output Routing (Discord + TS3) & Studio DSP */}
        <section className="lg:col-span-5 rounded-2xl border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] p-6 flex flex-col justify-between gap-6">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100">
                Ausgangs-Routing (Discord & TS3)
              </h3>
              <span className="font-mono text-xs tabular-nums text-stone-500 dark:text-stone-400">
                Worker: {state.connectedWorkers}
              </span>
            </div>

            <div className="divide-y divide-stone-200/80 dark:divide-white/[0.07]">
              {/* Discord Output Row */}
              <div className="py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                    Discord Voice
                  </p>
                  <p className="text-xs text-stone-500 dark:text-stone-400 truncate mt-0.5">
                    {state.discordBridge.serverLabel} · {state.discordBridge.channelLabel}
                  </p>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5 truncate">
                    {state.discordBridge.connected || state.discordBridge.workerOnline
                      ? state.discordBridge.botIdentity
                      : 'Bereit für Token / Worker-Bridge'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!capabilities.canControlPlayback}
                  onClick={() =>
                    void onControl('targets', { discord: !state.outputTargets.discord })
                  }
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                    state.outputTargets.discord
                      ? 'bg-[#5865F2] border-[#5865F2] text-white'
                      : 'border-stone-300 dark:border-white/[0.12] text-stone-600 dark:text-stone-400'
                  }`}
                >
                  {state.outputTargets.discord ? 'Aktiv' : 'Aus'}
                </button>
              </div>

              {/* TS3 Output Row */}
              <div className="py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                    TeamSpeak 3
                  </p>
                  <p className="text-xs text-stone-500 dark:text-stone-400 truncate mt-0.5">
                    {state.ts3Bridge.serverLabel} · {state.ts3Bridge.channelLabel}
                  </p>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5 truncate">
                    {state.ts3Bridge.connected || state.ts3Bridge.workerOnline
                      ? state.ts3Bridge.botIdentity
                      : 'Bereit für TS3AudioBot / Worker-Bridge'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!capabilities.canControlPlayback}
                  onClick={() => void onControl('targets', { ts3: !state.outputTargets.ts3 })}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                    state.outputTargets.ts3
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'border-stone-300 dark:border-white/[0.12] text-stone-600 dark:text-stone-400'
                  }`}
                >
                  {state.outputTargets.ts3 ? 'Aktiv' : 'Aus'}
                </button>
              </div>
            </div>
          </div>

          {/* Studio Audio DSP Filter Controls */}
          <div className="space-y-3 border-t border-stone-200 dark:border-white/[0.08] pt-5">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-stone-900 dark:text-stone-100">
                <Sliders className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>Audio-DSP Filter</span>
              </span>
              {!capabilities.canManageVolumeAndDsp && (
                <span className="text-[11px] text-stone-400">Ab Rolle DJ</span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {DSP_FILTERS.map((f) => {
                const active = state.audioFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    disabled={!capabilities.canManageVolumeAndDsp}
                    onClick={() => void onControl('filter', { audioFilter: f.id })}
                    className={`px-3 py-2 rounded-xl text-xs font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                      active
                        ? 'bg-amber-600 text-white font-semibold'
                        : 'bg-[#F6F5F2] dark:bg-[#08090C] border border-stone-200/80 dark:border-white/[0.07] text-stone-700 dark:text-stone-300 hover:border-amber-500/50'
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </div>

      {/* Visual Curated 24/7 Live Radio Gallery with Real Studio Photography */}
      <section className="space-y-3.5">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100">
              Studio Live-Sender · Sofortstart mit einem Klick
            </h2>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
              Verifizierte 24/7-Direktstreams für Discord Voice, TeamSpeak 3 und Browser-Monitor
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-stone-500 dark:text-stone-400">
            {PUBLIC_RADIO_STATIONS.length} Kanäle
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          {PUBLIC_RADIO_STATIONS.map((station) => {
            const isCurrent = state.currentTrack?.url === station.url;
            return (
              <button
                key={station.id}
                type="button"
                onClick={() => void handleLaunchRadio(station)}
                className={`group text-left rounded-xl overflow-hidden border transition-all duration-150 cursor-pointer bg-white dark:bg-[#0F1219] ${
                  isCurrent
                    ? 'border-amber-500 ring-1 ring-amber-500/40'
                    : 'border-stone-200/90 dark:border-white/[0.08] hover:border-amber-500/50'
                }`}
              >
                <div className="relative aspect-square w-full overflow-hidden bg-stone-900">
                  <img
                    src={station.artworkUrl}
                    alt={station.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-200 ease-out group-hover:scale-105"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent" />
                  <div className="absolute right-2.5 bottom-2.5 w-8 h-8 rounded-full bg-amber-600 text-white flex items-center justify-center shadow-lg transition-transform duration-150 group-hover:scale-110">
                    <Play className="w-3.5 h-3.5 ml-0.5" />
                  </div>
                </div>
                <div className="p-3 space-y-0.5">
                  <p className="text-xs font-semibold text-stone-900 dark:text-stone-100 truncate">
                    {station.title}
                  </p>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 truncate">
                    {station.genre} · {station.bitrate.split(' ')[0]}k
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Live Queue & History Data Table */}
      <section className="rounded-2xl border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-stone-200/80 dark:border-white/[0.07] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#F6F5F2] dark:bg-[#08090C] rounded-xl border border-stone-200/70 dark:border-white/[0.06]">
            <button
              type="button"
              onClick={() => setActiveListTab('queue')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                activeListTab === 'queue'
                  ? 'bg-white dark:bg-[#171C26] text-stone-900 dark:text-stone-100 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
              }`}
            >
              Warteschlange ({state.queue.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveListTab('history')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                activeListTab === 'history'
                  ? 'bg-white dark:bg-[#171C26] text-stone-900 dark:text-stone-100 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
              }`}
            >
              Verlauf ({state.history.length})
            </button>
          </div>

          {activeListTab === 'queue' && capabilities.canClearQueue && state.queue.length > 0 && (
            <button
              type="button"
              onClick={() => {
                void onControl('clear');
                void writeAuditLog('Warteschlange geleert', `${state.queue.length} Titel`, 'both');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Warteschlange leeren</span>
            </button>
          )}
        </div>

        {activeListTab === 'queue' ? (
          state.queue.length === 0 ? (
            <div className="px-6 py-11 text-center space-y-2">
              <ListMusic className="w-7 h-7 text-stone-400 mx-auto" />
              <p className="text-sm font-semibold text-stone-800 dark:text-stone-200">
                Die Warteschlange ist leer
              </p>
              <p className="text-xs text-stone-500 dark:text-stone-400">
                Füge oben eine Medien-URL ein, nutze den Medien-Browser oder starte einen Live-Sender.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-stone-200/80 dark:border-white/[0.07] text-[11px] font-medium text-stone-500 dark:text-stone-400">
                    <th className="py-2.5 pl-5 pr-2 w-12 font-mono">#</th>
                    <th className="py-2.5 px-3">Titel & Quelle</th>
                    <th className="py-2.5 px-3 hidden md:table-cell">Angefordert von</th>
                    <th className="py-2.5 px-3 text-right font-mono">Dauer</th>
                    {capabilities.canRemoveQueue && (
                      <th className="py-2.5 pl-2 pr-5 text-right w-28">Aktionen</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 dark:divide-white/[0.05] text-sm">
                  {state.queue.map((item, idx) => (
                    <tr
                      key={item.id}
                      className="hover:bg-stone-50 dark:hover:bg-white/[0.03] transition-colors"
                    >
                      <td className="py-2.5 pl-5 pr-2 font-mono text-xs tabular-nums text-stone-400">
                        {String(idx + 1).padStart(2, '0')}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <img
                            src={item.artworkUrl || getDefaultCover(item.sourcePlatform)}
                            alt={item.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).src = getDefaultCover(
                                item.sourcePlatform
                              );
                            }}
                            className="w-9 h-9 rounded-lg object-cover shrink-0 bg-stone-200 dark:bg-stone-800"
                          />
                          <div className="min-w-0">
                            <p className="font-medium text-stone-900 dark:text-stone-100 truncate max-w-md">
                              {item.title}
                            </p>
                            <p className="text-xs text-stone-500 dark:text-stone-400 truncate max-w-md">
                              {item.artist || 'Unbekannt'} ·{' '}
                              {formatPlatformLabel(item.sourcePlatform)}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 hidden md:table-cell text-xs text-stone-500 dark:text-stone-400">
                        {item.requestedByName}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-xs tabular-nums text-stone-500 dark:text-stone-400">
                        {formatDuration(item.durationSec, item.isLive)}
                      </td>
                      {capabilities.canRemoveQueue && (
                        <td className="py-2.5 pl-2 pr-5 text-right">
                          <div className="inline-flex items-center gap-1">
                            {capabilities.canControlPlayback && (
                              <>
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() =>
                                    void onControl('move', { fromIndex: idx, toIndex: idx - 1 })
                                  }
                                  title="Nach oben"
                                  className="p-1.5 text-stone-400 hover:text-stone-900 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === state.queue.length - 1}
                                  onClick={() =>
                                    void onControl('move', { fromIndex: idx, toIndex: idx + 1 })
                                  }
                                  title="Nach unten"
                                  className="p-1.5 text-stone-400 hover:text-stone-900 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => void onControl('remove', { trackId: item.id })}
                              title="Entfernen"
                              className="p-1.5 text-stone-400 hover:text-red-500 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : state.history.length === 0 ? (
          <div className="px-6 py-11 text-center text-xs text-stone-500 dark:text-stone-400">
            Noch keine kürzlich gespielten Titel vorhanden.
          </div>
        ) : (
          <div className="divide-y divide-stone-100 dark:divide-white/[0.05]">
            {state.history.map((item) => (
              <div
                key={`${item.id}_${item.addedAt}`}
                className="px-5 py-3 flex items-center justify-between gap-4 hover:bg-stone-50 dark:hover:bg-white/[0.03]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={item.artworkUrl || getDefaultCover(item.sourcePlatform)}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = getDefaultCover(
                        item.sourcePlatform
                      );
                    }}
                    className="w-9 h-9 rounded-lg object-cover shrink-0 bg-stone-200 dark:bg-stone-800"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-stone-900 dark:text-stone-100 truncate">
                      {item.title}
                    </p>
                    <p className="text-xs text-stone-500 dark:text-stone-400 truncate">
                      {item.artist || 'Unbekannt'} · {formatPlatformLabel(item.sourcePlatform)} ·{' '}
                      {item.requestedByName}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onControl('enqueue', { url: item.url })}
                  className="px-3.5 py-1.5 rounded-lg border border-stone-200 dark:border-white/[0.12] hover:bg-stone-100 dark:hover:bg-white/[0.06] text-xs font-medium text-stone-700 dark:text-stone-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Erneut einreihen
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
