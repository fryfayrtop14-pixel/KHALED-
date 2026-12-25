# Security Summary

## Overview of Security Hardening

A comprehensive security review and hardening pass was completed across the Express backend (`server.ts`, `securityService.ts`, `whatsappService.ts`), client URL handling (`src/utils/urlSafety.ts`, `src/components/AiMemeSearchPanel.tsx`, `src/components/AdminVisitorsPanel.tsx`), and Firestore security rules (`firestore.rules`).

### Resolved Vulnerabilities & Defenses

1. **Cross-Tenant WhatsApp Session Isolation & Pairing Fencing (`whatsappService.ts`, `server.ts`)**
   - **Previous Risk:** WhatsApp Baileys authentication used a shared global socket and shared session store, allowing a second user to view session metadata, hijack sticker sending, or disconnect another user's linked WhatsApp session. Incomplete pairing credentials could also trigger false-positive reconnect loops.
   - **Remediation:** Refactored `whatsappService.ts` to maintain strictly isolated per-user contexts (`Map<string, WhatsAppUserContext>`) and confined auth directories (`path.resolve(BASE_AUTH_DIR, safeUid)` validated against `^[a-zA-Z0-9_-]{1,128}$`). Added `connectGeneration` fencing and strict `isCredsTrulyRegistered()` checks (`registered === true`, `account`, or `me.lid`) so unfinished pairing attempts cannot be misidentified as registered sessions. Every `/api/whatsapp/*`, `/api/convert-sticker`, and `/api/whatsapp/send-*` handler passes the verified `res.locals.callerUid` resolved from either a verified Firebase Google ID token or an HMAC-SHA256 signed guest session (`gst.*` via `HttpOnly` cookie or scoped Bearer fallback).

2. **Encrypted Session Vault Key Hardening (`whatsappService.ts`, `.env.example`)**
   - **Previous Risk:** Cloud backup vault encryption derived keys from public Firebase config metadata (`projectId`/`appId`).
   - **Remediation:** Upgraded vault encryption to `v2:<salt>:<iv>:<tag>:<ciphertext>` using random 16-byte salts, `crypto.hkdfSync('sha256', ...)` seeded by server-side `WA_SESSION_SECRET` / `GEMINI_API_KEY`, and AES-256-GCM authenticated encryption bound with user-specific AAD (`ts-wa-vault:<uid>`), while keeping backwards-compatible decryption for existing `v1` backups.

3. **Upload Ownership Enforcement & Stored Content-Type Hardening (`server.ts`)**
   - **Previous Risk:** Uploaded video records keyed by `uploadId` lacked an `ownerUid` check, allowing any caller with a known `uploadId` to read, convert, extract waveforms from, or delete another user's upload. Additionally, `/api/upload/file/:uploadId` echoed client-supplied `mimeType` verbatim.
   - **Remediation:** Bound `ownerUid` to every `StoredUploadRecord` created by `/api/upload/init`, `/api/import-video`, `/api/import-tiktok`, and `/api/import-meme-clip`. Enforced `record.ownerUid === callerUid` across chunk uploads, file/waveform fetches, deletions, and conversion lookups. Restricted stored/served video MIME types to an explicit `ALLOWED_VIDEO_MIMES` allowlist with `Content-Disposition: inline; filename="video.mp4"`.

4. **Origin/CSRF Protection, Guest Session Isolation & Scoped Rate Limiting (`securityService.ts`, `server.ts`)**
   - **Remediation:**
     - Issued HMAC-SHA256 signed per-visitor guest sessions via `POST /api/session/guest` (`HttpOnly; Secure; SameSite=None; Partitioned` on HTTPS, `SameSite=Lax` on local HTTP) while keeping Admin routes (`/api/admin/visitors*`) strictly locked to verified Google Sign-In (`aaaassss2017z@gmail.com`).
     - Enforced strict response headers on all routes: `Content-Security-Policy` (blocking `object-src 'none'`, restricting scripts/frames/connections while preserving Google Sign-In popups), `X-Content-Type-Options: nosniff`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, and HSTS on HTTPS requests.
     - Added `originGuardMiddleware` on `/api` mutating requests (`POST`/`PUT`/`PATCH`/`DELETE`) to reject mismatched cross-origin requests with HTTP `403`, and required `X-Requested-With` custom header validation on cookie-authenticated mutations when `Origin` is absent.
     - Added periodic bucket eviction plus per-user/per-IP `createScopedRateLimiter` limits on `/api/visit` (20/min), `/api/ai/memes` (20/min), `/api/import-*` (15/min), `/api/whatsapp/link/*` (12/min), `/api/convert-sticker` & `/api/export-clip` (25/min), and `/api/whatsapp/send-*` (15-30/min).
     - Prevented unauthenticated `/api/visit` spoofing of `displayName`/`photoURL` and separated `MAX_GOOGLE_VISITORS` (300) from `MAX_GUEST_VISITORS` (120) so unauthenticated visit traffic cannot evict authenticated user logs.
     - Sanitized API error responses to hide internal stack/file/library errors and configured static asset serving with `dotfiles: 'deny'` and `no-store` cache headers for `sw.js`, `manifest.webmanifest`, and `index.html`.

5. **Client URL Sanitization & Firestore Rule Tightening (`src/utils/urlSafety.ts`, `firestore.rules`)**
   - **Remediation:** Added `toSafeHttpsUrl()` to validate external share links, media thumbnails, meme clips, and avatar URLs before rendering (`https://` only). Updated `firestore.rules` (validated via `npx eslint firestore.rules` and deployed via `DeployRules`) to enforce HTTPS-only or empty `photoURL` values, `stickerCount == 0` at profile creation, bounded `-1/+1` updates on `users/{userId}.stickerCount`, and monotonic bounded updates on `siteVisitors/{visitorId}`.

---

## PoC Verification

Live verification checks are executed against the compiled server (`http://127.0.0.1:3000`) and Firestore security rules linter:

1. **Security Headers & CSP Probe (`GET /api/health`)**
   - Returns HTTP `200 OK` with `X-Content-Type-Options: nosniff`, `Permissions-Policy`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, and `Content-Security-Policy`.

2. **Cross-Origin State-Changing Request Rejection (`POST /api/visit`)**
   - `Origin: https://evil.example` -> HTTP `403` (`{"error":"تم رفض الطلب لحماية الموقع من المصادر الخارجية."}`).

3. **Unauthenticated & Privilege Boundary Enforcement**
   - `GET /api/whatsapp/vault` without guest/Google credentials -> HTTP `401` (`{"authRequired":true,...}`).
   - `GET /api/upload/file/00000000-0000-4000-8000-000000000001` without credentials -> HTTP `401` (`{"authRequired":true,...}`).
   - `GET /api/admin/visitors` without Admin Google token -> HTTP `403`.
   - `POST /api/auth/login` legacy passcode probe -> HTTP `403`.

4. **Guest Session & WhatsApp Phone Pairing Verification**
   - `POST /api/session/guest` issues signed `ts_guest_session` cookie and `guestToken`.
   - `POST /api/whatsapp/link/start` (`{"phone":"01038015416"}`) with `X-Requested-With: TS-Studio` + guest session returns a live 8-character `pairingCode`.

5. **PWA Manifest & Service Worker Check**
   - `GET /` serves `<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">`.
   - `GET /manifest.webmanifest` -> HTTP `200 OK` (`application/manifest+json`) with standalone display mode and `192x192` / `512x512` / `maskable` icons.
   - `npx eslint firestore.rules` exits `0`.
