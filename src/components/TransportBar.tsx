import { useEffect, useRef, useState } from 'react';
import {
  Headphones,
  HeadphoneOff,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { studioAudioEngine } from '../lib/audioEngine';
import { formatDuration, formatPlatformLabel, getDefaultCover } from '../lib/mediaPlatforms';
import type { BotRuntimeState, RoleCapabilities } from '../types';

interface TransportBarProps {
  state: BotRuntimeState;
  positionSec: number;
  capabilities: RoleCapabilities;
  restrictedUserMode?: boolean;
  localMonitorMuted: boolean;
  onToggleLocalMonitor: () => void;
  onControl: (action: string, payload?: Record<string, unknown>) => Promise<unknown>;
}

export function TransportBar({
  state,
  positionSec,
  capabilities,
  restrictedUserMode = false,
  localMonitorMuted,
  onToggleLocalMonitor,
  onControl,
}: TransportBarProps) {
  const canStartStop = capabilities.canStartStopPlayback || capabilities.canControlPlayback;
  const track = state.currentTrack;
  const maxSec = track && !track.isLive && track.durationSec > 0 ? track.durationSec : 100;
  const currentSec = track ? (track.isLive ? positionSec : Math.min(positionSec, maxSec)) : 0;
  const progressPct = track
    ? track.isLive
      ? 100
      : Math.max(0, Math.min(100, (currentSec / Math.max(1, maxSec)) * 100))
    : 0;
  const effectiveVol = state.muted ? 0 : state.volume;
  const [draftVolume, setDraftVolume] = useState<number>(effectiveVol);
  const draggingVolRef = useRef(false);
  const lastVolSentAtRef = useRef(0);
  const pendingVolTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!draggingVolRef.current) {
      setDraftVolume(effectiveVol);
    }
  }, [effectiveVol]);

  const sendVolumeThrottled = (nextVal: number, immediate = false) => {
    const now = Date.now();
    if (pendingVolTimerRef.current) {
      window.clearTimeout(pendingVolTimerRef.current);
      pendingVolTimerRef.current = null;
    }
    if (immediate || now - lastVolSentAtRef.current >= 120) {
      lastVolSentAtRef.current = now;
      void onControl('volume', { volume: nextVal });
    } else {
      pendingVolTimerRef.current = window.setTimeout(() => {
        lastVolSentAtRef.current = Date.now();
        void onControl('volume', { volume: nextVal });
      }, 120);
    }
  };

  const cycleRepeat = () => {
    const next =
      state.repeatMode === 'off' ? 'queue' : state.repeatMode === 'queue' ? 'track' : 'off';
    void onControl('repeat', { repeatMode: next });
  };

  return (
    <footer className="sticky bottom-0 z-30 border-t border-stone-200/90 dark:border-white/[0.08] bg-white/92 dark:bg-[#0C0F16]/95 backdrop-blur-xl px-4 lg:px-6 py-3">
      <div className="max-w-[1600px] mx-auto grid grid-cols-1 md:grid-cols-12 items-center gap-4">
        {/* Left: Current Track Identity with Framed Cover Art */}
        <div className="md:col-span-4 flex items-center gap-3.5 min-w-0">
          <div className="relative w-12 h-12 rounded-xl overflow-hidden bg-stone-200 dark:bg-stone-800 shrink-0 border border-stone-200/90 dark:border-white/[0.12]">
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
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-stone-900 dark:text-stone-100 truncate">
              {track ? track.title : 'Bereit zur Wiedergabe'}
            </p>
            <div className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400 truncate mt-0.5">
              {track ? (
                <>
                  <span className="truncate">{track.artist || 'Unbekannt'}</span>
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0 text-amber-700 dark:text-amber-400 font-medium">
                    {formatPlatformLabel(track.sourcePlatform)}
                  </span>
                </>
              ) : (
                <span>Wähle einen Sender oder füge eine Medien-URL ein</span>
              )}
            </div>
          </div>
        </div>

        {/* Center: Transport Controls + Copper Progress Track */}
        <div className="md:col-span-5 flex flex-col items-center gap-2">
          <div className="flex items-center gap-2.5">
            {!restrictedUserMode && (
              <>
                <button
                  type="button"
                  disabled={!capabilities.canControlPlayback}
                  onClick={() => void onControl('shuffle')}
                  title="Zufallswiedergabe"
                  className={`p-2 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    state.shuffle
                      ? 'text-amber-600 dark:text-amber-400 bg-amber-500/12'
                      : 'text-stone-500 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                  }`}
                >
                  <Shuffle className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  disabled={!capabilities.canControlPlayback || !track}
                  onClick={() => void onControl('previous')}
                  title="Vorheriger Titel"
                  className="p-2 rounded-lg text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <SkipBack className="w-4 h-4" />
                </button>
              </>
            )}

            <button
              type="button"
              disabled={!canStartStop || (!track && state.queue.length === 0)}
              onClick={() => void onControl('toggle')}
              title={state.isPlaying ? 'Pausieren' : 'Starten'}
              className="w-10 h-10 rounded-full flex items-center justify-center bg-amber-600 hover:bg-amber-500 text-white shadow-sm transition-transform duration-150 hover:scale-105 active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:scale-100"
            >
              {state.isPlaying ? (
                <Pause className="w-4 h-4" />
              ) : (
                <Play className="w-4 h-4 ml-0.5" />
              )}
            </button>

            <button
              type="button"
              disabled={!canStartStop || !track}
              onClick={() => void onControl('stop')}
              title="Wiedergabe stoppen"
              className="p-2 rounded-lg text-stone-600 dark:text-stone-300 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Square className="w-4 h-4 fill-current" />
            </button>

            {!restrictedUserMode && (
              <>
                <button
                  type="button"
                  disabled={!capabilities.canForceSkip || !track}
                  onClick={() => void onControl('skip')}
                  title="Titel überspringen"
                  className="p-2 rounded-lg text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <SkipForward className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  disabled={!capabilities.canControlPlayback}
                  onClick={cycleRepeat}
                  title={`Wiederholen: ${state.repeatMode}`}
                  className={`p-2 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    state.repeatMode !== 'off'
                      ? 'text-amber-600 dark:text-amber-400 bg-amber-500/12'
                      : 'text-stone-500 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                  }`}
                >
                  {state.repeatMode === 'track' ? (
                    <Repeat1 className="w-4 h-4" />
                  ) : (
                    <Repeat className="w-4 h-4" />
                  )}
                </button>
              </>
            )}
          </div>

          <div className="w-full flex items-center gap-2.5">
            <span className="font-mono text-[11px] tabular-nums text-stone-500 dark:text-stone-400 w-10 text-right">
              {track ? formatDuration(currentSec, false) : '00:00'}
            </span>
            <div className="relative flex-1 h-4 flex items-center">
              <div className="w-full h-1 rounded-full bg-stone-200 dark:bg-white/[0.1] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-amber-600 to-amber-400 rounded-full"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              {!restrictedUserMode && (
                <input
                  type="range"
                  aria-label="Wiedergabeposition"
                  min={0}
                  max={maxSec}
                  value={track?.isLive ? maxSec : currentSec}
                  disabled={!capabilities.canControlPlayback || !track || track.isLive}
                  onChange={(e) => void onControl('seek', { positionSec: Number(e.target.value) })}
                  className="studio-slider absolute inset-0 w-full opacity-0 hover:opacity-100 focus:opacity-100 disabled:cursor-not-allowed"
                />
              )}
            </div>
            <span className="font-mono text-[11px] tabular-nums text-stone-500 dark:text-stone-400 w-10">
              {track ? formatDuration(track.durationSec, track.isLive) : '00:00'}
            </span>
          </div>
        </div>

        {/* Right: Browser Monitor & Bot Master Volume */}
        <div className="flex md:col-span-3 items-center justify-between md:justify-end gap-3">
          <button
            type="button"
            onClick={onToggleLocalMonitor}
            title={
              localMonitorMuted
                ? 'Browser-Mithören aktivieren'
                : 'Browser-Mithören stummschalten'
            }
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              localMonitorMuted
                ? 'border-stone-200 dark:border-white/[0.1] text-stone-500 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-white/[0.04]'
                : 'border-amber-500/40 text-amber-800 dark:text-amber-300 bg-amber-500/12'
            }`}
          >
            {localMonitorMuted ? (
              <HeadphoneOff className="w-3.5 h-3.5" />
            ) : (
              <Headphones className="w-3.5 h-3.5" />
            )}
            <span>{localMonitorMuted ? 'Monitor aus' : 'Monitor an'}</span>
          </button>

          {!restrictedUserMode && (
            <>
              <button
                type="button"
                disabled={!capabilities.canManageVolumeAndDsp}
                onClick={() => void onControl('mute')}
                title="Bot-Lautstärke stummschalten"
                className="p-1.5 text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white disabled:opacity-40 cursor-pointer"
              >
                {state.muted || state.volume === 0 ? (
                  <VolumeX className="w-4 h-4" />
                ) : (
                  <Volume2 className="w-4 h-4" />
                )}
              </button>

              <div className="relative w-24 h-4 flex items-center">
                <div className="w-full h-1 rounded-full bg-stone-200 dark:bg-white/[0.1] overflow-hidden">
                  <div
                    className="h-full bg-amber-500 rounded-full"
                    style={{ width: `${draftVolume}%` }}
                  />
                </div>
                <input
                  type="range"
                  aria-label="Bot Master-Lautstärke"
                  min={0}
                  max={100}
                  value={draftVolume}
                  disabled={!capabilities.canManageVolumeAndDsp}
                  onPointerDown={() => {
                    draggingVolRef.current = true;
                  }}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setDraftVolume(v);
                    studioAudioEngine.setVolume(v, localMonitorMuted || v === 0);
                    sendVolumeThrottled(v, false);
                  }}
                  onPointerUp={(e) => {
                    draggingVolRef.current = false;
                    const v = Number((e.currentTarget as HTMLInputElement).value);
                    sendVolumeThrottled(v, true);
                  }}
                  className="studio-slider absolute inset-0 w-full"
                />
              </div>
              <span className="font-mono text-xs tabular-nums text-stone-500 dark:text-stone-400 w-8 text-right">
                {draftVolume}%
              </span>
            </>
          )}
        </div>
      </div>
    </footer>
  );
}
