import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {execFile, execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import ffmpegStatic from 'ffmpeg-static';
import webp from 'node-webpmux';
import {
  addStickerExif,
  autoResumeWhatsAppIfSaved,
  disconnectWhatsAppLink,
  ensureWhatsAppConnected,
  exportEncryptedWhatsAppVault,
  getWhatsAppSessionSnapshot,
  initWhatsAppIfPreviouslyLinked,
  isLinkedWhatsAppReady,
  migrateGuestAuthIfNeeded,
  restoreEncryptedWhatsAppVault,
  sendAudioViaLinkedWhatsApp,
  sendSoundStickerViaLinkedWhatsApp,
  sendStickerViaLinkedWhatsApp,
  sendVideoViaLinkedWhatsApp,
  startWhatsAppLink,
} from './whatsappService.ts';
import {
  apiRateLimitMiddleware,
  createScopedRateLimiter,
  deleteServerVisitor,
  extractBearerToken,
  getExistingGuestIdFromRequest,
  getSecuritySummary,
  getServerVisitors,
  originGuardMiddleware,
  recordServerVisit,
  requireAdminMiddleware,
  requireAuthMiddleware,
  securityHeadersMiddleware,
  verifyFirebaseIdToken,
} from './securityService.ts';
import {
  extractServerWaveformPeaks,
  importCoubMemeClip,
  importVideoFromAnyPlatform,
  prewarmYtDlpBinary,
} from './videoImportService.ts';
import {AiMemeError, searchMemesWithAi, suggestStickerCaptionsWithAi} from './aiMemeService.ts';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const MAX_VIDEO_BYTES = 500 * 1024 * 1024; // 500 MB for high-quality HD/4K videos
const CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB chunks to bypass Cloud Run 32 MB request cap
const MAX_STICKER_BYTES = 500 * 1024; // WhatsApp animated sticker 500 KB limit
const TARGET_STICKER_BYTES = 488 * 1024; // Safety margin under 500 KB (EXIF adds ~180B)
const MAX_STICKER_DURATION_SEC = 15.0;
const MAX_OVERLAY_BYTES = 1024 * 1024; // 1 MB PNG
const MAX_CONCURRENT_FFMPEG = 5;
const TEMP_UPLOAD_TTL_MS = 30 * 60 * 1000; // 30 minutes
let activeFfmpegJobs = 0;

const TEMP_DIR = path.resolve(os.tmpdir(), 'whatsapp-sticker-studio');
fs.mkdirSync(TEMP_DIR, {recursive: true});

const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.3gp']);
const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
  'video/x-msvideo',
  'video/3gpp',
]);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getAuthenticatedUid(res: express.Response): string {
  return (
    (typeof res.locals.callerUid === 'string' ? res.locals.callerUid : '') ||
    (res.locals.googleUser as {uid?: string} | undefined)?.uid ||
    ''
  );
}

function getAuthenticatedEmail(res: express.Response): string {
  const googleUser = res.locals.googleUser as {email?: string} | undefined;
  return typeof googleUser?.email === 'string' ? googleUser.email : '';
}

function sanitizeVideoMime(rawMime: unknown): string {
  if (typeof rawMime === 'string') {
    const clean = rawMime.split(';')[0].trim().toLowerCase();
    if (ALLOWED_VIDEO_MIMES.has(clean)) {
      return clean;
    }
  }
  return 'video/mp4';
}

function resolveMediaBinary(systemCmd: string, bundledPath: string | null | undefined): string {
  try {
    execFileSync(systemCmd, ['-version'], {stdio: 'ignore', timeout: 3000});
    return systemCmd;
  } catch {
    if (bundledPath && fs.existsSync(bundledPath)) {
      try {
        fs.chmodSync(bundledPath, 0o755);
      } catch {
        // Ignore chmod failure on read-only layers
      }
      return bundledPath;
    }
    return systemCmd;
  }
}

const FFMPEG_BIN = resolveMediaBinary('ffmpeg', ffmpegStatic);

interface StoredUploadRecord {
  id: string;
  ownerUid: string;
  path: string;
  filename: string;
  mimeType: string;
  expectedBytes: number;
  receivedBytes: number;
  completed: boolean;
  createdAt: number;
}

const uploadedVideos = new Map<string, StoredUploadRecord>();

function resolveSafeTempPath(filename: string): string {
  const safeName = path.basename(filename);
  const resolved = path.resolve(TEMP_DIR, safeName);
  if (!resolved.startsWith(TEMP_DIR + path.sep)) {
    throw new Error('Invalid temporary file path');
  }
  return resolved;
}

async function safeUnlink(filePath: string | null | undefined): Promise<void> {
  if (!filePath) return;
  try {
    const resolved = path.resolve(filePath);
    if (resolved.startsWith(TEMP_DIR + path.sep) && fs.existsSync(resolved)) {
      await fs.promises.unlink(resolved);
    }
  } catch {
    // Ignore cleanup errors
  }
}

// Periodically expire stale temp uploads
setInterval(() => {
  const cutoff = Date.now() - TEMP_UPLOAD_TTL_MS;
  for (const [id, rec] of uploadedVideos.entries()) {
    if (rec.createdAt < cutoff) {
      uploadedVideos.delete(id);
      void safeUnlink(rec.path);
    }
  }
}, 5 * 60 * 1000).unref();

function parseFiniteNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'string' || typeof value === 'number' ? Number(value) : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function decodeSafePngDataUrl(dataUrl: unknown): Buffer | null {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) return null;
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) return null;
  const base64Body = dataUrl.slice(prefix.length);
  if (base64Body.length > MAX_OVERLAY_BYTES * 1.4) return null;

  const buf = Buffer.from(base64Body, 'base64');
  if (buf.length < 8 || buf.length > MAX_OVERLAY_BYTES) return null;

  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(pngSig)) return null;
  return buf;
}

function normalizeWhatsAppPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const ascii = raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  let digits = ascii.replace(/[\s\-().+]/g, '');
  if (!/^\d+$/.test(digits)) return null;

  if (/^01[0125]\d{8}$/.test(digits)) {
    digits = '2' + digits;
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  if (!/^[1-9]\d{6,14}$/.test(digits)) {
    return null;
  }
  return digits;
}

async function inspectMediaStreams(videoPath: string): Promise<{
  hasVideo: boolean;
  hasAudio: boolean;
  durationSec: number;
  videoStartSec: number;
  audioStartSec: number;
}> {
  let stderrText = '';
  try {
    const res = await execFileAsync(FFMPEG_BIN, ['-hide_banner', '-i', videoPath], {timeout: 12000});
    stderrText = `${res.stderr || ''}\n${res.stdout || ''}`;
  } catch (err) {
    const execErr = err as {stderr?: string | Buffer; stdout?: string | Buffer};
    stderrText = `${execErr.stderr?.toString() || ''}\n${execErr.stdout?.toString() || ''}`;
  }

  if (!stderrText.trim()) {
    return {hasVideo: false, hasAudio: false, durationSec: 0, videoStartSec: 0, audioStartSec: 0};
  }

  const hasVideo = /Stream #\d+:\d+[^:\n]*:\s*Video:/i.test(stderrText);
  const hasAudio = /Stream #\d+:\d+[^:\n]*:\s*Audio:/i.test(stderrText);
  const durMatch = stderrText.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  let durationSec = 0;
  if (durMatch) {
    const total = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
    durationSec = parseFiniteNumber(total, 0, 0, 7200);
  }

  // Probe exact video and audio start_time in one ffprobe call (Android/TikTok MP4s often offset streams by 150-400ms)
  let videoStartSec = 0;
  let audioStartSec = 0;
  if (hasVideo || hasAudio) {
    try {
      const pr = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_type,start_time',
          '-of',
          'json',
          videoPath,
        ],
        {timeout: 5000},
      );
      const parsed = JSON.parse(String(pr.stdout || '{}')) as {
        streams?: Array<{codec_type?: string; start_time?: string | number}>;
      };
      for (const st of parsed.streams || []) {
        const val = Number(st.start_time);
        if (!Number.isFinite(val) || val <= 0 || val >= 2.5) continue;
        if (st.codec_type === 'video' && videoStartSec === 0) videoStartSec = val;
        if (st.codec_type === 'audio' && audioStartSec === 0) audioStartSec = val;
      }
    } catch {
      // Safe fallback when ffprobe isn't available
    }
  }

  return {hasVideo, hasAudio, durationSec, videoStartSec, audioStartSec};
}

const videoStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, TEMP_DIR);
  },
  filename: (_req, file, cb) => {
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    const ext = ALLOWED_VIDEO_EXTS.has(rawExt) ? rawExt : '.mp4';
    cb(null, `upload-${crypto.randomUUID()}${ext}`);
  },
});

const uploadVideo = multer({
  storage: videoStorage,
  limits: {fileSize: MAX_VIDEO_BYTES},
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (file.mimetype.startsWith('video/') || ALLOWED_VIDEO_EXTS.has(ext)) {
      cb(null, true);
      return;
    }
    cb(new Error('يرجى رفع ملف فيديو صالح (MP4, MOV, WebM).'));
  },
});

const uploadSticker = multer({
  storage: multer.memoryStorage(),
  limits: {fileSize: 20 * 1024 * 1024},
});

interface WebpPassConfig {
  fps: number;
  quality: number;
  softScale: number;
  compressionLevel: number;
  weight: number;
}

function buildWebpPasses(
  outputDuration: number,
  qualityMode: 'ultra' | 'fast' = 'ultra',
): WebpPassConfig[] {
  // Prioritize crisp full 512x512 quality with -compression_level 4 (identical output to 6, never stalls).
  // No heavy unsharp filter: Lanczos alone stays sharp without inflating WebP size or causing ringing halos.
  const mk = (
    fps: number,
    quality: number,
    softScale = 0,
    compressionLevel = 4,
  ): WebpPassConfig => {
    const dim = softScale > 0 ? softScale : 512;
    const weight = fps * Math.pow(Math.max(18, quality) / 75, 1.25) * Math.pow(dim / 512, 1.65);
    return {fps, quality, softScale, compressionLevel, weight};
  };

  if (qualityMode === 'fast') {
    if (outputDuration <= 5.0) {
      return [
        mk(15, 68, 0, 4),
        mk(12, 64, 0, 4),
        mk(12, 54, 0, 4),
        mk(10, 52, 0, 4),
        mk(10, 42, 0, 4),
        mk(8, 44, 0, 4),
        mk(8, 34, 448, 4),
      ];
    }
    if (outputDuration <= 10.5) {
      return [
        mk(12, 54, 0, 4),
        mk(10, 52, 0, 4),
        mk(10, 42, 0, 4),
        mk(8, 46, 0, 4),
        mk(8, 36, 0, 4),
        mk(6, 40, 0, 4),
        mk(6, 32, 448, 4),
      ];
    }
    // 10.5s - 15s fast smooth stickers (start at 10 fps so talking-head clips stay fluid under 500 KB)
    return [
      mk(10, 38, 0, 4),
      mk(10, 28, 448, 4),
      mk(8, 32, 416, 4),
      mk(8, 22, 384, 4),
      mk(6, 26, 384, 4),
      mk(5, 22, 384, 4),
    ];
  }

  // Ultra HD mode: prioritize buttery-smooth CFR FPS (zero lag) while staying crisp and <= 500 KB
  if (outputDuration <= 3.5) {
    return [
      mk(15, 84, 0, 4),
      mk(15, 76, 0, 4),
      mk(15, 66, 0, 4),
      mk(12, 68, 0, 4),
      mk(12, 58, 0, 4),
      mk(10, 56, 0, 4),
      mk(10, 46, 0, 4),
    ];
  }
  if (outputDuration <= 6.0) {
    return [
      mk(15, 76, 0, 4),
      mk(15, 64, 0, 4),
      mk(12, 66, 0, 4),
      mk(12, 56, 0, 4),
      mk(10, 56, 0, 4),
      mk(10, 46, 0, 4),
      mk(8, 48, 0, 4),
      mk(8, 38, 0, 4),
    ];
  }
  if (outputDuration <= 8.5) {
    return [
      mk(12, 66, 0, 4),
      mk(12, 54, 0, 4),
      mk(10, 58, 0, 4),
      mk(10, 46, 0, 4),
      mk(8, 50, 0, 4),
      mk(8, 40, 0, 4),
      mk(6, 42, 0, 4),
      mk(6, 34, 448, 4),
    ];
  }
  if (outputDuration <= 11.5) {
    return [
      mk(12, 50, 0, 4),
      mk(12, 38, 0, 4),
      mk(10, 44, 0, 4),
      mk(10, 32, 448, 4),
      mk(8, 38, 0, 4),
      mk(8, 26, 416, 4),
      mk(6, 28, 384, 4),
    ];
  }

  // 11.5s - 15s smooth stickers: start at 12 fps so normal meme/talking-head clips stay fluid under 500 KB,
  // and trade mild softScale before dropping FPS for high-motion clips.
  return [
    mk(12, 40, 0, 4),
    mk(12, 28, 0, 4),
    mk(10, 36, 0, 4),
    mk(10, 26, 448, 4),
    mk(8, 32, 416, 4),
    mk(8, 22, 384, 4),
    mk(6, 26, 384, 4),
    mk(5, 22, 384, 4),
  ];
}

async function ensureStickerUnderWhatsAppLimit(
  webpBuffer: Buffer,
  fallbackVideoBuffer?: Buffer | null,
): Promise<Buffer> {
  if (webpBuffer.length <= MAX_STICKER_BYTES) {
    return webpBuffer;
  }

  let bestBuffer = webpBuffer;

  // 1) Clean re-encode from accompanying square MP4 if available (stay at crisp 512x512 first)
  if (fallbackVideoBuffer && fallbackVideoBuffer.length > 128) {
    const tmpMp4 = resolveSafeTempPath(`shrink-src-${crypto.randomUUID()}.mp4`);
    try {
      await fs.promises.writeFile(tmpMp4, fallbackVideoBuffer);
      const shrinkPasses = [
        {fps: 10, quality: 34, softScale: 0},
        {fps: 10, quality: 26, softScale: 448},
        {fps: 8, quality: 30, softScale: 416},
        {fps: 8, quality: 22, softScale: 384},
        {fps: 6, quality: 24, softScale: 384},
        {fps: 5, quality: 22, softScale: 384},
      ];
      for (const p of shrinkPasses) {
        const tmpOut = resolveSafeTempPath(`shrink-out-${crypto.randomUUID()}.webp`);
        try {
          const vf =
            p.softScale > 0
              ? `fps=${p.fps}:round=near,scale=${p.softScale}:${p.softScale}:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp,scale=512:512:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp,setsar=1,format=yuv420p`
              : `fps=${p.fps}:round=near,scale=512:512:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp,setsar=1,format=yuv420p`;
          await execFileAsync(
            FFMPEG_BIN,
            [
              '-y',
              '-threads',
              '0',
              '-i',
              tmpMp4,
              '-vf',
              vf,
              '-vsync',
              'cfr',
              '-r',
              String(p.fps),
              '-an',
              '-c:v',
              'libwebp_anim',
              '-lossless',
              '0',
              '-compression_level',
              '4',
              '-q:v',
              String(p.quality),
              '-preset',
              'picture',
              '-loop',
              '0',
              tmpOut,
            ],
            {timeout: 22_000},
          );
          const candidate = await fs.promises.readFile(tmpOut);
          if (candidate.length < bestBuffer.length) {
            bestBuffer = candidate;
          }
          if (bestBuffer.length <= TARGET_STICKER_BYTES) {
            const withExif = await addStickerExif(bestBuffer);
            return withExif.length <= MAX_STICKER_BYTES ? withExif : bestBuffer;
          }
        } finally {
          await safeUnlink(tmpOut);
        }
      }
    } catch {
      // Fall through to frame-level fallback below
    } finally {
      await safeUnlink(tmpMp4);
    }
  }

  // 2) Frame-level fallback via node-webpmux (time-bounded; keep 512x512 crisp first)
  try {
    interface WebpAnimFrame {
      x: number;
      y: number;
    }
    interface WebpAnimImage {
      load(buf: Buffer): Promise<void>;
      save(path: string | null): Promise<Buffer>;
      hasAnim: boolean;
      frames: WebpAnimFrame[];
      demux(opts: {buffers: boolean}): Promise<Buffer[]>;
      replaceFrame(index: number, buf: Buffer): Promise<void>;
    }
    const deadline = Date.now() + 28_000;
    const tiers = [
      {scale: 512, quality: 50},
      {scale: 512, quality: 32},
      {scale: 448, quality: 30},
    ];
    for (const tier of tiers) {
      if (Date.now() > deadline) break;
      const img = new webp.Image() as unknown as WebpAnimImage;
      await img.load(bestBuffer);
      if (!img.hasAnim || img.frames.length === 0) break;
      const frameBuffers = await img.demux({buffers: true});
      if (!Array.isArray(frameBuffers) || frameBuffers.length !== img.frames.length) break;
      if (!img.frames.every((f) => f.x === 0 && f.y === 0)) break;

      const batchSize = 4;
      for (let start = 0; start < frameBuffers.length; start += batchSize) {
        if (Date.now() > deadline) break;
        const end = Math.min(frameBuffers.length, start + batchSize);
        await Promise.all(
          Array.from({length: end - start}, async (_, offset) => {
            const idx = start + offset;
            const inF = resolveSafeTempPath(`fr-in-${crypto.randomUUID()}.webp`);
            const outF = resolveSafeTempPath(`fr-out-${crypto.randomUUID()}.webp`);
            try {
              await fs.promises.writeFile(inF, frameBuffers[idx]);
              const vf =
                tier.scale === 512
                  ? 'scale=512:512:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp,format=yuva420p'
                  : `scale=${tier.scale}:${tier.scale}:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp,scale=512:512:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp,format=yuva420p`;
              await execFileAsync(
                FFMPEG_BIN,
                [
                  '-y',
                  '-i',
                  inF,
                  '-vf',
                  vf,
                  '-c:v',
                  'libwebp',
                  '-lossless',
                  '0',
                  '-compression_level',
                  '4',
                  '-q:v',
                  String(tier.quality),
                  outF,
                ],
                {timeout: 10_000},
              );
              const compressedFrame = await fs.promises.readFile(outF);
              await img.replaceFrame(idx, compressedFrame);
            } catch {
              // Keep original frame
            } finally {
              await safeUnlink(inF);
              await safeUnlink(outF);
            }
          }),
        );
      }
      const saved = await img.save(null);
      if (saved.length < bestBuffer.length) {
        bestBuffer = saved;
      }
      if (bestBuffer.length <= MAX_STICKER_BYTES - 350) {
        break;
      }
    }
  } catch {
    // Return smallest buffer obtained so far
  }

  return bestBuffer;
}

function resolveUploadedOrMulterInput(
  req: express.Request,
  ownerUid: string,
): {
  inputPath: string | null;
  managedUpload: boolean;
} {
  const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
  if (uploadId && UUID_REGEX.test(uploadId)) {
    const rec = uploadedVideos.get(uploadId);
    if (
      rec &&
      rec.ownerUid === ownerUid &&
      rec.completed &&
      rec.path.startsWith(TEMP_DIR + path.sep) &&
      fs.existsSync(rec.path)
    ) {
      return {inputPath: rec.path, managedUpload: true};
    }
  }
  if (req.file?.path && req.file.path.startsWith(TEMP_DIR + path.sep)) {
    return {inputPath: req.file.path, managedUpload: false};
  }
  return {inputPath: null, managedUpload: false};
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(securityHeadersMiddleware);
  // Zero-dependency gzip compression cuts JS/CSS/HTML/JSON payloads ~70-75% on mobile connections
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
      next();
      return;
    }
    const accept = String(req.headers['accept-encoding'] || '');
    if (!accept.includes('gzip') || req.headers.range) {
      next();
      return;
    }
    const reqPath = req.path || '';
    if (/\.(mp4|mov|webm|mkv|avi|ogg|mp3|wav|png|jpe?g|webp|gif|woff2?)$/i.test(reqPath)) {
      next();
      return;
    }
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      try {
        if (res.headersSent) return origJson(body);
        const raw = Buffer.from(JSON.stringify(body), 'utf8');
        if (raw.length < 1024) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return res.send(raw);
        }
        const gz = zlib.gzipSync(raw, {level: 4});
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(gz.length));
        return res.end(gz);
      } catch {
        return origJson(body);
      }
    }) as express.Response['json'];
    next();
  });
  app.use('/api', originGuardMiddleware);
  app.use('/api', apiRateLimitMiddleware(300, 60_000));
  app.use(express.json({limit: '25mb'}));

  app.get('/api/health', (_req, res) => {
    const aiConfigured = Boolean(
      process.env.GEMINI_API_KEY?.trim() ||
        process.env.API_KEY?.trim() ||
        process.env.GOOGLE_API_KEY?.trim(),
    );
    res.json({
      ok: true,
      ffmpegReady: Boolean(FFMPEG_BIN),
      ffprobeReady: Boolean(FFMPEG_BIN),
      aiConfigured,
    });
  });

  // Security & Mandatory Google Auth Status Endpoints
  app.get('/api/auth/status', async (req, res) => {
    const token = extractBearerToken(req);
    const googleUser =
      token && !token.startsWith('gst.') && token.includes('.')
        ? await verifyFirebaseIdToken(token)
        : null;
    res.json(getSecuritySummary(Boolean(googleUser)));
  });

  app.post('/api/session/guest', (_req, res) => {
    res.status(403).json({
      authRequired: true,
      error: 'يلزم تسجيل الدخول بحساب جوجل للدخول إلى الاستوديو.',
    });
  });

  app.post('/api/auth/setup', (_req, res) => {
    res.status(403).json({error: 'يلزم تسجيل الدخول بحساب جوجل للدخول إلى الاستوديو.'});
  });

  app.post('/api/auth/login', (_req, res) => {
    res.status(403).json({error: 'يلزم تسجيل الدخول بحساب جوجل للدخول إلى الاستوديو.'});
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.json({ok: true, security: getSecuritySummary(false)});
  });

  app.post('/api/auth/change-passcode', requireAuthMiddleware, (_req, res) => {
    res.status(403).json({error: 'تم إلغاء رمز الدخول التقليدي.'});
  });

  // Live Visitor Tracking (records every site entry + exclusive admin feed)
  app.post('/api/visit', createScopedRateLimiter('visit', 20, 60_000), async (req, res) => {
    try {
      await recordServerVisit(req, req.body || {});
      res.json({ok: true});
    } catch {
      res.json({ok: false});
    }
  });

  app.get('/api/admin/visitors', requireAdminMiddleware, (_req, res) => {
    res.json({visitors: getServerVisitors()});
  });

  app.delete('/api/admin/visitors/:id', requireAdminMiddleware, (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!id || id.length > 160) {
      res.status(400).json({error: 'معرف الزائر غير صالح.'});
      return;
    }
    deleteServerVisitor(id);
    res.json({ok: true});
  });

  // Chunked Large HD Video Upload Endpoints (bypasses 32 MB single-request limits in production)
  app.post('/api/upload/init', requireAuthMiddleware, async (req, res) => {
    try {
      const ownerUid = getAuthenticatedUid(res);
      const rawName = typeof req.body?.filename === 'string' ? req.body.filename : 'video.mp4';
      const rawExt = path.extname(rawName).toLowerCase();
      const ext = ALLOWED_VIDEO_EXTS.has(rawExt) ? rawExt : '.mp4';
      const mimeType = sanitizeVideoMime(req.body?.mimeType);
      const expectedBytes = Number(req.body?.sizeBytes);

      if (!Number.isFinite(expectedBytes) || expectedBytes <= 0 || expectedBytes > MAX_VIDEO_BYTES) {
        res.status(400).json({error: 'حجم الفيديو يجب أن يكون أقل من 500 ميجابايت.'});
        return;
      }

      const id = crypto.randomUUID();
      const filePath = resolveSafeTempPath(`chunked-${id}${ext}`);
      await fs.promises.writeFile(filePath, Buffer.alloc(0));

      uploadedVideos.set(id, {
        id,
        ownerUid,
        path: filePath,
        filename: path.basename(rawName) || `video${ext}`,
        mimeType,
        expectedBytes,
        receivedBytes: 0,
        completed: false,
        createdAt: Date.now(),
      });

      res.json({uploadId: id, chunkSize: CHUNK_SIZE_BYTES});
    } catch {
      res.status(500).json({error: 'تعذر تهيئة رفع الفيديو عالي الجودة.'});
    }
  });

  app.post(
    '/api/upload/chunk',
    requireAuthMiddleware,
    express.raw({type: 'application/octet-stream', limit: '6mb'}),
    async (req, res) => {
      try {
        const callerUid = getAuthenticatedUid(res);
        const uploadId = typeof req.headers['x-upload-id'] === 'string' ? req.headers['x-upload-id'].trim() : '';
        const isFinal = req.headers['x-final-chunk'] === '1';
        if (!UUID_REGEX.test(uploadId)) {
          res.status(400).json({error: 'معرف الرفع غير صالح.'});
          return;
        }
        const record = uploadedVideos.get(uploadId);
        if (!record) {
          res.status(404).json({error: 'انتهت جلسة رفع هذا الفيديو، يرجى إعادة المحاولة.'});
          return;
        }
        if (record.ownerUid !== callerUid) {
          res.status(403).json({error: 'غير مصرح بالوصول إلى جلسة الرفع هذه.'});
          return;
        }
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({error: 'بيانات الجزء غير صالحة.'});
          return;
        }
        if (record.receivedBytes + req.body.length > MAX_VIDEO_BYTES) {
          uploadedVideos.delete(uploadId);
          await safeUnlink(record.path);
          res.status(400).json({error: 'حجم الفيديو يتجاوز الحد الأقصى (500 ميجابايت).'});
          return;
        }

        await fs.promises.appendFile(record.path, req.body);
        record.receivedBytes += req.body.length;
        if (isFinal || record.receivedBytes >= record.expectedBytes) {
          record.completed = true;
        }

        res.json({
          ok: true,
          receivedBytes: record.receivedBytes,
          completed: record.completed,
        });
      } catch {
        res.status(500).json({error: 'فشل حفظ جزء من الفيديو أثناء الرفع.'});
      }
    },
  );

  app.get('/api/upload/file/:uploadId', requireAuthMiddleware, (req, res) => {
    const callerUid = getAuthenticatedUid(res);
    const uploadId = typeof req.params.uploadId === 'string' ? req.params.uploadId.trim() : '';
    if (!UUID_REGEX.test(uploadId)) {
      res.status(400).json({error: 'معرف الفيديو غير صالح.'});
      return;
    }
    const record = uploadedVideos.get(uploadId);
    if (!record || !record.completed || !fs.existsSync(record.path)) {
      res.status(404).json({error: 'الفيديو غير متوفر أو انتهت صلاحيته.'});
      return;
    }
    if (record.ownerUid !== callerUid || !record.path.startsWith(TEMP_DIR + path.sep)) {
      res.status(403).json({error: 'مسار غير مسموح.'});
      return;
    }
    res.setHeader('Content-Type', sanitizeVideoMime(record.mimeType));
    res.setHeader('Content-Disposition', 'inline; filename="video.mp4"');
    res.sendFile(record.path);
  });

  app.get('/api/upload/waveform/:uploadId', requireAuthMiddleware, async (req, res) => {
    const callerUid = getAuthenticatedUid(res);
    const uploadId = typeof req.params.uploadId === 'string' ? req.params.uploadId.trim() : '';
    if (!UUID_REGEX.test(uploadId)) {
      res.status(400).json({error: 'معرف الفيديو غير صالح.'});
      return;
    }
    const record = uploadedVideos.get(uploadId);
    if (!record || !record.completed || !fs.existsSync(record.path)) {
      res.status(404).json({error: 'الفيديو غير متوفر أو انتهت صلاحيته.'});
      return;
    }
    if (record.ownerUid !== callerUid || !record.path.startsWith(TEMP_DIR + path.sep)) {
      res.status(403).json({error: 'مسار غير مسموح.'});
      return;
    }
    const peaks = await extractServerWaveformPeaks(FFMPEG_BIN, record.path, 72);
    res.json({peaks});
  });

  app.delete('/api/upload/:uploadId', requireAuthMiddleware, async (req, res) => {
    const callerUid = getAuthenticatedUid(res);
    const uploadId = typeof req.params.uploadId === 'string' ? req.params.uploadId.trim() : '';
    if (UUID_REGEX.test(uploadId)) {
      const record = uploadedVideos.get(uploadId);
      if (record) {
        if (record.ownerUid !== callerUid) {
          res.status(403).json({error: 'غير مصرح بحذف هذا الملف.'});
          return;
        }
        uploadedVideos.delete(uploadId);
        await safeUnlink(record.path);
      }
    }
    res.json({ok: true});
  });

  // Multi-Platform Video Importer (TikTok watermark-free + Facebook, YouTube, Instagram, X, etc.)
  const handleImportVideo: express.RequestHandler = async (req, res) => {
    const uploadId = crypto.randomUUID();
    const destPath = resolveSafeTempPath(`social-${uploadId}.mp4`);

    try {
      const imported = await importVideoFromAnyPlatform(
        req.body?.url,
        destPath,
        MAX_VIDEO_BYTES,
        TEMP_DIR,
        FFMPEG_BIN,
      );

      const mediaInfo = await inspectMediaStreams(destPath);
      if (!mediaInfo.hasVideo) {
        await safeUnlink(destPath);
        res.status(400).json({error: 'الملف المستخرج لا يحتوي على فيديو صالح.'});
        return;
      }

      const waveformPeaks = mediaInfo.hasAudio
        ? await extractServerWaveformPeaks(FFMPEG_BIN, destPath, 72)
        : null;

      uploadedVideos.set(uploadId, {
        id: uploadId,
        ownerUid: getAuthenticatedUid(res),
        path: destPath,
        filename: imported.filename,
        mimeType: 'video/mp4',
        expectedBytes: imported.sizeBytes,
        receivedBytes: imported.sizeBytes,
        completed: true,
        createdAt: Date.now(),
      });

      res.json({
        uploadId,
        platform: imported.platform,
        filename: imported.filename,
        title: imported.title,
        sizeBytes: imported.sizeBytes,
        durationSec: mediaInfo.durationSec,
        hasAudio: mediaInfo.hasAudio,
        waveformPeaks,
      });
    } catch (err) {
      await safeUnlink(destPath);
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'حدث خطأ أثناء تحميل الفيديو من الرابط.';
      const statusCode =
        message.includes('يرجى وضع رابط') ? 400 : message.includes('غير مسموح') ? 403 : 502;
      res.status(statusCode).json({error: message});
    }
  };

  app.post(
    '/api/import-video',
    requireAuthMiddleware,
    createScopedRateLimiter('import', 15, 60_000),
    handleImportVideo,
  );
  app.post(
    '/api/import-tiktok',
    requireAuthMiddleware,
    createScopedRateLimiter('import', 15, 60_000),
    handleImportVideo,
  );

  // AI-Powered Viral Meme Search & 1-Click Clip Import
  app.post(
    '/api/ai/memes',
    requireAuthMiddleware,
    createScopedRateLimiter('ai-memes', 20, 60_000),
    async (req, res) => {
      try {
        const result = await searchMemesWithAi(req.body?.query);
        res.json(result);
      } catch (err) {
        if (err instanceof AiMemeError) {
          res.status(err.statusCode).json({error: err.message});
          return;
        }
        res.status(502).json({error: 'تعذر إتمام البحث الذكي عن الميمز حالياً.'});
      }
    },
  );

  app.post(
    '/api/ai/sticker-captions',
    requireAuthMiddleware,
    createScopedRateLimiter('ai-captions', 25, 60_000),
    async (req, res) => {
      try {
        const result = await suggestStickerCaptionsWithAi(req.body?.context);
        res.json(result);
      } catch (err) {
        if (err instanceof AiMemeError) {
          res.status(err.statusCode).json({error: err.message});
          return;
        }
        res.status(502).json({error: 'تعذر توليد اقتراحات الكلام بالذكاء الاصطناعي حالياً.'});
      }
    },
  );

  app.post(
    '/api/import-meme-clip',
    requireAuthMiddleware,
    createScopedRateLimiter('import', 15, 60_000),
    async (req, res) => {
      const uploadId = crypto.randomUUID();
      const destPath = resolveSafeTempPath(`meme-${uploadId}.mp4`);

      try {
        const imported = await importCoubMemeClip(
          req.body?.mediaUrl,
          destPath,
          MAX_VIDEO_BYTES,
          req.body?.title,
        );

        const mediaInfo = await inspectMediaStreams(destPath);
        if (!mediaInfo.hasVideo) {
          await safeUnlink(destPath);
          res.status(400).json({error: 'مقطع الميمز المختار لا يحتوي على فيديو صالح.'});
          return;
        }

        const waveformPeaks = mediaInfo.hasAudio
          ? await extractServerWaveformPeaks(FFMPEG_BIN, destPath, 72)
          : null;

        uploadedVideos.set(uploadId, {
          id: uploadId,
          ownerUid: getAuthenticatedUid(res),
          path: destPath,
          filename: imported.filename,
          mimeType: 'video/mp4',
          expectedBytes: imported.sizeBytes,
          receivedBytes: imported.sizeBytes,
          completed: true,
          createdAt: Date.now(),
        });

        res.json({
          uploadId,
          platform: imported.platform,
          filename: imported.filename,
          title: imported.title,
          sizeBytes: imported.sizeBytes,
          durationSec: mediaInfo.durationSec,
          hasAudio: mediaInfo.hasAudio,
          waveformPeaks,
        });
      } catch (err) {
        await safeUnlink(destPath);
        const message =
          err instanceof Error && err.message ? err.message : 'تعذر تحميل مقطع الميمز للمحول.';
        const statusCode = message.includes('غير مدرج') || message.includes('غير مسموح') ? 403 : 502;
        res.status(statusCode).json({error: message});
      }
    },
  );

  app.get('/api/whatsapp/status', requireAuthMiddleware, async (req, res) => {
    const ownerUid = getAuthenticatedUid(res);
    const ownerEmail = getAuthenticatedEmail(res);
    const guestIdFromCookie = getExistingGuestIdFromRequest(req);
    if (guestIdFromCookie && guestIdFromCookie !== ownerUid) {
      await migrateGuestAuthIfNeeded(ownerUid, guestIdFromCookie);
    }
    autoResumeWhatsAppIfSaved(ownerUid);
    res.json({
      cloudApiConfigured: false,
      session: getWhatsAppSessionSnapshot(ownerUid, ownerEmail),
    });
  });

  app.get('/api/whatsapp/vault', requireAuthMiddleware, (_req, res) => {
    const ownerUid = getAuthenticatedUid(res);
    const vault = exportEncryptedWhatsAppVault(ownerUid);
    res.json({vault});
  });

  app.post(
    '/api/whatsapp/link/restore',
    requireAuthMiddleware,
    createScopedRateLimiter('wa-link', 12, 60_000),
    async (req, res) => {
      try {
        const ownerUid = getAuthenticatedUid(res);
        const ownerEmail = getAuthenticatedEmail(res);
        const encryptedVault =
          typeof req.body?.encryptedVault === 'string' ? req.body.encryptedVault : '';
        if (!encryptedVault) {
          res.status(400).json({error: 'بيانات الجلسة غير موجودة.'});
          return;
        }

        await restoreEncryptedWhatsAppVault(ownerUid, encryptedVault, ownerEmail);

        const deadline = Date.now() + 4500;
        while (Date.now() < deadline) {
          const snap = getWhatsAppSessionSnapshot(ownerUid, ownerEmail);
          if (snap.status === 'connected' || snap.status === 'qr' || snap.lastError) {
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }

        res.json({session: getWhatsAppSessionSnapshot(ownerUid, ownerEmail)});
      } catch (err) {
        const msg = err instanceof Error && err.message ? err.message : 'تعذر استعادة جلسة واتساب.';
        res.status(400).json({error: msg});
      }
    },
  );

  app.post(
    '/api/whatsapp/link/start',
    requireAuthMiddleware,
    createScopedRateLimiter('wa-link', 12, 60_000),
    async (req, res) => {
      try {
        const ownerUid = getAuthenticatedUid(res);
        const ownerEmail = getAuthenticatedEmail(res);
        const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
        let normalizedPhone: string | undefined;
        if (rawPhone) {
          const valid = normalizeWhatsAppPhone(rawPhone);
          if (!valid) {
            res.status(400).json({
              error: 'يرجى إدخال رقم واتساب صحيح مع رمز الدولة (مثال: 01012345678 أو 201012345678).',
            });
            return;
          }
          normalizedPhone = valid;
        }

        await startWhatsAppLink(ownerUid, normalizedPhone, ownerEmail);

        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
          const snap = getWhatsAppSessionSnapshot(ownerUid, ownerEmail);
          if (
            snap.status === 'connected' ||
            snap.lastError ||
            (normalizedPhone ? snap.pairingCode : snap.qrDataUrl)
          ) {
            break;
          }
          await new Promise((r) => setTimeout(r, 200));
        }

        res.json({session: getWhatsAppSessionSnapshot(ownerUid, ownerEmail)});
      } catch {
        res.status(500).json({error: 'تعذر بدء ربط واتساب.'});
      }
    },
  );

  app.post('/api/whatsapp/link/disconnect', requireAuthMiddleware, async (_req, res) => {
    const ownerUid = getAuthenticatedUid(res);
    const ownerEmail = getAuthenticatedEmail(res);
    const session = await disconnectWhatsAppLink(ownerUid, ownerEmail);
    res.json({session});
  });

  app.post(
    '/api/convert-sticker',
    requireAuthMiddleware,
    createScopedRateLimiter('convert', 25, 60_000),
    uploadVideo.single('video'),
    async (req, res) => {
      const {inputPath, managedUpload} = resolveUploadedOrMulterInput(req, getAuthenticatedUid(res));
    if (!inputPath) {
      res.status(400).json({error: 'لم يتم استلام ملف الفيديو.'});
      return;
    }
    if (activeFfmpegJobs >= MAX_CONCURRENT_FFMPEG) {
      if (!managedUpload) await safeUnlink(inputPath);
      res.status(429).json({error: 'الخادم يعالج طلبات أخرى حالياً، حاول بعد لحظات.'});
      return;
    }
    activeFfmpegJobs++;

    let maskPath: string | null = null;
    let overlayPath: string | null = null;
    let outputPath: string | null = null;
    let audioOutputPath: string | null = null;
    let squareVideoPath: string | null = null;

    try {
      const rawStartTime = parseFiniteNumber(req.body.startTime, 0, 0, 7200);
      const rawEndTime = parseFiniteNumber(req.body.endTime, rawStartTime + 4, 0.2, 7200);
      const speed = parseFiniteNumber(req.body.speed, 1, 0.5, 2.5);
      const fit = req.body.fit === 'contain' ? 'contain' : 'cover';
      const hasRoundedShape = req.body.shape === 'rounded' || req.body.shape === 'circle';
      const qualityMode = req.body.qualityMode === 'fast' ? 'fast' : 'ultra';
      const includeVideo = req.body.includeVideo === '1' || req.body.sendMode === 'video_with_audio';

      const maskBuf = decodeSafePngDataUrl(req.body.maskPngBase64);
      if (maskBuf) {
        maskPath = resolveSafeTempPath(`mask-${crypto.randomUUID()}.png`);
        await fs.promises.writeFile(maskPath, maskBuf);
      }

      const overlayBuf = decodeSafePngDataUrl(req.body.overlayPngBase64);
      if (overlayBuf) {
        overlayPath = resolveSafeTempPath(`overlay-${crypto.randomUUID()}.png`);
        await fs.promises.writeFile(overlayPath, overlayBuf);
      }

      const mediaInfo = await inspectMediaStreams(inputPath);
      if (!mediaInfo.hasVideo) {
        res.status(400).json({error: 'الملف المرفوع لا يحتوي على مسار فيديو حقيقي.'});
        return;
      }
      const hasAudio = mediaInfo.hasAudio;

      // Clamp startTime against both video and audio stream start_time so neither stream starts with a silent/frozen gap
      const maxSourceDuration = MAX_STICKER_DURATION_SEC * speed;
      const minStartTime = Math.max(
        mediaInfo.videoStartSec > 0 ? mediaInfo.videoStartSec : 0,
        mediaInfo.audioStartSec > 0 ? mediaInfo.audioStartSec : 0,
      );
      let startTime = Math.max(rawStartTime, minStartTime);
      let requestedSpan = Math.max(0.3, Math.min(rawEndTime - rawStartTime, maxSourceDuration));
      if (mediaInfo.durationSec > 0.35) {
        const containerEnd = mediaInfo.durationSec;
        startTime = Math.min(startTime, Math.max(minStartTime, containerEnd - 0.35));
        const remaining = Math.max(0.25, containerEnd - startTime);
        requestedSpan = Math.max(0.25, Math.min(requestedSpan, remaining));
      }
      const sourceDuration = requestedSpan;
      const outputDuration = Number(Math.max(0.25, sourceDuration / speed).toFixed(2));

      // Unified -copyts container timeline guarantees true 0ms lip-sync between video and audio
      const absStart = startTime;
      const absEnd = startTime + sourceDuration;
      const preSeek = Math.max(0, absStart - 2.0);
      const absReadTo = (absEnd + 0.6).toFixed(3);
      const tempoFilters: string[] = [];
      if (Math.abs(speed - 1) > 0.01) {
        let rem = Math.max(0.5, Math.min(2.5, speed));
        while (rem > 2.0) {
          tempoFilters.push('atempo=2.0');
          rem /= 2.0;
        }
        tempoFilters.push(`atempo=${rem.toFixed(3)}`);
      }
      // Match WhatsApp's native voice bitrate (~32k-48k Opus mono) for faster streamingSidecar startup & zero buffering delay
      const audioBitrate =
        outputDuration > 10 ? '32k' : outputDuration > 6 || qualityMode === 'fast' ? '40k' : '48k';
      const audioFilterChain = [
        `atrim=start=${absStart.toFixed(4)}:end=${absEnd.toFixed(4)}`,
        'asetpts=PTS-STARTPTS',
        'aresample=async=1',
        'highpass=f=60',
        'alimiter=limit=0.95:attack=1:release=40:level=false',
        'afade=t=in:st=0:d=0.004',
        ...tempoFilters,
      ].join(',');

      const needsAlpha = Boolean(maskPath) || (fit === 'contain' && !hasRoundedShape);
      const outputPixFmt = needsAlpha ? 'yuva420p' : 'yuv420p';
      const passes = buildWebpPasses(outputDuration, qualityMode);
      let syncedAudioDataUrl: string | null = null;

      const readSyncedAudioIfValid = async (oggFilePath: string): Promise<string | null> => {
        try {
          const audioBuf = await fs.promises.readFile(oggFilePath);
          // Keep audio under ~190 KB raw so base64 stays within Firestore document bounds
          if (audioBuf.length > 0 && audioBuf.length <= 190 * 1024) {
            return `data:audio/ogg;base64,${audioBuf.toString('base64')}`;
          }
          return null;
        } catch {
          return null;
        }
      };

      const encodeWebpTask = async (): Promise<{
        buffer: Buffer;
        fpsUsed: number;
        qualityUsed: number;
      } | null> => {
        let bestBuf: Buffer | null = null;
        let usedFps = passes[0].fps;
        let usedQuality = passes[0].quality;
        const maxAttempts = 5;
        let attempts = 0;
        const encodeDeadline = Date.now() + 38_000;

        for (let idx = 0; idx < passes.length && attempts < maxAttempts; ) {
          if (bestBuf && Date.now() > encodeDeadline) break;
          attempts++;
          const pass = passes[idx];
          const passOut = resolveSafeTempPath(`sticker-${crypto.randomUUID()}.webp`);
          const muxAudioNow = hasAudio && !syncedAudioDataUrl && attempts === 1;
          const muxAudioOut = muxAudioNow
            ? resolveSafeTempPath(`voice-${crypto.randomUUID()}.ogg`)
            : null;
          outputPath = passOut;
          if (muxAudioOut) audioOutputPath = muxAudioOut;

          try {
            const args: string[] = [
              '-y',
              '-threads',
              '0',
              '-accurate_seek',
              '-err_detect',
              'ignore_err',
              '-ss',
              preSeek.toFixed(3),
              '-copyts',
              '-to',
              absReadTo,
              '-i',
              inputPath,
            ];

            let overlayInputIndex = 1;
            if (maskPath) {
              args.push('-i', maskPath);
              overlayInputIndex = 2;
            }
            if (overlayPath) {
              args.push('-i', overlayPath);
            }

            const lanczosFlags = 'flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp';
            const baseScale =
              fit === 'contain'
                ? `scale=512:512:force_original_aspect_ratio=decrease:${lanczosFlags},pad=512:512:(ow-iw)/2:(oh-ih)/2:color=${
                    hasRoundedShape ? '0x0f172aff' : '0x00000000'
                  }`
                : `scale=512:512:force_original_aspect_ratio=increase:${lanczosFlags},crop=512:512`;

            const softFilter =
              pass.softScale > 0
                ? `scale=${pass.softScale}:${pass.softScale}:${lanczosFlags},scale=512:512:${lanczosFlags},`
                : '';

            const workPixFmt = needsAlpha || overlayPath ? 'rgba' : 'yuv420p';
            const filterParts: string[] = [
              `[0:v]trim=start=${absStart.toFixed(4)}:end=${absEnd.toFixed(4)},setpts=(PTS-${absStart.toFixed(4)}/TB)/${speed.toFixed(4)},fps=${pass.fps}:round=near,${baseScale},setsar=1,${softFilter}format=${workPixFmt}[base]`,
            ];

            let currentLabel = 'base';
            if (maskPath) {
              filterParts.push(`[1:v]format=gray[mask]`);
              filterParts.push(`[${currentLabel}][mask]alphamerge[masked]`);
              currentLabel = 'masked';
            }
            if (overlayPath) {
              filterParts.push(`[${currentLabel}][${overlayInputIndex}:v]overlay=0:0:format=auto[overlaid]`);
              currentLabel = 'overlaid';
            }
            if (workPixFmt !== outputPixFmt || currentLabel !== 'base') {
              filterParts.push(`[${currentLabel}]format=${outputPixFmt}[final]`);
              currentLabel = 'final';
            }
            if (muxAudioNow) {
              filterParts.push(`[0:a:0]${audioFilterChain}[aout]`);
            }

            args.push(
              '-filter_complex',
              filterParts.join(';'),
              '-map',
              `[${currentLabel}]`,
              '-vsync',
              'cfr',
              '-r',
              String(pass.fps),
              '-t',
              outputDuration.toFixed(3),
              '-an',
              '-c:v',
              'libwebp_anim',
              '-lossless',
              '0',
              '-compression_level',
              String(pass.compressionLevel),
              '-q:v',
              String(pass.quality),
              '-preset',
              'picture',
              '-loop',
              '0',
              passOut,
            );

            if (muxAudioNow && muxAudioOut) {
              args.push(
                '-map',
                '[aout]',
                '-vn',
                '-ar',
                '48000',
                '-ac',
                '1',
                '-c:a',
                'libopus',
                '-application',
                'voip',
                '-b:a',
                audioBitrate,
                '-vbr',
                'on',
                '-frame_duration',
                '20',
                '-f',
                'ogg',
                muxAudioOut,
              );
            }

            await execFileAsync(FFMPEG_BIN, args, {timeout: 22_000});
            const buf = await fs.promises.readFile(passOut);
            if (muxAudioNow && muxAudioOut) {
              syncedAudioDataUrl = await readSyncedAudioIfValid(muxAudioOut);
            }

            if (buf.length > 0 && (!bestBuf || buf.length < bestBuf.length)) {
              bestBuf = buf;
              usedFps = pass.fps;
              usedQuality = pass.quality;
            }

            if (buf.length > 0 && buf.length <= TARGET_STICKER_BYTES) {
              break;
            }

            // Target 478 KB so we don't jump too aggressively down the quality/FPS ladder
            const ratio = (478 * 1024) / Math.max(1, buf.length);
            const targetWeight = pass.weight * Math.min(0.94, ratio * (buf.length > 800 * 1024 ? 0.96 : 1.02));
            let lastFullResIdx = 0;
            for (let i = passes.length - 1; i >= 0; i--) {
              if (passes[i].softScale === 0) {
                lastFullResIdx = i;
                break;
              }
            }
            let nextIdx = idx + 1;
            if (pass.softScale === 0 && idx < lastFullResIdx) {
              while (nextIdx < lastFullResIdx && passes[nextIdx].weight > targetWeight) {
                nextIdx++;
              }
            } else {
              while (nextIdx < passes.length - 1 && passes[nextIdx].weight > targetWeight) {
                nextIdx++;
              }
            }
            idx = nextIdx;
          } catch (passErr) {
            console.warn(
              'WebP pass failed, trying next/fallback:',
              passErr instanceof Error ? passErr.message : passErr,
            );
            idx++;
          } finally {
            await safeUnlink(passOut);
            if (outputPath === passOut) outputPath = null;
            if (muxAudioOut) {
              await safeUnlink(muxAudioOut);
              if (audioOutputPath === muxAudioOut) audioOutputPath = null;
            }
          }
        }

        // Bulletproof fallback: handle quirky TikTok/VFR/short/rotated inputs cleanly while preserving mask & caption overlay
        if (!bestBuf) {
          const fallbackAttempts = [
            {ss: absStart, dur: sourceDuration, fps: 10, q: 68, keepOverlays: true},
            {ss: minStartTime, dur: Math.min(3.5, Math.max(0.5, mediaInfo.durationSec || 3.5)), fps: 10, q: 62, keepOverlays: true},
            {ss: minStartTime, dur: Math.min(3.0, Math.max(0.5, mediaInfo.durationSec || 3.0)), fps: 9, q: 58, keepOverlays: false},
          ];
          const lanczosFlags = 'flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp';
          for (const attempt of fallbackAttempts) {
            const fbOut = resolveSafeTempPath(`sticker-fb-${crypto.randomUUID()}.webp`);
            outputPath = fbOut;
            try {
              const fbScale =
                fit === 'contain'
                  ? `scale=512:512:force_original_aspect_ratio=decrease:${lanczosFlags},pad=512:512:(ow-iw)/2:(oh-ih)/2:color=${
                      hasRoundedShape ? '0x0f172aff' : '0x00000000'
                    }`
                  : `scale=512:512:force_original_aspect_ratio=increase:${lanczosFlags},crop=512:512`;

              const useMask = attempt.keepOverlays && Boolean(maskPath);
              const useOverlay = attempt.keepOverlays && Boolean(overlayPath);
              const fbNeedsAlpha = useMask || (fit === 'contain' && !hasRoundedShape);
              const fbWorkFmt = fbNeedsAlpha || useOverlay ? 'rgba' : 'yuv420p';
              const fbOutFmt = fbNeedsAlpha ? 'yuva420p' : 'yuv420p';

              const fbArgs: string[] = [
                '-y',
                '-threads',
                '0',
                '-accurate_seek',
                '-err_detect',
                'ignore_err',
                '-ss',
                Math.max(0, attempt.ss - 2.0).toFixed(3),
                '-copyts',
                '-to',
                (attempt.ss + attempt.dur + 0.6).toFixed(3),
                '-i',
                inputPath,
              ];

              let fbOverlayIdx = 1;
              if (useMask && maskPath) {
                fbArgs.push('-i', maskPath);
                fbOverlayIdx = 2;
              }
              if (useOverlay && overlayPath) {
                fbArgs.push('-i', overlayPath);
              }

              const fbParts: string[] = [
                `[0:v]trim=start=${attempt.ss.toFixed(4)}:end=${(attempt.ss + attempt.dur).toFixed(4)},setpts=(PTS-${attempt.ss.toFixed(4)}/TB)/${speed.toFixed(4)},fps=${attempt.fps}:round=near,${fbScale},setsar=1,format=${fbWorkFmt}[base]`,
              ];
              let fbCur = 'base';
              if (useMask) {
                fbParts.push(`[1:v]format=gray[mask]`);
                fbParts.push(`[${fbCur}][mask]alphamerge[masked]`);
                fbCur = 'masked';
              }
              if (useOverlay) {
                fbParts.push(`[${fbCur}][${fbOverlayIdx}:v]overlay=0:0:format=auto[overlaid]`);
                fbCur = 'overlaid';
              }
              if (fbWorkFmt !== fbOutFmt || fbCur !== 'base') {
                fbParts.push(`[${fbCur}]format=${fbOutFmt}[final]`);
                fbCur = 'final';
              }

              fbArgs.push(
                '-filter_complex',
                fbParts.join(';'),
                '-map',
                `[${fbCur}]`,
                '-vsync',
                'cfr',
                '-r',
                String(attempt.fps),
                '-an',
                '-c:v',
                'libwebp_anim',
                '-lossless',
                '0',
                '-compression_level',
                '4',
                '-q:v',
                String(attempt.q),
                '-preset',
                'picture',
                '-loop',
                '0',
                fbOut,
              );
              await execFileAsync(FFMPEG_BIN, fbArgs, {timeout: 25_000});
              const buf = await fs.promises.readFile(fbOut);
              if (buf.length > 0) {
                bestBuf = buf;
                usedFps = attempt.fps;
                usedQuality = attempt.q;
                break;
              }
            } catch (fbErr) {
              console.warn('WebP fallback attempt failed:', fbErr instanceof Error ? fbErr.message : fbErr);
            } finally {
              await safeUnlink(fbOut);
              if (outputPath === fbOut) outputPath = null;
            }
          }
        }

        if (!bestBuf) return null;
        return {buffer: bestBuf, fpsUsed: usedFps, qualityUsed: usedQuality};
      };

      const encodeAudioFallbackTask = async (): Promise<string | null> => {
        if (!hasAudio) return null;
        const fallbackAudioPath = resolveSafeTempPath(`voice-fb-${crypto.randomUUID()}.ogg`);
        audioOutputPath = fallbackAudioPath;
        try {
          const audioArgs = [
            '-y',
            '-threads',
            '1',
            '-accurate_seek',
            '-ss',
            preSeek.toFixed(3),
            '-copyts',
            '-to',
            absReadTo,
            '-i',
            inputPath,
            '-vn',
            '-map',
            '0:a:0',
            '-filter:a',
            audioFilterChain,
            '-ar',
            '48000',
            '-ac',
            '1',
            '-c:a',
            'libopus',
            '-application',
            'voip',
            '-b:a',
            audioBitrate,
            '-vbr',
            'on',
            '-frame_duration',
            '20',
            '-f',
            'ogg',
            fallbackAudioPath,
          ];
          await execFileAsync(FFMPEG_BIN, audioArgs, {timeout: 22_000});
          return await readSyncedAudioIfValid(fallbackAudioPath);
        } catch {
          return null;
        } finally {
          await safeUnlink(fallbackAudioPath);
          if (audioOutputPath === fallbackAudioPath) audioOutputPath = null;
        }
      };

      const encodeSquareMp4Task = async (): Promise<{dataUrl: string; buffer: Buffer} | null> => {
        if (!hasAudio || !includeVideo) return null;
        try {
          squareVideoPath = resolveSafeTempPath(`sqvid-${crypto.randomUUID()}.mp4`);
          const lanczosFlags = 'flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp';
          const vidScale =
            fit === 'contain'
              ? `scale=512:512:force_original_aspect_ratio=decrease:${lanczosFlags},pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x0f172a,setsar=1`
              : `scale=512:512:force_original_aspect_ratio=increase:${lanczosFlags},crop=512:512,setsar=1`;
          const videoCore = `trim=start=${absStart.toFixed(4)}:end=${absEnd.toFixed(4)},setpts=(PTS-${absStart.toFixed(4)}/TB)/${speed.toFixed(4)},${vidScale}`;
          const videoChain = overlayPath
            ? `[0:v]${videoCore}[v0];[v0][1:v]overlay=0:0:format=auto,format=yuv420p[vout]`
            : `[0:v]${videoCore},format=yuv420p[vout]`;
          const tempoPart = tempoFilters.length > 0 ? `,${tempoFilters.join(',')}` : '';
          const filterComplex = `${videoChain};[0:a:0]atrim=start=${absStart.toFixed(4)}:end=${absEnd.toFixed(4)},asetpts=PTS-STARTPTS,aresample=async=1${tempoPart}[aout]`;

          const videoArgs = [
            '-y',
            '-threads',
            '2',
            '-accurate_seek',
            '-ss',
            preSeek.toFixed(3),
            '-copyts',
            '-to',
            absReadTo,
            '-i',
            inputPath,
            ...(overlayPath ? ['-i', overlayPath] : []),
            '-filter_complex',
            filterComplex,
            '-map',
            '[vout]',
            '-map',
            '[aout]',
            '-ar',
            '44100',
            '-ac',
            '2',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            outputDuration > 10 ? '22' : '19',
            '-c:a',
            'aac',
            '-b:a',
            outputDuration > 10 ? '96k' : '128k',
            '-movflags',
            '+faststart',
            squareVideoPath,
          ];
          await execFileAsync(FFMPEG_BIN, videoArgs, {timeout: 30_000});
          const sqBuf = await fs.promises.readFile(squareVideoPath);
          if (sqBuf.length > 0 && sqBuf.length <= 10 * 1024 * 1024) {
            return {
              dataUrl: `data:video/mp4;base64,${sqBuf.toString('base64')}`,
              buffer: sqBuf,
            };
          }
          return null;
        } catch {
          return null;
        }
      };

      const [webpResult, squareVideoResult] = await Promise.all([
        encodeWebpTask(),
        encodeSquareMp4Task(),
      ]);
      const audioDataUrl =
        syncedAudioDataUrl ?? (hasAudio ? await encodeAudioFallbackTask() : null);

      if (!webpResult) {
        res.status(500).json({error: 'تعذر إنشاء الملصق.'});
        return;
      }

      // Only trigger post-compression if still over WhatsApp's hard 500 KB cap; pass clean MP4 source to avoid double-lossy blur
      const sizedBuffer =
        webpResult.buffer.length > MAX_STICKER_BYTES - 256
          ? await ensureStickerUnderWhatsAppLimit(webpResult.buffer, squareVideoResult?.buffer || null)
          : webpResult.buffer;
      const finalBuffer = await addStickerExif(sizedBuffer);
      const stickerDataUrl = `data:image/webp;base64,${finalBuffer.toString('base64')}`;

      res.json({
        stickerDataUrl,
        audioDataUrl,
        videoDataUrl: squareVideoResult?.dataUrl || null,
        sizeBytes: finalBuffer.length,
        width: 512,
        height: 512,
        durationSec: outputDuration,
        fpsUsed: webpResult.fpsUsed,
        qualityUsed: webpResult.qualityUsed,
        hasAudio,
        whatsappCompliant: finalBuffer.length <= MAX_STICKER_BYTES,
      });
    } catch (err) {
      console.error('/api/convert-sticker error:', err instanceof Error ? err.message : err);
      res.status(500).json({error: 'فشل تحويل الفيديو إلى ملصق.'});
    } finally {
      activeFfmpegJobs = Math.max(0, activeFfmpegJobs - 1);
      if (!managedUpload) {
        await safeUnlink(inputPath);
      }
      await safeUnlink(maskPath);
      await safeUnlink(overlayPath);
      await safeUnlink(outputPath);
      await safeUnlink(audioOutputPath);
      await safeUnlink(squareVideoPath);
    }
  });

  app.post(
    '/api/export-clip',
    requireAuthMiddleware,
    createScopedRateLimiter('convert', 25, 60_000),
    uploadVideo.single('video'),
    async (req, res) => {
      const {inputPath, managedUpload} = resolveUploadedOrMulterInput(req, getAuthenticatedUid(res));
    if (!inputPath) {
      res.status(400).json({error: 'لم يتم استلام ملف الفيديو.'});
      return;
    }
    if (activeFfmpegJobs >= MAX_CONCURRENT_FFMPEG) {
      if (!managedUpload) await safeUnlink(inputPath);
      res.status(429).json({error: 'الخادم يعالج طلبات أخرى حالياً، حاول بعد لحظات.'});
      return;
    }
    activeFfmpegJobs++;

    let outputPath: string | null = null;
    try {
      const mediaInfo = await inspectMediaStreams(inputPath);
      if (!mediaInfo.hasVideo) {
        res.status(400).json({error: 'الملف المرفوع لا يحتوي على مسار فيديو حقيقي.'});
        return;
      }
      const startTime = parseFiniteNumber(req.body.startTime, 0, 0, 7200);
      const rawEndTime = parseFiniteNumber(req.body.endTime, startTime + 4, 0.2, 7200);
      const duration = Math.max(0.3, Math.min(rawEndTime - startTime, 30));
      const preSeek = Math.max(0, startTime - 2.0);
      const fineOffset = Math.max(0, startTime - preSeek);

      outputPath = resolveSafeTempPath(`clip-${crypto.randomUUID()}.mp4`);
      const filterComplex = mediaInfo.hasAudio
        ? `[0:v]trim=start=${fineOffset.toFixed(4)}:duration=${duration.toFixed(4)},setpts=PTS-STARTPTS,scale='min(1080,iw)':-2:flags=lanczos,format=yuv420p[vout];[0:a:0]atrim=start=${fineOffset.toFixed(4)}:duration=${duration.toFixed(4)},asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0[aout]`
        : `[0:v]trim=start=${fineOffset.toFixed(4)}:duration=${duration.toFixed(4)},setpts=PTS-STARTPTS,scale='min(1080,iw)':-2:flags=lanczos,format=yuv420p[vout]`;

      const args = [
        '-y',
        '-accurate_seek',
        '-ss',
        preSeek.toFixed(3),
        '-i',
        inputPath,
        '-filter_complex',
        filterComplex,
        '-map',
        '[vout]',
        ...(mediaInfo.hasAudio ? ['-map', '[aout]', '-c:a', 'aac', '-b:a', '128k'] : ['-an']),
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '20',
        '-movflags',
        '+faststart',
        outputPath,
      ];

      await execFileAsync(FFMPEG_BIN, args, {timeout: 60_000});
      const clipBuffer = await fs.promises.readFile(outputPath);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', 'attachment; filename="whatsapp-clip-with-audio.mp4"');
      res.send(clipBuffer);
    } catch {
      res.status(500).json({error: 'فشل تصدير المقطع بالصوت.'});
    } finally {
      activeFfmpegJobs = Math.max(0, activeFfmpegJobs - 1);
      if (!managedUpload) {
        await safeUnlink(inputPath);
      }
      await safeUnlink(outputPath);
    }
  });

  app.post(
    '/api/whatsapp/send-sticker',
    requireAuthMiddleware,
    createScopedRateLimiter('wa-send', 30, 60_000),
    uploadSticker.fields([
      {name: 'sticker', maxCount: 1},
      {name: 'audio', maxCount: 1},
      {name: 'videoClip', maxCount: 1},
    ]),
    async (req, res) => {
      const ownerUid = getAuthenticatedUid(res);
      const files = req.files as
        | {
            sticker?: Express.Multer.File[];
            audio?: Express.Multer.File[];
            videoClip?: Express.Multer.File[];
          }
        | undefined;
      const stickerFile = files?.sticker?.[0];
      const audioFile = files?.audio?.[0];
      const videoClipFile = files?.videoClip?.[0];

      const sendMode =
        req.body?.sendMode === 'native_sound_sticker'
          ? 'native_sound_sticker'
          : req.body?.sendMode === 'video_with_audio'
          ? 'video_with_audio'
          : req.body?.sendMode === 'sticker_only'
          ? 'sticker_only'
          : 'sticker_and_audio';
      const durationSec = parseFiniteNumber(req.body?.durationSec, 3, 1, 20);

      if (!stickerFile || !stickerFile.buffer || stickerFile.buffer.length < 12) {
        res.status(400).json({error: 'ملف الملصق مفقود أو غير صالح.'});
        return;
      }

      const riff = stickerFile.buffer.subarray(0, 4).toString('ascii');
      const webpHeader = stickerFile.buffer.subarray(8, 12).toString('ascii');
      if (riff !== 'RIFF' || webpHeader !== 'WEBP') {
        res.status(400).json({error: 'الملف يجب أن يكون بصيغة WebP صالحة.'});
        return;
      }

      let compliantStickerBuf = stickerFile.buffer;
      if (sendMode !== 'video_with_audio') {
        compliantStickerBuf = await ensureStickerUnderWhatsAppLimit(
          stickerFile.buffer,
          videoClipFile?.buffer || null,
        );
        if (compliantStickerBuf.length > MAX_STICKER_BYTES) {
          res.status(400).json({
            error: 'تعذر ضغط الملصق تحت حد واتساب (500 KB)؛ قصّر المدة قليلاً أو أعد تحويل الفيديو.',
          });
          return;
        }
      }

      const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
      const normalizedPhone = rawPhone ? normalizeWhatsAppPhone(rawPhone) : null;
      if (rawPhone && !normalizedPhone) {
        res.status(400).json({
          error: 'يرجى إدخال رقم واتساب صحيح مع رمز الدولة (مثال: 201012345678+ أو 01012345678).',
        });
        return;
      }

      if (isLinkedWhatsAppReady(ownerUid) || (await ensureWhatsAppConnected(ownerUid, 5000))) {
        try {
          if (sendMode === 'native_sound_sticker') {
            if (!audioFile?.buffer?.length || audioFile.buffer.subarray(0, 4).toString('ascii') !== 'OggS') {
              res.status(400).json({
                error: 'الفيديو صامت لا يحتوي على صوت لدمجه داخل الملصق؛ اختر فيديو بصوت أو بدّل إلى «ملصق صامت».',
              });
              return;
            }
            const sentNative = await sendSoundStickerViaLinkedWhatsApp(
              ownerUid,
              compliantStickerBuf,
              audioFile.buffer,
              durationSec,
              normalizedPhone,
            );
            res.json({
              success: true,
              via: 'linked_whatsapp',
              sentWithSound: true,
              nativeSoundSticker: true,
              to: sentNative.to,
              messageId: sentNative.messageId,
            });
            return;
          }

          if (sendMode === 'video_with_audio') {
            if (!videoClipFile?.buffer?.length) {
              res.status(400).json({error: 'هذا الفيديو لا يحتوي على مسار صوتي للإرسال كفيديو بالصوت.'});
              return;
            }
            const sentVid = await sendVideoViaLinkedWhatsApp(
              ownerUid,
              videoClipFile.buffer,
              normalizedPhone,
              typeof req.body?.caption === 'string' ? req.body.caption.trim() : undefined,
              durationSec,
            );
            res.json({
              success: true,
              via: 'linked_whatsapp',
              sentWithSound: true,
              to: sentVid.to,
              messageId: sentVid.messageId,
            });
            return;
          }

          const sent = await sendStickerViaLinkedWhatsApp(ownerUid, compliantStickerBuf, normalizedPhone);
          let sentWithSound = false;

          if (sendMode === 'sticker_and_audio' && audioFile?.buffer?.length) {
            if (audioFile.buffer.subarray(0, 4).toString('ascii') === 'OggS') {
              await sendAudioViaLinkedWhatsApp(
                ownerUid,
                audioFile.buffer,
                normalizedPhone,
                sent.rawMessage,
                durationSec,
              );
              sentWithSound = true;
            }
          }

          res.json({
            success: true,
            via: 'linked_whatsapp',
            sentWithSound,
            to: sent.to,
            messageId: sent.messageId,
          });
          return;
        } catch (err) {
          const message = err instanceof Error ? err.message : 'فشل إرسال الملصق عبر واتساب المربوط.';
          res.status(502).json({error: message});
          return;
        }
      }

      res.status(503).json({
        linked: false,
        configured: false,
        error: 'قم بربط حسابك على واتساب أولاً عبر مسح رمز QR أو كود الرقم.',
      });
    },
  );

  app.post(
    '/api/whatsapp/send-batch',
    requireAuthMiddleware,
    createScopedRateLimiter('wa-send', 15, 60_000),
    async (req, res) => {
      const ownerUid = getAuthenticatedUid(res);
      if (!isLinkedWhatsAppReady(ownerUid) && !(await ensureWhatsAppConnected(ownerUid, 5000))) {
        res.status(503).json({
          linked: false,
          error: 'يرجى ربط حسابك على واتساب أولاً لإرسال جميع الملصقات دفعة واحدة.',
        });
        return;
      }

    const sendMode =
      req.body?.sendMode === 'native_sound_sticker'
        ? 'native_sound_sticker'
        : req.body?.sendMode === 'video_with_audio'
        ? 'video_with_audio'
        : req.body?.sendMode === 'sticker_only'
        ? 'sticker_only'
        : 'sticker_and_audio';

    const rawItems: Array<{
      stickerDataUrl: string;
      audioDataUrl?: string | null;
      videoDataUrl?: string | null;
      durationSec?: number;
    }> = Array.isArray(req.body?.items)
      ? req.body.items
      : Array.isArray(req.body?.stickers)
      ? (req.body.stickers as string[]).map((s) => ({stickerDataUrl: s}))
      : [];

    if (rawItems.length === 0 || rawItems.length > 20) {
      res.status(400).json({error: 'يمكن إرسال من 1 إلى 20 ملصقاً في الدفعة الواحدة.'});
      return;
    }

    const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const normalizedPhone = rawPhone ? normalizeWhatsAppPhone(rawPhone) : null;
    if (rawPhone && !normalizedPhone) {
      res.status(400).json({error: 'يرجى إدخال رقم واتساب صحيح أو تركه فارغاً للإرسال لنفسك.'});
      return;
    }

    const parsedItems: Array<{
      stickerBuf: Buffer;
      audioBuf: Buffer | null;
      videoBuf: Buffer | null;
      durationSec: number;
    }> = [];
    for (const item of rawItems) {
      if (typeof item?.stickerDataUrl !== 'string' || !item.stickerDataUrl.startsWith('data:image/webp;base64,')) {
        res.status(400).json({error: 'أحد الملصقات بصيغة غير صالحة.'});
        return;
      }
      let stickerBuf: Buffer = Buffer.from(
        item.stickerDataUrl.slice('data:image/webp;base64,'.length),
        'base64',
      );
      if (stickerBuf.length < 12 || stickerBuf.length > 8 * 1024 * 1024) {
        res.status(400).json({error: 'أحد الملصقات تالف أو غير صالح.'});
        return;
      }
      const riff = stickerBuf.subarray(0, 4).toString('ascii');
      const webpHeader = stickerBuf.subarray(8, 12).toString('ascii');
      if (riff !== 'RIFF' || webpHeader !== 'WEBP') {
        res.status(400).json({error: 'أحد الملفات ليس بصيغة WebP صالحة.'});
        return;
      }

      let audioBuf: Buffer | null = null;
      if (typeof item.audioDataUrl === 'string' && item.audioDataUrl.startsWith('data:audio/ogg;base64,')) {
        const candidate = Buffer.from(item.audioDataUrl.slice('data:audio/ogg;base64,'.length), 'base64');
        if (candidate.length >= 4 && candidate.length <= 1024 * 1024 && candidate.subarray(0, 4).toString('ascii') === 'OggS') {
          audioBuf = candidate;
        }
      }

      let videoBuf: Buffer | null = null;
      if (typeof item.videoDataUrl === 'string' && item.videoDataUrl.startsWith('data:video/mp4;base64,')) {
        const candidate = Buffer.from(item.videoDataUrl.slice('data:video/mp4;base64,'.length), 'base64');
        if (candidate.length >= 16 && candidate.length <= 10 * 1024 * 1024) {
          videoBuf = candidate;
        }
      }

      if (stickerBuf.length > MAX_STICKER_BYTES) {
        stickerBuf = await ensureStickerUnderWhatsAppLimit(stickerBuf, videoBuf);
        if (stickerBuf.length > MAX_STICKER_BYTES) {
          res.status(400).json({error: 'تعذر ضغط أحد الملصقات تحت حد واتساب (500 KB).'});
          return;
        }
      }

      const durationSec = parseFiniteNumber(item.durationSec, 3, 1, 20);
      parsedItems.push({stickerBuf, audioBuf, videoBuf, durationSec});
    }

    try {
      let sentCount = 0;
      let sentWithSoundCount = 0;
      let lastTo = '';
      for (const item of parsedItems) {
        if (sendMode === 'native_sound_sticker' && item.audioBuf) {
          const result = await sendSoundStickerViaLinkedWhatsApp(
            ownerUid,
            item.stickerBuf,
            item.audioBuf,
            item.durationSec,
            normalizedPhone,
          );
          lastTo = result.to;
          sentWithSoundCount++;
        } else if (sendMode === 'video_with_audio' && item.videoBuf) {
          const result = await sendVideoViaLinkedWhatsApp(ownerUid, item.videoBuf, normalizedPhone);
          lastTo = result.to;
          sentWithSoundCount++;
        } else {
          const result = await sendStickerViaLinkedWhatsApp(ownerUid, item.stickerBuf, normalizedPhone);
          lastTo = result.to;
          if (sendMode === 'sticker_and_audio' && item.audioBuf) {
            await new Promise((r) => setTimeout(r, 250));
            await sendAudioViaLinkedWhatsApp(ownerUid, item.audioBuf, normalizedPhone, result.rawMessage);
            sentWithSoundCount++;
          }
        }
        sentCount++;
        if (sentCount < parsedItems.length) {
          await new Promise((r) => setTimeout(r, 350));
        }
      }
      res.json({
        success: true,
        sentCount,
        sentWithSoundCount,
        total: parsedItems.length,
        to: lastTo,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'فشل إرسال بعض الملصقات.';
      res.status(502).json({error: message});
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({error: 'نقطة النهاية غير موجودة.'});
  });

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api/')) {
      const errCode = (err as {code?: string} | null)?.code;
      const errMsg = err instanceof Error ? err.message : '';
      if (errCode === 'LIMIT_FILE_SIZE') {
        res.status(413).json({error: 'حجم الملف المرفوع يتجاوز الحد المسموح.'});
        return;
      }
      if (errMsg === 'يرجى رفع ملف فيديو صالح (MP4, MOV, WebM).') {
        res.status(400).json({error: errMsg});
        return;
      }
      res.status(400).json({error: 'تعذر إتمام الطلب؛ يرجى المحاولة مرة أخرى.'});
      return;
    }
    next(err);
  });

  if (process.env.NODE_ENV !== 'production') {
    const devManifestJson = JSON.stringify({
      id: '/',
      name: 'TS STORE — ملك مجال',
      short_name: 'TS STORE',
      description: 'حوّل أي فيديو بصوت إلى ملصق واتساب متحرك 512×512 وأرسله مباشرة إلى حسابك.',
      theme_color: '#090B10',
      background_color: '#090B10',
      display: 'standalone',
      orientation: 'portrait',
      dir: 'rtl',
      lang: 'ar',
      start_url: '/',
      scope: '/',
      prefer_related_applications: false,
      categories: ['utilities', 'entertainment'],
      icons: [
        {
          src: '/pwa-192x192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-maskable-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
    });
    const devServiceWorkerJs = `// TS STORE reliable dev Service Worker
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  if (event.request.cache === 'only-if-cached' && event.request.mode !== 'same-origin') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;
  if (reqUrl.pathname.startsWith('/api/')) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() => new Response('Offline', {status: 503, statusText: 'Offline'})),
    );
  }
});
`;

    app.get('/manifest.webmanifest', (_req, res) => {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.send(devManifestJson);
    });

    app.get('/sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
      res.send(devServiceWorkerJs);
    });

    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const baseDir = import.meta.dirname || process.cwd();
    const candidateDist = path.resolve(baseDir, 'dist');
    const distDir = fs.existsSync(path.resolve(candidateDist, 'index.html'))
      ? candidateDist
      : path.resolve(process.cwd(), 'dist');
    // Gzip static text bundles (JS/CSS/HTML/SVG) in production when browser accepts gzip
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) {
        next();
        return;
      }
      const accept = String(req.headers['accept-encoding'] || '');
      if (!accept.includes('gzip') || !/\.(js|mjs|css|svg|json|webmanifest)$/i.test(req.path)) {
        next();
        return;
      }
      const safeRel = path.normalize(req.path).replace(/^(\.\.[/\\])+/, '');
      const fullPath = path.resolve(distDir, `.${safeRel}`);
      if (!fullPath.startsWith(distDir + path.sep) || !fs.existsSync(fullPath)) {
        next();
        return;
      }
      fs.readFile(fullPath, (err, raw) => {
        if (err || raw.length < 1024) {
          next();
          return;
        }
        zlib.gzip(raw, {level: 6}, (gzErr, gz) => {
          if (gzErr) {
            next();
            return;
          }
          const ext = path.extname(fullPath).toLowerCase();
          const mime =
            ext === '.js' || ext === '.mjs'
              ? 'application/javascript; charset=utf-8'
              : ext === '.css'
              ? 'text/css; charset=utf-8'
              : ext === '.svg'
              ? 'image/svg+xml'
              : ext === '.webmanifest'
              ? 'application/manifest+json; charset=utf-8'
              : 'application/json; charset=utf-8';
          const base = path.basename(fullPath);
          if (base === 'sw.js' || base === 'manifest.webmanifest') {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          } else if (req.path.startsWith('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
          res.setHeader('Content-Type', mime);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(gz.length));
          res.end(gz);
        });
      });
    });

    app.use(
      express.static(distDir, {
        maxAge: '1d',
        index: false,
        dotfiles: 'deny',
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          const normalized = filePath.replace(/\\/g, '/');
          if (base === 'sw.js' || base === 'manifest.webmanifest') {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          } else if (base === 'index.html') {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          } else if (normalized.includes('/assets/') && !normalized.includes('/assets/aistudio/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (/\.(mp4|mov|webm)$/i.test(base)) {
            res.setHeader('Cache-Control', 'public, max-age=604800');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`TS Malik Magal server listening on http://${HOST}:${PORT}`);
    void initWhatsAppIfPreviouslyLinked();
    setTimeout(() => prewarmYtDlpBinary(TEMP_DIR), 3000).unref();
  });
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection recovered:', reason instanceof Error ? reason.message : reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception recovered:', err instanceof Error ? err.message : err);
});

startServer();
