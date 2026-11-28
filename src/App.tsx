import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Compass,
  Disc3,
  Globe,
  ListMusic,
  LogOut,
  Menu,
  Moon,
  Music2,
  Plus,
  Radio,
  Shield,
  Sun,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import { BotBridgeView } from './components/BotBridgeView';
import { CommandsView } from './components/CommandsView';
import { LiveDeckView } from './components/LiveDeckView';
import { LoginView } from './components/LoginView';
import { MediaBrowserView } from './components/MediaBrowserView';
import { MediaHubView } from './components/MediaHubView';
import { PlaylistsView } from './components/PlaylistsView';
import { RolesAdminView } from './components/RolesAdminView';
import { SetupWizardView } from './components/SetupWizardView';
import { TransportBar } from './components/TransportBar';
import { UserPanelView } from './components/UserPanelView';
import { useAuth } from './context/AuthContext';
import { useBotSocket } from './hooks/useBotSocket';
import { studioAudioEngine } from './lib/audioEngine';
import { STUDIO_ASSETS } from './lib/mediaPlatforms';
import { autoSyncOrRestoreSettingsOnAdminLogin } from './lib/settingsCloudSync';
import { ROLE_MATRIX, type SqliteSetupConfig } from './types';

type NavTab =
  | 'deck'
  | 'userpanel'
  | 'browser'
  | 'media'
  | 'playlists'
  | 'bridge'
  | 'commands'
  | 'setup'
  | 'roles';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Disc3 }> = [
  { id: 'deck', label: 'Live-Deck', icon: Disc3 },
  { id: 'userpanel', label: 'User-Panel', icon: Music2 },
  { id: 'browser', label: 'Medien-Browser', icon: Compass },
  { id: 'media', label: 'Medien-Quellen', icon: Globe },
  { id: 'playlists', label: 'Playlists', icon: ListMusic },
  { id: 'bridge', label: 'Discord & TS3', icon: Radio },
  { id: 'commands', label: 'Commands & Rechte', icon: Terminal },
  { id: 'setup', label: 'Einrichtung', icon: Wrench },
  { id: 'roles', label: 'Rollen & Nutzer', icon: Shield },
];

export default function App() {
  const {
    firebaseUser,
    isAuthenticated,
    authProvider,
    profile,
    loading,
    effectiveRole,
    accessInfo,
    previewRole,
    setPreviewRole,
    capabilities,
    getIdToken,
    logout,
  } = useAuth();

  const [activeTab, setActiveTab] = useState<NavTab>('deck');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isDark, setIsDark] = useState(true);
  const [localMonitorMuted, setLocalMonitorMuted] = useState(true);
  const [setupCompleted, setSetupCompleted] = useState<boolean | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' } | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const userSearchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const isRestrictedUser = effectiveRole === 'user';

  useEffect(() => {
    if (isRestrictedUser && activeTab !== 'userpanel') {
      setActiveTab('userpanel');
    }
  }, [isRestrictedUser, activeTab]);

  const notify = useCallback((msg: string, tone: 'info' | 'error' = 'info') => {
    setToast({ msg, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const { state, displayPositionSec, wsConnected, sendControl } = useBotSocket(notify);

  const cloudSyncAttemptedUidRef = useRef<string | null>(null);

  // Load SQLite setup completion status once authenticated & auto-restore/back up via Firestore for Global Admins
  useEffect(() => {
    if (!isAuthenticated) {
      setSetupCompleted(null);
      cloudSyncAttemptedUidRef.current = null;
      return;
    }
    let mounted = true;
    (async () => {
      const token = await getIdToken();
      if (!token || !mounted) return;
      try {
        const resp = await fetch('/api/setup/config', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok || !mounted) return;
        const data = (await resp.json()) as { config: SqliteSetupConfig };
        setSetupCompleted(Boolean(data.config.setupCompleted));
      } catch {
        // non-blocking
      }

      if (
        mounted &&
        firebaseUser?.emailVerified &&
        accessInfo?.isGlobalAdmin &&
        cloudSyncAttemptedUidRef.current !== firebaseUser.uid
      ) {
        cloudSyncAttemptedUidRef.current = firebaseUser.uid;
        const result = await autoSyncOrRestoreSettingsOnAdminLogin(firebaseUser, getIdToken, notify);
        if (mounted && result.action === 'restored' && result.config) {
          setSetupCompleted(Boolean(result.config.setupCompleted));
        }
      }
    })();
    return () => {
      mounted = false;
    };
  }, [isAuthenticated, firebaseUser, accessInfo?.isGlobalAdmin, getIdToken, notify]);

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [isDark]);

  // Sync real WebAudio / HTML5 browser monitor with authoritative server state
  useEffect(() => {
    const track = state.currentTrack;
    if (
      !isAuthenticated ||
      localMonitorMuted ||
      !track ||
      track.playbackMode !== 'direct-audio' ||
      !track.streamUrl
    ) {
      studioAudioEngine.stop();
      return;
    }
    studioAudioEngine.sync({
      streamUrl: track.streamUrl,
      shouldPlay: state.isPlaying && !localMonitorMuted,
      volume: state.volume,
      muted: state.muted || localMonitorMuted,
      filter: state.audioFilter,
      positionSec: displayPositionSec,
      isLive: track.isLive,
    });
  }, [
    isAuthenticated,
    state.currentTrack?.id,
    state.currentTrack?.streamUrl,
    state.currentTrack?.playbackMode,
    state.currentTrack?.isLive,
    state.isPlaying,
    state.volume,
    state.muted,
    state.audioFilter,
    localMonitorMuted,
  ]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F6F5F2] dark:bg-[#08090C] flex items-center justify-center p-6">
        <div className="text-center space-y-2.5">
          <p className="font-display text-2xl font-bold tracking-tight text-stone-900 dark:text-stone-100">
            SonoraDeck
          </p>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            Lade Rollenprofil & Sitzung…
          </p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LoginView />;
  }

  if (profile?.status === 'banned') {
    return (
      <div className="min-h-screen bg-[#F6F5F2] dark:bg-[#08090C] flex items-center justify-center p-6">
        <div className="max-w-md w-full border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#10131B] rounded-2xl p-7 space-y-4">
          <h1 className="font-display text-xl font-bold text-red-600 dark:text-red-400">
            Zugriff gesperrt
          </h1>
          <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
            Dein Benutzerkonto wurde von einem Administrator für dieses Musik-Bot-Webinterface
            gesperrt.
          </p>
          <button
            type="button"
            onClick={() => void logout()}
            className="px-4 py-2 rounded-lg bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-sm font-medium cursor-pointer"
          >
            Abmelden
          </button>
        </div>
      </div>
    );
  }

  const visibleNavItems = isRestrictedUser
    ? NAV_ITEMS.filter((item) => item.id === 'userpanel')
    : NAV_ITEMS;
  const currentNav = visibleNavItems.find((n) => n.id === activeTab) || visibleNavItems[0];

  const handleQuickAddFocus = () => {
    if (isRestrictedUser || activeTab === 'userpanel') {
      setActiveTab('userpanel');
      window.setTimeout(() => {
        userSearchInputRef.current?.focus();
      }, 60);
      return;
    }
    setActiveTab('deck');
    window.setTimeout(() => {
      urlInputRef.current?.focus();
    }, 60);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F5F2] dark:bg-[#08090C] text-stone-900 dark:text-stone-100">
      <div className="flex-1 flex min-h-0">
        {/* Desktop Studio Sidebar (264px) */}
        <aside className="hidden lg:flex w-[264px] shrink-0 flex-col border-r border-stone-200/90 dark:border-white/[0.07] bg-white dark:bg-[#0D1016]">
          <div className="h-16 px-6 flex items-center border-b border-stone-200/80 dark:border-white/[0.07]">
            <span className="font-display text-xl font-bold tracking-tight text-stone-900 dark:text-stone-50 whitespace-nowrap shrink-0">
              SonoraDeck
            </span>
          </div>

          <nav className="flex-1 px-3 py-5 space-y-1">
            {visibleNavItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-amber-600/12 text-amber-800 dark:bg-amber-500/14 dark:text-amber-300'
                      : 'text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-white/[0.04] hover:text-stone-900 dark:hover:text-stone-100'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      active ? 'text-amber-600 dark:text-amber-400' : ''
                    }`}
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Compact Photographic Studio Bridge Card (Real Live Connection State) */}
          <div className="px-4 pb-4">
            <div className="relative rounded-xl overflow-hidden border border-stone-200/80 dark:border-white/[0.08] bg-stone-900">
              <img
                src={STUDIO_ASSETS.studioBoothHero}
                alt="SonoraDeck Audio Studio"
                referrerPolicy="no-referrer"
                className="w-full h-24 object-cover opacity-80"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#08090C] via-[#08090C]/70 to-transparent" />
              <div className="absolute inset-x-3.5 bottom-3 space-y-1 text-white">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-stone-100">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        wsConnected ? 'bg-emerald-400' : 'bg-amber-400'
                      }`}
                    />
                    <span>{wsConnected ? 'Live-Sync aktiv' : 'Verbinde…'}</span>
                  </span>
                  <span className="font-mono tabular-nums text-stone-300">
                    {state.connectedUsers.length} online
                  </span>
                </div>
                <p className="text-[11px] text-stone-300 truncate">
                  Discord {state.outputTargets.discord ? 'an' : 'aus'} · TS3{' '}
                  {state.outputTargets.ts3 ? 'an' : 'aus'}
                </p>
              </div>
            </div>
          </div>

          {/* Account & Role Footer */}
          <div className="p-4 border-t border-stone-200/80 dark:border-white/[0.07] flex items-center justify-between gap-2">
            <div className="flex items-center gap-3 min-w-0">
              {profile?.photoURL ? (
                <img
                  src={profile.photoURL}
                  alt={profile.displayName}
                  referrerPolicy="no-referrer"
                  className="w-9 h-9 rounded-full object-cover shrink-0 border border-stone-200 dark:border-white/15"
                />
              ) : (
                <div className="w-9 h-9 rounded-full bg-stone-200 dark:bg-white/10 flex items-center justify-center text-xs font-semibold shrink-0">
                  {(profile?.displayName || 'U').slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <p className="text-xs font-semibold text-stone-900 dark:text-stone-100 truncate">
                  {profile?.displayName || 'Nutzer'}
                </p>
                <p className="text-[11px] text-amber-700 dark:text-amber-400 font-medium truncate">
                  {accessInfo?.isGlobalOwner
                    ? 'Plattform-Inhaber'
                    : accessInfo &&
                      Object.keys(accessInfo.serverRoles || {}).length > 0 &&
                      effectiveRole !== 'admin'
                    ? `Server-Team (${Object.keys(accessInfo.serverRoles).length})`
                    : ROLE_MATRIX[effectiveRole].label}
                  {authProvider === 'discord' ? ' · Discord' : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              title="Vom Webinterface abmelden (Musik-Bot läuft weiter)"
              className="p-2 rounded-lg text-stone-400 hover:text-stone-900 dark:hover:text-white hover:bg-stone-100 dark:hover:bg-white/[0.06] cursor-pointer shrink-0 transition-colors"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div
              className="fixed inset-0 bg-black/60 backdrop-blur-xs"
              onClick={() => setMobileMenuOpen(false)}
            />
            <div className="relative w-68 max-w-[82vw] bg-white dark:bg-[#0D1016] border-r border-stone-200 dark:border-white/[0.08] flex flex-col z-10">
              <div className="h-14 px-5 flex items-center justify-between border-b border-stone-200 dark:border-white/[0.08]">
                <span className="font-display text-lg font-bold tracking-tight">SonoraDeck</span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 text-stone-500 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="flex-1 p-3 space-y-1">
                {visibleNavItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium ${
                        active
                          ? 'bg-amber-600/12 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300'
                          : 'text-stone-600 dark:text-stone-400'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
              <div className="p-4 border-t border-stone-200 dark:border-white/[0.08] flex items-center justify-between">
                <div className="min-w-0">
                  <p className="text-xs font-semibold truncate">{profile?.displayName}</p>
                  <p className="text-[11px] text-amber-600 dark:text-amber-400">
                    {accessInfo?.isGlobalOwner
                      ? 'Plattform-Inhaber'
                      : accessInfo &&
                        Object.keys(accessInfo.serverRoles || {}).length > 0 &&
                        effectiveRole !== 'admin'
                      ? `Server-Team (${Object.keys(accessInfo.serverRoles).length})`
                      : ROLE_MATRIX[effectiveRole].label}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void logout()}
                  title="Vom Webinterface abmelden (Musik-Bot läuft weiter)"
                  className="p-2 text-stone-400"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Main Workspace Column */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Clean Top Bar (Breadcrumb left, Theme + Primary CTA right) */}
          <header className="h-16 shrink-0 border-b border-stone-200/90 dark:border-white/[0.07] bg-white/85 dark:bg-[#08090C]/85 backdrop-blur-md px-4 lg:px-8 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Menü öffnen"
                className="lg:hidden p-2 -ml-2 rounded-lg text-stone-600 dark:text-stone-300"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-2 text-sm min-w-0">
                <span className="text-stone-400 dark:text-stone-500 hidden sm:inline">
                  SonoraDeck
                </span>
                <span className="text-stone-300 dark:text-stone-600 hidden sm:inline" aria-hidden="true">
                  /
                </span>
                <h1 className="font-display font-semibold text-stone-900 dark:text-stone-100 truncate">
                  {currentNav.label}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setIsDark((prev) => !prev)}
                aria-label={isDark ? 'Helles Design aktivieren' : 'Dunkles Design aktivieren'}
                className="p-2 rounded-lg border border-stone-200 dark:border-white/[0.1] text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={handleQuickAddFocus}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Track hinzufügen</span>
              </button>
            </div>
          </header>

          {/* Role Preview Indicator Banner (only when Admin simulates another role) */}
          {previewRole && (
            <div className="px-4 lg:px-8 py-2.5 bg-amber-500/12 border-b border-amber-500/25 flex items-center justify-between gap-4 text-xs">
              <span className="text-amber-900 dark:text-amber-200 font-medium">
                Vorschau-Modus aktiv: Du siehst die Oberfläche mit den Rechten der Rolle „
                {ROLE_MATRIX[previewRole].label}“.
              </span>
              <button
                type="button"
                onClick={() => setPreviewRole(null)}
                className="font-semibold text-amber-950 dark:text-amber-100 underline whitespace-nowrap cursor-pointer"
              >
                Zurück zur Admin-Ansicht
              </button>
            </div>
          )}

          {/* Toast Feedback */}
          {toast && (
            <div className="fixed top-20 right-6 z-40 max-w-sm">
              <div
                className={`px-4 py-3 rounded-xl border text-xs font-medium shadow-2xl backdrop-blur-md ${
                  toast.tone === 'error'
                    ? 'bg-red-950/95 border-red-800/80 text-red-100'
                    : 'bg-[#12161F]/95 border-white/15 text-stone-100'
                }`}
              >
                {toast.msg}
              </div>
            </div>
          )}

          {/* Scrollable Main Content Viewport */}
          <main className="flex-1 overflow-y-auto px-4 lg:px-8 py-7">
            <div className="max-w-[1380px] mx-auto space-y-6">
              {capabilities.canManageBotConfig &&
                setupCompleted === false &&
                activeTab !== 'setup' && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-amber-950 dark:text-amber-200">
                      <span className="font-semibold">Ersteinrichtung noch offen:</span> Hinterlege
                      deine Discord- & TeamSpeak-3-Daten sicher in der lokalen SQLite-Datenbank.
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('setup')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      <span>Einrichtungsassistent starten</span>
                    </button>
                  </div>
                )}

              {activeTab === 'userpanel' && (
                <UserPanelView
                  state={state}
                  positionSec={displayPositionSec}
                  capabilities={capabilities}
                  searchInputRef={userSearchInputRef}
                  onControl={sendControl}
                  onNotify={notify}
                />
              )}
              {!isRestrictedUser && activeTab === 'deck' && (
                <LiveDeckView
                  state={state}
                  capabilities={capabilities}
                  urlInputRef={urlInputRef}
                  onControl={sendControl}
                  onNotify={notify}
                />
              )}
              {!isRestrictedUser && activeTab === 'browser' && (
                <MediaBrowserView
                  capabilities={capabilities}
                  allowListenerRequests={state.allowListenerRequests}
                  onControl={sendControl}
                  onNotify={notify}
                  onOpenSetup={() => setActiveTab('setup')}
                />
              )}
              {!isRestrictedUser && activeTab === 'media' && (
                <MediaHubView
                  capabilities={capabilities}
                  onControl={sendControl}
                  onNotify={notify}
                />
              )}
              {!isRestrictedUser && activeTab === 'playlists' && (
                <PlaylistsView
                  state={state}
                  capabilities={capabilities}
                  onControl={sendControl}
                  onNotify={notify}
                />
              )}
              {!isRestrictedUser && activeTab === 'bridge' && (
                <BotBridgeView
                  state={state}
                  capabilities={capabilities}
                  onControl={sendControl}
                  onNotify={notify}
                  onOpenSetup={() => setActiveTab('setup')}
                />
              )}
              {!isRestrictedUser && activeTab === 'commands' && (
                <CommandsView capabilities={capabilities} onNotify={notify} />
              )}
              {!isRestrictedUser && activeTab === 'setup' && (
                <SetupWizardView
                  state={state}
                  capabilities={capabilities}
                  onNotify={notify}
                  onSetupSaved={(cfg) => setSetupCompleted(cfg.setupCompleted)}
                  onFinishToDeck={() => setActiveTab('deck')}
                />
              )}
              {!isRestrictedUser && activeTab === 'roles' && (
                <RolesAdminView capabilities={capabilities} onNotify={notify} />
              )}
            </div>
          </main>

          {/* Persistent Studio Transport Footer */}
          <TransportBar
            state={state}
            positionSec={displayPositionSec}
            capabilities={capabilities}
            restrictedUserMode={isRestrictedUser}
            localMonitorMuted={localMonitorMuted}
            onToggleLocalMonitor={() => setLocalMonitorMuted((prev) => !prev)}
            onControl={sendControl}
          />
        </div>
      </div>
    </div>
  );
}
