import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {NextFunction, Request, Response} from 'express';

const VALID_HTTPS_URL_RE = /^https:\/\/[^\s"'<>]{3,492}$/i;

let cachedFirebaseProjectId: string | null = null;
function getFirebaseProjectId(): string | null {
  if (cachedFirebaseProjectId) return cachedFirebaseProjectId;
  try {
    const baseDir = import.meta.dirname || process.cwd();
    const cfgPath = fs.existsSync(path.resolve(baseDir, 'firebase-applet-config.json'))
      ? path.resolve(baseDir, 'firebase-applet-config.json')
      : path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {projectId?: string};
      if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
        cachedFirebaseProjectId = parsed.projectId.trim();
        return cachedFirebaseProjectId;
      }
    }
  } catch {
    // Ignore config read failures
  }
  return null;
}

let googleCertCache: {certs: Record<string, string>; expiresAt: number} | null = null;

async function getGoogleFirebaseCerts(): Promise<Record<string, string>> {
  if (googleCertCache && Date.now() < googleCertCache.expiresAt) {
    return googleCertCache.certs;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
    {signal: AbortSignal.timeout(8000)},
  );
  if (!resp.ok) {
    throw new Error('Failed to fetch Google certificates');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.min(3600 * 6, Math.max(60, Number(maxAgeMatch[1]))) : 3600;
  const certs = (await resp.json()) as Record<string, string>;
  googleCertCache = {certs, expiresAt: Date.now() + maxAgeSec * 1000};
  return certs;
}

export interface VerifiedGoogleUser {
  uid: string;
  email: string;
}

export async function verifyFirebaseIdToken(token: string): Promise<VerifiedGoogleUser | null> {
  const projectId = getFirebaseProjectId();
  if (!projectId) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256' || !header.kid) return null;

    const certs = await getGoogleFirebaseCerts();
    const certPem = certs[header.kid];
    if (!certPem) return null;

    const validSig = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`),
      certPem,
      Buffer.from(sigB64, 'base64url'),
    );
    if (!validSig) return null;

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (typeof payload.sub !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(payload.sub)) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;
    if (payload.email_verified !== true) return null;

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : '',
    };
  } catch {
    return null;
  }
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const apiRateBuckets = new Map<string, RateBucket>();
const scopedRateBuckets = new Map<string, RateBucket>();
let blockedRequestsCount = 0;

// Periodically evict expired rate-limit entries to prevent memory exhaustion under DDoS
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of apiRateBuckets.entries()) {
    if (b.resetAt <= now) apiRateBuckets.delete(k);
  }
  for (const [k, b] of scopedRateBuckets.entries()) {
    if (b.resetAt <= now) scopedRateBuckets.delete(k);
  }
}, 120_000).unref();

function getClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

// Session signing key for isolated guest workspaces (prefers env secret, falls back to persisted server key)
const GUEST_COOKIE_NAME = 'ts_guest_session';
const GUEST_TOKEN_TTL_SEC = 60 * 60 * 24 * 30; // 30 days
let cachedGuestSigningSecret: Buffer | null = null;

function resolveGuestKeyFilePath(): string {
  const configuredDir = process.env.WA_AUTH_DIR?.trim();
  const baseDir = configuredDir
    ? path.resolve(configuredDir)
    : path.resolve(process.cwd(), '.wa-session-store');
  try {
    fs.mkdirSync(baseDir, {recursive: true, mode: 0o700});
    return path.join(baseDir, '.guest-signing.key');
  } catch {
    return path.join(os.tmpdir(), 'ts-malik-magal-guest-signing.key');
  }
}

function getGuestSigningSecret(): Buffer {
  const configured =
    process.env.WA_SESSION_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    '';
  if (configured) {
    return crypto.createHash('sha256').update(`ts-guest-hmac:${configured}`).digest();
  }
  if (cachedGuestSigningSecret) {
    return cachedGuestSigningSecret;
  }

  const keyFile = resolveGuestKeyFilePath();
  try {
    if (fs.existsSync(keyFile)) {
      const existingHex = fs.readFileSync(keyFile, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(existingHex)) {
        cachedGuestSigningSecret = Buffer.from(existingHex, 'hex');
        return cachedGuestSigningSecret;
      }
    }
  } catch {
    // Regenerate below if unreadable
  }

  const generated = crypto.randomBytes(32);
  try {
    fs.writeFileSync(keyFile, generated.toString('hex'), {encoding: 'utf8', mode: 0o600});
  } catch {
    // Keep in-memory fallback if read-only filesystem
  }
  cachedGuestSigningSecret = generated;
  return cachedGuestSigningSecret;
}

function parseCookieHeader(req: Request, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw || typeof raw !== 'string') return null;
  const pairs = raw.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(pair.slice(eqIdx + 1).trim());
      } catch {
        return pair.slice(eqIdx + 1).trim();
      }
    }
  }
  return null;
}

export function createSignedGuestToken(existingGuestId?: string): {guestId: string; token: string} {
  const guestId =
    existingGuestId && /^g_[a-f0-9]{24}$/.test(existingGuestId)
      ? existingGuestId
      : `g_${crypto.randomBytes(12).toString('hex')}`;
  const exp = Math.floor(Date.now() / 1000) + GUEST_TOKEN_TTL_SEC;
  const payload = `${guestId}.${exp}`;
  const sig = crypto
    .createHmac('sha256', getGuestSigningSecret())
    .update(payload)
    .digest('base64url');
  return {
    guestId,
    token: `gst.${payload}.${sig}`,
  };
}

export function verifySignedGuestToken(token: string | null | undefined): string | null {
  if (!token || typeof token !== 'string' || !token.startsWith('gst.')) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [, guestId, expStr, sig] = parts;
  if (!/^g_[a-f0-9]{24}$/.test(guestId)) return null;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return null;

  const expectedSig = crypto
    .createHmac('sha256', getGuestSigningSecret())
    .update(`${guestId}.${expStr}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  return guestId;
}

export function issueGuestSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `${GUEST_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${GUEST_TOKEN_TTL_SEC}`,
    'HttpOnly',
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string') return null;
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length >= 24 ? token : null;
}

export function getSecuritySummary(authenticated: boolean) {
  return {
    passcodeConfigured: true,
    envPasscodeEnforced: true,
    authenticated,
    activeSessionsCount: authenticated ? 1 : 0,
    blockedAttemptsCount: blockedRequestsCount,
  };
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://apis.google.com https://www.gstatic.com https://accounts.google.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https:",
      "media-src 'self' data: blob: https:",
      "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.cloudfunctions.net https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com wss:",
      "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com",
      "worker-src 'self' blob:",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  );
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.removeHeader('X-Powered-By');
  next();
}

function getAllowedHostSet(req: Request): Set<string> {
  const allowedHosts = new Set<string>();
  const forwardedHost =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase()
      : '';
  const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
  if (forwardedHost) allowedHosts.add(forwardedHost);
  if (hostHeader) allowedHosts.add(hostHeader);

  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    try {
      allowedHosts.add(new URL(appUrl).host.toLowerCase());
    } catch {
      // Ignore malformed APP_URL
    }
  }
  return allowedHosts;
}

export function originGuardMiddleware(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const originHeader = req.headers.origin;
  if (originHeader && typeof originHeader === 'string') {
    let originHost = '';
    try {
      originHost = new URL(originHeader).host.toLowerCase();
    } catch {
      blockedRequestsCount++;
      res.status(403).json({error: 'مصدر الطلب غير صالح.'});
      return;
    }

    const allowedHosts = getAllowedHostSet(req);
    if (allowedHosts.size > 0 && !allowedHosts.has(originHost)) {
      blockedRequestsCount++;
      res.status(403).json({error: 'تم رفض الطلب لحماية الموقع من المصادر الخارجية.'});
      return;
    }
    next();
    return;
  }

  // When Origin is omitted on cookie-authenticated mutations, enforce custom header CSRF protection
  const hasSessionCookie = Boolean(parseCookieHeader(req, GUEST_COOKIE_NAME));
  const hasCustomHeader = Boolean(req.headers['x-requested-with']);
  const hasBearer = Boolean(extractBearerToken(req));
  if (hasSessionCookie && !hasCustomHeader && !hasBearer) {
    blockedRequestsCount++;
    res.status(403).json({error: 'يلزم التحقق من مصدر الطلب.'});
    return;
  }

  next();
}

export function apiRateLimitMiddleware(maxRequests = 80, windowMs = 60_000) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path === '/health' || req.path === '/upload/chunk') {
      next();
      return;
    }

    const ip = getClientIp(req);
    const now = Date.now();
    const bucket = apiRateBuckets.get(ip);

    if (!bucket || bucket.resetAt <= now) {
      apiRateBuckets.set(ip, {count: 1, resetAt: now + windowMs});
      next();
      return;
    }

    if (bucket.count >= maxRequests) {
      blockedRequestsCount++;
      res.status(429).json({
        error: 'تم إرسال طلبات كثيرة جداً في وقت قصير. انتظر دقيقة وحاول مجدداً.',
      });
      return;
    }

    bucket.count++;
    next();
  };
}

export function createScopedRateLimiter(scope: string, maxRequests: number, windowMs = 60_000) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const googleUser = res.locals.googleUser as {uid?: string; email?: string} | undefined;
    if (
      scope === 'wa-link' &&
      typeof googleUser?.email === 'string' &&
      googleUser.email.trim().toLowerCase() === ADMIN_EMAIL
    ) {
      next();
      return;
    }

    const uid =
      googleUser?.uid ||
      (typeof res.locals.callerUid === 'string' ? res.locals.callerUid : undefined);
    const identity = uid ? `u:${uid}` : `ip:${getClientIp(req)}`;
    const key = `${scope}:${identity}`;
    const now = Date.now();
    const bucket = scopedRateBuckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      scopedRateBuckets.set(key, {count: 1, resetAt: now + windowMs});
      next();
      return;
    }

    if (bucket.count >= maxRequests) {
      blockedRequestsCount++;
      res.status(429).json({
        error: 'تجاوزت الحد المسموح لهذه العملية حالياً. انتظر لحظات وحاول مجدداً.',
      });
      return;
    }

    bucket.count++;
    next();
  };
}

export function getExistingGuestIdFromRequest(req: Request): string | null {
  const bearer = extractBearerToken(req);
  if (bearer?.startsWith('gst.')) {
    const verifiedBearer = verifySignedGuestToken(bearer);
    if (verifiedBearer) return verifiedBearer;
  }
  const cookieVal = parseCookieHeader(req, GUEST_COOKIE_NAME);
  return verifySignedGuestToken(cookieVal);
}

export async function resolveCallerIdentityMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req);

  // 1. Prefer verified Google Firebase ID token when present
  if (token && !token.startsWith('gst.') && token.includes('.')) {
    const googleUser = await verifyFirebaseIdToken(token);
    if (googleUser) {
      res.locals.googleUser = googleUser;
      res.locals.callerUid = googleUser.uid;
      next();
      return;
    }
    // Invalid or expired Google token -> let client refresh cleanly
    res.status(401).json({
      authExpired: true,
      error: 'انتهت جلسة حساب جوجل؛ يرجى إعادة المحاولة.',
    });
    return;
  }

  // 2. Cryptographically signed guest session token (in-memory Bearer)
  if (token && token.startsWith('gst.')) {
    const verifiedGuest = verifySignedGuestToken(token);
    if (verifiedGuest) {
      res.locals.callerUid = verifiedGuest;
      next();
      return;
    }
  }

  // 3. HttpOnly signed guest cookie (persists WhatsApp link & uploads across reloads)
  const cookieToken = parseCookieHeader(req, GUEST_COOKIE_NAME);
  const verifiedCookieGuest = verifySignedGuestToken(cookieToken);
  if (verifiedCookieGuest) {
    res.locals.callerUid = verifiedCookieGuest;
    next();
    return;
  }

  // 4. Reject unauthenticated/unsigned requests so workspace endpoints stay tenant-isolated
  blockedRequestsCount++;
  res.status(401).json({
    guestSessionRequired: true,
    error: 'انتهت جلسة العمل المؤقتة؛ جاري تجديد الجلسة تلقائياً.',
  });
}

export async function requireAuthMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req);
  if (token && !token.startsWith('gst.') && token.includes('.')) {
    const googleUser = await verifyFirebaseIdToken(token);
    if (googleUser) {
      res.locals.googleUser = googleUser;
      res.locals.callerUid = googleUser.uid;
      next();
      return;
    }
  }
  blockedRequestsCount++;
  res.status(401).json({
    authRequired: true,
    error: 'يلزم تسجيل الدخول بحساب جوجل لهذه العملية.',
  });
}

export const ADMIN_EMAIL = 'aaaassss2017z@gmail.com';
const VISITORS_FILE = path.resolve(os.tmpdir(), 'ts-malik-magal-visitors.json');
const MAX_GOOGLE_VISITORS = 300;
const MAX_GUEST_VISITORS = 120;

export interface ServerVisitorEntry {
  id: string;
  authType: 'google' | 'passcode' | 'guest';
  uid?: string;
  displayName: string;
  email: string;
  photoURL: string;
  deviceInfo: string;
  ipHint: string;
  visitCount: number;
  firstVisitAt: number;
  lastVisitAt: number;
  clientKey?: string;
}

let serverVisitorsCache: ServerVisitorEntry[] | null = null;

function loadServerVisitors(): ServerVisitorEntry[] {
  if (serverVisitorsCache) return serverVisitorsCache;
  try {
    if (fs.existsSync(VISITORS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(VISITORS_FILE, 'utf8'));
      if (Array.isArray(parsed)) {
        serverVisitorsCache = parsed.slice(0, MAX_GOOGLE_VISITORS + MAX_GUEST_VISITORS);
        return serverVisitorsCache;
      }
    }
  } catch {
    // Start fresh on parse error
  }
  serverVisitorsCache = [];
  return serverVisitorsCache;
}

function persistServerVisitors(list: ServerVisitorEntry[]): void {
  const googleEntries = list
    .filter((v) => v.authType === 'google')
    .sort((a, b) => b.lastVisitAt - a.lastVisitAt)
    .slice(0, MAX_GOOGLE_VISITORS);
  const guestEntries = list
    .filter((v) => v.authType !== 'google')
    .sort((a, b) => b.lastVisitAt - a.lastVisitAt)
    .slice(0, MAX_GUEST_VISITORS);

  serverVisitorsCache = [...googleEntries, ...guestEntries].sort(
    (a, b) => b.lastVisitAt - a.lastVisitAt,
  );
  try {
    fs.writeFileSync(VISITORS_FILE, JSON.stringify(serverVisitorsCache), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Ignore transient disk failures
  }
}

function maskIpAddress(rawIp: string): string {
  const clean = rawIp.replace(/^::ffff:/, '').trim();
  if (!clean || clean === 'unknown' || clean === '::1' || clean === '127.0.0.1') {
    return 'local';
  }
  const v4 = clean.split('.');
  if (v4.length === 4) {
    return `${v4[0]}.${v4[1]}.*.*`;
  }
  const v6 = clean.split(':').filter(Boolean);
  if (v6.length >= 2) {
    return `${v6[0]}:${v6[1]}::*`;
  }
  return 'web';
}

function summarizeUserAgent(uaRaw: string): string {
  const ua = uaRaw || '';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
    ? 'iOS'
    : /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/i.test(ua)
    ? 'Mac'
    : /Linux/i.test(ua)
    ? 'Linux'
    : 'Web';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/i.test(ua)
    ? 'Opera'
    : /Chrome\//i.test(ua) && !/Edg\//i.test(ua)
    ? 'Chrome'
    : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
    ? 'Safari'
    : /Firefox\//i.test(ua)
    ? 'Firefox'
    : 'Browser';
  return `${os} · ${browser}`.slice(0, 100);
}

export async function recordServerVisit(
  req: Request,
  body: {displayName?: unknown; photoURL?: unknown; clientVisitorId?: unknown},
): Promise<void> {
  const token = extractBearerToken(req);
  let authType: 'google' | 'guest' = 'guest';
  let googleUser: VerifiedGoogleUser | null = null;

  if (token && token.includes('.')) {
    googleUser = await verifyFirebaseIdToken(token);
    if (googleUser) {
      authType = 'google';
    }
  }

  const rawClientKey =
    typeof body.clientVisitorId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(body.clientVisitorId)
      ? body.clientVisitorId
      : '';

  const rawIp = getClientIp(req);
  const ipHint = maskIpAddress(rawIp);
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
  const deviceInfo = summarizeUserAgent(ua);
  const now = Date.now();

  const id =
    authType === 'google' && googleUser
      ? `g_${googleUser.uid}`
      : `v_${crypto
          .createHash('sha256')
          .update(rawClientKey ? `cid:${rawClientKey}|ip:${rawIp}` : `ip:${rawIp}|ua:${ua}`)
          .digest('hex')
          .slice(0, 18)}`;

  // Unauthenticated guests cannot spoof displayName or photoURL
  const rawName =
    authType === 'google' && typeof body.displayName === 'string'
      ? body.displayName.trim().slice(0, 120)
      : '';
  const rawPhoto =
    authType === 'google' &&
    typeof body.photoURL === 'string' &&
    VALID_HTTPS_URL_RE.test(body.photoURL.trim())
      ? body.photoURL.trim().slice(0, 500)
      : '';

  const list = [...loadServerVisitors()];

  let carriedVisits = 0;
  let carriedFirstVisit = now;
  if (authType === 'google' && rawClientKey) {
    const guestIdx = list.findIndex(
      (item) => item.authType !== 'google' && item.clientKey === rawClientKey,
    );
    if (guestIdx !== -1 && list[guestIdx].id !== id) {
      carriedVisits = Math.max(0, list[guestIdx].visitCount - 1);
      carriedFirstVisit = Math.min(carriedFirstVisit, list[guestIdx].firstVisitAt);
      list.splice(guestIdx, 1);
    }
  }

  const existingIdx = list.findIndex((item) => item.id === id);
  if (existingIdx !== -1) {
    const prev = list[existingIdx];
    const shouldIncrement = now - prev.lastVisitAt > 90_000 || prev.authType !== authType;
    list[existingIdx] = {
      ...prev,
      authType,
      uid: googleUser?.uid || prev.uid,
      displayName:
        authType === 'google'
          ? rawName || prev.displayName || googleUser?.email.split('@')[0] || 'مستخدم جوجل'
          : prev.displayName || `زائر (${deviceInfo})`,
      email: googleUser?.email || prev.email || '',
      photoURL: authType === 'google' ? rawPhoto || prev.photoURL || '' : '',
      deviceInfo,
      ipHint,
      visitCount: prev.visitCount + (shouldIncrement ? 1 : 0) + carriedVisits,
      firstVisitAt: Math.min(prev.firstVisitAt, carriedFirstVisit),
      lastVisitAt: now,
      clientKey: rawClientKey || prev.clientKey,
    };
  } else {
    list.unshift({
      id,
      authType,
      ...(googleUser?.uid ? {uid: googleUser.uid} : {}),
      displayName:
        authType === 'google'
          ? rawName || googleUser?.email.split('@')[0] || 'مستخدم جوجل'
          : `زائر (${deviceInfo})`,
      email: googleUser?.email || '',
      photoURL: rawPhoto,
      deviceInfo,
      ipHint,
      visitCount: 1 + carriedVisits,
      firstVisitAt: carriedFirstVisit,
      lastVisitAt: now,
      ...(rawClientKey ? {clientKey: rawClientKey} : {}),
    });
  }

  list.sort((a, b) => b.lastVisitAt - a.lastVisitAt);
  persistServerVisitors(list);
}

export function getServerVisitors(): ServerVisitorEntry[] {
  return [...loadServerVisitors()].sort((a, b) => b.lastVisitAt - a.lastVisitAt);
}

export function deleteServerVisitor(id: string): boolean {
  const list = loadServerVisitors();
  const next = list.filter((item) => item.id !== id);
  if (next.length === list.length) return false;
  persistServerVisitors(next);
  return true;
}

export async function requireAdminMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token || !token.includes('.')) {
    blockedRequestsCount++;
    res.status(403).json({error: 'هذه الصفحة مخصصة لحساب الإدارة فقط.'});
    return;
  }
  const googleUser = await verifyFirebaseIdToken(token);
  if (!googleUser || googleUser.email.trim().toLowerCase() !== ADMIN_EMAIL) {
    blockedRequestsCount++;
    res.status(403).json({error: 'هذه الصفحة مخصصة لحساب الإدارة فقط.'});
    return;
  }
  res.locals.googleUser = googleUser;
  next();
}
