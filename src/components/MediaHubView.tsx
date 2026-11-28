import React, { useState } from 'react';
import { CheckCircle2, Globe, Play, Plus, Radio } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  formatDuration,
  formatPlatformLabel,
  MEDIA_PLATFORM_CATALOG,
  PUBLIC_RADIO_STATIONS,
  STUDIO_ASSETS,
} from '../lib/mediaPlatforms';
import type { MediaPlatform, PlaybackMode, RoleCapabilities } from '../types';

interface MediaHubViewProps {
  capabilities: RoleCapabilities;
  onControl: (action: string, payload?: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

interface ResolvedPreview {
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
}

export function MediaHubView({ capabilities, onControl, onNotify }: MediaHubViewProps) {
  const { getIdToken, writeAuditLog } = useAuth();
  const [testUrl, setTestUrl] = useState('');
  const [testing, setTesting] = useState(false);
  const [preview, setPreview] = useState<ResolvedPreview | null>(null);

  const handleResolveTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testUrl.trim()) return;
    setTesting(true);
    setPreview(null);
    try {
      const token = await getIdToken();
      if (!token) return;
      const resp = await fetch('/api/media/resolve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ url: testUrl.trim() }),
      });
      const data = (await resp.json()) as { media?: ResolvedPreview; error?: string };
      if (!resp.ok || !data.media) {
        onNotify(data.error || 'URL konnte nicht analysiert werden.', 'error');
      } else {
        setPreview(data.media);
      }
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-7">
      {/* Editorial Studio Header Banner with Real Photography */}
      <section className="relative rounded-2xl overflow-hidden border border-stone-200/90 dark:border-white/[0.08] bg-[#0B0D12] min-h-[190px] flex items-end">
        <img
          src={STUDIO_ASSETS.consoleBanner}
          alt="Audio-Studio Mischpult für universelle Medien-Quellen"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#08090C]/95 via-[#08090C]/75 to-[#08090C]/35" />
        <div className="relative z-10 p-6 lg:p-8 max-w-2xl space-y-2">
          <p className="text-xs font-mono text-amber-400">
            Universelle Audio-Pipeline · 1.800+ Plattformen & 24/7 Webradio
          </p>
          <h2 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight [text-wrap:balance]">
            Alle Medien-Quellen an einem Ort prüfen & direkt streamen
          </h2>
          <p className="text-xs sm:text-sm text-stone-300 leading-relaxed">
            Analysiere beliebige Links auf Metadaten, Cover-Artwork und Audio-Stream oder starte
            sofort einen der verifizierten 24/7-Webradio-Kanäle.
          </p>
        </div>
      </section>

      {/* Live Universal URL Resolver & Tester */}
      <section className="rounded-2xl border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] p-6 space-y-4">
        <div className="space-y-1">
          <h3 className="font-display text-lg font-semibold text-stone-900 dark:text-stone-100">
            Universeller Medien-Resolver
          </h3>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            Prüfe beliebige Links auf Metadaten, Artwork, Embed-Fähigkeit und direkten Audio-Stream.
            Im Self-Host-Worker übernimmt zusätzlich yt-dlp über 1.800 weitere Medien-Extraktoren.
          </p>
        </div>

        <form onSubmit={(e) => void handleResolveTest(e)} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Globe className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="url"
              value={testUrl}
              onChange={(e) => setTestUrl(e.target.value)}
              placeholder="https://www.youtube.com/watch?v=... oder beliebige Medien-URL testen"
              className="w-full pl-10 pr-4 py-2.5 text-sm rounded-xl border border-stone-200 dark:border-white/[0.1] bg-[#F6F5F2] dark:bg-[#08090C] text-stone-900 dark:text-stone-100 focus:outline-none focus:border-amber-500"
            />
          </div>
          <button
            type="submit"
            disabled={testing || !testUrl.trim()}
            className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {testing ? 'Prüfe…' : 'URL analysieren'}
          </button>
        </form>

        {preview && (
          <div className="border-t border-stone-200 dark:border-white/[0.08] pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              {preview.artworkUrl && (
                <img
                  src={preview.artworkUrl}
                  alt={preview.title}
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-xl object-cover shrink-0 border border-stone-200 dark:border-white/[0.1]"
                />
              )}
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Erfolgreich aufgelöst · {formatPlatformLabel(preview.sourcePlatform)}</span>
                </div>
                <p className="text-sm font-semibold text-stone-900 dark:text-stone-100 truncate">
                  {preview.title}
                </p>
                <p className="text-xs text-stone-500 dark:text-stone-400 truncate">
                  {preview.artist} · {formatDuration(preview.durationSec, preview.isLive)} · Modus:{' '}
                  {preview.playbackMode}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  const res = await onControl('enqueue', { track: preview, playNow: false });
                  if (res.ok) {
                    onNotify(`"${preview.title}" zur Warteschlange hinzugefügt.`);
                    void writeAuditLog('Medien-URL eingereiht', preview.title, 'both');
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-stone-200 dark:border-white/[0.12] hover:bg-stone-100 dark:hover:bg-white/[0.06] text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>In Queue</span>
              </button>
              {capabilities.canControlPlayback && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await onControl('enqueue', { track: preview, playNow: true });
                    if (res.ok) {
                      onNotify(`"${preview.title}" wird jetzt abgespielt.`);
                      void writeAuditLog('Medien-URL gestartet', preview.title, 'both');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Abspielen</span>
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Public Live Webradio Visual Gallery */}
      <section className="space-y-4">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <h3 className="font-display text-lg font-semibold text-stone-900 dark:text-stone-100">
              Öffentliche Webradio-Streams (24/7 Direkt-Audio)
            </h3>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
              Sofort abspielbar im Browser-Monitor, in Discord Voice und in TeamSpeak 3
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-stone-500 dark:text-stone-400">
            {PUBLIC_RADIO_STATIONS.length} Sender
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {PUBLIC_RADIO_STATIONS.map((station) => (
            <article
              key={station.id}
              className="group rounded-2xl overflow-hidden border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] flex flex-col justify-between"
            >
              <div className="relative h-44 w-full overflow-hidden bg-stone-900">
                <img
                  src={station.artworkUrl}
                  alt={station.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-105"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#08090C]/90 via-[#08090C]/25 to-transparent" />
                <div className="absolute bottom-3.5 left-4 right-4 flex items-end justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11px] font-mono text-amber-400">
                      {station.genre} · {station.bitrate}
                    </p>
                    <h4 className="font-display text-base font-bold text-white truncate">
                      {station.title}
                    </h4>
                  </div>
                </div>
              </div>

              <div className="p-4 flex items-center justify-between gap-3">
                <p className="text-xs text-stone-500 dark:text-stone-400 truncate">
                  {station.artist}
                </p>
                <button
                  type="button"
                  onClick={async () => {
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
                      onNotify(`Stream "${station.title}" geladen.`);
                      void writeAuditLog('Webradio gestartet', station.title, 'both');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span>{capabilities.canControlPlayback ? 'Jetzt hören' : 'In Queue'}</span>
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Supported Media Platforms Table */}
      <section className="rounded-2xl border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] overflow-hidden">
        <div className="px-6 py-4 border-b border-stone-200/80 dark:border-white/[0.07]">
          <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100">
            Unterstützte Medien-Plattformen
          </h3>
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
            Native oEmbed/OpenGraph-Auflösung im Webinterface + direkte Audio-Extraktion für Discord & TS3
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200/80 dark:border-white/[0.07] text-[11px] font-medium text-stone-500 dark:text-stone-400">
                <th className="py-2.5 pl-6 pr-3">Plattform</th>
                <th className="py-2.5 px-3">Domains / Formate</th>
                <th className="py-2.5 px-3">Unterstützung</th>
                <th className="py-2.5 pl-3 pr-6 text-right">Beispiel</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-white/[0.05] text-sm">
              {MEDIA_PLATFORM_CATALOG.map((item) => (
                <tr key={item.id} className="hover:bg-stone-50 dark:hover:bg-white/[0.03] transition-colors">
                  <td className="py-3 pl-6 pr-3 font-semibold text-stone-900 dark:text-stone-100 whitespace-nowrap">
                    {item.name}
                  </td>
                  <td className="py-3 px-3 font-mono text-xs text-stone-500 dark:text-stone-400">
                    {item.domains}
                  </td>
                  <td className="py-3 px-3 text-xs text-stone-600 dark:text-stone-300">
                    {item.capabilities}
                  </td>
                  <td className="py-3 pl-3 pr-6 text-right">
                    <button
                      type="button"
                      onClick={() => setTestUrl(item.exampleUrl)}
                      className="text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap cursor-pointer"
                    >
                      Test-URL laden
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
