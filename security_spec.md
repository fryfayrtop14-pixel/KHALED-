# Security Specification & Dirty Dozen Payloads

## Data Invariants
1. A `UserProfile` document at `/users/{userId}` can only be created (`stickerCount == 0`) or updated by the verified Google user whose `request.auth.uid == userId` and `request.auth.token.email_verified == true`, with `photoURL` empty or `https://`; `get` is allowed to the owner or verified admin (`aaaassss2017z@gmail.com`), and `list` is restricted exclusively to verified admin.
2. Private PII and phone settings live exclusively in `/users/{userId}/private/settings`, strictly gated on parent `users/{userId}` existence and `isOwner(userId)` for writes, with `get` restricted to `isOwner(userId)` or verified admin and `list` disabled.
3. A `SavedSticker` document at `/users/{userId}/stickers/{stickerId}` can only be created, listed, or deleted when the parent `/users/{userId}` document exists, `ownerId == request.auth.uid`, `stickerDataUrl` starts with `data:image/webp;base64,` within `720000` chars, `createdAt == request.time`, and `width == 512 && height == 512`.
4. `uid`, `ownerId`, and `createdAt` are immutable after creation; `stickerCount` updates are bounded (`existing - 1` to `existing + 1`) and non-negative.
5. `siteVisitors/{visitorId}` can only be created/updated by the verified owner (`uid == request.auth.uid`) with `photoURL` empty or `https://`, `firstVisitAt` immutable, and monotonic bounded increments on `visitCount` (`+0..+1`) and `stickerCount` (`>= existing`); `list` and `delete` on `siteVisitors` are restricted exclusively to verified admin email `aaaassss2017z@gmail.com`.
6. Owner-only encrypted WhatsApp session credentials live exclusively at `/users/{userId}/private/whatsappSession`, strictly requiring parent `/users/{userId}` existence, `isOwner(userId)` for get/create/update/delete (denying even admin reads), AES-256-GCM ciphertext (`encryptedVault` <= 700000 chars), and `updatedAt == request.time`.
7. Customer service messages at `/supportMessages/{messageId}` can only be created by the verified Google user with `uid == request.auth.uid`, email matching their verified token, `status == 'unread'`, empty/null admin reply/read fields (`adminReply == ''`, `repliedBy == ''`, `repliedAt == null`, `readAt == null`), server timestamps (`createdAt == request.time`, `updatedAt == request.time`), and atomic `getAfter(...)` verification against `/users/{uid}/private/supportQuota` enforcing at most 2 messages per 24-hour window (`windowStartAt`, `count <= 2`); reads/list are restricted to the message sender (`resource.data.uid == request.auth.uid`) or verified admin (`aaaassss2017z@gmail.com`), and status/readAt/adminReply updates or deletions are restricted exclusively to verified admin.
8. Owner-only rolling 24h customer support quota at `/users/{userId}/private/supportQuota` cannot be deleted by users, starts with `count` in `[1, 2]` and `windowStartAt == request.time`, and within 24 hours only increments `count` by `+1` up to `2` (resetting to `1` only when `request.time >= existing().windowStartAt + 24h`).

## Dirty Dozen Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated write to `/users/uid1/stickers/stk1`.
2. Unverified email (`email_verified: false`) writing to `/users/uid1` or spoofing admin email.
3. Cross-tenant read/list of `/users/victimUid/stickers`.
4. Cross-tenant create under `/users/victimUid/stickers/stk1` even with `ownerId: attackerUid`.
5. Identity spoofing: creating `/users/attackerUid/stickers/stk1` with `ownerId: victimUid`.
6. Shadow field injection: creating `/users/uid1` or `/siteVisitors/uid1` with an extra undeclared field `isAdmin: true`.
7. Shadow field update: updating `/users/uid1/private/settings` with undeclared key `role: 'admin'`.
8. Oversized ID poisoning: document ID longer than 128 chars or containing `../` / special chars.
9. Payload bloat / Denial-of-Wallet: `stickerDataUrl` exceeding `720000` chars or missing `data:image/webp;base64,` prefix.
10. Timestamp tampering: supplying client-forged `createdAt` or `firstVisitAt` not equal to `request.time`.
11. Immutable field mutation: updating `uid`, `createdAt`, or `firstVisitAt` after creation.
12. Blanket query scraping: non-admin `list` on `/users` or `/siteVisitors`, or non-admin reading another user's `/users/{uid}/private/settings`.
