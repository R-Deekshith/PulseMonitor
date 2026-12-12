# PulseMonitor Security Specification (Firestore Rules Phase 0)

## 1. Data Invariants
1. Every private document (`users`, `monitors`, `checks`, `incidents`, `alertChannels`, `notificationDeliveries`, `statusPages`, `auditLogs`) is strictly owned by `request.auth.uid` (`ownerId == request.auth.uid` or `uid == request.auth.uid`).
2. `checks` subcollection documents cannot exist without a valid parent `monitors/{monitorId}` owned by `request.auth.uid`.
3. `createdAt` and `ownerId`/`uid` are immutable after document creation.
4. `createdAt` and `updatedAt` timestamps must match `request.time` on creation and update respectively.
5. `monitors/{monitorId}` URLs must begin with `http://` or `https://` and adhere to bounded string lengths (<= 500 chars).
6. Resolved `incidents` are terminal (`existing().status == 'resolved'`) and cannot be reopened or mutated after resolution.
7. `publicStatusPages/{slug}` is readable by anyone ONLY when `resource.data.isPublished == true`, and exposes zero PII or private credentials.
8. `publicStatusPages/{slug}/subscribers/{subscriberId}` allows public create only when the parent status page is published, and restricts `read`/`delete` strictly to the status page owner.
9. Users cannot alter `plan` or `monitorLimit` to bypass free-tier limits on `users/{userId}` after creation.

## 2. Adversarial "Dirty Dozen" Payloads
1. **Cross-tenant Monitor Read**: User B attempts `get(/monitors/mon_userA)` -> `PERMISSION_DENIED`.
2. **Cross-tenant Monitor List**: User B attempts `list(/monitors)` without `where('ownerId', '==', uidB)` -> `PERMISSION_DENIED`.
3. **Identity Spoofing on Create**: User B creates `/monitors/mon_fake` with `ownerId: userA_uid` -> `PERMISSION_DENIED`.
4. **Shadow Field Injection**: User A creates `/monitors/mon_1` with extra ghost field `isAdmin: true` -> `PERMISSION_DENIED`.
5. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts write -> `PERMISSION_DENIED`.
6. **ID Poisoning**: User A writes `/monitors/<2000-char-id>` -> `PERMISSION_DENIED`.
7. **Terminal Incident Mutation**: User A updates an already `resolved` incident back to `active` -> `PERMISSION_DENIED`.
8. **Immutable Owner Change**: User A updates `/monitors/mon_1` changing `ownerId` to User B -> `PERMISSION_DENIED`.
9. **Timestamp Spoofing**: User A creates `/monitors/mon_1` with backdated `createdAt` not matching `request.time` -> `PERMISSION_DENIED`.
10. **PII Leak via Subscribers**: Unauthenticated visitor lists `/publicStatusPages/acme/subscribers` -> `PERMISSION_DENIED`.
11. **Unpublished Status Page Leak**: Unauthenticated visitor reads `/publicStatusPages/secret-page` where `isPublished == false` -> `PERMISSION_DENIED`.
12. **Plan Quota Escalation**: User A updates `/users/uidA` setting `monitorLimit: 9999` -> `PERMISSION_DENIED`.
