import React, { useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { FolderPlus, ListMusic, Play, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { formatDuration, formatPlatformLabel, STUDIO_ASSETS } from '../lib/mediaPlatforms';
import type {
  BotRuntimeState,
  MediaPlatform,
  Playlist,
  PlaylistTrack,
  RoleCapabilities,
} from '../types';

interface PlaylistsViewProps {
  state: BotRuntimeState;
  capabilities: RoleCapabilities;
  onControl: (action: string, payload?: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function PlaylistsView({
  state,
  capabilities,
  onControl,
  onNotify,
}: PlaylistsViewProps) {
  const { firebaseUser, profile, getIdToken, writeAuditLog } = useAuth();
  const [sharedPlaylists, setSharedPlaylists] = useState<Playlist[]>([]);
  const [ownPlaylists, setOwnPlaylists] = useState<Playlist[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tracks, setTracks] = useState<PlaylistTrack[]>([]);

  // Create playlist form
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newVis, setNewVis] = useState<'shared' | 'private'>('shared');
  const [newScope, setNewScope] = useState<'both' | 'discord' | 'ts3'>('both');
  const [creating, setCreating] = useState(false);

  // Add track form
  const [trackUrl, setTrackUrl] = useState('');
  const [addingTrack, setAddingTrack] = useState(false);

  useEffect(() => {
    if (!firebaseUser) return;

    const qShared = query(collection(db, 'playlists'), where('visibility', '==', 'shared'));
    const qOwn = query(collection(db, 'playlists'), where('ownerId', '==', firebaseUser.uid));

    const unsubShared = onSnapshot(
      qShared,
      (snap) => {
        setSharedPlaylists(snap.docs.map((d) => d.data() as Playlist));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'playlists(shared)')
    );

    const unsubOwn = onSnapshot(
      qOwn,
      (snap) => {
        setOwnPlaylists(snap.docs.map((d) => d.data() as Playlist));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'playlists(own)')
    );

    return () => {
      unsubShared();
      unsubOwn();
    };
  }, [firebaseUser]);

  // Deduplicate shared + own playlists
  const playlists = Array.from(
    new Map([...ownPlaylists, ...sharedPlaylists].map((p) => [p.id, p])).values()
  ).sort((a, b) => a.name.localeCompare(b.name));

  const selectedPlaylist = playlists.find((p) => p.id === selectedId) || playlists[0] || null;

  useEffect(() => {
    if (!firebaseUser || !selectedPlaylist) {
      setTracks([]);
      return;
    }

    const tracksCol = collection(db, 'playlists', selectedPlaylist.id, 'tracks');
    const tracksQuery =
      selectedPlaylist.visibility === 'shared'
        ? query(tracksCol, where('visibility', '==', 'shared'))
        : query(tracksCol, where('ownerId', '==', firebaseUser.uid));

    const unsub = onSnapshot(
      tracksQuery,
      (snap) => {
        setTracks(snap.docs.map((d) => d.data() as PlaylistTrack));
      },
      (err) =>
        handleFirestoreError(err, OperationType.LIST, `playlists/${selectedPlaylist.id}/tracks`)
    );

    return () => unsub();
  }, [firebaseUser, selectedPlaylist?.id, selectedPlaylist?.visibility]);

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !profile || !newName.trim()) return;
    setCreating(true);
    const id = `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    try {
      await setDoc(doc(db, 'playlists', id), {
        id,
        name: newName.trim().slice(0, 100),
        description: newDesc.trim().slice(0, 300),
        ownerId: firebaseUser.uid,
        ownerName: (profile.displayName || 'Nutzer').slice(0, 80),
        visibility: newVis,
        platformScope: newScope,
        trackCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewName('');
      setNewDesc('');
      setSelectedId(id);
      onNotify('Playlist erstellt.');
      void writeAuditLog('Playlist erstellt', newName.trim(), newScope);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `playlists/${id}`);
    } finally {
      setCreating(false);
    }
  };

  const handleAddUrlToPlaylist = async (e: React.FormEvent, overrideUrl?: string) => {
    e.preventDefault();
    const targetUrl = (overrideUrl || trackUrl).trim();
    if (!firebaseUser || !profile || !selectedPlaylist || !targetUrl) return;
    setAddingTrack(true);
    try {
      const token = await getIdToken();
      if (!token) return;
      const resp = await fetch('/api/media/resolve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ url: targetUrl }),
      });
      const data = (await resp.json()) as {
        media?: {
          title: string;
          artist: string;
          url: string;
          sourcePlatform: MediaPlatform;
          durationSec: number;
          artworkUrl: string;
        };
        error?: string;
      };
      if (!resp.ok || !data.media) {
        onNotify(data.error || 'Medien-URL konnte nicht aufgelöst werden.', 'error');
        return;
      }

      const trackId = `pt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await setDoc(doc(db, 'playlists', selectedPlaylist.id, 'tracks', trackId), {
        id: trackId,
        playlistId: selectedPlaylist.id,
        ownerId: selectedPlaylist.ownerId,
        visibility: selectedPlaylist.visibility,
        title: data.media.title.slice(0, 200),
        artist: (data.media.artist || '').slice(0, 120),
        url: data.media.url.slice(0, 1000),
        sourcePlatform: data.media.sourcePlatform,
        durationSec: Math.max(0, Math.min(86400, Number(data.media.durationSec || 0))),
        artworkUrl: (data.media.artworkUrl || '').slice(0, 1000),
        addedByUid: firebaseUser.uid,
        addedByName: (profile.displayName || 'Nutzer').slice(0, 80),
        createdAt: serverTimestamp(),
      });

      await updateDoc(doc(db, 'playlists', selectedPlaylist.id), {
        trackCount: Math.min(500, tracks.length + 1),
        updatedAt: serverTimestamp(),
      });

      setTrackUrl('');
      onNotify(`"${data.media.title}" zur Playlist hinzugefügt.`);
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.CREATE,
        `playlists/${selectedPlaylist.id}/tracks`
      );
    } finally {
      setAddingTrack(false);
    }
  };

  const handleDeleteTrack = async (track: PlaylistTrack) => {
    if (!selectedPlaylist) return;
    try {
      await deleteDoc(doc(db, 'playlists', selectedPlaylist.id, 'tracks', track.id));
      await updateDoc(doc(db, 'playlists', selectedPlaylist.id), {
        trackCount: Math.max(0, tracks.length - 1),
        updatedAt: serverTimestamp(),
      });
      onNotify('Titel aus Playlist entfernt.');
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.DELETE,
        `playlists/${selectedPlaylist.id}/tracks/${track.id}`
      );
    }
  };

  const handleDeletePlaylist = async (pl: Playlist) => {
    try {
      await deleteDoc(doc(db, 'playlists', pl.id));
      setSelectedId(null);
      onNotify(`Playlist "${pl.name}" gelöscht.`);
      void writeAuditLog('Playlist gelöscht', pl.name, pl.platformScope);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `playlists/${pl.id}`);
    }
  };

  const handleLoadPlaylistToQueue = async () => {
    if (!selectedPlaylist || tracks.length === 0) return;
    const res = await onControl('enqueueBatch', {
      tracks: tracks.map((t) => ({
        url: t.url,
        title: t.title,
        artist: t.artist,
        artworkUrl: t.artworkUrl,
      })),
    });
    if (res.ok) {
      onNotify(`Playlist "${selectedPlaylist.name}" (${tracks.length} Titel) in die Warteschlange geladen.`);
      void writeAuditLog('Playlist in Queue geladen', selectedPlaylist.name, selectedPlaylist.platformScope);
    }
  };

  const canEditSelected = Boolean(
    selectedPlaylist &&
      firebaseUser &&
      (selectedPlaylist.ownerId === firebaseUser.uid ||
        selectedPlaylist.visibility === 'shared' ||
        capabilities.canManageRoles)
  );

  return (
    <div className="space-y-6">
      <section className="relative rounded-2xl overflow-hidden border border-stone-200/90 dark:border-white/[0.08] bg-[#0B0D12]">
        <img
          src={STUDIO_ASSETS.loungeJazzCover}
          alt="Studio-Mikrofon und Röhrenverstärker für kuratierte Playlists"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-45"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#08090C]/95 via-[#08090C]/80 to-[#08090C]/35" />
        <div className="relative z-10 p-6 space-y-1.5 max-w-2xl">
          <p className="text-xs font-mono text-amber-400">
            Team-Playlists & Private Sammlungen · Live Firestore Sync
          </p>
          <h2 className="font-display text-2xl font-bold text-white leading-tight">
            Kuratierte Playlists für Discord & TS3
          </h2>
          <p className="text-xs text-stone-300 leading-relaxed">
            Stelle gemeinsame Server-Playlists zusammen und lade komplette Sets mit einem Klick in
            die laufende Warteschlange.
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left column: Playlist directory & create form */}
        <div className="lg:col-span-4 space-y-5">
          <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <FolderPlus className="w-4 h-4 text-amber-500" />
            Neue Playlist erstellen
          </h2>
          <form onSubmit={(e) => void handleCreatePlaylist(e)} className="space-y-3">
            <input
              type="text"
              required
              maxLength={100}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Name der Playlist"
              className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-500"
            />
            <input
              type="text"
              maxLength={300}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Kurze Beschreibung (optional)"
              className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-500"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={newVis}
                onChange={(e) => setNewVis(e.target.value as 'shared' | 'private')}
                className="px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] text-slate-800 dark:text-slate-200"
              >
                <option value="shared">Team-Playlist</option>
                <option value="private">Nur für mich</option>
              </select>
              <select
                value={newScope}
                onChange={(e) => setNewScope(e.target.value as 'both' | 'discord' | 'ts3')}
                className="px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C] text-slate-800 dark:text-slate-200"
              >
                <option value="both">Discord & TS3</option>
                <option value="discord">Nur Discord</option>
                <option value="ts3">Nur TS3</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={creating || !newName.trim()}
              className="w-full px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-medium transition-colors cursor-pointer"
            >
              {creating ? 'Speichere…' : 'Playlist anlegen'}
            </button>
          </form>
        </section>

        <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-stone-200/90 dark:border-white/[0.08] flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Gespeicherte Playlists ({playlists.length})
            </span>
          </div>
          {playlists.length === 0 ? (
            <p className="p-5 text-xs text-slate-500 dark:text-slate-400">
              Noch keine Playlists vorhanden. Lege oben deine erste Playlist an.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {playlists.map((pl) => {
                const active = selectedPlaylist?.id === pl.id;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => setSelectedId(pl.id)}
                    className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                      active
                        ? 'bg-amber-500/10 text-slate-900 dark:text-white'
                        : 'hover:bg-[#F6F5F2] dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <p className="text-sm font-semibold truncate">{pl.name}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {pl.visibility === 'shared' ? 'Team' : 'Privat'} ·{' '}
                      {pl.platformScope === 'both'
                        ? 'Discord & TS3'
                        : pl.platformScope.toUpperCase()}{' '}
                      · <span className="font-mono tabular-nums">{pl.trackCount}</span> Titel
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Right column: Selected Playlist Detail & Track List */}
      <section className="lg:col-span-8 border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
        {selectedPlaylist ? (
          <>
            <div className="p-5 border-b border-stone-200/90 dark:border-white/[0.08] flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <h3 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100 truncate">
                  {selectedPlaylist.name}
                </h3>
                {selectedPlaylist.description && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {selectedPlaylist.description}
                  </p>
                )}
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Erstellt von {selectedPlaylist.ownerName} ·{' '}
                  {selectedPlaylist.visibility === 'shared' ? 'Team-Playlist' : 'Privat'} ·{' '}
                  <span className="font-mono tabular-nums">{tracks.length}</span> Titel
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {capabilities.canManagePlaylists && tracks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleLoadPlaylistToQueue()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>In Queue laden</span>
                  </button>
                )}
                {(selectedPlaylist.ownerId === firebaseUser?.uid || capabilities.canManageRoles) && (
                  <button
                    type="button"
                    onClick={() => void handleDeletePlaylist(selectedPlaylist)}
                    title="Playlist löschen"
                    className="p-2 rounded-lg border border-stone-200/90 dark:border-slate-700 text-slate-500 hover:text-red-500 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {canEditSelected && (
              <div className="p-4 border-b border-stone-200/90 dark:border-white/[0.08] bg-slate-50/70 dark:bg-[#0E1320] flex flex-col sm:flex-row gap-2">
                <form
                  onSubmit={(e) => void handleAddUrlToPlaylist(e)}
                  className="flex-1 flex gap-2"
                >
                  <input
                    type="url"
                    value={trackUrl}
                    onChange={(e) => setTrackUrl(e.target.value)}
                    placeholder="Beliebige Medien-URL zur Playlist hinzufügen (https://...)"
                    className="flex-1 px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#08090C] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-500"
                  />
                  <button
                    type="submit"
                    disabled={addingTrack || !trackUrl.trim()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{addingTrack ? 'Speichere…' : 'Hinzufügen'}</span>
                  </button>
                </form>

                {state.currentTrack && (
                  <button
                    type="button"
                    disabled={addingTrack}
                    onClick={(e) => void handleAddUrlToPlaylist(e, state.currentTrack?.url)}
                    className="px-3 py-2 rounded-lg border border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    + Aktuellen Titel merken
                  </button>
                )}
              </div>
            )}

            {tracks.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <ListMusic className="w-7 h-7 text-slate-400 mx-auto" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Noch keine Titel in dieser Playlist
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Füge oben eine YouTube-, SoundCloud-, Spotify- oder Radio-URL ein.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {tracks.map((track, idx) => (
                  <div
                    key={track.id}
                    className="px-5 py-3 flex items-center justify-between gap-4 hover:bg-[#F6F5F2] dark:hover:bg-slate-800/35"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-mono text-xs tabular-nums text-slate-400 w-6">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                          {track.title}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {track.artist || 'Unbekannt'} · {formatPlatformLabel(track.sourcePlatform)}{' '}
                          · {track.addedByName}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-xs tabular-nums text-slate-400">
                        {formatDuration(track.durationSec, track.durationSec === 0)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void onControl('enqueue', {
                            url: track.url,
                            playNow: capabilities.canControlPlayback,
                          })
                        }
                        title="Abspielen / Einreihen"
                        className="p-1.5 text-slate-500 hover:text-amber-500 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                      {(track.addedByUid === firebaseUser?.uid ||
                        selectedPlaylist.ownerId === firebaseUser?.uid ||
                        capabilities.canManageRoles) && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteTrack(track)}
                          title="Aus Playlist entfernen"
                          className="p-1.5 text-slate-400 hover:text-red-500 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="p-12 text-center space-y-2">
            <ListMusic className="w-8 h-8 text-slate-400 mx-auto" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Wähle links eine Playlist aus oder erstelle eine neue
            </p>
          </div>
        )}
      </section>
      </div>
    </div>
  );
}
