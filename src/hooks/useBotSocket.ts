import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import type { BotRuntimeState } from '../types';

const INITIAL_BOT_STATE: BotRuntimeState = {
  currentTrack: null,
  queue: [],
  history: [],
  isPlaying: false,
  positionSec: 0,
  volume: 72,
  muted: false,
  repeatMode: 'off',
  shuffle: false,
  audioFilter: 'flat',
  voteSkips: [],
  voteSkipRatio: 0.5,
  maxQueueLength: 100,
  allowListenerRequests: true,
  outputTargets: { discord: true, ts3: true },
  discordBridge: {
    configured: false,
    connected: false,
    botIdentity: 'Lade Status…',
    serverLabel: 'Haupt-Discord-Server',
    channelLabel: 'Musik-Lounge',
    workerOnline: false,
  },
  ts3Bridge: {
    configured: false,
    connected: false,
    botIdentity: 'Lade Status…',
    serverLabel: 'TeamSpeak 3 Hauptserver',
    channelLabel: 'Musik-Channel',
    workerOnline: false,
  },
  connectedUsers: [],
  connectedWorkers: 0,
  serverTimestamp: Date.now(),
};

export function useBotSocket(onNotify?: (msg: string, tone?: 'info' | 'error') => void) {
  const { isAuthenticated, getIdToken, logout } = useAuth();
  const [state, setState] = useState<BotRuntimeState>(INITIAL_BOT_STATE);
  const [wsConnected, setWsConnected] = useState(false);
  const [displayPositionSec, setDisplayPositionSec] = useState(0);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);

  // Smooth 1s local clock synchronized with authoritative server state
  useEffect(() => {
    setDisplayPositionSec(state.positionSec);
  }, [state.positionSec, state.currentTrack?.id, state.serverTimestamp]);

  useEffect(() => {
    if (!state.isPlaying || !state.currentTrack) return;
    const timer = window.setInterval(() => {
      setDisplayPositionSec((prev) => {
        if (!state.currentTrack) return 0;
        if (state.currentTrack.isLive || state.currentTrack.durationSec <= 0) {
          return prev + 1;
        }
        return Math.min(state.currentTrack.durationSec, prev + 1);
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [state.isPlaying, state.currentTrack]);

  // Real-time WebSocket connection to /ws with exponential backoff & online recovery
  useEffect(() => {
    if (!isAuthenticated) {
      setWsConnected(false);
      return;
    }

    let cancelled = false;
    let attempt = 0;

    const scheduleReconnect = () => {
      if (cancelled) return;
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      const baseDelay = Math.min(20_000, 1500 * Math.pow(2, Math.min(attempt, 4)));
      const jitter = Math.round(Math.random() * 600);
      attempt += 1;
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null;
        void connect();
      }, baseDelay + jitter);
    };

    const connect = async () => {
      if (cancelled) return;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

      const token = await getIdToken();
      if (!token || cancelled) {
        scheduleReconnect();
        return;
      }

      // Initial authoritative REST fetch
      try {
        const res = await fetch('/api/bot/state', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          const errData = (await res.json().catch(() => ({}))) as { code?: string };
          if (errData.code === 'SESSION_IDLE_TIMEOUT') {
            void logout('inactivity');
            return;
          }
        }
        if (res.ok) {
          const data = (await res.json()) as { state: BotRuntimeState };
          if (!cancelled && data.state) {
            setState(data.state);
          }
        }
      } catch {
        // WebSocket will retry
      }

      if (cancelled) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        attempt = 0;
        setWsConnected(true);
        ws.send(JSON.stringify({ type: 'auth:hello', token }));
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            code?: string;
            state?: BotRuntimeState;
          };
          if (msg.type === 'auth:error' && msg.code === 'SESSION_IDLE_TIMEOUT') {
            void logout('inactivity');
            return;
          }
          if (msg.state) {
            setState(msg.state);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = (ev) => {
        setWsConnected(false);
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (ev.code === 4002) {
          void logout('inactivity');
          return;
        }
        scheduleReconnect();
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      };
    };

    const handleOnline = () => {
      if (cancelled) return;
      attempt = 0;
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        if (reconnectTimerRef.current) {
          window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        void connect();
      }
    };

    window.addEventListener('online', handleOnline);
    void connect();

    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [isAuthenticated, getIdToken, logout]);

  const sendControl = useCallback(
    async (action: string, payload: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> => {
      const token = await getIdToken();
      if (!token) {
        onNotify?.('Bitte zuerst anmelden.', 'error');
        return { ok: false, error: 'Nicht angemeldet' };
      }
      try {
        const res = await fetch('/api/bot/control', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action, ...payload }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          code?: string;
          state?: BotRuntimeState;
        };
        if (res.status === 401 && data.code === 'SESSION_IDLE_TIMEOUT') {
          void logout('inactivity');
          return { ok: false, error: data.error || 'Sitzung nach 30 Minuten Inaktivität abgelaufen.' };
        }
        if (!res.ok) {
          const errMsg = data.error || 'Befehl wurde abgelehnt.';
          onNotify?.(errMsg, 'error');
          return { ok: false, error: errMsg };
        }
        if (data.state) {
          setState(data.state);
        }
        return { ok: true };
      } catch {
        const errMsg = 'Server nicht erreichbar.';
        onNotify?.(errMsg, 'error');
        return { ok: false, error: errMsg };
      }
    },
    [getIdToken, logout, onNotify]
  );

  return {
    state,
    displayPositionSec,
    wsConnected,
    sendControl,
  };
}
