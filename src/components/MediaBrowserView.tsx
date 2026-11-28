import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Disc3,
  ExternalLink,
  Eye,
  FileAudio,
  HardDrive,
  KeyRound,
  Link2,
  ListPlus,
  Play,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatDuration, STUDIO_ASSETS } from '../lib/mediaPlatforms';
import { syncSettingsToFirestore } from '../lib/settingsCloudSync';
import type {
  RoleCapabilities,
  SpotifyBrowserItem,
  UploadedMediaItem,
  YouTubeBrowserItem,
} from '../types';

interface MediaBrowserViewProps {
  capabilities: RoleCapabilities;
  allowListenerRequests: boolean;
  onControl: (
    action: string,
    payload?: Record<string, unknown>
  ) => Promise<{ ok: boolean; error?: string }>;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onOpenSetup: () => void;
}

type BrowserSubTab = 'youtube' | 'spotify' | 'uploads';

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const ACCEPTED_FILE_EXTENSIONS = '.mp3,.wav,.flac,.ogg,.opus,.m4a,.aac,.webm,.mp4,.mkv,.mov';

const YOUTUBE_PRESETS = [
  'Lofi Hip Hop Radio',
  'Techno & House Mix',
  'Gaming Music Mix',
  'Deutschrap Hits',
  'Rock Classics',
  'Synthwave Chill',
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${bytes} B`;
}

function parseFilenameMeta(filename: string): { title: string; artist: string } {
  const withoutExt = filename.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
  const dashSplit = withoutExt.split(/\s+-\s+/);
  if (dashSplit.length >= 2) {
    return {
      artist: dashSplit[0].trim().slice(0, 120),
      title: dashSplit.slice(1).join(' - ').trim().slice(0, 200),
    };
  }
  return {
    title: (withoutExt || 'Hochgeladene Datei').slice(0, 200),
    artist: '',
  };
}

function probeMediaDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const el = document.createElement('audio');
    el.preload = 'metadata';
    const done = (sec: number) => {
      URL.revokeObjectURL(objectUrl);
      resolve(Number.isFinite(sec) && sec > 0 ? Math.round(sec) : 0);
    };
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(0);
    el.src = objectUrl;
  });
}

export function MediaBrowserView({
  capabilities,
  allowListenerRequests,
  onControl,
  onNotify,
  onOpenSetup,
}: MediaBrowserViewProps) {
  const { firebaseUser, profile, effectiveRole, getIdToken, writeAuditLog } = useAuth();

  const [subTab, setSubTab] = useState<BrowserSubTab>('youtube');

  // --- YouTube Browser State ---
  const [ytQuery, setYtQuery] = useState('Lofi Hip Hop Radio');
  const [ytLoading, setYtLoading] = useState(false);
  const [ytResults, setYtResults] = useState<YouTubeBrowserItem[]>([]);
  const [ytMode, setYtMode] = useState<'search' | 'video' | 'playlist'>('search');
  const [ytPlaylistTitle, setYtPlaylistTitle] = useState('');
  const [ytDetectedPlaylistId, setYtDetectedPlaylistId] = useState<string | null>(null);
  const [ytEnqueuingAll, setYtEnqueuingAll] = useState(false);
  const [ytPreviewId, setYtPreviewId] = useState<string | null>(null);
  const ytInitialFetched = useRef(false);

  // --- Spotify Browser State ---
  const [spQuery, setSpQuery] = useState('Daft Punk');
  const [spType, setSpType] = useState<'track' | 'album' | 'playlist'>('track');
  const [spLoading, setSpLoading] = useState(false);
  const [spApiConfigured, setSpApiConfigured] = useState<boolean | null>(null);
  const [spResults, setSpResults] = useState<SpotifyBrowserItem[]>([]);
  const [spMode, setSpMode] = useState<'search' | 'track' | 'album' | 'playlist' | 'artist'>('search');
  const [spCollectionTitle, setSpCollectionTitle] = useState('');
  const [spEnqueuingAll, setSpEnqueuingAll] = useState(false);
  const [spPreviewEmbed, setSpPreviewEmbed] = useState<string | null>(null);
  const [spDirectUrl, setSpDirectUrl] = useState('');
  const spInitialFetched = useRef(false);

  // --- Inline Browser Spotify Key / Credentials State ---
  const [spCredPanelOpen, setSpCredPanelOpen] = useState(false);
  const [spCanManageCreds, setSpCanManageCreds] = useState(false);
  const [spClientIdInput, setSpClientIdInput] = useState('');
  const [spClientSecretInput, setSpClientSecretInput] = useState('');
  const [spSecretConfigured, setSpSecretConfigured] = useState(false);
  const [spSavingCreds, setSpSavingCreds] = useState(false);

  // --- Upload & SQLite Media Browser State ---
  const [uploads, setUploads] = useState<UploadedMediaItem[]>([]);
  const [uploadStats, setUploadStats] = useState<{
    totalFiles: number;
    totalBytes: number;
    maxFileSizeBytes: number;
  }>({
    totalFiles: 0,
    totalBytes: 0,
    maxFileSizeBytes: MAX_UPLOAD_BYTES,
  });
  const [uploadSearch, setUploadSearch] = useState('');
  const [uploadsLoading, setUploadsLoading] = useState(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadArtist, setUploadArtist] = useState('');
  const [uploadDurationSec, setUploadDurationSec] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgressPct, setUploadProgressPct] = useState(0);
  const [uploadLoadedBytes, setUploadLoadedBytes] = useState(0);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const canUploadOrRequest =
    capabilities.canControlPlayback ||
    effectiveRole === 'moderator' ||
    (effectiveRole === 'listener' && allowListenerRequests);

  // --- YouTube Search & URL / Playlist Resolver ---
  const searchYouTube = useCallback(
    async (queryText: string, options?: { forcePlaylist?: boolean }) => {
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
          onNotify(data.error || 'YouTube-Suche fehlgeschlagen.', 'error');
        } else {
          setYtMode(data.mode || 'search');
          setYtPlaylistTitle(data.playlistTitle || '');
          setYtDetectedPlaylistId(data.detectedPlaylistId || null);
          setYtResults(data.results || []);
          if (data.mode === 'video' && data.results?.[0]) {
            onNotify(`YouTube-URL erkannt: „${data.results[0].title}“`);
          } else if (data.mode === 'playlist') {
            onNotify(
              `Playlist „${data.playlistTitle || 'YouTube'}“ geladen (${data.results?.length || 0} Titel).`
            );
          }
        }
      } catch {
        onNotify('YouTube-Suche derzeit nicht erreichbar.', 'error');
      } finally {
        setYtLoading(false);
      }
    },
    [getIdToken, onNotify]
  );

  const handlePasteYouTubeClipboard = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        onNotify('Zwischenablage ist leer.', 'info');
        return;
      }
      setYtQuery(text);
      void searchYouTube(text);
    } catch {
      onNotify(
        'Zugriff auf die Zwischenablage blockiert — füge die URL direkt mit Strg+V in das Suchfeld ein.',
        'info'
      );
    }
  };

  // --- Spotify Status, Search & URL/URI/Playlist/Album Resolver ---
  const loadSpotifyStatus = useCallback(async () => {
    const token = await getIdToken();
    if (!token) return;
    try {
      const resp = await fetch('/api/browser/spotify/status', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          spotifyApiConfigured?: boolean;
          spotifyClientId?: string;
          spotifySecretConfigured?: boolean;
          canManageSpotifyCredentials?: boolean;
        };
        setSpApiConfigured(Boolean(data.spotifyApiConfigured));
        setSpClientIdInput(String(data.spotifyClientId || ''));
        setSpSecretConfigured(Boolean(data.spotifySecretConfigured));
        setSpCanManageCreds(Boolean(data.canManageSpotifyCredentials));
      }
    } catch {
      // non-blocking
    }
  }, [getIdToken]);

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
          spotifyApiConfigured?: boolean;
          mode?: 'search' | 'track' | 'album' | 'playlist' | 'artist';
          collectionTitle?: string;
          results?: SpotifyBrowserItem[];
          error?: string;
        };
        if (!resp.ok) {
          onNotify(data.error || 'Spotify-Suche fehlgeschlagen.', 'error');
        } else {
          setSpApiConfigured(Boolean(data.spotifyApiConfigured));
          setSpMode(data.mode || 'search');
          setSpCollectionTitle(data.collectionTitle || '');
          setSpResults(data.results || []);
          if (data.mode && data.mode !== 'search') {
            const count = data.results?.length || 0;
            onNotify(
              count > 1
                ? `Spotify ${data.mode === 'album' ? 'Album' : data.mode === 'playlist' ? 'Playlist' : 'Auswahl'} „${data.collectionTitle || 'Spotify'}“ geladen (${count} Titel).`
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

  const handlePasteSpotifyClipboard = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        onNotify('Zwischenablage ist leer.', 'info');
        return;
      }
      setSpQuery(text);
      void searchSpotify(text, spType);
    } catch {
      onNotify(
        'Zugriff auf die Zwischenablage blockiert — füge den Spotify-Link, die URI oder den Embed-Code mit Strg+V ein.',
        'info'
      );
    }
  };

  const handlePasteIntoField = async (setter: (v: string) => void) => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) setter(text);
    } catch {
      onNotify('Bitte den Schlüssel direkt mit Strg+V in das Feld einfügen.', 'info');
    }
  };

  const handleSaveSpotifyCredentials = async (clearSecret = false) => {
    const token = await getIdToken();
    if (!token) return;
    setSpSavingCreds(true);
    try {
      const resp = await fetch('/api/browser/spotify/credentials', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          spotifyClientId: spClientIdInput.trim(),
          ...(spClientSecretInput.trim()
            ? { spotifyClientSecret: spClientSecretInput.trim() }
            : {}),
          ...(clearSecret ? { clearSpotifySecret: true } : {}),
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        spotifyApiConfigured?: boolean;
        verified?: boolean;
        spotifyClientId?: string;
        spotifySecretConfigured?: boolean;
        error?: string;
      };
      if (!resp.ok) {
        onNotify(data.error || 'Spotify-Zugangsdaten konnten nicht gespeichert werden.', 'error');
        return;
      }
      setSpClientSecretInput('');
      setSpClientIdInput(String(data.spotifyClientId || ''));
      setSpSecretConfigured(Boolean(data.spotifySecretConfigured));
      setSpApiConfigured(Boolean(data.spotifyApiConfigured));
      if (data.error) {
        onNotify(data.error, 'error');
      } else if (data.verified) {
        onNotify('Spotify API-Schlüssel gespeichert & erfolgreich live verifiziert!');
        setSpCredPanelOpen(false);
        void searchSpotify(spQuery, spType);
      } else if (clearSecret) {
        onNotify('Gespeichertes Spotify Client Secret entfernt.');
      } else {
        onNotify('Spotify-Einstellungen verschlüsselt in SQLite gespeichert.');
      }
      if (firebaseUser?.emailVerified) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
    } catch {
      onNotify('Verbindung zum Server fehlgeschlagen.', 'error');
    } finally {
      setSpSavingCreds(false);
    }
  };

  // --- Load SQLite Uploaded Files ---
  const loadUploads = useCallback(
    async (query = '') => {
      const token = await getIdToken();
      if (!token) return;
      setUploadsLoading(true);
      try {
        const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
        const resp = await fetch(`/api/media/uploads${qs}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await resp.json()) as {
          items?: UploadedMediaItem[];
          stats?: { totalFiles: number; totalBytes: number; maxFileSizeBytes: number };
        };
        if (resp.ok) {
          setUploads(data.items || []);
          if (data.stats) setUploadStats(data.stats);
        }
      } finally {
        setUploadsLoading(false);
      }
    },
    [getIdToken]
  );

  // Initial fetch when switching tabs
  useEffect(() => {
    if (subTab === 'youtube' && !ytInitialFetched.current) {
      ytInitialFetched.current = true;
      void searchYouTube(ytQuery);
    }
    if (subTab === 'spotify') {
      void loadSpotifyStatus();
      if (!spInitialFetched.current) {
        spInitialFetched.current = true;
        void searchSpotify(spQuery, spType);
      }
    }
    if (subTab === 'uploads') {
      void loadUploads(uploadSearch);
    }
  }, [
    subTab,
    ytQuery,
    spQuery,
    spType,
    uploadSearch,
    searchYouTube,
    searchSpotify,
    loadSpotifyStatus,
    loadUploads,
  ]);

  // --- Queue Helpers ---
  const enqueueYouTube = async (item: YouTubeBrowserItem, playNow: boolean) => {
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
          ? `Starte YouTube: ${item.title}`
          : `Zur Warteschlange hinzugefügt: ${item.title}`
      );
      void writeAuditLog(playNow ? 'YouTube gestartet' : 'YouTube eingereiht', item.title, 'both');
    }
  };

  const enqueueSpotify = async (item: SpotifyBrowserItem, playNow: boolean) => {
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
          ? `Starte Spotify (Vollversion): ${item.title}`
          : `Zur Warteschlange hinzugefügt: ${item.title}`
      );
      void writeAuditLog(playNow ? 'Spotify gestartet' : 'Spotify eingereiht', item.title, 'both');
    }
  };

  const handleEnqueueAllYouTube = async () => {
    if (ytResults.length === 0 || ytEnqueuingAll) return;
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
        void writeAuditLog(
          'YouTube-Playlist eingereiht',
          `${ytPlaylistTitle || 'YouTube'} (${tracks.length} Titel)`,
          'both'
        );
      }
    } finally {
      setYtEnqueuingAll(false);
    }
  };

  const handleEnqueueAllSpotify = async () => {
    if (spResults.length === 0 || spEnqueuingAll) return;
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
        void writeAuditLog(
          'Spotify-Sammlung eingereiht',
          `${spCollectionTitle || 'Spotify'} (${tracks.length} Titel)`,
          'both'
        );
      }
    } finally {
      setSpEnqueuingAll(false);
    }
  };

  const handleSpotifyDirectUrl = async (playNow: boolean) => {
    const raw = spDirectUrl.trim();
    if (!raw) return;
    // If user pasted a playlist/album/artist link or iframe embed, resolve & preview all tracks directly in the browser!
    if (/(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?(?:playlist|album|artist)\/|spotify:(?:playlist|album|artist):)/i.test(raw)) {
      setSpQuery(raw);
      setSpDirectUrl('');
      await searchSpotify(raw, spType);
      return;
    }
    // Extract canonical URL if user pasted an iframe embed or spotify:track: URI
    const trackUriMatch = raw.match(/spotify:track:([a-zA-Z0-9]{22})/i);
    const iframeSrcMatch = raw.match(/https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?track\/([a-zA-Z0-9]{22})/i);
    const targetUrl = trackUriMatch?.[1]
      ? `https://open.spotify.com/track/${trackUriMatch[1]}`
      : iframeSrcMatch?.[1]
      ? `https://open.spotify.com/track/${iframeSrcMatch[1]}`
      : raw;

    const res = await onControl('enqueue', { url: targetUrl, playNow });
    if (res.ok) {
      setSpDirectUrl('');
      onNotify(playNow ? 'Spotify-Link gestartet.' : 'Spotify-Link zur Warteschlange hinzugefügt.');
    }
  };

  const enqueueUploadedItem = async (item: UploadedMediaItem, playNow: boolean) => {
    const res = await onControl('enqueue', {
      playNow,
      track: {
        title: item.title,
        artist: item.artist || `Upload · ${item.uploadedByName}`,
        url: item.streamUrl,
        sourcePlatform: 'direct',
        playbackMode: 'direct-audio',
        streamUrl: item.streamUrl,
        embedUrl: '',
        artworkUrl: STUDIO_ASSETS.ambientCover,
        durationSec: item.durationSec,
        isLive: false,
      },
    });
    if (res.ok) {
      onNotify(
        playNow
          ? `Spiele lokale Datei: ${item.title}`
          : `Lokale Datei eingereiht: ${item.title}`
      );
      void writeAuditLog(playNow ? 'Upload abgespielt' : 'Upload eingereiht', item.title, 'both');
    }
  };

  // --- File Selection & 2 GB Streaming Upload ---
  const handleSelectFile = async (file: File | null) => {
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      onNotify(
        `Datei ist zu groß (${formatBytes(file.size)}). Maximal erlaubt sind 2,00 GB.`,
        'error'
      );
      return;
    }
    if (file.size <= 0) {
      onNotify('Leere Datei kann nicht hochgeladen werden.', 'error');
      return;
    }
    const meta = parseFilenameMeta(file.name);
    setSelectedFile(file);
    setUploadTitle(meta.title);
    setUploadArtist(meta.artist);
    const dur = await probeMediaDuration(file);
    setUploadDurationSec(dur);
  };

  const handleStartUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || uploading) return;
    if (selectedFile.size > MAX_UPLOAD_BYTES) {
      onNotify('Datei überschreitet das 2-GB-Limit.', 'error');
      return;
    }

    const token = await getIdToken();
    if (!token) {
      onNotify('Sitzung abgelaufen — bitte neu anmelden.', 'error');
      return;
    }

    setUploading(true);
    setUploadProgressPct(0);
    setUploadLoadedBytes(0);

    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        setUploadLoadedBytes(ev.loaded);
        setUploadProgressPct(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onload = () => {
      setUploading(false);
      xhrRef.current = null;
      let parsed: { ok?: boolean; item?: UploadedMediaItem; error?: string } = {};
      try {
        parsed = JSON.parse(xhr.responseText) as typeof parsed;
      } catch {
        // ignore parse error
      }
      if (xhr.status >= 200 && xhr.status < 300 && parsed.item) {
        onNotify(`Datei „${parsed.item.title}“ hochgeladen und in SQLite gespeichert.`);
        void writeAuditLog(
          'Mediendatei hochgeladen',
          `${parsed.item.title} (${formatBytes(parsed.item.sizeBytes)})`,
          'system'
        );
        setSelectedFile(null);
        setUploadTitle('');
        setUploadArtist('');
        setUploadDurationSec(0);
        setUploadProgressPct(0);
        setUploadLoadedBytes(0);
        if (fileInputRef.current) fileInputRef.current.value = '';
        void loadUploads(uploadSearch);
      } else {
        onNotify(parsed.error || `Upload fehlgeschlagen (HTTP ${xhr.status}).`, 'error');
      }
    };

    xhr.onerror = () => {
      setUploading(false);
      xhrRef.current = null;
      onNotify('Netzwerkfehler beim Hochladen der Datei.', 'error');
    };

    xhr.onabort = () => {
      setUploading(false);
      xhrRef.current = null;
      setUploadProgressPct(0);
      setUploadLoadedBytes(0);
      onNotify('Upload abgebrochen.');
    };

    xhr.open('POST', '/api/media/upload');
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', selectedFile.type || 'application/octet-stream');
    xhr.setRequestHeader('x-file-name', encodeURIComponent(selectedFile.name));
    xhr.setRequestHeader(
      'x-track-title',
      encodeURIComponent((uploadTitle.trim() || selectedFile.name).slice(0, 200))
    );
    xhr.setRequestHeader(
      'x-track-artist',
      encodeURIComponent(uploadArtist.trim().slice(0, 120))
    );
    xhr.setRequestHeader('x-duration-sec', String(uploadDurationSec || 0));
    xhr.send(selectedFile);
  };

  const handleCancelUpload = () => {
    xhrRef.current?.abort();
  };

  const handleDeleteUpload = async (item: UploadedMediaItem) => {
    const token = await getIdToken();
    if (!token) return;
    const resp = await fetch(`/api/media/uploads/${encodeURIComponent(item.id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = (await resp.json()) as { ok?: boolean; error?: string };
    if (!resp.ok) {
      onNotify(data.error || 'Datei konnte nicht gelöscht werden.', 'error');
      return;
    }
    onNotify(`Datei „${item.title}“ gelöscht.`);
    void writeAuditLog('Upload gelöscht', item.title, 'system');
    void loadUploads(uploadSearch);
  };

  return (
    <div className="space-y-6">
      {/* Photographic Editorial Header & Sub-Navigation */}
      <section className="relative rounded-2xl overflow-hidden border border-stone-200/90 dark:border-white/[0.08] bg-[#0B0D12]">
        <img
          src={STUDIO_ASSETS.liveDeckBanner}
          alt="Plattenspieler und Studio-Controller für den Medien-Browser"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-45"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#08090C]/95 via-[#08090C]/80 to-[#08090C]/45" />
        <div className="relative z-10 p-6 flex flex-wrap items-end justify-between gap-5">
          <div className="space-y-1.5 max-w-xl">
            <p className="text-xs font-mono text-amber-400">
              YouTube · Spotify · Lokale 2-GB-SQLite-Mediathek
            </p>
            <h2 className="font-display text-2xl font-bold text-white leading-tight">
              Medien-Browser & 2-GB-Upload
            </h2>
            <p className="text-xs text-stone-300 leading-relaxed">
              Durchsuche YouTube und Spotify in Echtzeit oder lade eigene Audio- und Videodateien
              bis 2 GB direkt in die lokale SQLite-Mediathek hoch.
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-white/15 bg-[#08090C]/80 backdrop-blur-md p-1">
            {[
              { id: 'youtube' as const, label: 'YouTube Browser' },
              { id: 'spotify' as const, label: 'Spotify Browser' },
              { id: 'uploads' as const, label: 'Upload & Dateien (2 GB)' },
            ].map((tab) => {
              const active = subTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSubTab(tab.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-amber-600 text-white'
                      : 'text-stone-300 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* ================= TAB 1: YOUTUBE BROWSER ================= */}
      {subTab === 'youtube' && (
        <div className="space-y-5">
          <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void searchYouTube(ytQuery);
              }}
              className="flex flex-wrap gap-2"
            >
              <div className="relative flex-1 min-w-[240px]">
                {/(?:youtube\.com|youtu\.be)/i.test(ytQuery) ? (
                  <Link2 className="w-4 h-4 text-amber-500 absolute left-3 top-1/2 -translate-y-1/2" />
                ) : (
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                )}
                <input
                  type="text"
                  value={ytQuery}
                  onChange={(e) => setYtQuery(e.target.value)}
                  onPaste={(e) => {
                    const pasted = e.clipboardData.getData('text').trim();
                    if (/(?:youtube\.com|youtu\.be)/i.test(pasted)) {
                      e.preventDefault();
                      setYtQuery(pasted);
                      void searchYouTube(pasted);
                    }
                  }}
                  placeholder="YouTube suchen ODER Video- / Shorts- / Playlist-URL einfügen…"
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </div>
              <button
                type="button"
                disabled={ytLoading}
                onClick={() => void handlePasteYouTubeClipboard()}
                title="YouTube-URL aus Zwischenablage einfügen & sofort laden"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <ClipboardPaste className="w-3.5 h-3.5 text-amber-500" />
                <span>URL einfügen</span>
              </button>
              <button
                type="submit"
                disabled={ytLoading}
                className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap cursor-pointer"
              >
                {ytLoading
                  ? 'Lade…'
                  : /(?:youtube\.com|youtu\.be)/i.test(ytQuery)
                  ? 'URL laden'
                  : 'Auf YouTube suchen'}
              </button>
            </form>

            {/* Playlist / URL Context Action Bar */}
            {ytMode === 'playlist' && ytResults.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs">
                <div className="min-w-0">
                  <span className="font-semibold text-amber-900 dark:text-amber-200">
                    YouTube-Playlist geladen: {ytPlaylistTitle || 'Playlist'}
                  </span>
                  <span className="text-amber-800/80 dark:text-amber-300/80 ml-2">
                    ({ytResults.length} Titel)
                  </span>
                </div>
                {canUploadOrRequest && (
                  <button
                    type="button"
                    disabled={ytEnqueuingAll}
                    onClick={() => void handleEnqueueAllYouTube()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-semibold whitespace-nowrap cursor-pointer"
                  >
                    <ListPlus className="w-3.5 h-3.5" />
                    <span>{ytEnqueuingAll ? 'Reihe ein…' : `Alle ${ytResults.length} in Queue`}</span>
                  </button>
                )}
              </div>
            )}

            {ytMode === 'video' && ytDetectedPlaylistId && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-stone-200/90 dark:border-white/[0.08] bg-[#F6F5F2] dark:bg-[#08090C] px-4 py-2.5 text-xs">
                <span className="text-slate-600 dark:text-slate-300">
                  Dieser Link gehört zu einer YouTube-Playlist — möchtest du alle Titel der Playlist laden?
                </span>
                <button
                  type="button"
                  disabled={ytLoading}
                  onClick={() => void searchYouTube(ytQuery, { forcePlaylist: true })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold whitespace-nowrap cursor-pointer"
                >
                  <ListPlus className="w-3.5 h-3.5" />
                  <span>Ganze Playlist laden</span>
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400">Schnellsuche:</span>
              {YOUTUBE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setYtQuery(preset);
                    void searchYouTube(preset);
                  }}
                  className="px-2.5 py-1 rounded-md border border-stone-200/90 dark:border-white/[0.08] text-slate-600 dark:text-slate-300 hover:border-amber-500/60 hover:text-amber-600 dark:hover:text-amber-400 transition-colors cursor-pointer"
                >
                  {preset}
                </button>
              ))}
            </div>
          </section>

          {/* Inline YouTube Preview */}
          {ytPreviewId && (
            <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  YouTube Vorschau-Player
                </span>
                <button
                  type="button"
                  onClick={() => setYtPreviewId(null)}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Schließen</span>
                </button>
              </div>
              <div className="aspect-video max-h-[360px] w-full rounded-lg overflow-hidden bg-black">
                <iframe
                  title="YouTube Vorschau"
                  src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(ytPreviewId)}?autoplay=1&rel=0`}
                  allow="autoplay; encrypted-media; picture-in-picture"
                  allowFullScreen
                  className="w-full h-full border-0"
                />
              </div>
            </section>
          )}

          {/* YouTube Results Grid */}
          {ytResults.length === 0 && !ytLoading ? (
            <div className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-8 text-center text-sm text-slate-500">
              Keine YouTube-Ergebnisse gefunden. Probiere einen anderen Suchbegriff.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {ytResults.map((item) => (
                <article
                  key={item.videoId}
                  className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden flex flex-col"
                >
                  <div className="relative aspect-video bg-slate-900 overflow-hidden">
                    <img
                      src={item.thumbnailUrl}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/80 text-white text-[11px] font-mono tabular-nums">
                      {item.isLive ? 'LIVE' : item.durationText}
                    </span>
                  </div>
                  <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                    <div className="space-y-1">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 line-clamp-2 leading-snug">
                        {item.title}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {item.channel}
                        {item.viewCountText ? ` · ${item.viewCountText}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-white/[0.08]/80">
                      {capabilities.canControlPlayback && (
                        <button
                          type="button"
                          onClick={() => void enqueueYouTube(item, true)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>Abspielen</span>
                        </button>
                      )}
                      {canUploadOrRequest && (
                        <button
                          type="button"
                          onClick={() => void enqueueYouTube(item, false)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Queue</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setYtPreviewId((prev) => (prev === item.videoId ? null : item.videoId))
                        }
                        title="Vorschau im Browser"
                        className="ml-auto p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 2: SPOTIFY BROWSER ================= */}
      {subTab === 'spotify' && (
        <div className="space-y-5">
          <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void searchSpotify(spQuery, spType);
              }}
              className="flex flex-wrap gap-2"
            >
              <div className="relative flex-1 min-w-[240px]">
                {/(?:open\.spotify\.com\/|spotify:(?:track|album|playlist|artist):)/i.test(spQuery) ? (
                  <Link2 className="w-4 h-4 text-emerald-500 absolute left-3 top-1/2 -translate-y-1/2" />
                ) : (
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                )}
                <input
                  type="text"
                  value={spQuery}
                  onChange={(e) => setSpQuery(e.target.value)}
                  onPaste={(e) => {
                    const pasted = e.clipboardData.getData('text').trim();
                    if (/(?:open\.spotify\.com\/|spotify:(?:track|album|playlist|artist):)/i.test(pasted)) {
                      e.preventDefault();
                      setSpQuery(pasted);
                      void searchSpotify(pasted, spType);
                    }
                  }}
                  placeholder="Spotify suchen ODER Link / spotify:URI / Embed-Code einfügen…"
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                />
              </div>

              <button
                type="button"
                disabled={spLoading}
                onClick={() => void handlePasteSpotifyClipboard()}
                title="Spotify-Link, URI oder Embed aus Zwischenablage einfügen & sofort laden"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <ClipboardPaste className="w-3.5 h-3.5 text-emerald-500" />
                <span>Einfügen</span>
              </button>

              <div className="inline-flex rounded-lg border border-stone-200/90 dark:border-slate-700 p-0.5 bg-[#F6F5F2] dark:bg-[#08090C]">
                {(
                  [
                    { id: 'track', label: 'Tracks' },
                    { id: 'album', label: 'Alben' },
                    { id: 'playlist', label: 'Playlists' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setSpType(t.id);
                      void searchSpotify(spQuery, t.id);
                    }}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                      spType === t.id
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <button
                type="submit"
                disabled={spLoading}
                className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap cursor-pointer"
              >
                {spLoading
                  ? 'Lade…'
                  : /(?:open\.spotify\.com\/|spotify:(?:track|album|playlist|artist):)/i.test(spQuery)
                  ? 'Link laden'
                  : 'Suchen'}
              </button>
            </form>

            {/* Loaded Spotify Playlist / Album / Artist Collection Banner */}
            {spMode !== 'search' && spResults.length > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs">
                <div className="min-w-0">
                  <span className="font-semibold text-emerald-900 dark:text-emerald-200">
                    Spotify {spMode === 'album' ? 'Album' : spMode === 'playlist' ? 'Playlist' : 'Top-Tracks'}:{' '}
                    {spCollectionTitle || 'Auswahl'}
                  </span>
                  <span className="text-emerald-800/80 dark:text-emerald-300/80 ml-2">
                    ({spResults.length} Titel)
                  </span>
                </div>
                {canUploadOrRequest && (
                  <button
                    type="button"
                    disabled={spEnqueuingAll}
                    onClick={() => void handleEnqueueAllSpotify()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold whitespace-nowrap cursor-pointer"
                  >
                    <ListPlus className="w-3.5 h-3.5" />
                    <span>{spEnqueuingAll ? 'Reihe ein…' : `Alle ${spResults.length} in Queue`}</span>
                  </button>
                )}
              </div>
            )}

            {/* Direct Spotify URL / URI / Embed Bar */}
            <div className="flex flex-wrap items-center gap-2 border-t border-stone-200/90 dark:border-white/[0.08] pt-3">
              <input
                type="text"
                value={spDirectUrl}
                onChange={(e) => setSpDirectUrl(e.target.value)}
                placeholder="Direkten Spotify-Link, spotify:track:URI, Playlist/Album-URL oder Embed-Code einfügen…"
                className="flex-1 min-w-[240px] px-3 py-1.5 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
              />
              {capabilities.canControlPlayback && (
                <button
                  type="button"
                  onClick={() => void handleSpotifyDirectUrl(true)}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium cursor-pointer"
                >
                  Sofort abspielen
                </button>
              )}
              {canUploadOrRequest && (
                <button
                  type="button"
                  onClick={() => void handleSpotifyDirectUrl(false)}
                  className="px-3 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium cursor-pointer"
                >
                  + Queue / Laden
                </button>
              )}
            </div>

            {/* Inline Browser Spotify API Key Status & Quick Setup Panel */}
            <div className="rounded-lg border border-stone-200/90 dark:border-white/[0.08] bg-[#F6F5F2] dark:bg-[#08090C] px-3.5 py-2.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  {spApiConfigured ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                  ) : (
                    <KeyRound className="w-4 h-4 text-amber-500 shrink-0" />
                  )}
                  <span className="text-slate-700 dark:text-slate-300">
                    {spApiConfigured
                      ? 'Spotify Web API verbunden (vollständige Suche & Playlists aktiv).'
                      : 'Direkte Spotify-Links, Playlists, Alben & URIs funktionieren sofort ohne Key. Optional kannst du hier direkt im Browser deinen Spotify API-Key hinterlegen.'}
                  </span>
                </div>

                {(spCanManageCreds || capabilities.canManageBotConfig) && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setSpCredPanelOpen((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 font-semibold hover:bg-amber-500/20 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>
                        {spCredPanelOpen
                          ? 'Panel schließen'
                          : spApiConfigured
                          ? 'API-Key verwalten'
                          : 'Spotify API-Key hier einfügen'}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {spCredPanelOpen && (spCanManageCreds || capabilities.canManageBotConfig) && (
                <div className="border-t border-stone-200/90 dark:border-white/[0.08] pt-3 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>
                      Zugangsdaten werden AES-256-GCM verschlüsselt in SQLite gespeichert — keine manuelle Konfigurationsdatei nötig.
                    </span>
                    <a
                      href="https://developer.spotify.com/dashboard"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 underline font-medium"
                    >
                      <span>Spotify Developer Dashboard</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 block">
                        Spotify Client ID
                      </span>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={spClientIdInput}
                          onChange={(e) => setSpClientIdInput(e.target.value)}
                          placeholder="32-stellige Client ID einfügen…"
                          className="flex-1 px-3 py-1.5 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                        />
                        <button
                          type="button"
                          onClick={() => void handlePasteIntoField(setSpClientIdInput)}
                          title="Aus Zwischenablage einfügen"
                          className="px-2.5 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <ClipboardPaste className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 block">
                        Spotify Client Secret (verschlüsselt in SQLite)
                      </span>
                      <div className="flex gap-1.5">
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={spClientSecretInput}
                          onChange={(e) => setSpClientSecretInput(e.target.value)}
                          placeholder={
                            spSecretConfigured
                              ? 'Gespeichert — leer lassen zum Behalten'
                              : 'Client Secret einfügen…'
                          }
                          className="flex-1 px-3 py-1.5 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                        />
                        <button
                          type="button"
                          onClick={() => void handlePasteIntoField(setSpClientSecretInput)}
                          title="Aus Zwischenablage einfügen"
                          className="px-2.5 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <ClipboardPaste className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={spSavingCreds || (!spClientIdInput.trim() && !spClientSecretInput.trim())}
                        onClick={() => void handleSaveSpotifyCredentials(false)}
                        className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                      >
                        {spSavingCreds ? 'Prüfe & speichere…' : 'Speichern & live prüfen'}
                      </button>
                      {spSecretConfigured && (
                        <button
                          type="button"
                          disabled={spSavingCreds}
                          onClick={() => void handleSaveSpotifyCredentials(true)}
                          className="px-3 py-1.5 rounded-lg border border-red-500/30 text-red-600 dark:text-red-400 text-xs font-medium hover:bg-red-500/10 cursor-pointer"
                        >
                          Secret entfernen
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={onOpenSetup}
                      className="text-[11px] text-slate-500 hover:text-amber-500 underline cursor-pointer"
                    >
                      Zum vollständigen Einrichtungsassistenten
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Inline Spotify Embed Preview */}
          {spPreviewEmbed && (
            <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Spotify Embed-Vorschau
                </span>
                <button
                  type="button"
                  onClick={() => setSpPreviewEmbed(null)}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Schließen</span>
                </button>
              </div>
              <iframe
                title="Spotify Vorschau"
                src={spPreviewEmbed}
                allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                className="w-full h-[152px] rounded-lg border-0"
              />
            </section>
          )}

          {/* Spotify Results List */}
          <div className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl divide-y divide-slate-200 dark:divide-slate-800">
            {spResults.length === 0 && !spLoading ? (
              <p className="p-8 text-center text-sm text-slate-500">
                Keine Ergebnisse gefunden. Starte eine Suche oder füge direkt einen Spotify-Link ein.
              </p>
            ) : (
              spResults.map((item) => (
                <div
                  key={`${item.type}_${item.id}`}
                  className="p-3.5 flex items-center justify-between gap-4 hover:bg-[#F6F5F2] dark:hover:bg-slate-800/30 transition-colors"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    {item.artworkUrl ? (
                      <img
                        src={item.artworkUrl}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        className="w-12 h-12 rounded-lg object-cover shrink-0 border border-stone-200/90 dark:border-slate-700"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                        <Disc3 className="w-5 h-5 text-slate-400" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {item.title}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {item.artist}
                        {item.album ? ` · ${item.album}` : ''} ·{' '}
                        <span className="font-mono tabular-nums">
                          {item.durationSec > 0 ? formatDuration(item.durationSec) : item.type}
                        </span>
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {item.embedUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setSpPreviewEmbed((prev) => (prev === item.embedUrl ? null : item.embedUrl))
                        }
                        title="Spotify Embed öffnen"
                        className="p-2 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    )}
                    {capabilities.canControlPlayback && (
                      <button
                        type="button"
                        onClick={() => void enqueueSpotify(item, true)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Abspielen</span>
                      </button>
                    )}
                    {canUploadOrRequest && (
                      <button
                        type="button"
                        onClick={() => void enqueueSpotify(item, false)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Queue</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ================= TAB 3: 2 GB MEDIA UPLOAD & FILE BROWSER ================= */}
      {subTab === 'uploads' && (
        <div className="space-y-6">
          {/* Upload Dropzone & Streaming Progress */}
          <form
            onSubmit={(e) => void handleStartUpload(e)}
            className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Upload className="w-4 h-4 text-amber-500" />
                  Mediendatei hochladen (Max. 2,00 GB pro Datei)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Unterstützte Formate: MP3, FLAC, WAV, OGG, OPUS, M4A, AAC, MP4, WEBM, MKV, MOV · Direktes Streaming auf Disk & Metadaten in SQLite.
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 inline-flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5" />
                {uploadStats.totalFiles} Dateien · {formatBytes(uploadStats.totalBytes)} belegt
              </span>
            </div>

            {!canUploadOrRequest ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                Deine Rolle hat derzeit keine Upload-Berechtigung. Ein Administrator kann Zuhörer-Uploads im Einrichtungsassistenten freigeben.
              </p>
            ) : (
              <>
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    const file = e.dataTransfer.files?.[0] || null;
                    void handleSelectFile(file);
                  }}
                  onClick={() => !uploading && fileInputRef.current?.click()}
                  className={`rounded-lg border-2 border-dashed p-6 text-center transition-colors cursor-pointer ${
                    dragActive
                      ? 'border-amber-500 bg-amber-500/10'
                      : 'border-slate-300 dark:border-slate-700 hover:border-amber-500/60 bg-[#F6F5F2] dark:bg-[#08090C]'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={ACCEPTED_FILE_EXTENSIONS}
                    disabled={uploading}
                    onChange={(e) => void handleSelectFile(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                  <FileAudio className="w-7 h-7 text-amber-500 mx-auto mb-2" />
                  {selectedFile ? (
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {selectedFile.name}
                      </p>
                      <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {formatBytes(selectedFile.size)}
                        {uploadDurationSec > 0 ? ` · Dauer ${formatDuration(uploadDurationSec)}` : ''}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                        Audio- oder Videodatei hierher ziehen oder klicken zum Auswählen
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Bis zu 2 GB pro Datei · Sofort im Live-Deck für Discord & TeamSpeak 3 abspielbar
                      </p>
                    </div>
                  )}
                </div>

                {selectedFile && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs text-slate-500 dark:text-slate-400">Titel</span>
                      <input
                        type="text"
                        disabled={uploading}
                        value={uploadTitle}
                        onChange={(e) => setUploadTitle(e.target.value)}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        Interpret / Beschreibung (optional)
                      </span>
                      <input
                        type="text"
                        disabled={uploading}
                        value={uploadArtist}
                        onChange={(e) => setUploadArtist(e.target.value)}
                        placeholder="z. B. Live-Mitschnitt oder DJ-Name"
                        className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                      />
                    </label>
                  </div>
                )}

                {uploading && selectedFile && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                      <span className="text-slate-600 dark:text-slate-300">
                        Übertrage {formatBytes(uploadLoadedBytes)} / {formatBytes(selectedFile.size)}
                      </span>
                      <span className="text-amber-600 dark:text-amber-400 font-semibold">
                        {uploadProgressPct}%
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-amber-500 transition-all duration-150"
                        style={{ width: `${uploadProgressPct}%` }}
                      />
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2">
                  {uploading ? (
                    <button
                      type="button"
                      onClick={handleCancelUpload}
                      className="px-4 py-2 rounded-lg border border-red-500/40 text-red-600 dark:text-red-400 text-xs font-medium cursor-pointer"
                    >
                      Upload abbrechen
                    </button>
                  ) : (
                    selectedFile && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedFile(null);
                            if (fileInputRef.current) fileInputRef.current.value = '';
                          }}
                          className="px-3.5 py-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium cursor-pointer"
                        >
                          Auswahl leeren
                        </button>
                        <button
                          type="submit"
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium cursor-pointer"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>Jetzt hochladen</span>
                        </button>
                      </>
                    )
                  )}
                </div>
              </>
            )}
          </form>

          {/* Uploaded Media Browser (SQLite Library) */}
          <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
            <div className="p-4 border-b border-stone-200/90 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                Hochgeladene Medien-Bibliothek (SQLite)
              </h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadUploads(uploadSearch);
                }}
                className="flex items-center gap-2"
              >
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={uploadSearch}
                    onChange={(e) => setUploadSearch(e.target.value)}
                    placeholder="Dateien filtern…"
                    className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </div>
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 text-xs font-medium cursor-pointer"
                >
                  Filtern
                </button>
              </form>
            </div>

            {uploadsLoading ? (
              <p className="p-6 text-center text-xs text-slate-500">Lade Mediathek…</p>
            ) : uploads.length === 0 ? (
              <p className="p-8 text-center text-sm text-slate-500">
                Noch keine Dateien in der SQLite-Mediathek vorhanden. Lade oben eine Audio- oder Videodatei (bis 2 GB) hoch.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-stone-200/90 dark:border-white/[0.08] text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">Titel / Datei</th>
                      <th className="py-2.5 px-3 font-medium">Dauer</th>
                      <th className="py-2.5 px-3 font-medium">Größe</th>
                      <th className="py-2.5 px-3 font-medium">Hochgeladen von</th>
                      <th className="py-2.5 px-4 font-medium text-right">Aktionen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {uploads.map((item) => {
                      const canDelete =
                        effectiveRole === 'admin' ||
                        effectiveRole === 'moderator' ||
                        item.uploadedByUid === (profile?.uid || firebaseUser?.uid);
                      return (
                        <tr
                          key={item.id}
                          className="hover:bg-[#F6F5F2] dark:hover:bg-slate-800/30 transition-colors"
                        >
                          <td className="py-3 px-4 max-w-[320px]">
                            <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {item.title}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {item.artist ? `${item.artist} · ` : ''}
                              <span className="font-mono">{item.originalName}</span>
                            </p>
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {item.durationSec > 0 ? formatDuration(item.durationSec) : '—'}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {formatBytes(item.sizeBytes)}
                          </td>
                          <td className="py-3 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {item.uploadedByName}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {capabilities.canControlPlayback && (
                                <button
                                  type="button"
                                  onClick={() => void enqueueUploadedItem(item, true)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium cursor-pointer"
                                >
                                  <Play className="w-3.5 h-3.5" />
                                  <span>Abspielen</span>
                                </button>
                              )}
                              {canUploadOrRequest && (
                                <button
                                  type="button"
                                  onClick={() => void enqueueUploadedItem(item, false)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-stone-200/90 dark:border-slate-700 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                  <span>Queue</span>
                                </button>
                              )}
                              {canDelete && (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteUpload(item)}
                                  title="Datei löschen"
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
