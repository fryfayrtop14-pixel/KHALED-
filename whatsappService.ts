import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import webp from 'node-webpmux';
import {sendNativeSoundSticker} from './soundStickerService.ts';
import {ADMIN_EMAIL} from './securityService.ts';

export type WhatsAppLinkStatus = 'disconnected' | 'connecting' | 'qr' | 'connected';

export interface PairingQuotaInfo {
  used: number;
  limit: number;
  remaining: number;
  resetAt: number | null;
  unlimited?: boolean;
}

export interface WhatsAppSessionSnapshot {
  status: WhatsAppLinkStatus;
  qrDataUrl: string | null;
  pairingCode: string | null;
  connectedPhone: string | null;
  connectedName: string | null;
  lastError: string | null;
  pairingQuota: PairingQuotaInfo;
}

const VALID_UID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function resolveBaseAuthDir(): string {
  if (process.env.WA_AUTH_DIR?.trim()) {
    return path.resolve(process.env.WA_AUTH_DIR.trim());
  }
  const projectAuthDir = path.resolve(process.cwd(), '.wa-session-store');
  const tmpAuthDir = path.resolve(os.tmpdir(), 'whatsapp-sticker-studio-auth');

  try {
    fs.mkdirSync(projectAuthDir, {recursive: true, mode: 0o700});
    const probe = path.join(projectAuthDir, '.write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return projectAuthDir;
  } catch {
    fs.mkdirSync(tmpAuthDir, {recursive: true, mode: 0o700});
    return tmpAuthDir;
  }
}

const BASE_AUTH_DIR = resolveBaseAuthDir();
const PAIRING_QUOTA_FILE = path.join(BASE_AUTH_DIR, '.pairing-quota.json');
const MAX_PAIRING_CODES_PER_24H = 5;
const PAIRING_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
const logger = pino({
  level: 'warn',
  hooks: {
    logMethod(args, method, level) {
      if (level >= 50) {
        const first = args[0] as
          | {reasonNode?: {tag?: string; attrs?: {type?: string}}}
          | undefined;
        if (first?.reasonNode?.tag === 'conflict' && first?.reasonNode?.attrs?.type === 'replaced') {
          return;
        }
      }
      method.apply(this, args as Parameters<typeof method>);
    },
  },
});

function isAdminEmail(email?: string | null): boolean {
  return typeof email === 'string' && email.trim().toLowerCase() === ADMIN_EMAIL;
}

type PairingQuotaStore = Record<string, number[]>;
let pairingQuotaCache: PairingQuotaStore | null = null;

function loadPairingQuotaStore(): PairingQuotaStore {
  if (pairingQuotaCache) return pairingQuotaCache;
  try {
    if (fs.existsSync(PAIRING_QUOTA_FILE)) {
      const raw = fs.readFileSync(PAIRING_QUOTA_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const clean: PairingQuotaStore = {};
      for (const [k, v] of Object.entries(parsed || {})) {
        if (VALID_UID_RE.test(k) && Array.isArray(v)) {
          clean[k] = v.filter((ts): ts is number => typeof ts === 'number' && Number.isFinite(ts));
        }
      }
      pairingQuotaCache = clean;
      return clean;
    }
  } catch {
    // Fallback to empty quota store
  }
  pairingQuotaCache = {};
  return pairingQuotaCache;
}

function savePairingQuotaStore(store: PairingQuotaStore): void {
  try {
    fs.mkdirSync(BASE_AUTH_DIR, {recursive: true, mode: 0o700});
    const tmp = `${PAIRING_QUOTA_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store), {encoding: 'utf8', mode: 0o600});
    fs.renameSync(tmp, PAIRING_QUOTA_FILE);
  } catch {
    // Ignore non-fatal persistence errors
  }
}

function getPairingQuotaInfo(uid: string, unlimited = false): PairingQuotaInfo {
  const store = loadPairingQuotaStore();
  const now = Date.now();
  const cutoff = now - PAIRING_QUOTA_WINDOW_MS;
  const rawList = store[uid] || [];
  const active = rawList.filter((ts) => ts > cutoff).sort((a, b) => a - b);
  if (active.length !== rawList.length) {
    store[uid] = active;
    savePairingQuotaStore(store);
  }
  const used = active.length;
  if (unlimited) {
    return {
      used,
      limit: MAX_PAIRING_CODES_PER_24H,
      remaining: 9999,
      resetAt: null,
      unlimited: true,
    };
  }
  const remaining = Math.max(0, MAX_PAIRING_CODES_PER_24H - used);
  const resetAt = used >= MAX_PAIRING_CODES_PER_24H ? active[0] + PAIRING_QUOTA_WINDOW_MS : null;
  return {
    used,
    limit: MAX_PAIRING_CODES_PER_24H,
    remaining,
    resetAt,
  };
}

function recordPairingCodeIssued(uid: string): void {
  const store = loadPairingQuotaStore();
  const now = Date.now();
  const cutoff = now - PAIRING_QUOTA_WINDOW_MS;
  const active = (store[uid] || []).filter((ts) => ts > cutoff);
  active.push(now);
  store[uid] = active;
  savePairingQuotaStore(store);
}

function formatQuotaWaitArabic(resetAt: number | null): string {
  if (!resetAt) return '24 ساعة';
  const diffMs = Math.max(60_000, resetAt - Date.now());
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours} ساعة و${minutes} دقيقة`;
  if (hours > 0) return `${hours} ساعة`;
  return `${minutes} دقيقة`;
}

function assertValidUid(uid: string): string {
  const clean = typeof uid === 'string' ? uid.trim() : '';
  if (!VALID_UID_RE.test(clean)) {
    throw new Error('معرف المستخدم غير صالح.');
  }
  return clean;
}

function resolveUserAuthDir(uid: string): string {
  const safeUid = assertValidUid(uid);
  const resolved = path.resolve(BASE_AUTH_DIR, safeUid);
  if (!resolved.startsWith(BASE_AUTH_DIR + path.sep)) {
    throw new Error('مسار جلسة غير مسموح.');
  }
  return resolved;
}

// Legacy migration: if pre-isolation root creds.json has owner.json matching uid, move cleanly into <uid>/
function migrateLegacyAuthDirIfOwned(uid: string): void {
  try {
    const legacyCreds = path.join(BASE_AUTH_DIR, 'creds.json');
    const legacyOwnerFile = path.join(BASE_AUTH_DIR, 'owner.json');
    if (!fs.existsSync(legacyCreds) || !fs.existsSync(legacyOwnerFile)) return;
    const ownerParsed = JSON.parse(fs.readFileSync(legacyOwnerFile, 'utf8')) as {uid?: string};
    if (ownerParsed.uid !== uid) return;

    const userDir = resolveUserAuthDir(uid);
    if (fs.existsSync(path.join(userDir, 'creds.json'))) return;
    fs.mkdirSync(userDir, {recursive: true, mode: 0o700});

    for (const entry of fs.readdirSync(BASE_AUTH_DIR)) {
      if (!entry.endsWith('.json')) continue;
      const src = path.join(BASE_AUTH_DIR, entry);
      const dst = path.join(userDir, entry);
      if (fs.statSync(src).isFile()) {
        fs.renameSync(src, dst);
      }
    }
  } catch {
    // Ignore non-fatal legacy migration errors
  }
}

function getServerVaultSecretSeed(): string {
  const explicit = process.env.WA_SESSION_SECRET?.trim();
  if (explicit) return explicit;
  const geminiKey =
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim();
  if (geminiKey) return `srv:${geminiKey}`;
  return getLegacyPublicDerivedSecret();
}

let cachedLegacySecret: string | null = null;
function getLegacyPublicDerivedSecret(): string {
  if (cachedLegacySecret) return cachedLegacySecret;
  try {
    const baseDir = import.meta.dirname || process.cwd();
    const cfgPath = fs.existsSync(path.resolve(baseDir, 'firebase-applet-config.json'))
      ? path.resolve(baseDir, 'firebase-applet-config.json')
      : path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        appId?: string;
      };
      if (cfg.projectId) {
        cachedLegacySecret = `${cfg.projectId}:${cfg.appId || 'web'}:ts-malik-magal-wa-vault`;
        return cachedLegacySecret;
      }
    }
  } catch {
    // Fallback below
  }
  cachedLegacySecret = 'ts-malik-magal-wa-vault-default';
  return cachedLegacySecret;
}

function deriveVaultKeyV2(uid: string, salt: Buffer, secretSeed: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(secretSeed, 'utf8'),
      salt,
      Buffer.from(`ts-wa-vault-v2:${uid}`, 'utf8'),
      32,
    ),
  );
}

function deriveVaultKeyLegacyV1(uid: string): Buffer {
  return crypto.scryptSync(getLegacyPublicDerivedSecret(), `ts-wa-salt:${uid}`, 32);
}

interface WhatsAppUserContext {
  uid: string;
  isAdmin: boolean;
  authDir: string;
  sock: WASocket | null;
  status: WhatsAppLinkStatus;
  qrDataUrl: string | null;
  pairingCode: string | null;
  connectedJid: string | null;
  connectedPhone: string | null;
  connectedName: string | null;
  lastError: string | null;
  isConnectingLock: boolean;
  connectGeneration: number;
  connectInFlight: Promise<void> | null;
  manualDisconnect: boolean;
  activePairingPhone: string | null;
  pairingCodeRequested: boolean;
  pairingCodeIssuedAt: number | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempts: number;
  replacedBackoffUntil: number | null;
}

const userContexts = new Map<string, WhatsAppUserContext>();

let cachedBaileysVersion: {version: [number, number, number]; fetchedAt: number} | null = null;
async function getBaileysVersionCached(): Promise<[number, number, number] | undefined> {
  const now = Date.now();
  if (cachedBaileysVersion && now - cachedBaileysVersion.fetchedAt < 3 * 60 * 60 * 1000) {
    return cachedBaileysVersion.version;
  }

  // Prefer Baileys' schema-matched version first so protobufs match installed protococktail cleanly
  try {
    const res = await Promise.race([
      fetchLatestBaileysVersion(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    if (res && Array.isArray(res.version) && res.version.length === 3) {
      cachedBaileysVersion = {
        version: res.version as [number, number, number],
        fetchedAt: now,
      };
      return cachedBaileysVersion.version;
    }
  } catch {
    // Fall through to WA Web fallback below
  }

  try {
    const waWebRes = await Promise.race([
      fetchLatestWaWebVersion(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500)),
    ]);
    if (waWebRes && waWebRes.isLatest && Array.isArray(waWebRes.version) && waWebRes.version.length === 3) {
      cachedBaileysVersion = {
        version: waWebRes.version as [number, number, number],
        fetchedAt: now,
      };
      return cachedBaileysVersion.version;
    }
  } catch {
    // Fall back to cached or Baileys bundled default version
  }
  return cachedBaileysVersion?.version;
}

function mapPairingRequestError(err: unknown): string {
  const errObj = err as {data?: unknown; output?: {statusCode?: number}; message?: string} | undefined;
  const iqCode = typeof errObj?.data === 'number' ? errObj.data : errObj?.output?.statusCode;
  const msg = (errObj?.message || '').toLowerCase();

  if (iqCode === 429 || msg.includes('rate-overlimit') || msg.includes('too many')) {
    return 'خادم واتساب يقيّد حالياً طلبات كود الموبايل مؤقتاً على عنوان الاستضافة السحابية. يمكنك الربط فوراً عبر رمز QR بالأسفل (مرة واحدة فقط وسيظل محفوظاً بحسابك دائماً).';
  }
  if (iqCode === 400 || iqCode === 406 || msg.includes('bad-request') || msg.includes('not-acceptable')) {
    return 'تأكد من كتابة رقم الواتساب صحيحاً مع كود الدولة (مثال: 01016992853) ثم حاول مرة أخرى.';
  }
  if (iqCode === 408 || msg.includes('timed out')) {
    return 'انتهت مهلة الاتصال بخادم واتساب؛ اضغط «استخراج كود» للمحاولة مرة أخرى.';
  }
  return 'تعذر استخراج كود الربط حالياً؛ انتظر لحظة واضغط «استخراج كود» مرة أخرى.';
}

function getOrCreateContext(uid: string, email?: string | null): WhatsAppUserContext {
  const safeUid = assertValidUid(uid);
  migrateLegacyAuthDirIfOwned(safeUid);
  let ctx = userContexts.get(safeUid);
  if (!ctx) {
    ctx = {
      uid: safeUid,
      isAdmin: isAdminEmail(email),
      authDir: resolveUserAuthDir(safeUid),
      sock: null,
      status: 'disconnected',
      qrDataUrl: null,
      pairingCode: null,
      connectedJid: null,
      connectedPhone: null,
      connectedName: null,
      lastError: null,
      isConnectingLock: false,
      connectGeneration: 0,
      connectInFlight: null,
      manualDisconnect: false,
      activePairingPhone: null,
      pairingCodeRequested: false,
      pairingCodeIssuedAt: null,
      reconnectTimer: null,
      reconnectAttempts: 0,
      replacedBackoffUntil: null,
    };
    userContexts.set(safeUid, ctx);
  } else if (email !== undefined) {
    ctx.isAdmin = isAdminEmail(email);
  }
  return ctx;
}

function clearReconnectTimer(ctx: WhatsAppUserContext) {
  if (ctx.reconnectTimer) {
    clearTimeout(ctx.reconnectTimer);
    ctx.reconnectTimer = null;
  }
}

type MinimalCredsShape = {
  registered?: boolean;
  pairingCode?: string;
  account?: unknown;
  signalIdentities?: unknown[];
  me?: {id?: string; lid?: string; name?: string};
};

// Note: Baileys 7.2.2 sets creds.registered = true right after companion_finish BEFORE pair-success!
// Only treat credentials as truly linked once signed account / LID / signalIdentities exist.
function isCredsTrulyRegistered(creds: MinimalCredsShape | null | undefined): boolean {
  if (!creds) return false;
  if (creds.account && creds.me?.id) return true;
  if (creds.me?.id && creds.me?.lid) return true;
  if (Array.isArray(creds.signalIdentities) && creds.signalIdentities.length > 0 && creds.me?.id) {
    return true;
  }
  return false;
}

function isCredsPendingPairingFinish(creds: MinimalCredsShape | null | undefined): boolean {
  if (!creds || isCredsTrulyRegistered(creds)) return false;
  return Boolean(creds.pairingCode && creds.registered);
}

function hasRegisteredSavedCreds(ctx: WhatsAppUserContext): boolean {
  try {
    const credsPath = path.join(ctx.authDir, 'creds.json');
    if (!fs.existsSync(credsPath)) return false;
    const raw = fs.readFileSync(credsPath, 'utf8');
    const parsed = JSON.parse(raw) as MinimalCredsShape;
    return isCredsTrulyRegistered(parsed);
  } catch {
    return false;
  }
}

export function getWhatsAppSessionSnapshot(
  uid: string,
  email?: string | null,
): WhatsAppSessionSnapshot {
  const ctx = getOrCreateContext(uid, email);
  return {
    status: ctx.status,
    qrDataUrl: ctx.qrDataUrl,
    pairingCode: ctx.pairingCode,
    connectedPhone: ctx.connectedPhone,
    connectedName: ctx.connectedName,
    lastError: ctx.lastError,
    pairingQuota: getPairingQuotaInfo(ctx.uid, ctx.isAdmin),
  };
}

function resetMemoryState(ctx: WhatsAppUserContext, keepError = false) {
  ctx.status = 'disconnected';
  ctx.qrDataUrl = null;
  ctx.pairingCode = null;
  ctx.connectedJid = null;
  ctx.connectedPhone = null;
  ctx.connectedName = null;
  ctx.activePairingPhone = null;
  ctx.pairingCodeRequested = false;
  ctx.pairingCodeIssuedAt = null;
  if (!keepError) {
    ctx.lastError = null;
  }
}

async function wipeAuthDir(ctx: WhatsAppUserContext) {
  try {
    if (fs.existsSync(ctx.authDir)) {
      await fs.promises.rm(ctx.authDir, {recursive: true, force: true});
    }
  } catch {
    // Ignore cleanup failures
  }
}

function closeCurrentSocket(ctx: WhatsAppUserContext) {
  const oldSock = ctx.sock;
  ctx.sock = null;
  if (oldSock) {
    try {
      oldSock.ev.removeAllListeners('connection.update');
      oldSock.ev.removeAllListeners('creds.update');
    } catch {
      // Ignore listener cleanup errors
    }
    try {
      oldSock.end(undefined);
    } catch {
      // Ignore close errors
    }
  }
}

function buildWhatsAppExif(packName: string, author: string): Buffer {
  const json = {
    'sticker-pack-id': 'com.stickerwats.pack',
    'sticker-pack-name': packName,
    'sticker-pack-publisher': author,
    emojis: ['✨'],
  };
  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8');
  const exif = Buffer.concat([exifAttr, jsonBuffer]);
  exif.writeUIntLE(jsonBuffer.length, 14, 4);
  return exif;
}

function hasWebpExifChunk(webpBuffer: Buffer): boolean {
  if (webpBuffer.length < 16) return false;
  if (webpBuffer.subarray(0, 4).toString('ascii') !== 'RIFF') return false;
  if (webpBuffer.subarray(8, 12).toString('ascii') !== 'WEBP') return false;
  let offset = 12;
  while (offset + 8 <= webpBuffer.length) {
    const chunkId = webpBuffer.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = webpBuffer.readUInt32LE(offset + 4);
    if (chunkId === 'EXIF' && chunkSize >= 22) {
      return true;
    }
    const nextOffset = offset + 8 + chunkSize + (chunkSize & 1);
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }
  return false;
}

function isAnimatedWebpBuffer(webpBuffer: Buffer): boolean {
  if (webpBuffer.length < 30) return false;
  if (webpBuffer.subarray(0, 4).toString('ascii') !== 'RIFF') return false;
  if (webpBuffer.subarray(8, 12).toString('ascii') !== 'WEBP') return false;
  if (webpBuffer.subarray(12, 16).toString('ascii') === 'VP8X') {
    return (webpBuffer[20] & 0x02) !== 0;
  }
  return false;
}

export async function addStickerExif(webpBuffer: Buffer): Promise<Buffer> {
  if (hasWebpExifChunk(webpBuffer)) {
    return webpBuffer;
  }
  try {
    const img = new webp.Image();
    await img.load(webpBuffer);
    img.exif = buildWhatsAppExif('TS ملك مجال', 'TS ملك مجال');
    const saved = (await img.save(null)) as Buffer;
    if (saved.length <= 500 * 1024) {
      return saved;
    }
    return webpBuffer;
  } catch {
    return webpBuffer;
  }
}

async function createAndBindSocket(
  ctx: WhatsAppUserContext,
  pairingPhone?: string,
  expectedGen?: number,
): Promise<void> {
  const myGen = expectedGen ?? ctx.connectGeneration;
  if (ctx.connectInFlight) {
    try {
      await ctx.connectInFlight;
    } catch {
      // Ignore prior attempt failure
    }
    if (ctx.connectGeneration !== myGen || ctx.manualDisconnect) {
      return;
    }
  }
  if (ctx.isConnectingLock) return;

  const run = (async () => {
    ctx.isConnectingLock = true;
    clearReconnectTimer(ctx);

    try {
      closeCurrentSocket(ctx);
      fs.mkdirSync(ctx.authDir, {recursive: true, mode: 0o700});

      const {state, saveCreds} = await useMultiFileAuthState(ctx.authDir);
      if (ctx.connectGeneration !== myGen || ctx.manualDisconnect) return;

      const preRegistered = isCredsTrulyRegistered(state.creds);
      if (preRegistered && state.creds.me?.id) {
        const preNormalized = jidNormalizedUser(state.creds.me.id);
        ctx.connectedJid = preNormalized;
        ctx.connectedPhone = preNormalized.split('@')[0];
        ctx.connectedName = state.creds.me.name || ctx.connectedName;
      }

      ctx.status = 'connecting';
      ctx.qrDataUrl = null;
      ctx.pairingCode = null;
      ctx.lastError = null;
      ctx.activePairingPhone = pairingPhone || null;
      ctx.pairingCodeRequested = false;
      ctx.pairingCodeIssuedAt = null;

      const version = await getBaileysVersionCached();
      if (ctx.connectGeneration !== myGen || ctx.manualDisconnect) return;

      const socket = makeWASocket({
        ...(version ? {version} : {}),
        logger,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, logger),
        },
        browser: Browsers.macOS('Chrome'),
        markOnlineOnConnect: true,
        syncFullHistory: false,
        keepAliveIntervalMs: 25_000,
        connectTimeoutMs: 30_000,
      });

      ctx.sock = socket;
      let credsSaveChain: Promise<void> = Promise.resolve();
      let loggedCompanionFinish = false;
      let loggedPairSuccessCreds = false;

      socket.ev.on('creds.update', () => {
        if (!loggedCompanionFinish && state.creds.registered && !state.creds.account) {
          loggedCompanionFinish = true;
          console.info(`[wa-pairing] companion_finish persisted for uid=${ctx.uid}`);
        }
        if (!loggedPairSuccessCreds && state.creds.account) {
          loggedPairSuccessCreds = true;
          console.info(`[wa-pairing] pair-success account persisted for uid=${ctx.uid}`);
        }
        credsSaveChain = credsSaveChain
          .then(() => saveCreds())
          .catch((saveErr) => {
            console.warn('[wa-creds] saveCreds failed:', saveErr instanceof Error ? saveErr.message : saveErr);
          });
      });

      socket.ev.on('connection.update', async (update) => {
        if (ctx.sock !== socket || ctx.connectGeneration !== myGen) return;

        const {connection, lastDisconnect, qr, isNewLogin} = update;
        if (isNewLogin) {
          console.info(`[wa-pairing] isNewLogin=true received for uid=${ctx.uid}`);
        }

        if (qr) {
          try {
            ctx.qrDataUrl = await QRCode.toDataURL(qr, {
              width: 280,
              margin: 2,
              color: {dark: '#0f172a', light: '#ffffff'},
            });
            ctx.status = 'qr';
          } catch {
            // Ignore QR render errors
          }

          if (
            ctx.activePairingPhone &&
            !ctx.pairingCodeRequested &&
            !isCredsTrulyRegistered(state.creds) &&
            !isCredsPendingPairingFinish(state.creds)
          ) {
            ctx.pairingCodeRequested = true;
            const targetPhone = ctx.activePairingPhone;
            setTimeout(async () => {
              if (
                ctx.sock !== socket ||
                ctx.connectGeneration !== myGen ||
                ctx.manualDisconnect ||
                isCredsTrulyRegistered(state.creds)
              ) {
                return;
              }
              try {
                const code = await socket.requestPairingCode(targetPhone);
                if (ctx.sock !== socket || ctx.connectGeneration !== myGen || ctx.manualDisconnect) {
                  return;
                }
                await credsSaveChain;
                ctx.pairingCode = code;
                ctx.pairingCodeIssuedAt = Date.now();
                if (!ctx.isAdmin) {
                  recordPairingCodeIssued(ctx.uid);
                }
                ctx.lastError = null;
                ctx.status = 'qr';
                console.info(
                  `[wa-pairing] code issued for uid=${ctx.uid} version=${version?.join('.') || 'default'}`,
                );
              } catch (pairErr) {
                const errObj = pairErr as {data?: unknown; output?: {statusCode?: number}; message?: string} | undefined;
                console.warn(
                  '[wa-pairing] requestPairingCode failed:',
                  errObj?.data ?? errObj?.output?.statusCode ?? 'unknown',
                  errObj?.message || '',
                );
                if (ctx.sock === socket && ctx.connectGeneration === myGen) {
                  ctx.lastError = mapPairingRequestError(pairErr);
                }
              }
            }, 650);
          }
        }

        if (connection === 'open') {
          ctx.reconnectAttempts = 0;
          ctx.replacedBackoffUntil = null;
          await credsSaveChain;
          const rawId = socket.user?.id || '';
          const normalized = rawId ? jidNormalizedUser(rawId) : null;
          ctx.connectedJid = normalized;
          ctx.connectedPhone = normalized ? normalized.split('@')[0] : null;
          ctx.connectedName = socket.user?.name || null;
          ctx.qrDataUrl = null;
          ctx.pairingCode = null;
          ctx.activePairingPhone = null;
          ctx.lastError = null;
          ctx.status = 'connected';
          console.info(`[wa-connection] open for uid=${ctx.uid} phone=${ctx.connectedPhone || 'unknown'}`);
        }

        if (connection === 'close') {
          await credsSaveChain;
          const errObj = lastDisconnect?.error as
            | {output?: {statusCode?: number}; data?: unknown; message?: string; stack?: string}
            | undefined;
          const statusCode = errObj?.output?.statusCode;

          if (ctx.manualDisconnect) {
            resetMemoryState(ctx, false);
            return;
          }

          const wasRegistered = isCredsTrulyRegistered(state.creds) || hasRegisteredSavedCreds(ctx);
          const pendingPairingFinish = isCredsPendingPairingFinish(state.creds);
          const hadIssuedPairingCode = Boolean(ctx.pairingCode);
          const pairingPhoneInProgress = ctx.activePairingPhone;

          const errMsg = typeof errObj?.message === 'string' ? errObj.message : '';
          const isReplacedConflict =
            statusCode === DisconnectReason.connectionReplaced ||
            statusCode === 440 ||
            /conflict/i.test(errMsg);

          if (isReplacedConflict) {
            ctx.sock = null;
            clearReconnectTimer(ctx);
            ctx.reconnectAttempts = 0;
            ctx.replacedBackoffUntil = Date.now() + 90_000;
            ctx.status = 'disconnected';
            ctx.qrDataUrl = null;
            ctx.pairingCode = null;
            ctx.pairingCodeIssuedAt = null;
            ctx.activePairingPhone = null;
            ctx.lastError =
              'تم استبدال اتصال واتساب بجلسة أخرى لنفس الحساب. تم إيقاف إعادة الاتصال التلقائي مؤقتاً؛ اضغط «ربط واتساب» لإعادة التفعيل هنا.';
            console.info(
              `[wa-connection] replaced (440) for uid=${ctx.uid}; pausing auto-reconnect for 90s`,
            );
            return;
          }

          console.warn(
            '[wa-connection] closed:',
            `uid=${ctx.uid}`,
            `code=${statusCode ?? 'no-code'}`,
            wasRegistered ? 'registered' : pendingPairingFinish ? 'pending_pair_success' : 'unregistered',
            errMsg,
          );

          if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
            ctx.sock = null;
            ctx.reconnectAttempts = 0;
            ctx.replacedBackoffUntil = null;
            await wipeAuthDir(ctx);
            resetMemoryState(ctx, false);
            if (wasRegistered) {
              ctx.lastError = 'تم إلغاء الربط من تطبيق واتساب على الهاتف. يمكنك إعادة الربط في أي وقت.';
            } else if (pairingPhoneInProgress && !hadIssuedPairingCode) {
              ctx.lastError =
                'تعذر استخراج كود الربط حالياً. تأكد من الرقم مع كود الدولة (مثال: 01016992853) وحاول مرة أخرى.';
            } else if (pairingPhoneInProgress || pendingPairingFinish) {
              ctx.lastError =
                'لم يكتمل الربط بالكود في واتساب. تأكد أن الأجهزة المرتبطة أقل من 4 وأدخل الكود خلال 60 ثانية ثم حاول مجدداً أو استخدم رمز QR.';
            } else {
              ctx.lastError = 'تعذر إتمام ربط واتساب. اضغط للمحاولة مرة أخرى.';
            }
            return;
          }

          // Reconnect immediately on 515 restartRequired, registered sessions, or mid-pairing resume
          if (statusCode === DisconnectReason.restartRequired || wasRegistered || pendingPairingFinish) {
            ctx.sock = null;
            ctx.qrDataUrl = null;
            if (wasRegistered) {
              ctx.status = 'connecting';
              ctx.pairingCode = null;
              ctx.pairingCodeIssuedAt = null;
              if (state.creds.me?.id) {
                const savedJid = jidNormalizedUser(state.creds.me.id);
                ctx.connectedJid = savedJid;
                ctx.connectedPhone = savedJid.split('@')[0];
                ctx.connectedName = state.creds.me.name || ctx.connectedName;
              }
            } else if (pendingPairingFinish) {
              // Keep pairing flow visible without faking a linked phone until pair-success completes
              ctx.status = 'qr';
              ctx.connectedJid = null;
              ctx.connectedPhone = null;
            } else {
              ctx.status = 'connecting';
              ctx.pairingCode = null;
              ctx.pairingCodeIssuedAt = null;
            }
            const retryPairingPhone =
              !wasRegistered && !pendingPairingFinish && pairingPhoneInProgress && !hadIssuedPairingCode && !ctx.lastError
                ? pairingPhoneInProgress
                : undefined;
            const isRestartRequired = statusCode === DisconnectReason.restartRequired;
            const delayMs = isRestartRequired
              ? 150
              : Math.min(15_000, 1200 * Math.pow(1.6, Math.min(ctx.reconnectAttempts, 5)));
            if (!isRestartRequired) {
              ctx.reconnectAttempts += 1;
            }
            clearReconnectTimer(ctx);
            ctx.reconnectTimer = setTimeout(() => {
              ctx.reconnectTimer = null;
              if (ctx.connectGeneration === myGen && !ctx.manualDisconnect) {
                void createAndBindSocket(ctx, retryPairingPhone, myGen);
              }
            }, delayMs);
            return;
          }

          ctx.sock = null;
          resetMemoryState(ctx, true);
          if (statusCode === DisconnectReason.timedOut) {
            ctx.lastError = hadIssuedPairingCode
              ? 'انتهت مهلة كود الربط. اضغط «استخراج كود» لطلب كود جديد أو اربط برمز QR.'
              : 'انتهت مهلة المسح. اضغط ربط واتساب للمحاولة مرة أخرى.';
          } else if (!ctx.lastError) {
            ctx.lastError = 'انقطع الاتصال بواتساب قبل إتمام الربط. حاول مرة أخرى.';
          }
        }
      });
    } catch {
      if (ctx.connectGeneration !== myGen) return;
      if (hasRegisteredSavedCreds(ctx) && !ctx.manualDisconnect) {
        ctx.status = 'connecting';
        const delayMs = Math.min(15_000, 2000 * Math.max(1, ctx.reconnectAttempts));
        ctx.reconnectAttempts += 1;
        clearReconnectTimer(ctx);
        ctx.reconnectTimer = setTimeout(() => {
          ctx.reconnectTimer = null;
          if (ctx.connectGeneration === myGen && !ctx.manualDisconnect) {
            void createAndBindSocket(ctx, undefined, myGen);
          }
        }, delayMs);
      } else {
        resetMemoryState(ctx, true);
        ctx.lastError = 'تعذر بدء جلسة الربط مع واتساب.';
      }
    } finally {
      ctx.isConnectingLock = false;
      ctx.connectInFlight = null;
    }
  })();

  ctx.connectInFlight = run;
  await run;
}

export function autoResumeWhatsAppIfSaved(uid: string): void {
  const ctx = getOrCreateContext(uid);
  if (ctx.manualDisconnect || ctx.isConnectingLock || ctx.reconnectTimer) return;
  if (ctx.replacedBackoffUntil && Date.now() < ctx.replacedBackoffUntil) return;
  if ((ctx.status === 'connected' || ctx.status === 'connecting') && ctx.sock) return;
  if (hasRegisteredSavedCreds(ctx)) {
    ctx.replacedBackoffUntil = null;
    void createAndBindSocket(ctx, undefined, ctx.connectGeneration);
  }
}

export async function migrateGuestAuthIfNeeded(
  targetUid: string,
  guestUid: string | null | undefined,
): Promise<boolean> {
  if (!guestUid || !VALID_UID_RE.test(guestUid) || targetUid === guestUid) {
    return false;
  }
  const targetCtx = getOrCreateContext(targetUid);
  if (
    targetCtx.manualDisconnect ||
    isLinkedWhatsAppReady(targetUid) ||
    hasRegisteredSavedCreds(targetCtx)
  ) {
    return false;
  }

  const guestCtx = getOrCreateContext(guestUid);
  if (!hasRegisteredSavedCreds(guestCtx)) {
    return false;
  }

  try {
    guestCtx.connectGeneration += 1;
    guestCtx.manualDisconnect = true;
    clearReconnectTimer(guestCtx);
    closeCurrentSocket(guestCtx);

    fs.mkdirSync(targetCtx.authDir, {recursive: true, mode: 0o700});
    const entries = fs
      .readdirSync(guestCtx.authDir)
      .filter((name) => name.endsWith('.json') && name !== 'owner.json' && !name.startsWith('.'));

    for (const name of entries) {
      const src = path.resolve(guestCtx.authDir, name);
      const dst = path.resolve(targetCtx.authDir, name);
      if (src.startsWith(guestCtx.authDir + path.sep) && dst.startsWith(targetCtx.authDir + path.sep)) {
        fs.copyFileSync(src, dst);
      }
    }

    await wipeAuthDir(guestCtx);
    resetMemoryState(guestCtx, false);

    targetCtx.manualDisconnect = false;
    void createAndBindSocket(targetCtx, undefined, targetCtx.connectGeneration);
    return true;
  } catch {
    return false;
  }
}

export function exportEncryptedWhatsAppVault(uid: string): {
  encryptedVault: string;
  connectedPhone: string;
  connectedName: string;
  vaultHash: string;
} | null {
  const ctx = getOrCreateContext(uid);
  if (!hasRegisteredSavedCreds(ctx)) return null;

  const entries = fs
    .readdirSync(ctx.authDir)
    .filter((name) => name.endsWith('.json') && name !== 'owner.json' && !name.startsWith('.'));

  const priority = (name: string) => {
    if (name === 'creds.json') return 0;
    if (name.startsWith('app-state-sync-key-')) return 1;
    if (name.startsWith('app-state-sync-version-')) return 2;
    if (name.startsWith('device-list-')) return 3;
    if (name.startsWith('session-')) return 4;
    if (name.startsWith('pre-key-')) return 5;
    return 6;
  };
  entries.sort((a, b) => priority(a) - priority(b));

  const files: Record<string, string> = {};
  for (const name of entries) {
    try {
      files[name] = fs.readFileSync(path.join(ctx.authDir, name), 'utf8');
    } catch {
      // Skip unreadable files
    }
  }
  if (!files['creds.json']) return null;

  const secretSeed = getServerVaultSecretSeed();
  const encryptFilesMap = (mapObj: Record<string, string>) => {
    const payloadJson = JSON.stringify({v: 2, uid: ctx.uid, files: mapObj});
    const gz = zlib.gzipSync(Buffer.from(payloadJson, 'utf8'), {level: 9});
    const salt = crypto.randomBytes(16);
    const key = deriveVaultKeyV2(ctx.uid, salt, secretSeed);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`ts-wa-vault:${ctx.uid}`, 'utf8'));
    const enc = Buffer.concat([cipher.update(gz), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v2:${salt.toString('base64')}:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
  };

  let encryptedVault = encryptFilesMap(files);
  if (encryptedVault.length > 650_000) {
    const trimmedNames = Object.keys(files).filter(
      (n) => n !== 'creds.json' && !n.startsWith('app-state-sync-key-'),
    );
    while (encryptedVault.length > 650_000 && trimmedNames.length > 0) {
      const drop = trimmedNames.pop()!;
      delete files[drop];
      encryptedVault = encryptFilesMap(files);
    }
  }
  if (encryptedVault.length > 680_000) {
    return null;
  }

  const vaultHash = crypto
    .createHash('sha256')
    .update(files['creds.json'] + ':' + Object.keys(files).length)
    .digest('hex')
    .slice(0, 32);

  return {
    encryptedVault,
    connectedPhone: ctx.connectedPhone || '',
    connectedName: ctx.connectedName || '',
    vaultHash,
  };
}

function decryptVaultPayload(
  uid: string,
  encryptedVault: string,
): {uid?: string; files?: Record<string, string>} {
  if (encryptedVault.startsWith('v2:')) {
    const parts = encryptedVault.split(':');
    if (parts.length !== 5) {
      throw new Error('تنسيق الجلسة المحفوظة غير صالح.');
    }
    const salt = Buffer.from(parts[1], 'base64');
    const iv = Buffer.from(parts[2], 'base64');
    const tag = Buffer.from(parts[3], 'base64');
    const ciphertext = Buffer.from(parts[4], 'base64');
    const candidateSeeds = Array.from(
      new Set([getServerVaultSecretSeed(), getLegacyPublicDerivedSecret()]),
    );
    let decrypted: Buffer | null = null;
    for (const seed of candidateSeeds) {
      try {
        const key = deriveVaultKeyV2(uid, salt, seed);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(Buffer.from(`ts-wa-vault:${uid}`, 'utf8'));
        decipher.setAuthTag(tag);
        decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        break;
      } catch {
        // Try next candidate seed
      }
    }
    if (!decrypted) {
      throw new Error('تعذر فك تشفير جلسة واتساب المحفوظة.');
    }
    return JSON.parse(zlib.gunzipSync(decrypted).toString('utf8')) as {
      uid?: string;
      files?: Record<string, string>;
    };
  }

  if (encryptedVault.startsWith('v1:')) {
    const parts = encryptedVault.split(':');
    if (parts.length !== 4) {
      throw new Error('تنسيق الجلسة المحفوظة غير صالح.');
    }
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    const key = deriveVaultKeyLegacyV1(uid);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const gz = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(zlib.gunzipSync(gz).toString('utf8')) as {
      uid?: string;
      files?: Record<string, string>;
    };
  }

  throw new Error('بيانات جلسة واتساب المحفوظة غير صالحة.');
}

export async function restoreEncryptedWhatsAppVault(
  uid: string,
  encryptedVault: string,
  email?: string | null,
): Promise<WhatsAppSessionSnapshot> {
  const ctx = getOrCreateContext(uid, email);
  if (typeof encryptedVault !== 'string' || encryptedVault.length > 700_000) {
    throw new Error('بيانات جلسة واتساب المحفوظة غير صالحة.');
  }

  if (isLinkedWhatsAppReady(ctx.uid)) {
    return getWhatsAppSessionSnapshot(ctx.uid, email);
  }

  const parsed = decryptVaultPayload(ctx.uid, encryptedVault);
  if (!parsed || parsed.uid !== ctx.uid || !parsed.files || typeof parsed.files['creds.json'] !== 'string') {
    throw new Error('تعذر مطابقة الجلسة المحفوظة مع هذا الحساب.');
  }

  ctx.connectGeneration += 1;
  const targetGen = ctx.connectGeneration;
  ctx.manualDisconnect = true;
  clearReconnectTimer(ctx);
  closeCurrentSocket(ctx);
  if (ctx.connectInFlight) {
    try {
      await ctx.connectInFlight;
    } catch {
      // Ignore prior connect failure
    }
  }
  if (ctx.connectGeneration !== targetGen) {
    return getWhatsAppSessionSnapshot(ctx.uid, email);
  }

  await wipeAuthDir(ctx);
  resetMemoryState(ctx, false);

  fs.mkdirSync(ctx.authDir, {recursive: true, mode: 0o700});
  for (const [name, content] of Object.entries(parsed.files)) {
    const safeName = path.basename(name);
    if (!safeName.endsWith('.json') || safeName === 'owner.json' || typeof content !== 'string') {
      continue;
    }
    const dest = path.resolve(ctx.authDir, safeName);
    if (!dest.startsWith(ctx.authDir + path.sep)) continue;
    fs.writeFileSync(dest, content, {encoding: 'utf8', mode: 0o600});
  }

  ctx.manualDisconnect = false;
  ctx.replacedBackoffUntil = null;
  await createAndBindSocket(ctx, undefined, targetGen);
  return getWhatsAppSessionSnapshot(ctx.uid, email);
}

export async function startWhatsAppLink(
  uid: string,
  pairingPhone?: string,
  email?: string | null,
): Promise<WhatsAppSessionSnapshot> {
  const ctx = getOrCreateContext(uid, email);
  ctx.replacedBackoffUntil = null;

  if (ctx.status === 'connected' && ctx.sock) {
    return getWhatsAppSessionSnapshot(ctx.uid, email);
  }

  if (!pairingPhone && !ctx.manualDisconnect && hasRegisteredSavedCreds(ctx)) {
    ctx.manualDisconnect = false;
    if (ctx.status === 'disconnected' && !ctx.isConnectingLock) {
      await createAndBindSocket(ctx, undefined, ctx.connectGeneration);
    }
    return getWhatsAppSessionSnapshot(ctx.uid, email);
  }

  if (pairingPhone) {
    const codeReuseWindowMs = ctx.isAdmin ? 5_000 : 20_000;
    if (
      ctx.sock &&
      ctx.status === 'qr' &&
      ctx.activePairingPhone === pairingPhone &&
      ctx.pairingCode &&
      ctx.pairingCodeIssuedAt &&
      Date.now() - ctx.pairingCodeIssuedAt < codeReuseWindowMs &&
      !ctx.lastError
    ) {
      return getWhatsAppSessionSnapshot(ctx.uid, email);
    }
    const quota = getPairingQuotaInfo(ctx.uid, ctx.isAdmin);
    if (!quota.unlimited && quota.remaining <= 0) {
      ctx.lastError = `استنفدت الحد الأقصى (${quota.limit} أكواد كل 24 ساعة) لحماية حسابك. يمكنك طلب كود جديد بعد ${formatQuotaWaitArabic(quota.resetAt)}.`;
      return getWhatsAppSessionSnapshot(ctx.uid, email);
    }
    ctx.connectGeneration += 1;
    const targetGen = ctx.connectGeneration;
    ctx.manualDisconnect = true;
    clearReconnectTimer(ctx);
    closeCurrentSocket(ctx);
    if (ctx.connectInFlight) {
      try {
        await ctx.connectInFlight;
      } catch {
        // Ignore prior attempt failure
      }
    }
    if (ctx.connectGeneration !== targetGen) {
      return getWhatsAppSessionSnapshot(ctx.uid, email);
    }
    await wipeAuthDir(ctx);
    resetMemoryState(ctx, false);
    ctx.manualDisconnect = false;
    await createAndBindSocket(ctx, pairingPhone, targetGen);
    return getWhatsAppSessionSnapshot(ctx.uid, email);
  }

  if ((ctx.status === 'qr' || ctx.status === 'connecting') && ctx.sock && !ctx.activePairingPhone) {
    return getWhatsAppSessionSnapshot(ctx.uid, email);
  }

  ctx.connectGeneration += 1;
  const targetGen = ctx.connectGeneration;
  ctx.manualDisconnect = true;
  clearReconnectTimer(ctx);
  closeCurrentSocket(ctx);
  if (ctx.connectInFlight) {
    try {
      await ctx.connectInFlight;
    } catch {
      // Ignore prior attempt failure
    }
  }
  if (ctx.connectGeneration !== targetGen) {
    return getWhatsAppSessionSnapshot(ctx.uid, email);
  }
  await wipeAuthDir(ctx);
  resetMemoryState(ctx, false);
  ctx.manualDisconnect = false;
  await createAndBindSocket(ctx, undefined, targetGen);
  return getWhatsAppSessionSnapshot(ctx.uid, email);
}

export async function disconnectWhatsAppLink(
  uid: string,
  email?: string | null,
): Promise<WhatsAppSessionSnapshot> {
  const ctx = getOrCreateContext(uid, email);
  ctx.connectGeneration += 1;
  ctx.manualDisconnect = true;
  clearReconnectTimer(ctx);
  ctx.reconnectAttempts = 0;
  ctx.replacedBackoffUntil = null;
  if (ctx.sock) {
    try {
      await ctx.sock.logout();
    } catch {
      // Ignore logout errors
    }
  }
  closeCurrentSocket(ctx);
  if (ctx.connectInFlight) {
    try {
      await ctx.connectInFlight;
    } catch {
      // Ignore in-flight failure
    }
  }
  await wipeAuthDir(ctx);
  resetMemoryState(ctx, false);
  return getWhatsAppSessionSnapshot(ctx.uid, email);
}

export async function initWhatsAppIfPreviouslyLinked(): Promise<void> {
  try {
    if (!fs.existsSync(BASE_AUTH_DIR)) return;
    const entries = fs.readdirSync(BASE_AUTH_DIR, {withFileTypes: true});
    for (const entry of entries) {
      if (!entry.isDirectory() || !VALID_UID_RE.test(entry.name)) continue;
      const ctx = getOrCreateContext(entry.name);
      if (hasRegisteredSavedCreds(ctx)) {
        void createAndBindSocket(ctx, undefined, ctx.connectGeneration);
      }
    }
  } catch {
    // Ignore boot auto-resume errors
  }
}

export function isLinkedWhatsAppReady(uid: string): boolean {
  const ctx = userContexts.get(uid);
  return Boolean(ctx && ctx.status === 'connected' && ctx.sock !== null && ctx.connectedJid !== null);
}

export async function ensureWhatsAppConnected(uid: string, waitMs = 7000): Promise<boolean> {
  const ctx = getOrCreateContext(uid);
  if (isLinkedWhatsAppReady(ctx.uid)) {
    return true;
  }
  if (ctx.manualDisconnect) {
    return false;
  }

  const hasSavedCreds = hasRegisteredSavedCreds(ctx);
  if (ctx.status === 'disconnected') {
    if (!hasSavedCreds) {
      return false;
    }
    void createAndBindSocket(ctx);
  }

  const deadline = Date.now() + Math.max(500, waitMs);
  while (Date.now() < deadline) {
    if (isLinkedWhatsAppReady(ctx.uid)) {
      return true;
    }
    if (ctx.status === 'qr') {
      return false;
    }
    if (ctx.status === 'disconnected' && ctx.lastError) {
      return false;
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  return isLinkedWhatsAppReady(ctx.uid);
}

async function sendMessageWithTimeout<T>(promise: Promise<T>, ms = 25_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('انتهت مهلة الإرسال إلى واتساب؛ يرجى المحاولة مرة أخرى.')),
      ms,
    );
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export async function sendStickerViaLinkedWhatsApp(
  uid: string,
  webpBuffer: Buffer,
  recipientDigits?: string | null,
): Promise<{to: string; messageId: string | null; rawMessage?: WAMessage}> {
  const ctx = getOrCreateContext(uid);
  await ensureWhatsAppConnected(ctx.uid, 7000);
  if (!ctx.sock || ctx.status !== 'connected' || !ctx.connectedJid) {
    throw new Error('حساب واتساب غير مربوط حالياً أو قيد إعادة الاتصال.');
  }

  const targetJid = recipientDigits ? `${recipientDigits}@s.whatsapp.net` : ctx.connectedJid;
  const stickerPayload = await addStickerExif(webpBuffer);
  const sent = await sendMessageWithTimeout(
    ctx.sock.sendMessage(targetJid, {
      sticker: stickerPayload,
      isAnimated: isAnimatedWebpBuffer(stickerPayload),
      width: 512,
      height: 512,
    }),
  );

  return {
    to: targetJid.split('@')[0],
    messageId: sent?.key?.id || null,
    rawMessage: sent,
  };
}

export async function sendAudioViaLinkedWhatsApp(
  uid: string,
  oggBuffer: Buffer,
  recipientDigits?: string | null,
  quotedMessage?: WAMessage,
  durationSec?: number,
): Promise<{to: string; messageId: string | null}> {
  const ctx = getOrCreateContext(uid);
  await ensureWhatsAppConnected(ctx.uid, 7000);
  if (!ctx.sock || ctx.status !== 'connected' || !ctx.connectedJid) {
    throw new Error('حساب واتساب غير مربوط حالياً أو قيد إعادة الاتصال.');
  }

  const targetJid = recipientDigits ? `${recipientDigits}@s.whatsapp.net` : ctx.connectedJid;
  const seconds =
    typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
      ? Math.max(1, Math.min(20, Math.round(durationSec)))
      : undefined;
  const sent = await sendMessageWithTimeout(
    ctx.sock.sendMessage(
      targetJid,
      {
        audio: oggBuffer,
        mimetype: 'audio/ogg; codecs=opus',
        ptt: true,
        ...(seconds ? {seconds} : {}),
      },
      quotedMessage ? {quoted: quotedMessage} : undefined,
    ),
  );

  return {
    to: targetJid.split('@')[0],
    messageId: sent?.key?.id || null,
  };
}

export async function sendVideoViaLinkedWhatsApp(
  uid: string,
  mp4Buffer: Buffer,
  recipientDigits?: string | null,
  caption?: string,
  durationSec?: number,
): Promise<{to: string; messageId: string | null}> {
  const ctx = getOrCreateContext(uid);
  await ensureWhatsAppConnected(ctx.uid, 7000);
  if (!ctx.sock || ctx.status !== 'connected' || !ctx.connectedJid) {
    throw new Error('حساب واتساب غير مربوط حالياً أو قيد إعادة الاتصال.');
  }

  const targetJid = recipientDigits ? `${recipientDigits}@s.whatsapp.net` : ctx.connectedJid;
  const seconds =
    typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
      ? Math.max(1, Math.min(30, Math.round(durationSec)))
      : undefined;
  const sent = await sendMessageWithTimeout(
    ctx.sock.sendMessage(targetJid, {
      video: mp4Buffer,
      mimetype: 'video/mp4',
      width: 512,
      height: 512,
      ...(seconds ? {seconds} : {}),
      caption: caption || undefined,
    }),
    35_000,
  );

  return {
    to: targetJid.split('@')[0],
    messageId: sent?.key?.id || null,
  };
}

export async function sendSoundStickerViaLinkedWhatsApp(
  uid: string,
  webpBuffer: Buffer,
  oggBuffer: Buffer,
  durationSec: number,
  recipientDigits?: string | null,
): Promise<{to: string; messageId: string | null}> {
  const ctx = getOrCreateContext(uid);
  await ensureWhatsAppConnected(ctx.uid, 7000);
  if (!ctx.sock || ctx.status !== 'connected' || !ctx.connectedJid) {
    throw new Error('حساب واتساب غير مربوط حالياً أو قيد إعادة الاتصال.');
  }

  const targetJid = recipientDigits ? `${recipientDigits}@s.whatsapp.net` : ctx.connectedJid;
  const stickerPayload = await addStickerExif(webpBuffer);
  const sent = await sendNativeSoundSticker(ctx.sock, targetJid, {
    stickerWebp: stickerPayload,
    audioOgg: oggBuffer,
    durationSec,
  });

  return {
    to: targetJid.split('@')[0],
    messageId: sent.messageId,
  };
}
