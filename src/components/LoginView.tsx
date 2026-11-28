import { useEffect, useState } from 'react';
import { ArrowRight, Check, Copy, ExternalLink, LogIn, Radio, ShieldCheck, Sliders, Users } from 'lucide-react';
import firebaseConfig from '../../firebase-applet-config.json';
import { useAuth } from '../context/AuthContext';
import { STUDIO_ASSETS } from '../lib/mediaPlatforms';
import { ROLE_MATRIX, type UserRole } from '../types';

const ROLE_ORDER: UserRole[] = ['admin', 'dj', 'moderator', 'user', 'listener'];

const STUDIO_GALLERY = [
  {
    title: 'Live-Deck & Vinyl-Monitor',
    caption: 'Echtzeit-FFT-Spektrum, Warteschlange & Sofortsteuerung',
    image: STUDIO_ASSETS.liveDeckBanner,
  },
  {
    title: 'Chillhop & 24/7 Webradio',
    caption: 'Direkte 320-kbps-Streams für Discord Voice & TS3',
    image: STUDIO_ASSETS.chillhopCover,
  },
  {
    title: 'Club-DSP & Mastering',
    caption: 'Bassboost, Nightcore, Vocal & Broadcast-Filter',
    image: STUDIO_ASSETS.clubTechnoCover,
  },
  {
    title: 'Broadcast & 2-GB-Uploads',
    caption: 'Eigene FLAC-, WAV- und MP3-Bibliothek in SQLite',
    image: STUDIO_ASSETS.loungeJazzCover,
  },
];

function DiscordMark({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

export function LoginView() {
  const { loginWithGoogle, loginWithDiscord, authError, sessionNotice } = useAuth();
  const [discordStatus, setDiscordStatus] = useState<{
    configured: boolean;
    redirectUri: string;
  } | null>(null);
  const [botPublicStatus, setBotPublicStatus] = useState<{
    isPlaying: boolean;
    discordVoiceConnected: boolean;
    ts3Connected: boolean;
    activeChannelLabel: string;
    currentTrackTitle: string;
    currentTrackArtist: string;
    queueCount: number;
  } | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);

  const currentHostname = typeof window !== 'undefined' ? window.location.hostname : '';
  const isUnauthorizedDomainError = Boolean(authError && authError.includes('auth/unauthorized-domain'));
  const isDiscordAuthError = Boolean(authError && /discord/i.test(authError));
  const firebaseAuthSettingsUrl = firebaseConfig?.projectId
    ? `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`
    : 'https://console.firebase.google.com/';

  useEffect(() => {
    let active = true;
    fetch(`/api/auth/discord/status?origin=${encodeURIComponent(window.location.origin)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { configured?: boolean; redirectUri?: string } | null) => {
        if (active && d) {
          setDiscordStatus({
            configured: Boolean(d.configured),
            redirectUri: String(d.redirectUri || ''),
          });
        }
      })
      .catch(() => {
        // non-blocking
      });

    const loadBotStatus = () => {
      fetch('/api/bot/public-status')
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            d: {
              isPlaying?: boolean;
              discordVoiceConnected?: boolean;
              ts3Connected?: boolean;
              activeChannelLabel?: string;
              currentTrackTitle?: string;
              currentTrackArtist?: string;
              queueCount?: number;
            } | null
          ) => {
            if (active && d) {
              setBotPublicStatus({
                isPlaying: Boolean(d.isPlaying),
                discordVoiceConnected: Boolean(d.discordVoiceConnected),
                ts3Connected: Boolean(d.ts3Connected),
                activeChannelLabel: String(d.activeChannelLabel || ''),
                currentTrackTitle: String(d.currentTrackTitle || ''),
                currentTrackArtist: String(d.currentTrackArtist || ''),
                queueCount: Number(d.queueCount || 0),
              });
            }
          }
        )
        .catch(() => {
          // non-blocking
        });
    };

    loadBotStatus();
    const timer = window.setInterval(loadBotStatus, 20_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const handleCopyRedirect = async () => {
    if (!discordStatus?.redirectUri) return;
    try {
      await navigator.clipboard.writeText(discordStatus.redirectUri);
      setCopiedUri(true);
      window.setTimeout(() => setCopiedUri(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleCopyDomain = async () => {
    if (!currentHostname) return;
    try {
      await navigator.clipboard.writeText(currentHostname);
      setCopiedDomain(true);
      window.setTimeout(() => setCopiedDomain(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F5F2] dark:bg-[#08090C] text-stone-900 dark:text-stone-100 flex flex-col">
      {/* Strict 3-zone top bar */}
      <header className="w-full border-b border-stone-200/90 dark:border-white/[0.07] bg-white/80 dark:bg-[#08090C]/85 backdrop-blur-md px-6 lg:px-12 py-4 flex items-center justify-between gap-8">
        <span className="font-display text-xl font-bold tracking-tight whitespace-nowrap shrink-0">
          SonoraDeck
        </span>
        <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-stone-600 dark:text-stone-400">
          <a href="#studio-funktionen" className="hover:text-stone-900 dark:hover:text-stone-100 transition-colors whitespace-nowrap shrink-0">
            Funktionen
          </a>
          <a href="#rollenmodell" className="hover:text-stone-900 dark:hover:text-stone-100 transition-colors whitespace-nowrap shrink-0">
            Rollenmodell
          </a>
          <a href="#studio-einblicke" className="hover:text-stone-900 dark:hover:text-stone-100 transition-colors whitespace-nowrap shrink-0">
            Studio-Ansichten
          </a>
        </nav>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loginWithDiscord()}
            className="hidden sm:inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <DiscordMark className="w-4 h-4" />
            <span>Discord</span>
          </button>
          <button
            type="button"
            onClick={() => void loginWithGoogle()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            <span>Anmelden</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-[1320px] w-full mx-auto px-6 lg:px-12 py-10 lg:py-14 space-y-12">
        {/* Balanced 2-Column Editorial Hero Split */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
          {/* Left Column: Focal Headline, Login CTA & Role Matrix */}
          <div className="lg:col-span-5 flex flex-col justify-between gap-8">
            <div className="space-y-5">
              <p className="text-xs font-semibold text-amber-700 dark:text-amber-400 tracking-wide">
                Discord Voice (DAVE E2EE) · TeamSpeak 3 · Rollen-Webinterface
              </p>
              <h1 className="font-display text-3xl sm:text-4xl lg:text-[2.85rem] font-bold leading-[1.08] tracking-tight [text-wrap:balance]">
                Dein Musik-Studio für Discord & TeamSpeak 3
              </h1>
              <p className="text-[15px] text-stone-600 dark:text-stone-400 leading-relaxed max-w-lg">
                Steuere Wiedergabe, Live-Warteschlange, Audio-DSP und 2-GB-Medien-Uploads gemeinsam
                im Browser. Unterstützt YouTube, Spotify, SoundCloud, Webradio, Twitch, Bandcamp
                und über 1.800 weitere Quellen — abgesichert durch echte Rollenrechte.
              </p>

              <div className="pt-2 space-y-3">
                <div className="flex flex-col sm:flex-row flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={() => void loginWithDiscord()}
                    className="inline-flex items-center justify-center gap-2.5 px-5 py-3.5 rounded-xl bg-[#5865F2] hover:bg-[#4752C4] text-white font-semibold text-sm transition-colors cursor-pointer"
                  >
                    <DiscordMark className="w-4 h-4" />
                    <span>Mit Discord anmelden</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void loginWithGoogle()}
                    className="inline-flex items-center justify-center gap-2.5 px-5 py-3.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold text-sm transition-colors cursor-pointer"
                  >
                    <LogIn className="w-4 h-4" />
                    <span>Mit Google anmelden</span>
                  </button>
                </div>

                <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                  Kein automatischer Login — beim Abmelden oder nach 30 Minuten Inaktivität endet nur deine Webinterface-Sitzung, der Musik-Bot läuft im Sprachkanal unverändert weiter.
                </p>

                {botPublicStatus &&
                  (botPublicStatus.isPlaying || botPublicStatus.discordVoiceConnected) && (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 flex items-start gap-2.5">
                      <span className="mt-1 w-2 h-2 rounded-full bg-emerald-400 shrink-0 animate-pulse" />
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                          Musik-Bot läuft im Hintergrund weiter
                          {botPublicStatus.activeChannelLabel
                            ? ` · ${botPublicStatus.activeChannelLabel}`
                            : ''}
                        </p>
                        {botPublicStatus.currentTrackTitle && (
                          <p className="text-[11px] text-emerald-900/80 dark:text-emerald-100/80 truncate">
                            {botPublicStatus.isPlaying ? 'Spielt gerade: ' : 'Pausiert: '}
                            {botPublicStatus.currentTrackTitle}
                            {botPublicStatus.currentTrackArtist
                              ? ` — ${botPublicStatus.currentTrackArtist}`
                              : ''}
                            {botPublicStatus.queueCount > 0
                              ? ` (+${botPublicStatus.queueCount} in Warteschlange)`
                              : ''}
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                {sessionNotice && !authError && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3">
                    <p className="text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
                      {sessionNotice}
                    </p>
                  </div>
                )}

                {authError && (
                  <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 space-y-2.5">
                    <p className="text-xs text-red-600 dark:text-red-400 leading-relaxed font-medium">
                      {isUnauthorizedDomainError
                        ? `Google-Login blockiert: Die Domain „${currentHostname}“ muss einmalig in Firebase als autorisierte Domain freigegeben werden.`
                        : authError}
                    </p>
                    {isUnauthorizedDomainError && (
                      <div className="space-y-2 pt-0.5 text-[11px] text-stone-700 dark:text-stone-300">
                        <p className="leading-relaxed">
                          Öffne in der Firebase Console <strong>Authentication → Einstellungen → Autorisierte Domains</strong> und füge diese Domain hinzu:
                        </p>
                        <div className="flex items-center gap-2">
                          <code className="flex-1 font-mono bg-black/15 dark:bg-black/35 px-2 py-1 rounded truncate">
                            {currentHostname}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopyDomain()}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-stone-300 dark:border-white/15 font-medium hover:bg-white/10 cursor-pointer shrink-0"
                          >
                            {copiedDomain ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedDomain ? 'Kopiert' : 'Domain kopieren'}</span>
                          </button>
                        </div>
                        <a
                          href={firebaseAuthSettingsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400 hover:underline font-medium"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Firebase Authentication-Einstellungen öffnen</span>
                        </a>
                      </div>
                    )}
                    {isDiscordAuthError && discordStatus && !discordStatus.configured && discordStatus.redirectUri && (
                      <div className="flex items-center gap-2 pt-1">
                        <code className="flex-1 text-[11px] font-mono bg-black/15 dark:bg-black/35 px-2 py-1 rounded truncate text-stone-700 dark:text-stone-200">
                          {discordStatus.redirectUri}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyRedirect()}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-stone-300 dark:border-white/15 text-[11px] font-medium hover:bg-white/10 cursor-pointer shrink-0"
                        >
                          {copiedUri ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedUri ? 'Kopiert' : 'Callback-URL'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Clean Typographic Role Overview */}
            <div
              id="rollenmodell"
              className="border-t border-stone-200 dark:border-white/[0.08] pt-6 space-y-3"
            >
              <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                Fünf klare Rollenstufen
              </h2>
              <div className="divide-y divide-stone-200/80 dark:divide-white/[0.07]">
                {ROLE_ORDER.map((roleKey) => {
                  const role = ROLE_MATRIX[roleKey];
                  return (
                    <div key={roleKey} className="py-2.5 flex items-baseline justify-between gap-4">
                      <span className="text-sm font-semibold text-stone-900 dark:text-stone-100 shrink-0 w-32">
                        {role.label}
                      </span>
                      <span className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                        {role.description}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right Column: Full-Height Real Berlin Studio Hero Photography */}
          <div className="lg:col-span-7 flex flex-col justify-between rounded-2xl overflow-hidden border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0F1219]">
            <div className="relative min-h-[340px] lg:flex-1 w-full bg-stone-950 overflow-hidden">
              <img
                src={STUDIO_ASSETS.studioBoothHero}
                alt="Modernes Berliner Audio-Mastering- und Broadcast-Studio mit Mischpult"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#08090C] via-[#08090C]/40 to-transparent" />
              <div className="absolute bottom-6 left-6 right-6 space-y-1.5">
                <p className="text-xs font-mono text-amber-400">
                  DAVE E2EE Voice · WebSocket Live-Sync · SQLite Speicher
                </p>
                <p className="font-display text-2xl font-bold text-white leading-tight [text-wrap:balance]">
                  Synchrones Multi-Channel-Streaming direkt aus dem Browser
                </p>
              </div>
            </div>

            <div
              id="studio-funktionen"
              className="p-6 grid grid-cols-1 sm:grid-cols-3 gap-5 border-t border-stone-200 dark:border-white/[0.08]"
            >
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-stone-900 dark:text-stone-100 text-sm font-semibold">
                  <Radio className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>Universal-Media</span>
                </div>
                <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                  YouTube, Spotify, SoundCloud, Webradio, Twitch & 2-GB-Audio-Uploads.
                </p>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-stone-900 dark:text-stone-100 text-sm font-semibold">
                  <Sliders className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>Echtzeit-DSP</span>
                </div>
                <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                  Bassboost, Nightcore, Vocal-Fokus, Vaporwave & Live-Spektrumanalyse.
                </p>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-stone-900 dark:text-stone-100 text-sm font-semibold">
                  <ShieldCheck className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>SQLite & RBAC</span>
                </div>
                <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                  Verschlüsselte Bot-Zugangsdaten lokal gespeichert, serverseitig geschützt.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Full-Width 4-Card Studio Visual Showcase Strip */}
        <section id="studio-einblicke" className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display text-lg font-semibold text-stone-900 dark:text-stone-100">
              Gebaut für lebendige Communities & sauberen Klang
            </h2>
            <span className="inline-flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
              <Users className="w-3.5 h-3.5" />
              <span>Mehrbenutzer-Warteschlange · Vote-Skip · Audit-Verlauf</span>
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {STUDIO_GALLERY.map((item) => (
              <article
                key={item.title}
                className="group relative rounded-xl overflow-hidden border border-stone-200 dark:border-white/[0.08] bg-stone-900 aspect-[4/3]"
              >
                <img
                  src={item.image}
                  alt={item.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-105"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#08090C]/95 via-[#08090C]/45 to-transparent" />
                <div className="absolute inset-x-4 bottom-4 space-y-0.5">
                  <h3 className="font-display text-sm font-semibold text-white">
                    {item.title}
                  </h3>
                  <p className="text-xs text-stone-300 leading-snug">{item.caption}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
