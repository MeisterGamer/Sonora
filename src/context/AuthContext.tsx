import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import { studioAudioEngine } from '../lib/audioEngine';
import {
  ROLE_MATRIX,
  type RoleCapabilities,
  type UserAccessSummary,
  type UserProfile,
  type UserRole,
} from '../types';

const BOOTSTRAP_ADMIN_EMAIL = 'dominik.neumail@gmail.com';
const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 Minuten Inaktivitäts-Timeout
const SERVER_ACTIVITY_HEARTBEAT_MS = 5 * 60 * 1000; // max. 1 Aktivitäts-Ping alle 5 Minuten

interface AuthContextValue {
  firebaseUser: User | null;
  isAuthenticated: boolean;
  authProvider: 'google' | 'discord' | null;
  profile: UserProfile | null;
  accessInfo: UserAccessSummary | null;
  refreshAccess: () => Promise<void>;
  loading: boolean;
  authError: string | null;
  sessionNotice: string | null;
  effectiveRole: UserRole;
  previewRole: UserRole | null;
  setPreviewRole: (role: UserRole | null) => void;
  capabilities: RoleCapabilities;
  isBootstrapAdmin: boolean;
  loginWithGoogle: () => Promise<void>;
  loginWithDiscord: () => Promise<void>;
  logout: (reason?: 'manual' | 'inactivity') => Promise<void>;
  getIdToken: () => Promise<string | null>;
  writeAuditLog: (
    action: string,
    target: string,
    platform?: 'discord' | 'ts3' | 'both' | 'system'
  ) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
}

function isTrustedOAuthOrigin(origin: string): boolean {
  if (!origin) return false;
  if (origin === window.location.origin) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    return (
      (parsed.protocol === 'https:' && host.endsWith('.run.app')) ||
      host === 'localhost' ||
      host === '127.0.0.1'
    );
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [discordToken, setDiscordToken] = useState<string | null>(null);
  const discordTokenRef = useRef<string | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [accessInfo, setAccessInfo] = useState<UserAccessSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [previewRole, setPreviewRole] = useState<UserRole | null>(null);
  const lastActivityAtRef = useRef<number>(Date.now());
  const lastServerPingAtRef = useRef<number>(0);
  const loggingOutRef = useRef<boolean>(false);

  const isAuthenticated = Boolean(firebaseUser || discordToken);
  const authProvider: 'google' | 'discord' | null = firebaseUser
    ? 'google'
    : discordToken
    ? 'discord'
    : null;

  const isBootstrapAdmin = Boolean(
    firebaseUser?.emailVerified &&
      firebaseUser.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()
  );

  const fetchAccessWithToken = useCallback(async (token: string): Promise<void> => {
    try {
      const resp = await fetch('/api/auth/access', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.ok) {
        const data = (await resp.json()) as { access?: UserAccessSummary };
        if (data.access) setAccessInfo(data.access);
      }
    } catch {
      // non-fatal
    }
  }, []);

  const refreshAccess = useCallback(async (): Promise<void> => {
    if (auth.currentUser) {
      try {
        const token = await auth.currentUser.getIdToken();
        await fetchAccessWithToken(token);
      } catch {
        // non-fatal
      }
      return;
    }
    if (discordTokenRef.current) {
      await fetchAccessWithToken(discordTokenRef.current);
      return;
    }
    setAccessInfo(null);
  }, [fetchAccessWithToken]);

  // Listen for Discord OAuth popup completion messages
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      const data = event.data as {
        type?: string;
        token?: string;
        profile?: UserProfile;
        error?: string;
      } | null;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'DISCORD_OAUTH_SUCCESS' && data.token && data.profile) {
        lastActivityAtRef.current = Date.now();
        lastServerPingAtRef.current = Date.now();
        discordTokenRef.current = data.token;
        setDiscordToken(data.token);
        setProfile(data.profile);
        setAuthError(null);
        setSessionNotice(null);
        setPreviewRole(null);
        setLoading(false);
        void fetchAccessWithToken(data.token);
      } else if (data.type === 'DISCORD_OAUTH_ERROR') {
        setAuthError(data.error || 'Discord-Anmeldung fehlgeschlagen.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [fetchAccessWithToken]);

  useEffect(() => {
    let unsubProfile: (() => void) | null = null;
    let cancelled = false;

    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      if (unsubProfile) {
        unsubProfile();
        unsubProfile = null;
      }

      setFirebaseUser(user);
      setPreviewRole(null);

      if (!user) {
        // Strictly no automatic cookie login on startup — keep only an explicit in-memory Discord login
        if (discordTokenRef.current) {
          setLoading(false);
          return;
        }
        if (!cancelled) {
          setProfile(null);
          setAccessInfo(null);
          setLoading(false);
        }
        return;
      }

      // Firebase Google user logged in -> clear any Discord token
      discordTokenRef.current = null;
      setDiscordToken(null);
      void refreshAccess();

      setLoading(true);
      setAuthError(null);

      const uid = sanitizeId(user.uid);
      const userDocRef = doc(db, 'users', uid);
      const privateDocRef = doc(db, 'users', uid, 'private', 'info');
      const bootstrap =
        Boolean(user.emailVerified) &&
        user.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

      try {
        const snap = await getDoc(userDocRef);
        const safeName = (user.displayName || user.email?.split('@')[0] || 'Nutzer')
          .trim()
          .slice(0, 80);
        const safePhoto = (user.photoURL || '').slice(0, 500);

        if (!snap.exists()) {
          const initialRole: UserRole = bootstrap ? 'admin' : 'listener';
          await setDoc(userDocRef, {
            uid,
            displayName: safeName,
            photoURL: safePhoto,
            role: initialRole,
            status: 'active',
            assignedDiscordTag: '',
            assignedTs3Uid: '',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const data = snap.data() as UserProfile;
          if (data.displayName !== safeName || (data.photoURL || '') !== safePhoto) {
            await updateDoc(userDocRef, {
              displayName: safeName,
              photoURL: safePhoto,
              updatedAt: serverTimestamp(),
            });
          }
        }

        // Store PII strictly in isolated private subcollection
        if (user.email) {
          const privSnap = await getDoc(privateDocRef);
          if (!privSnap.exists()) {
            await setDoc(privateDocRef, {
              uid,
              email: user.email.slice(0, 160),
              updatedAt: serverTimestamp(),
            });
          } else if (privSnap.data()?.email !== user.email) {
            await updateDoc(privateDocRef, {
              email: user.email.slice(0, 160),
              updatedAt: serverTimestamp(),
            });
          }
        }

        // Ensure bootstrap admin registry document exists
        if (bootstrap) {
          const adminDocRef = doc(db, 'admins', uid);
          const adminSnap = await getDoc(adminDocRef);
          if (!adminSnap.exists()) {
            await setDoc(adminDocRef, {
              uid,
              grantedBy: uid,
              createdAt: serverTimestamp(),
            });
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
      }

      unsubProfile = onSnapshot(
        userDocRef,
        (docSnap) => {
          if (docSnap.exists()) {
            setProfile(docSnap.data() as UserProfile);
          }
          setLoading(false);
        },
        (error) => {
          handleFirestoreError(error, OperationType.GET, `users/${uid}`);
        }
      );
    });

    return () => {
      cancelled = true;
      unsubAuth();
      if (unsubProfile) unsubProfile();
    };
  }, [fetchAccessWithToken, refreshAccess]);

  const loginWithGoogle = useCallback(async (): Promise<void> => {
    setAuthError(null);
    setSessionNotice(null);
    try {
      await signInWithPopup(auth, googleProvider);
      lastActivityAtRef.current = Date.now();
      lastServerPingAtRef.current = Date.now();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Anmeldung mit Google fehlgeschlagen.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    }
  }, []);

  const loginWithDiscord = useCallback(async (): Promise<void> => {
    setAuthError(null);
    setSessionNotice(null);
    try {
      const resp = await fetch(
        `/api/auth/discord/url?origin=${encodeURIComponent(window.location.origin)}`
      );
      const data = (await resp.json()) as { url?: string; error?: string };
      if (!resp.ok || !data.url) {
        setAuthError(data.error || 'Discord-Anmeldung ist noch nicht konfiguriert.');
        return;
      }
      const popup = window.open(
        data.url,
        'sonoradeck_discord_oauth',
        'width=520,height=720,menubar=no,toolbar=no,location=yes,status=no'
      );
      if (!popup) {
        setAuthError('Popup wurde vom Browser blockiert. Bitte Popups für diese Seite erlauben.');
      }
    } catch {
      setAuthError('Discord OAuth-Dienst derzeit nicht erreichbar.');
    }
  }, []);

  const getIdToken = useCallback(async (): Promise<string | null> => {
    if (auth.currentUser) {
      try {
        return await auth.currentUser.getIdToken();
      } catch {
        return null;
      }
    }
    return discordTokenRef.current;
  }, []);

  const logout = useCallback(
    async (reason: 'manual' | 'inactivity' = 'manual'): Promise<void> => {
      if (loggingOutRef.current) return;
      loggingOutRef.current = true;
      try {
        const activeToken = await getIdToken();
        studioAudioEngine.stop();
        setPreviewRole(null);
        discordTokenRef.current = null;
        setDiscordToken(null);
        setAccessInfo(null);
        if (reason === 'inactivity') {
          setSessionNotice(
            'Du wurdest nach 30 Minuten Inaktivität automatisch vom Webinterface abgemeldet. Der Musik-Bot läuft im Hintergrund unverändert weiter.'
          );
        } else {
          setSessionNotice(
            'Du wurdest vom Webinterface abgemeldet. Der Musik-Bot läuft im Hintergrund unverändert weiter.'
          );
        }
        try {
          await fetch('/api/auth/logout', {
            method: 'POST',
            credentials: 'include',
            headers: activeToken ? { Authorization: `Bearer ${activeToken}` } : undefined,
          });
        } catch {
          // non-fatal
        }
        if (auth.currentUser) {
          await signOut(auth);
        } else {
          setProfile(null);
        }
      } finally {
        loggingOutRef.current = false;
      }
    },
    [getIdToken]
  );

  // Automatic logout after 30 minutes of user inactivity (+ throttled server activity sync)
  useEffect(() => {
    if (!isAuthenticated) return;

    lastActivityAtRef.current = Date.now();
    lastServerPingAtRef.current = Date.now();
    let lastMouseMoveMark = 0;

    const pingServerActivityIfNeeded = () => {
      const now = Date.now();
      if (now - lastServerPingAtRef.current < SERVER_ACTIVITY_HEARTBEAT_MS) return;
      lastServerPingAtRef.current = now;
      void (async () => {
        const token = await getIdToken();
        if (!token) return;
        try {
          const resp = await fetch('/api/auth/activity', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });
          if (resp.status === 401) {
            void logout('inactivity');
          }
        } catch {
          // non-fatal when offline
        }
      })();
    };

    const recordActivity = () => {
      const now = Date.now();
      if (now - lastActivityAtRef.current >= INACTIVITY_TIMEOUT_MS) {
        void logout('inactivity');
        return;
      }
      lastActivityAtRef.current = now;
      pingServerActivityIfNeeded();
    };

    const handleMouseMove = () => {
      const now = Date.now();
      if (now - lastMouseMoveMark < 5_000) return;
      lastMouseMoveMark = now;
      recordActivity();
    };

    const checkInactivity = () => {
      if (Date.now() - lastActivityAtRef.current >= INACTIVITY_TIMEOUT_MS) {
        void logout('inactivity');
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkInactivity();
      }
    };

    const activeEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'wheel',
      'touchstart',
      'click',
    ];
    for (const ev of activeEvents) {
      window.addEventListener(ev, recordActivity, { passive: true });
    }
    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const intervalId = window.setInterval(checkInactivity, 15_000);

    return () => {
      for (const ev of activeEvents) {
        window.removeEventListener(ev, recordActivity);
      }
      window.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(intervalId);
    };
  }, [isAuthenticated, getIdToken, logout]);

  const writeAuditLog = useCallback(
    async (
      action: string,
      target: string,
      platform: 'discord' | 'ts3' | 'both' | 'system' = 'both'
    ): Promise<void> => {
      // Firestore auditLogs require a Firebase Auth session; skip gracefully for Discord-only sessions
      if (!firebaseUser || !profile) return;
      const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const ref = doc(db, 'auditLogs', logId);
      try {
        await setDoc(ref, {
          id: logId,
          actorUid: sanitizeId(firebaseUser.uid),
          actorName: (profile.displayName || 'Nutzer').slice(0, 80),
          actorRole: profile.role,
          action: action.slice(0, 120),
          target: target.slice(0, 200),
          platform,
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `auditLogs/${logId}`);
      }
    },
    [firebaseUser, profile]
  );

  const actualRole: UserRole =
    accessInfo?.isGlobalOwner || accessInfo?.isGlobalAdmin
      ? 'admin'
      : (accessInfo?.globalRole && ROLE_MATRIX[accessInfo.globalRole]
          ? accessInfo.globalRole
          : profile?.role) || (isBootstrapAdmin ? 'admin' : 'listener');
  const effectiveRole: UserRole =
    actualRole === 'admin' && previewRole ? previewRole : actualRole;

  const baseCapabilities = ROLE_MATRIX[effectiveRole] || ROLE_MATRIX.listener;
  const hasServerControl =
    !previewRole &&
    Boolean(
      accessInfo &&
        Object.values(accessInfo.serverRoles || {}).some(
          (r) => r === 'owner' || r === 'admin' || r === 'dj'
        )
    );
  const capabilities: RoleCapabilities = hasServerControl
    ? {
        ...baseCapabilities,
        canControlPlayback: true,
        canStartStopPlayback: true,
        canManageVolumeAndDsp: true,
        canForceSkip: true,
        canRemoveQueue: true,
        canClearQueue: true,
        canEnqueue: true,
      }
    : baseCapabilities;

  const value = useMemo<AuthContextValue>(
    () => ({
      firebaseUser,
      isAuthenticated,
      authProvider,
      profile,
      accessInfo,
      refreshAccess,
      loading,
      authError,
      sessionNotice,
      effectiveRole,
      previewRole,
      setPreviewRole: (role) => {
        if (actualRole === 'admin') {
          setPreviewRole(role);
        }
      },
      capabilities,
      isBootstrapAdmin,
      loginWithGoogle,
      loginWithDiscord,
      logout,
      getIdToken,
      writeAuditLog,
    }),
    [
      firebaseUser,
      isAuthenticated,
      authProvider,
      profile,
      accessInfo,
      refreshAccess,
      loading,
      authError,
      sessionNotice,
      effectiveRole,
      previewRole,
      actualRole,
      capabilities,
      isBootstrapAdmin,
      loginWithGoogle,
      loginWithDiscord,
      logout,
      getIdToken,
      writeAuditLog,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}

