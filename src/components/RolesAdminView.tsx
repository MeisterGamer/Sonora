import React, { useCallback, useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  Crown,
  Eye,
  Globe,
  Plus,
  Server,
  Shield,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { syncSettingsToFirestore } from '../lib/settingsCloudSync';
import {
  ROLE_MATRIX,
  type AuditLog,
  type DirectoryUserRecord,
  type GlobalOwnerRecord,
  type ManagedServer,
  type RoleCapabilities,
  type ServerMembershipRecord,
  type ServerRole,
  type UserProfile,
  type UserRole,
  type UserStatus,
} from '../types';

interface RolesAdminViewProps {
  capabilities: RoleCapabilities;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const ALL_ROLES: UserRole[] = ['admin', 'dj', 'moderator', 'user', 'listener'];

const SERVER_ROLE_META: Record<
  ServerRole,
  { label: string; badgeClass: string; desc: string }
> = {
  owner: {
    label: 'Server-Inhaber',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    desc: 'Vollzugriff auf diesen Server, dessen Regeln, Admins, Inhaber & Wiedergabe',
  },
  admin: {
    label: 'Server-Admin',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    desc: 'Verwaltet Server-Regeln, DJs, Moderatoren, 24/7, DJ-Only & Wiedergabe',
  },
  dj: {
    label: 'Server-DJ',
    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
    desc: 'Steuert Wiedergabe, Lautstärke, DSP-Filter und Warteschlange auf diesem Server',
  },
  moderator: {
    label: 'Server-Mod',
    badgeClass: 'bg-stone-500/15 text-stone-700 dark:text-stone-300 border-stone-500/30',
    desc: 'Kann Tracks überspringen, aus der Queue entfernen und Radio starten',
  },
};

export function RolesAdminView({ capabilities, onNotify }: RolesAdminViewProps) {
  const {
    firebaseUser,
    isAuthenticated,
    profile,
    accessInfo,
    refreshAccess,
    isBootstrapAdmin,
    previewRole,
    setPreviewRole,
    getIdToken,
    writeAuditLog,
  } = useAuth();

  const [members, setMembers] = useState<UserProfile[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [discordTag, setDiscordTag] = useState(profile?.assignedDiscordTag || '');
  const [ts3Uid, setTs3Uid] = useState(profile?.assignedTs3Uid || '');
  const [savingSelf, setSavingSelf] = useState(false);

  // Multi-Owner & Multi-Server Team state
  const [globalOwners, setGlobalOwners] = useState<GlobalOwnerRecord[]>([]);
  const [canModifyOwners, setCanModifyOwners] = useState(false);
  const [newOwnerLabel, setNewOwnerLabel] = useState('');
  const [newOwnerEmail, setNewOwnerEmail] = useState('');
  const [newOwnerDiscordId, setNewOwnerDiscordId] = useState('');
  const [savingOwner, setSavingOwner] = useState(false);

  const [servers, setServers] = useState<ManagedServer[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string>('');
  const [serverTeam, setServerTeam] = useState<ServerMembershipRecord[]>([]);
  const [canManageSelectedTeam, setCanManageSelectedTeam] = useState(false);
  const [canManageSelectedLeaders, setCanManageSelectedLeaders] = useState(false);
  const [loadingTeam, setLoadingTeam] = useState(false);

  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUserRecord[]>([]);
  const [teamRole, setTeamRole] = useState<ServerRole>('admin');
  const [teamLabel, setTeamLabel] = useState('');
  const [teamEmail, setTeamEmail] = useState('');
  const [teamDiscordId, setTeamDiscordId] = useState('');
  const [teamTs3Uid, setTeamTs3Uid] = useState('');
  const [savingTeamMember, setSavingTeamMember] = useState(false);

  useEffect(() => {
    setDiscordTag(profile?.assignedDiscordTag || '');
    setTs3Uid(profile?.assignedTs3Uid || '');
  }, [profile?.assignedDiscordTag, profile?.assignedTs3Uid]);

  // Load Multi-Owner, Managed Servers & Directory from SQLite backend
  const loadGovernanceData = useCallback(async () => {
    if (!isAuthenticated) return;
    const token = await getIdToken();
    if (!token) return;
    const headers = { Authorization: `Bearer ${token}` };

    try {
      const [srvResp, ownResp, dirResp] = await Promise.all([
        fetch('/api/servers', { headers }),
        fetch('/api/owners', { headers }),
        fetch('/api/users/directory', { headers }),
      ]);
      if (srvResp.ok) {
        const srvData = (await srvResp.json()) as { servers: ManagedServer[] };
        const list = srvData.servers || [];
        setServers(list);
        setSelectedServerId((prev) => {
          if (prev && list.some((s) => s.id === prev)) return prev;
          const active = list.find((s) => s.isActive) || list[0];
          return active?.id || '';
        });
      }
      if (ownResp.ok) {
        const ownData = (await ownResp.json()) as {
          owners: GlobalOwnerRecord[];
          canModifyOwners: boolean;
        };
        setGlobalOwners(ownData.owners || []);
        setCanModifyOwners(Boolean(ownData.canModifyOwners));
      }
      if (dirResp.ok) {
        const dirData = (await dirResp.json()) as { users: DirectoryUserRecord[] };
        setDirectoryUsers(dirData.users || []);
      }
    } catch {
      // non-blocking
    }
  }, [isAuthenticated, getIdToken]);

  const loadSelectedServerTeam = useCallback(
    async (serverId: string) => {
      if (!isAuthenticated || !serverId) {
        setServerTeam([]);
        return;
      }
      const token = await getIdToken();
      if (!token) return;
      setLoadingTeam(true);
      try {
        const resp = await fetch(`/api/servers/${encodeURIComponent(serverId)}/members`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (resp.ok) {
          const data = (await resp.json()) as {
            members: ServerMembershipRecord[];
            canManageMembers: boolean;
            canManageOwnersAndAdmins: boolean;
          };
          setServerTeam(data.members || []);
          setCanManageSelectedTeam(Boolean(data.canManageMembers));
          setCanManageSelectedLeaders(Boolean(data.canManageOwnersAndAdmins));
        } else {
          setServerTeam([]);
          setCanManageSelectedTeam(false);
          setCanManageSelectedLeaders(false);
        }
      } catch {
        setServerTeam([]);
      } finally {
        setLoadingTeam(false);
      }
    },
    [isAuthenticated, getIdToken]
  );

  useEffect(() => {
    void loadGovernanceData();
  }, [loadGovernanceData]);

  useEffect(() => {
    if (selectedServerId) {
      void loadSelectedServerTeam(selectedServerId);
    }
  }, [selectedServerId, loadSelectedServerTeam]);

  // Load Firestore members (bootstrap admin sees full directory; non-bootstrap sees own profile cleanly)
  useEffect(() => {
    if (!firebaseUser) return;
    if (isBootstrapAdmin) {
      const unsub = onSnapshot(
        collection(db, 'users'),
        (snap) => {
          setMembers(snap.docs.map((d) => d.data() as UserProfile));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'users')
      );
      return () => unsub();
    } else if (profile) {
      setMembers([profile]);
    }
  }, [firebaseUser, isBootstrapAdmin, profile]);

  // Load Audit Logs
  useEffect(() => {
    if (!firebaseUser) return;
    const logsQuery = isBootstrapAdmin
      ? query(collection(db, 'auditLogs'), orderBy('createdAt', 'desc'), limit(25))
      : query(
          collection(db, 'auditLogs'),
          where('actorUid', '==', firebaseUser.uid),
          orderBy('createdAt', 'desc'),
          limit(25)
        );

    const unsub = onSnapshot(
      logsQuery,
      (snap) => {
        setLogs(snap.docs.map((d) => d.data() as AuditLog));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'auditLogs')
    );

    return () => unsub();
  }, [firebaseUser, isBootstrapAdmin]);

  const handleAddGlobalOwner = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = await getIdToken();
    if (!token) return;
    setSavingOwner(true);
    try {
      const resp = await fetch('/api/owners', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          label: newOwnerLabel.trim() || newOwnerEmail.trim() || newOwnerDiscordId.trim(),
          email: newOwnerEmail.trim(),
          discordUserId: newOwnerDiscordId.trim(),
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        owners?: GlobalOwnerRecord[];
        error?: string;
      };
      if (!resp.ok) {
        onNotify(data.error || 'Mit-Inhaber konnte nicht hinzugefügt werden.', 'error');
        return;
      }
      if (data.owners) setGlobalOwners(data.owners);
      setNewOwnerLabel('');
      setNewOwnerEmail('');
      setNewOwnerDiscordId('');
      onNotify('Neuer Plattform-Mit-Inhaber wurde eingetragen.');
      void writeAuditLog(
        'Plattform-Inhaber hinzugefügt',
        newOwnerLabel || newOwnerEmail || newOwnerDiscordId,
        'system'
      );
      void refreshAccess();
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
    } finally {
      setSavingOwner(false);
    }
  };

  const handleRemoveGlobalOwner = async (owner: GlobalOwnerRecord) => {
    const token = await getIdToken();
    if (!token) return;
    const resp = await fetch(`/api/owners/${encodeURIComponent(owner.id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = (await resp.json()) as { owners?: GlobalOwnerRecord[]; error?: string };
    if (!resp.ok) {
      onNotify(data.error || 'Inhaber konnte nicht entfernt werden.', 'error');
      return;
    }
    if (data.owners) setGlobalOwners(data.owners);
    onNotify(`Mit-Inhaber „${owner.label}“ wurde entfernt.`);
    void writeAuditLog('Plattform-Inhaber entfernt', owner.label, 'system');
    if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
      void syncSettingsToFirestore(firebaseUser, getIdToken);
    }
  };

  const handleAddServerMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedServerId) return;
    const token = await getIdToken();
    if (!token) return;
    setSavingTeamMember(true);
    try {
      const resp = await fetch(`/api/servers/${encodeURIComponent(selectedServerId)}/members`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          role: teamRole,
          label: teamLabel.trim() || teamEmail.trim() || teamDiscordId.trim() || teamTs3Uid.trim(),
          email: teamEmail.trim(),
          discordUserId: teamDiscordId.trim(),
          ts3Uid: teamTs3Uid.trim(),
        }),
      });
      const data = (await resp.json()) as {
        members?: ServerMembershipRecord[];
        servers?: ManagedServer[];
        error?: string;
      };
      if (!resp.ok) {
        onNotify(data.error || 'Server-Mitglied konnte nicht gespeichert werden.', 'error');
        return;
      }
      if (data.members) setServerTeam(data.members);
      if (data.servers) setServers(data.servers);
      setTeamLabel('');
      setTeamEmail('');
      setTeamDiscordId('');
      setTeamTs3Uid('');
      onNotify(`${SERVER_ROLE_META[teamRole].label} erfolgreich für diesen Server gespeichert.`);
      void writeAuditLog(
        `Server-Rolle zugewiesen (${SERVER_ROLE_META[teamRole].label})`,
        teamLabel || teamEmail || teamDiscordId,
        'both'
      );
      void refreshAccess();
      if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
        void syncSettingsToFirestore(firebaseUser, getIdToken);
      }
    } finally {
      setSavingTeamMember(false);
    }
  };

  const handleChangeServerMemberRole = async (
    member: ServerMembershipRecord,
    newRole: ServerRole
  ) => {
    if (!selectedServerId) return;
    const token = await getIdToken();
    if (!token) return;
    const resp = await fetch(
      `/api/servers/${encodeURIComponent(selectedServerId)}/members/${encodeURIComponent(member.id)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ role: newRole }),
      }
    );
    const data = (await resp.json()) as {
      members?: ServerMembershipRecord[];
      servers?: ManagedServer[];
      error?: string;
    };
    if (!resp.ok) {
      onNotify(data.error || 'Rolle konnte nicht geändert werden.', 'error');
      return;
    }
    if (data.members) setServerTeam(data.members);
    if (data.servers) setServers(data.servers);
    onNotify(`${member.label} ist jetzt ${SERVER_ROLE_META[newRole].label}.`);
    if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
      void syncSettingsToFirestore(firebaseUser, getIdToken);
    }
  };

  const handleRemoveServerMember = async (member: ServerMembershipRecord) => {
    if (!selectedServerId) return;
    const token = await getIdToken();
    if (!token) return;
    const resp = await fetch(
      `/api/servers/${encodeURIComponent(selectedServerId)}/members/${encodeURIComponent(member.id)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    const data = (await resp.json()) as {
      members?: ServerMembershipRecord[];
      servers?: ManagedServer[];
      error?: string;
    };
    if (!resp.ok) {
      onNotify(data.error || 'Mitglied konnte nicht entfernt werden.', 'error');
      return;
    }
    if (data.members) setServerTeam(data.members);
    if (data.servers) setServers(data.servers);
    onNotify(`${member.label} wurde aus dem Server-Team entfernt.`);
    if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
      void syncSettingsToFirestore(firebaseUser, getIdToken);
    }
  };

  const handleUpdateDirectoryRole = async (
    targetUid: string,
    targetName: string,
    newRole: UserRole,
    newStatus?: UserStatus
  ) => {
    if (!capabilities.canManageRoles) return;
    const token = await getIdToken();
    if (!token) return;
    const resp = await fetch(`/api/users/directory/${encodeURIComponent(targetUid)}/role`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        role: newRole,
        ...(newStatus ? { status: newStatus } : {}),
      }),
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      user?: DirectoryUserRecord;
      error?: string;
    };
    if (!resp.ok) {
      onNotify(data.error || 'Rolle konnte nicht aktualisiert werden.', 'error');
      return;
    }
    if (data.user) {
      setDirectoryUsers((prev) =>
        prev.map((u) =>
          u.uid === targetUid
            ? { ...u, globalRole: data.user!.globalRole, status: data.user!.status }
            : u
        )
      );
    }
    onNotify(`Rolle von ${targetName} auf „${ROLE_MATRIX[newRole].label}“ geändert.`);
    void writeAuditLog(
      'Rolle geändert',
      `${targetName} → ${ROLE_MATRIX[newRole].label}`,
      'system'
    );
    if (firebaseUser?.emailVerified && accessInfo?.isGlobalAdmin) {
      void syncSettingsToFirestore(firebaseUser, getIdToken);
    }
  };

  const handleUpdateMemberRole = async (member: UserProfile, newRole: UserRole) => {
    if (!firebaseUser || !capabilities.canManageRoles) return;
    try {
      await updateDoc(doc(db, 'users', member.uid), {
        role: newRole,
        updatedAt: serverTimestamp(),
      });

      if (newRole === 'admin') {
        await setDoc(doc(db, 'admins', member.uid), {
          uid: member.uid,
          grantedBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
        });
      } else if (member.role === 'admin' && member.uid !== firebaseUser.uid) {
        await deleteDoc(doc(db, 'admins', member.uid));
      }

      const token = await getIdToken();
      if (token) {
        await Promise.all([
          fetch('/api/bot/role-cache-invalidate', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ uid: member.uid }),
          }),
          fetch(`/api/users/directory/${encodeURIComponent(member.uid)}/role`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ role: newRole }),
          }),
        ]);
      }

      onNotify(`Rolle von ${member.displayName} auf „${ROLE_MATRIX[newRole].label}“ geändert.`);
      void writeAuditLog(
        'Rolle geändert',
        `${member.displayName} → ${ROLE_MATRIX[newRole].label}`,
        'system'
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${member.uid}`);
    }
  };

  const handleUpdateMemberStatus = async (member: UserProfile, newStatus: UserStatus) => {
    if (!firebaseUser || !capabilities.canManageRoles) return;
    try {
      await updateDoc(doc(db, 'users', member.uid), {
        status: newStatus,
        updatedAt: serverTimestamp(),
      });
      const token = await getIdToken();
      if (token) {
        await Promise.all([
          fetch('/api/bot/role-cache-invalidate', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ uid: member.uid }),
          }),
          fetch(`/api/users/directory/${encodeURIComponent(member.uid)}/role`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ role: member.role, status: newStatus }),
          }),
        ]);
      }
      onNotify(`Status von ${member.displayName} aktualisiert (${newStatus}).`);
      void writeAuditLog('Nutzerstatus geändert', `${member.displayName} → ${newStatus}`, 'system');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${member.uid}`);
    }
  };

  const handleSaveOwnBindings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSavingSelf(true);
    try {
      await updateDoc(doc(db, 'users', firebaseUser.uid), {
        assignedDiscordTag: discordTag.trim().slice(0, 64),
        assignedTs3Uid: ts3Uid.trim().slice(0, 64),
        updatedAt: serverTimestamp(),
      });
      onNotify('Deine Discord- & TS3-Verknüpfung wurde gespeichert.');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${firebaseUser.uid}`);
    } finally {
      setSavingSelf(false);
    }
  };

  const isActualAdmin =
    profile?.role === 'admin' || isBootstrapAdmin || Boolean(accessInfo?.isGlobalAdmin);
  const selectedServer = servers.find((s) => s.id === selectedServerId) || null;
  const assignableRoles: ServerRole[] = canManageSelectedLeaders
    ? ['owner', 'admin', 'dj', 'moderator']
    : ['dj', 'moderator'];

  return (
    <div className="space-y-6">
      {/* Multi-Owner (Plattform-Inhaber) Management */}
      {(isActualAdmin || globalOwners.length > 0) && (
        <section className="border border-amber-500/30 bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-stone-200/90 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
                <Crown className="w-4 h-4 text-amber-500" />
                Plattform-Inhaber (Multi-Owner)
              </h2>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                Mehrere gleichberechtigte Haupt- und Mit-Inhaber mit Vollzugriff auf alle öffentlichen Server, Tokens und globale Rechte.
              </p>
            </div>
            <span className="font-mono text-xs tabular-nums text-amber-600 dark:text-amber-400">
              {globalOwners.length} Inhaber aktiv
            </span>
          </div>

          <div className="p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {globalOwners.map((owner) => (
                <div
                  key={owner.id}
                  className="rounded-xl border border-stone-200/90 dark:border-white/[0.08] bg-[#F6F5F2] dark:bg-[#08090C] p-3.5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-stone-900 dark:text-stone-100 truncate">
                        {owner.label}
                      </span>
                      {owner.isPrimary && (
                        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-700 dark:text-amber-300 shrink-0">
                          Primär
                        </span>
                      )}
                    </div>
                    {owner.email && (
                      <p className="text-xs text-stone-600 dark:text-stone-300 truncate">
                        {owner.email}
                      </p>
                    )}
                    {owner.discordUserId && (
                      <p className="text-[11px] font-mono text-stone-500 dark:text-stone-400">
                        Discord ID: {owner.discordUserId}
                      </p>
                    )}
                  </div>
                  {canModifyOwners && !owner.isPrimary && (
                    <button
                      type="button"
                      onClick={() => void handleRemoveGlobalOwner(owner)}
                      title="Mit-Inhaber entfernen"
                      className="p-1.5 rounded-lg text-stone-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {canModifyOwners && (
              <form
                onSubmit={(e) => void handleAddGlobalOwner(e)}
                className="pt-3 border-t border-stone-200/80 dark:border-white/[0.06] grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
              >
                <label className="block space-y-1">
                  <span className="text-xs text-stone-500 dark:text-stone-400">Name / Bezeichnung</span>
                  <input
                    type="text"
                    placeholder="z. B. Co-Owner Max"
                    value={newOwnerLabel}
                    onChange={(e) => setNewOwnerLabel(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-stone-500 dark:text-stone-400">Google E-Mail (Web-Login)</span>
                  <input
                    type="email"
                    placeholder="inhaber@beispiel.de"
                    value={newOwnerEmail}
                    onChange={(e) => setNewOwnerEmail(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-stone-500 dark:text-stone-400">Discord User-ID (optional)</span>
                  <input
                    type="text"
                    placeholder="18-19 stellige ID"
                    value={newOwnerDiscordId}
                    onChange={(e) => setNewOwnerDiscordId(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                  />
                </label>
                <button
                  type="submit"
                  disabled={savingOwner || (!newOwnerEmail.trim() && !newOwnerDiscordId.trim())}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-medium cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{savingOwner ? 'Speichere…' : 'Mit-Inhaber hinzufügen'}</span>
                </button>
              </form>
            )}
          </div>
        </section>
      )}

      {/* Per-Server Owners & Admins (Multi-Server Governance) */}
      <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-200/90 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
              <Server className="w-4 h-4 text-amber-500" />
              Server-Inhaber & Server-Admins (pro Server)
            </h2>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
              Weise jedem Discord- oder TeamSpeak-Server eigene Inhaber, mehrere Server-Admins, DJs und Moderatoren zu — strikt pro Server isoliert.
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-stone-500 dark:text-stone-400">
            {servers.length} Server verwaltet
          </span>
        </div>

        <div className="p-5 space-y-5">
          {servers.length === 0 ? (
            <p className="text-sm text-stone-500 dark:text-stone-400">
              Noch keine Server angelegt. Verbinde deinen Discord-Bot oder füge unter „Discord & TS3“ Server hinzu.
            </p>
          ) : (
            <>
              {/* Server Selector Strip */}
              <div className="flex flex-wrap gap-2">
                {servers.map((srv) => {
                  const active = srv.id === selectedServerId;
                  return (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => setSelectedServerId(srv.id)}
                      className={`px-3.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-amber-500 bg-amber-500/12 text-stone-900 dark:text-white'
                          : 'border-stone-200/90 dark:border-white/[0.08] bg-[#F6F5F2] dark:bg-[#08090C] text-stone-600 dark:text-stone-300 hover:border-amber-500/40'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <Globe className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span className="text-xs font-semibold">{srv.name}</span>
                        <span className="text-[10px] font-mono uppercase text-stone-400">
                          {srv.platform}
                        </span>
                      </div>
                      <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5 font-mono">
                        {srv.ownerCount ?? 0} Inhaber · {srv.adminCount ?? 0} Admins
                      </p>
                    </button>
                  );
                })}
              </div>

              {selectedServer && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-500 dark:text-stone-400 bg-[#F6F5F2] dark:bg-[#08090C] px-4 py-2.5 rounded-lg border border-stone-200/80 dark:border-white/[0.06]">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-semibold text-stone-800 dark:text-stone-200">
                        {selectedServer.name}
                      </span>
                      {selectedServer.guildId && (
                        <span className="font-mono">Guild: {selectedServer.guildId}</span>
                      )}
                      {selectedServer.ownerDiscordId && (
                        <span className="font-mono text-amber-700 dark:text-amber-400">
                          Discord-Owner: {selectedServer.ownerDiscordId}
                        </span>
                      )}
                    </div>
                    <span className="font-mono">
                      {selectedServer.isPublic ? 'Öffentlicher Server' : 'Privater Server'} ·{' '}
                      {selectedServer.stay247 ? '24/7' : `Auto-Leave ${selectedServer.autoDisconnectMin}m`}
                    </span>
                  </div>

                  {/* Team Table for Selected Server */}
                  {loadingTeam ? (
                    <p className="text-xs text-stone-500">Lade Server-Team…</p>
                  ) : serverTeam.length === 0 ? (
                    <p className="text-xs text-stone-500 dark:text-stone-400 py-3">
                      Für diesen Server wurden noch keine zusätzlichen Inhaber oder Admins eingetragen.
                    </p>
                  ) : (
                    <div className="overflow-x-auto border border-stone-200/90 dark:border-white/[0.08] rounded-xl">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200/90 dark:border-white/[0.08] text-stone-500 dark:text-stone-400 bg-[#F6F5F2]/60 dark:bg-white/[0.02]">
                            <th className="py-2.5 pl-4 pr-3">Name / Konto</th>
                            <th className="py-2.5 px-3">Identität (Web / Discord / TS3)</th>
                            <th className="py-2.5 px-3">Server-Rolle</th>
                            <th className="py-2.5 pl-3 pr-4 text-right">Aktion</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100 dark:divide-white/[0.06]">
                          {serverTeam.map((tm) => {
                            const canEditRow =
                              canManageSelectedTeam &&
                              (canManageSelectedLeaders ||
                                (tm.role !== 'owner' && tm.role !== 'admin'));
                            return (
                              <tr key={tm.id} className="hover:bg-[#F6F5F2]/60 dark:hover:bg-white/[0.02]">
                                <td className="py-2.5 pl-4 pr-3">
                                  <p className="font-semibold text-stone-900 dark:text-stone-100">
                                    {tm.label}
                                  </p>
                                  <p className="text-[11px] text-stone-400">
                                    Hinzugefügt von {tm.addedBy || 'System'}
                                  </p>
                                </td>
                                <td className="py-2.5 px-3 font-mono text-[11px] text-stone-600 dark:text-stone-300 space-y-0.5">
                                  {tm.email && <div>E-Mail: {tm.email}</div>}
                                  {tm.discordUserId && <div>Discord: {tm.discordUserId}</div>}
                                  {tm.ts3Uid && <div>TS3: {tm.ts3Uid}</div>}
                                </td>
                                <td className="py-2.5 px-3">
                                  {canEditRow ? (
                                    <select
                                      value={tm.role}
                                      onChange={(e) =>
                                        void handleChangeServerMemberRole(
                                          tm,
                                          e.target.value as ServerRole
                                        )
                                      }
                                      className="px-2.5 py-1 text-xs rounded-md border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                                    >
                                      {assignableRoles.map((r) => (
                                        <option key={r} value={r}>
                                          {SERVER_ROLE_META[r].label}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <span
                                      className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-medium ${SERVER_ROLE_META[tm.role].badgeClass}`}
                                    >
                                      {SERVER_ROLE_META[tm.role].label}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 pl-3 pr-4 text-right">
                                  {canEditRow && (
                                    <button
                                      type="button"
                                      onClick={() => void handleRemoveServerMember(tm)}
                                      title="Aus Server-Team entfernen"
                                      className="p-1.5 rounded-lg text-stone-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Add Server Owner / Admin / DJ / Mod Form */}
                  {canManageSelectedTeam && (
                    <form
                      onSubmit={(e) => void handleAddServerMember(e)}
                      className="rounded-xl border border-stone-200/90 dark:border-white/[0.08] bg-[#F6F5F2] dark:bg-[#08090C] p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-stone-800 dark:text-stone-200 flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5 text-amber-500" />
                          Inhaber, Admin, DJ oder Mod zu „{selectedServer.name}“ hinzufügen
                        </h3>
                        {directoryUsers.length > 0 && (
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              const picked = directoryUsers.find((u) => u.uid === e.target.value);
                              if (picked) {
                                setTeamLabel(picked.displayName);
                                if (picked.email && !picked.email.includes('***')) {
                                  setTeamEmail(picked.email);
                                }
                              }
                            }}
                            className="px-2.5 py-1 text-xs rounded-md border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                          >
                            <option value="">Aus registrierten Web-Nutzern wählen…</option>
                            {directoryUsers.map((u) => (
                              <option key={u.uid} value={u.uid}>
                                {u.displayName} ({u.email || u.uid.slice(0, 10)})
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
                        <label className="block space-y-1">
                          <span className="text-[11px] text-stone-500 dark:text-stone-400">Server-Rolle</span>
                          <select
                            value={teamRole}
                            onChange={(e) => setTeamRole(e.target.value as ServerRole)}
                            className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                          >
                            {assignableRoles.map((r) => (
                              <option key={r} value={r}>
                                {SERVER_ROLE_META[r].label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] text-stone-500 dark:text-stone-400">Name / Label</span>
                          <input
                            type="text"
                            placeholder="z. B. Server-Admin Lisa"
                            value={teamLabel}
                            onChange={(e) => setTeamLabel(e.target.value)}
                            className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] text-stone-500 dark:text-stone-400">Web E-Mail (Google)</span>
                          <input
                            type="email"
                            placeholder="admin@server.de"
                            value={teamEmail}
                            onChange={(e) => setTeamEmail(e.target.value)}
                            className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] text-stone-500 dark:text-stone-400">
                            {selectedServer.platform === 'ts3' ? 'TS3 UID' : 'Discord User-ID'}
                          </span>
                          {selectedServer.platform === 'ts3' ? (
                            <input
                              type="text"
                              placeholder="TS3 Client UID"
                              value={teamTs3Uid}
                              onChange={(e) => setTeamTs3Uid(e.target.value)}
                              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                            />
                          ) : (
                            <input
                              type="text"
                              placeholder="18-19 stellige ID"
                              value={teamDiscordId}
                              onChange={(e) => setTeamDiscordId(e.target.value)}
                              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-white dark:bg-[#0F1219]"
                            />
                          )}
                        </label>
                        <button
                          type="submit"
                          disabled={
                            savingTeamMember ||
                            (!teamEmail.trim() && !teamDiscordId.trim() && !teamTs3Uid.trim())
                          }
                          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{savingTeamMember ? 'Speichere…' : 'Zuweisen'}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* Admin Role-View Simulator (strictly non-escalating UI preview) */}
      {isActualAdmin && (
        <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Eye className="w-4 h-4 text-amber-500" />
              Rollen-Ansicht testen
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Prüfe direkt in der Oberfläche, welche Bedienelemente DJs, Moderatoren, User (Musik-Panel) und Zuhörer sehen.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#08090C] rounded-lg">
            {ALL_ROLES.map((r) => {
              const selected = (previewRole || 'admin') === r;
              return (
                <button
                  key={r}
                  type="button"
                  onClick={() => setPreviewRole(r === 'admin' ? null : r)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    selected
                      ? 'bg-white dark:bg-[#1A2234] text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {ROLE_MATRIX[r].shortLabel}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Own Discord & TS3 Identity Binding */}
      <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl p-5 space-y-4">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-amber-500" />
              Mein Profil & Plattform-Identität
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Verknüpfe deinen Discord-Benutzernamen / User-ID und deine TeamSpeak-3-UID für Bot-Chatbefehle.
            </p>
          </div>
          <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
            {accessInfo?.isGlobalOwner
              ? 'Plattform-Inhaber'
              : `Globale Rolle: ${ROLE_MATRIX[profile?.role || 'listener'].label}`}
          </span>
        </div>

        <form onSubmit={(e) => void handleSaveOwnBindings(e)} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <label className="block space-y-1">
            <span className="text-xs text-slate-500 dark:text-slate-400">Discord Handle / User-ID</span>
            <input
              type="text"
              maxLength={64}
              value={discordTag}
              onChange={(e) => setDiscordTag(e.target.value)}
              placeholder="z. B. benutzername oder 107222..."
              className="w-full px-3 py-2 text-sm rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-slate-500 dark:text-slate-400">TeamSpeak 3 UID</span>
            <input
              type="text"
              maxLength={64}
              value={ts3Uid}
              onChange={(e) => setTs3Uid(e.target.value)}
              placeholder="z. B. xYz123AbC="
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
            />
          </label>
          <button
            type="submit"
            disabled={savingSelf}
            className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap cursor-pointer"
          >
            {savingSelf ? 'Speichere…' : 'Verknüpfung speichern'}
          </button>
        </form>
      </section>

      {/* Global Member & Role Management Table */}
      <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-200/90 dark:border-white/[0.08] flex items-center justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Shield className="w-4 h-4 text-amber-500" />
              Registrierte Web-Nutzer & Globale Rollen
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Globale Rollen gelten übergreifend; Server-spezifische Inhaber & Admins werden oben pro Server zugewiesen.
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-400">
            {members.length +
              directoryUsers.filter((du) => !members.some((m) => m.uid === du.uid)).length}{' '}
            Nutzer
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200/90 dark:border-white/[0.08] text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pl-5 pr-3">Nutzer</th>
                <th className="py-2.5 px-3">Discord / TS3</th>
                <th className="py-2.5 px-3">Globale Rolle</th>
                <th className="py-2.5 pl-3 pr-5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-sm">
              {members.map((m) => {
                const isSelf = m.uid === (firebaseUser?.uid || profile?.uid);
                return (
                  <tr key={m.uid} className="hover:bg-[#F6F5F2] dark:hover:bg-slate-800/35">
                    <td className="py-3 pl-5 pr-3">
                      <p className="font-medium text-slate-900 dark:text-slate-100">
                        {m.displayName} {isSelf ? '(Du)' : ''}
                      </p>
                      <p className="font-mono text-[11px] text-slate-400">{m.uid.slice(0, 14)}…</p>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-500 dark:text-slate-400">
                      {m.assignedDiscordTag || '—'} · {m.assignedTs3Uid || '—'}
                    </td>
                    <td className="py-3 px-3">
                      {capabilities.canManageRoles && !isSelf ? (
                        <select
                          value={m.role}
                          onChange={(e) =>
                            void handleUpdateMemberRole(m, e.target.value as UserRole)
                          }
                          className="px-2.5 py-1.5 text-xs rounded-md border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                        >
                          {ALL_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_MATRIX[r].label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                          {ROLE_MATRIX[m.role]?.label || m.role}
                        </span>
                      )}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right">
                      {capabilities.canManageRoles && !isSelf ? (
                        <select
                          value={m.status}
                          onChange={(e) =>
                            void handleUpdateMemberStatus(m, e.target.value as UserStatus)
                          }
                          className="px-2.5 py-1.5 text-xs rounded-md border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                        >
                          <option value="active">Aktiv</option>
                          <option value="muted">Stumm</option>
                          <option value="banned">Gesperrt</option>
                        </select>
                      ) : (
                        <span className="text-xs text-emerald-600 dark:text-emerald-400">
                          {m.status === 'active'
                            ? 'Aktiv'
                            : m.status === 'muted'
                            ? 'Stumm'
                            : 'Gesperrt'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}

              {directoryUsers
                .filter((du) => !members.some((m) => m.uid === du.uid))
                .map((du) => {
                  const isSelf = du.uid === (firebaseUser?.uid || profile?.uid);
                  const roleValue: UserRole =
                    du.globalRole in ROLE_MATRIX ? du.globalRole : 'listener';
                  const statusValue: UserStatus =
                    du.status === 'muted' || du.status === 'banned' ? du.status : 'active';
                  const discordIdFromUid = du.uid.startsWith('discord:')
                    ? du.uid.slice('discord:'.length)
                    : '';
                  return (
                    <tr key={du.uid} className="hover:bg-[#F6F5F2] dark:hover:bg-slate-800/35">
                      <td className="py-3 pl-5 pr-3">
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          {du.displayName} {isSelf ? '(Du)' : ''}
                        </p>
                        <p className="font-mono text-[11px] text-slate-400">
                          {du.uid.startsWith('discord:') ? 'Discord-Login' : 'Web-Konto'} ·{' '}
                          {du.uid.slice(0, 18)}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-xs text-slate-500 dark:text-slate-400">
                        {discordIdFromUid ? `Discord ID: ${discordIdFromUid}` : du.email || '—'}
                      </td>
                      <td className="py-3 px-3">
                        {capabilities.canManageRoles && !isSelf ? (
                          <select
                            value={roleValue}
                            onChange={(e) =>
                              void handleUpdateDirectoryRole(
                                du.uid,
                                du.displayName,
                                e.target.value as UserRole
                              )
                            }
                            className="px-2.5 py-1.5 text-xs rounded-md border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                          >
                            {ALL_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {ROLE_MATRIX[r].label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                            {ROLE_MATRIX[roleValue].label}
                          </span>
                        )}
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right">
                        {capabilities.canManageRoles && !isSelf ? (
                          <select
                            value={statusValue}
                            onChange={(e) =>
                              void handleUpdateDirectoryRole(
                                du.uid,
                                du.displayName,
                                roleValue,
                                e.target.value as UserStatus
                              )
                            }
                            className="px-2.5 py-1.5 text-xs rounded-md border border-stone-200/90 dark:border-slate-700 bg-[#F6F5F2] dark:bg-[#08090C]"
                          >
                            <option value="active">Aktiv</option>
                            <option value="muted">Stumm</option>
                            <option value="banned">Gesperrt</option>
                          </select>
                        ) : (
                          <span className="text-xs text-emerald-600 dark:text-emerald-400">
                            {statusValue === 'active'
                              ? 'Aktiv'
                              : statusValue === 'muted'
                              ? 'Stumm'
                              : 'Gesperrt'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Permission Matrix */}
      <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-200/90 dark:border-white/[0.08]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            Rechtematrix (Multi-Server & Public-Bot RBAC)
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-stone-200/90 dark:border-white/[0.08] text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pl-5 pr-3">Ebene / Rolle</th>
                <th className="py-2.5 px-3">Play / Volume / DSP</th>
                <th className="py-2.5 px-3">Server-Regeln & 24/7</th>
                <th className="py-2.5 px-3">Server-Team (Admins/DJs)</th>
                <th className="py-2.5 pl-3 pr-5">Globaler Bot-Token & Mit-Inhaber</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              <tr>
                <td className="py-2.5 pl-5 pr-3 font-semibold text-amber-700 dark:text-amber-300">
                  Plattform-Inhaber (Multi-Owner)
                </td>
                <td className="py-2.5 px-3">Alle Server · Voll</td>
                <td className="py-2.5 px-3">Alle Server · Voll</td>
                <td className="py-2.5 px-3">Alle Server · Inhaber & Admins</td>
                <td className="py-2.5 pl-3 pr-5">Vollzugriff + Mit-Inhaber</td>
              </tr>
              <tr>
                <td className="py-2.5 pl-5 pr-3 font-semibold text-stone-900 dark:text-stone-100">
                  Server-Inhaber (pro Server)
                </td>
                <td className="py-2.5 px-3">Eigener Server · Voll</td>
                <td className="py-2.5 px-3">Eigener Server · Voll</td>
                <td className="py-2.5 px-3">Eigener Server · Inhaber & Admins</td>
                <td className="py-2.5 pl-3 pr-5">— (isoliert)</td>
              </tr>
              <tr>
                <td className="py-2.5 pl-5 pr-3 font-semibold text-emerald-700 dark:text-emerald-300">
                  Server-Admin (pro Server)
                </td>
                <td className="py-2.5 px-3">Eigener Server · Voll</td>
                <td className="py-2.5 px-3">Eigener Server · Voll</td>
                <td className="py-2.5 px-3">Eigener Server · DJs & Mods</td>
                <td className="py-2.5 pl-3 pr-5">— (isoliert)</td>
              </tr>
              <tr>
                <td className="py-2.5 pl-5 pr-3 font-semibold text-sky-700 dark:text-sky-300">
                  DJ / Moderator
                </td>
                <td className="py-2.5 px-3">DJ: Voll · Mod: Skip/Remove</td>
                <td className="py-2.5 px-3">—</td>
                <td className="py-2.5 px-3">—</td>
                <td className="py-2.5 pl-3 pr-5">—</td>
              </tr>
              <tr>
                <td className="py-2.5 pl-5 pr-3 font-semibold text-amber-700 dark:text-amber-400">
                  User (Musik-Panel)
                </td>
                <td className="py-2.5 px-3">Nur Suchen, Abspielen, Queue, Start/Pause & Stop</td>
                <td className="py-2.5 px-3">—</td>
                <td className="py-2.5 px-3">—</td>
                <td className="py-2.5 pl-3 pr-5">—</td>
              </tr>
              <tr>
                <td className="py-2.5 pl-5 pr-3 font-semibold text-slate-600 dark:text-slate-400">
                  Zuhörer (Öffentlich)
                </td>
                <td className="py-2.5 px-3">Wunsch & Vote-Skip (nach Server-Regeln)</td>
                <td className="py-2.5 px-3">—</td>
                <td className="py-2.5 px-3">—</td>
                <td className="py-2.5 pl-3 pr-5">—</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Audit Log */}
      <section className="border border-stone-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0F1219] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-200/90 dark:border-white/[0.08] flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            Aktivitätsprotokoll
          </h2>
          <span className="font-mono text-xs tabular-nums text-slate-400">
            Letzte {logs.length} Einträge
          </span>
        </div>
        {logs.length === 0 ? (
          <p className="p-6 text-xs text-slate-500 dark:text-slate-400">
            Noch keine Aktivitäten protokolliert.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
            {logs.map((entry) => (
              <div
                key={entry.id}
                className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {entry.actorName}
                  </span>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="text-slate-500 dark:text-slate-400">
                    {ROLE_MATRIX[entry.actorRole]?.shortLabel || entry.actorRole}
                  </span>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="text-slate-800 dark:text-slate-200">{entry.action}</span>
                  {entry.target && (
                    <>
                      <span aria-hidden="true" className="text-slate-400">·</span>
                      <span className="text-slate-500 dark:text-slate-400 truncate max-w-sm">
                        {entry.target}
                      </span>
                    </>
                  )}
                </div>
                <span className="font-mono text-[11px] text-slate-400 uppercase">
                  {entry.platform}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
