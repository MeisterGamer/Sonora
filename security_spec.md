# Security Specification — SonoraDeck Firestore Rules

## 1. Data Invariants
1. **Default-Deny Baseline**: Every path not explicitly matched is denied for read and write.
2. **RBAC Non-Escalation**: A regular user creating their own `/users/{uid}` document can only initialize `role: "listener"` and `status: "active"`. Only the verified bootstrap admin (`dominik.neumail@gmail.com`) or an existing admin in `/admins/{uid}` can assign roles (`admin`, `dj`, `moderator`, `listener`) or change user status (`active`, `muted`, `banned`).
3. **PII Isolation**: User email addresses are stored exclusively in `/users/{userId}/private/info` and are strictly readable/writable only by `isOwner(userId)` or `isAdmin()`, never listed globally.
4. **Master Gate Relational Integrity**: Playlist tracks under `/playlists/{playlistId}/tracks/{trackId}` require an existing parent playlist at `/playlists/{playlistId}` and enforce parent ownership or shared visibility.
5. **Temporal Integrity & Immutability**: `createdAt` must equal `request.time` on create and remain unchanged on update; `updatedAt` must equal `request.time` on create and update. `uid`, `ownerId`, `playlistId`, `actorUid` are immutable.
6. **Admin-Only Bot Configuration**: Only verified admins may create or update `/botConfigs/{configId}`. `allowedPlatforms` is strictly bounded to `<= 15` items with type validation.
7. **Immutable Audit Trail**: `/auditLogs/{logId}` entries can only be created with `actorUid == request.auth.uid` and `createdAt == request.time`, and cannot be updated or deleted by clients.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Self-Assigned Admin Role on Signup**: Regular user writes `/users/{uid}` with `role: "admin"` -> `PERMISSION_DENIED`.
2. **Privilege Escalation Update**: Listener updates their own `/users/{uid}` changing `role` to `"dj"` -> `PERMISSION_DENIED`.
3. **Shadow Field Injection (Ghost Field)**: User adds `isVerifiedAdmin: true` to `/playlists/{id}` -> `PERMISSION_DENIED`.
4. **Unverified Email Spoofing**: Token with `email: "dominik.neumail@gmail.com"` and `email_verified: false` attempts admin write -> `PERMISSION_DENIED`.
5. **Cross-User PII Read**: Non-admin user attempts `get` on `/users/otherUid/private/info` -> `PERMISSION_DENIED`.
6. **Orphaned Playlist Track**: User creates `/playlists/nonexistent/tracks/t1` without parent playlist -> `PERMISSION_DENIED`.
7. **ID Poisoning Attack**: Document ID exceeding 128 chars or containing invalid symbols (`../admin`) -> `PERMISSION_DENIED`.
8. **Backdated Timestamp Forgery**: Creating a playlist with a forged client timestamp instead of `request.time` -> `PERMISSION_DENIED`.
9. **Immutable Owner Hijack**: Updating a playlist to change `ownerId` to another UID -> `PERMISSION_DENIED`.
10. **Non-Admin Bot Config Tampering**: DJ attempts to update `/botConfigs/discord` -> `PERMISSION_DENIED`.
11. **Array Exhaustion Attack**: Admin attempts to write 20 items into `botConfigs.allowedPlatforms` (> 15 limit) -> `PERMISSION_DENIED`.
12. **Audit Log Tampering**: User attempts to update or delete an existing `/auditLogs/{logId}` document -> `PERMISSION_DENIED`.
