import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Volume2 } from 'lucide-react';

interface YouTubeResilientPlayerProps {
  videoId: string;
  title: string;
  isPlaying: boolean;
  volume: number;
  muted: boolean;
  onFallbackToAudio?: () => void;
}

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  setVolume: (vol: number) => void;
  mute: () => void;
  unMute: () => void;
  getPlayerState: () => number;
  getCurrentTime: () => number;
  loadVideoById: (opts: { videoId: string; startSeconds?: number }) => void;
  destroy: () => void;
}

interface YTNamespace {
  Player: new (
    el: HTMLElement | string,
    opts: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      host?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (e: { target: YTPlayerInstance }) => void;
        onStateChange?: (e: { data: number; target: YTPlayerInstance }) => void;
        onError?: (e: { data: number; target: YTPlayerInstance }) => void;
      };
    }
  ) => YTPlayerInstance;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTNamespace> | null = null;

function loadYouTubeIframeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (!ytApiPromise) {
    ytApiPromise = new Promise<YTNamespace>((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>(
        'script[src="https://www.youtube.com/iframe_api"]'
      );
      const prevCallback = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prevCallback?.();
        if (window.YT?.Player) {
          resolve(window.YT);
        } else {
          reject(new Error('YouTube API unavailable'));
        }
      };
      if (!existing) {
        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        script.onerror = () => {
          ytApiPromise = null;
          reject(new Error('Failed to load YouTube IFrame API'));
        };
        document.head.appendChild(script);
      }
    });
  }
  return ytApiPromise;
}

/**
 * Resilient YouTube IFrame API player with automatic Post-Ad & Stall Watchdog.
 * Detects when YouTube freezes, pauses, or drops out right after an ad finishes
 * and automatically resumes/reloads playback at the exact last played second.
 */
export function YouTubeResilientPlayer({
  videoId,
  title,
  isPlaying,
  volume,
  muted,
  onFallbackToAudio,
}: YouTubeResilientPlayerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const isPlayingRef = useRef(isPlaying);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  const lastGoodTimeRef = useRef(0);
  const lastProgressAtRef = useRef(Date.now());
  const bufferingSinceRef = useRef<number | null>(null);
  const recoveryCountRef = useRef(0);
  const [recoveringNotice, setRecoveringNotice] = useState<string | null>(null);
  const [needsUserUnmute, setNeedsUserUnmute] = useState(false);
  const [embedBlocked, setEmbedBlocked] = useState(false);

  isPlayingRef.current = isPlaying;
  volumeRef.current = volume;
  mutedRef.current = muted;

  useEffect(() => {
    let cancelled = false;
    lastGoodTimeRef.current = 0;
    lastProgressAtRef.current = Date.now();
    bufferingSinceRef.current = null;
    recoveryCountRef.current = 0;
    setRecoveringNotice(null);
    setNeedsUserUnmute(false);
    setEmbedBlocked(false);

    const mountPlayer = async () => {
      try {
        const YT = await loadYouTubeIframeApi();
        if (cancelled || !hostRef.current) return;

        hostRef.current.innerHTML = '';
        const targetEl = document.createElement('div');
        targetEl.className = 'w-full h-full';
        hostRef.current.appendChild(targetEl);

        const player = new YT.Player(targetEl, {
          videoId,
          width: '100%',
          height: '100%',
          host: 'https://www.youtube.com',
          playerVars: {
            autoplay: isPlayingRef.current ? 1 : 0,
            rel: 0,
            playsinline: 1,
            enablejsapi: 1,
            modestbranding: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (e) => {
              if (cancelled) return;
              try {
                e.target.setVolume(Math.max(0, Math.min(100, volumeRef.current)));
                if (mutedRef.current) e.target.mute();
                else e.target.unMute();
                if (isPlayingRef.current) {
                  e.target.playVideo();
                  // If Chrome autoplay policy blocks unmuted play, start muted & show 1-click unmute button
                  window.setTimeout(() => {
                    if (cancelled || !isPlayingRef.current || !playerRef.current) return;
                    try {
                      const st = playerRef.current.getPlayerState();
                      if (st === -1 || st === 5 || st === 2) {
                        playerRef.current.mute();
                        playerRef.current.playVideo();
                        setNeedsUserUnmute(true);
                      }
                    } catch {
                      // ignore
                    }
                  }, 1400);
                }
              } catch {
                // ignore autoplay restrictions
              }
            },
            onStateChange: (e) => {
              if (cancelled) return;
              // 1 = PLAYING, 2 = PAUSED, 3 = BUFFERING, 5 = CUED, -1 = UNSTARTED
              if (e.data === 1) {
                bufferingSinceRef.current = null;
                setRecoveringNotice(null);
                lastProgressAtRef.current = Date.now();
                try {
                  const t = e.target.getCurrentTime();
                  if (Number.isFinite(t) && t > 0) lastGoodTimeRef.current = t;
                } catch {
                  // ignore
                }
              } else if (e.data === 3) {
                if (!bufferingSinceRef.current) bufferingSinceRef.current = Date.now();
              } else if ((e.data === 2 || e.data === 5 || e.data === -1) && isPlayingRef.current) {
                // Post-ad YouTube iframe bug: player silently drops to paused/cued/unstarted right after an ad!
                window.setTimeout(() => {
                  if (cancelled || !isPlayingRef.current || !playerRef.current) return;
                  try {
                    const st = playerRef.current.getPlayerState();
                    if (st === 2 || st === 5 || st === -1) {
                      setRecoveringNotice('Stelle YouTube-Wiedergabe nach Unterbrechung wieder her…');
                      playerRef.current.playVideo();
                    }
                  } catch {
                    // ignore
                  }
                }, 750);
              }
            },
            onError: (e) => {
              if (cancelled) return;
              // 101 / 150 = owner blocked embedding -> switch to ad-free server audio immediately
              if (e.data === 101 || e.data === 150 || e.data === 100) {
                setEmbedBlocked(true);
                onFallbackToAudio?.();
                return;
              }
              if (recoveryCountRef.current < 3) {
                recoveryCountRef.current += 1;
                setRecoveringNotice('YouTube-Player neu laden…');
                window.setTimeout(() => {
                  if (cancelled || !playerRef.current) return;
                  try {
                    playerRef.current.loadVideoById({
                      videoId,
                      startSeconds: Math.floor(lastGoodTimeRef.current),
                    });
                  } catch {
                    // ignore
                  }
                }, 900);
              } else {
                onFallbackToAudio?.();
              }
            },
          },
        });

        playerRef.current = player;
      } catch {
        if (!cancelled) {
          onFallbackToAudio?.();
        }
      }
    };

    void mountPlayer();

    // Watchdog every 1.5s: recover automatically if YouTube stalls or freezes after an ad
    const watchdog = window.setInterval(() => {
      const p = playerRef.current;
      if (!p || !isPlayingRef.current) return;
      try {
        const st = p.getPlayerState();
        const t = p.getCurrentTime();
        if (st === 1) {
          if (Number.isFinite(t) && t > lastGoodTimeRef.current + 0.1) {
            lastGoodTimeRef.current = t;
            lastProgressAtRef.current = Date.now();
            setRecoveringNotice(null);
          } else if (Date.now() - lastProgressAtRef.current > 8000 && recoveryCountRef.current < 3) {
            recoveryCountRef.current += 1;
            setRecoveringNotice('Stream hing nach Werbung — starte nahtlos neu…');
            p.loadVideoById({ videoId, startSeconds: Math.floor(lastGoodTimeRef.current) });
            lastProgressAtRef.current = Date.now();
          }
        } else if (
          st === 3 &&
          bufferingSinceRef.current &&
          Date.now() - bufferingSinceRef.current > 7000 &&
          recoveryCountRef.current < 3
        ) {
          recoveryCountRef.current += 1;
          bufferingSinceRef.current = Date.now();
          setRecoveringNotice('YouTube-Puffer hing — lade ab letzter Position neu…');
          p.loadVideoById({ videoId, startSeconds: Math.floor(lastGoodTimeRef.current) });
        }
      } catch {
        // ignore transient iframe readiness errors
      }
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(watchdog);
      try {
        playerRef.current?.destroy();
      } catch {
        // ignore
      }
      playerRef.current = null;
    };
  }, [videoId]);

  // Sync Play / Pause with Transport Bar
  useEffect(() => {
    const p = playerRef.current;
    if (!p) return;
    try {
      const st = p.getPlayerState();
      if (isPlaying && st !== 1 && st !== 3) {
        p.playVideo();
      } else if (!isPlaying && st === 1) {
        p.pauseVideo();
      }
    } catch {
      // ignore
    }
  }, [isPlaying]);

  // Sync Volume & Mute with Transport Bar
  useEffect(() => {
    const p = playerRef.current;
    if (!p) return;
    try {
      p.setVolume(Math.max(0, Math.min(100, volume)));
      if (muted) p.mute();
      else p.unMute();
    } catch {
      // ignore
    }
  }, [volume, muted]);

  const handleManualReload = () => {
    const p = playerRef.current;
    if (!p) return;
    try {
      setRecoveringNotice('Lade Video ab letzter Position neu…');
      p.loadVideoById({ videoId, startSeconds: Math.floor(lastGoodTimeRef.current) });
    } catch {
      // ignore
    }
  };

  if (embedBlocked) {
    return (
      <div className="w-full aspect-video rounded-xl border border-white/12 bg-black/80 flex flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-stone-200 font-medium">
          Einbettung für „{title}“ wurde von YouTube gesperrt.
        </p>
        {onFallbackToAudio && (
          <button
            type="button"
            onClick={onFallbackToAudio}
            className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer"
          >
            Werbefreien Audio-Stream öffnen
          </button>
        )}
      </div>
    );
  }

  const handleUserUnmute = () => {
    const p = playerRef.current;
    if (!p) return;
    try {
      p.unMute();
      p.setVolume(Math.max(0, Math.min(100, volumeRef.current || 80)));
      p.playVideo();
      setNeedsUserUnmute(false);
    } catch {
      // ignore
    }
  };

  return (
    <div className="relative w-full aspect-video rounded-xl overflow-hidden border border-white/12 bg-black">
      <div ref={hostRef} className="w-full h-full" aria-label={title} />
      {needsUserUnmute && (
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-black/85 border border-amber-500/50 text-xs text-amber-100 backdrop-blur-md">
          <span>Browser hat Autoplay-Ton stummgeschaltet.</span>
          <button
            type="button"
            onClick={handleUserUnmute}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold shrink-0 cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>Ton einschalten</span>
          </button>
        </div>
      )}
      {recoveringNotice && (
        <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-black/85 border border-amber-500/40 text-xs text-amber-200 backdrop-blur-md">
          <span>{recoveringNotice}</span>
          <button
            type="button"
            onClick={handleManualReload}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-600/30 hover:bg-amber-600/50 text-amber-100 shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Neu laden</span>
          </button>
        </div>
      )}
    </div>
  );
}
