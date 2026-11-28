/**
 * Security Rules Verification Spec — "Dirty Dozen" Payload Matrix
 * Validates that every adversarial payload violates the ruleset invariants.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'create' | 'update' | 'get' | 'delete';
  path: string;
  auth: { uid: string; email: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
  enforcedBy: string;
}

export const DIRTY_DOZEN_TESTS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Self-Assigned Admin Role on Signup',
    operation: 'create',
    path: '/users/attacker01',
    auth: { uid: 'attacker01', email: 'attacker@example.com', email_verified: true },
    payload: { uid: 'attacker01', displayName: 'Attacker', role: 'admin', status: 'active' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: "incoming().role == 'listener' || (isBootstrapAdmin() && incoming().role == 'admin')"
  },
  {
    id: 2,
    name: 'Privilege Escalation Update by Listener',
    operation: 'update',
    path: '/users/listener01',
    auth: { uid: 'listener01', email: 'listener@example.com', email_verified: true },
    payload: { role: 'dj' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: "isOwner(userId) && incoming().role == existing().role && affectedKeys().hasOnly(...)"
  },
  {
    id: 3,
    name: 'Shadow Field Injection on Playlist',
    operation: 'create',
    path: '/playlists/pl01',
    auth: { uid: 'dj01', email: 'dj@example.com', email_verified: true },
    payload: { id: 'pl01', name: 'Test', isVerifiedAdmin: true },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isValidPlaylist(incoming()) -> data.keys().hasOnly([...])'
  },
  {
    id: 4,
    name: 'Unverified Email Admin Spoof',
    operation: 'create',
    path: '/botConfigs/discord',
    auth: { uid: 'spoof01', email: 'dominik.neumail@gmail.com', email_verified: false },
    payload: { id: 'discord', platform: 'discord', botNickname: 'EvilBot' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isVerifiedUser() -> request.auth.token.email_verified == true'
  },
  {
    id: 5,
    name: 'Cross-User PII Read Attempt',
    operation: 'get',
    path: '/users/victim01/private/info',
    auth: { uid: 'attacker01', email: 'attacker@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isOwner(userId) || isAdmin()'
  },
  {
    id: 6,
    name: 'Orphaned Playlist Track Creation',
    operation: 'create',
    path: '/playlists/missing_parent/tracks/track01',
    auth: { uid: 'dj01', email: 'dj@example.com', email_verified: true },
    payload: { id: 'track01', playlistId: 'missing_parent', title: 'Orphan' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'exists(/databases/$(database)/documents/playlists/$(playlistId))'
  },
  {
    id: 7,
    name: 'Path Traversal / Oversized ID Poisoning',
    operation: 'create',
    path: '/playlists/../../admins',
    auth: { uid: 'dj01', email: 'dj@example.com', email_verified: true },
    payload: { id: '../../admins', name: 'Poison' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: "isValidId(playlistId) -> id.matches('^[a-zA-Z0-9_\\\\-]+$')"
  },
  {
    id: 8,
    name: 'Backdated Timestamp Forgery',
    operation: 'create',
    path: '/playlists/pl02',
    auth: { uid: 'dj01', email: 'dj@example.com', email_verified: true },
    payload: { id: 'pl02', name: 'Forged Time', createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'incoming().createdAt == request.time'
  },
  {
    id: 9,
    name: 'Immutable Owner Hijack',
    operation: 'update',
    path: '/playlists/pl01',
    auth: { uid: 'dj01', email: 'dj@example.com', email_verified: true },
    payload: { ownerId: 'someone_else' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'incoming().ownerId == existing().ownerId'
  },
  {
    id: 10,
    name: 'Non-Admin Bot Config Tampering',
    operation: 'update',
    path: '/botConfigs/discord',
    auth: { uid: 'dj01', email: 'dj@example.com', email_verified: true },
    payload: { enabled: false },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isAdmin()'
  },
  {
    id: 11,
    name: 'Array Exhaustion in allowedPlatforms',
    operation: 'update',
    path: '/botConfigs/global',
    auth: { uid: 'admin01', email: 'dominik.neumail@gmail.com', email_verified: true },
    payload: { allowedPlatforms: Array.from({ length: 20 }, (_, i) => `p${i}`) },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'data.allowedPlatforms.size() <= 15'
  },
  {
    id: 12,
    name: 'Audit Log Deletion Attempt',
    operation: 'delete',
    path: '/auditLogs/log01',
    auth: { uid: 'admin01', email: 'dominik.neumail@gmail.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'allow delete: if false;'
  }
];
