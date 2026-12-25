import {execFile} from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';
import {chooseFormat, Quality, Ytdl, type VideoFormat} from '@distube/ytdl-core';

const execFileAsync = promisify(execFile);
const ytdlClient = new Ytdl();

export type VideoPlatform = 'tiktok' | 'youtube' | 'facebook' | 'instagram' | 'twitter' | 'social';

export interface ImportedVideoMetadata {
  platform: VideoPlatform;
  filename: string;
  title: string;
  sizeBytes: number;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

function matchHost(host: string, domains: string[]): boolean {
  return domains.some((d) => host === d || host.endsWith('.' + d));
}

export function detectAndValidateVideoUrl(raw: unknown): {
  url: string;
  platform: VideoPlatform;
} | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;

  const urlMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  const candidate = (urlMatch ? urlMatch[0] : trimmed).replace(/[،؛.,)\]}»!؟]+$/g, '');

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password || parsed.port) return null;

  const host = parsed.hostname.toLowerCase();
  if (net.isIP(host) !== 0) return null;

  let platform: VideoPlatform | null = null;
  if (matchHost(host, ['tiktok.com'])) {
    platform = 'tiktok';
  } else if (matchHost(host, ['youtube.com', 'youtu.be', 'youtube-nocookie.com'])) {
    platform = 'youtube';
  } else if (matchHost(host, ['facebook.com', 'fb.watch', 'fb.com', 'fb.gg'])) {
    platform = 'facebook';
  } else if (matchHost(host, ['instagram.com', 'instagr.am', 'ddinstagram.com'])) {
    platform = 'instagram';
  } else if (matchHost(host, ['x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com', 't.co'])) {
    platform = 'twitter';
  } else if (
    matchHost(host, [
      'threads.net',
      'vimeo.com',
      'reddit.com',
      'v.redd.it',
      'snapchat.com',
      'streamable.com',
      'dailymotion.com',
      'dai.ly',
      'pinterest.com',
      'pin.it',
      'likee.video',
      'kwai.com',
      't.me',
    ])
  ) {
    platform = 'social';
  }

  if (!platform) return null;

  parsed.protocol = 'https:';
  return {url: parsed.toString(), platform};
}

async function assertSafePublicHost(host: string): Promise<void> {
  if (net.isIP(host) !== 0) {
    throw new Error('عنوان IP مباشر غير مسموح.');
  }
  const records = await dns.lookup(host, {all: true});
  if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw new Error('تم حظر عنوان شبكة داخلي غير مسموح.');
  }
}

async function assertSafeCdnDownloadUrl(rawUrl: string, allowedRoots: string[]): Promise<string> {
  const parsed = new URL(rawUrl, 'https://www.tikwm.com');
  if (parsed.protocol !== 'https:') {
    throw new Error('رابط التحميل غير آمن.');
  }
  if (parsed.username || parsed.password || parsed.port) {
    throw new Error('رابط التحميل غير صالح.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!matchHost(host, allowedRoots)) {
    throw new Error('مصدر الفيديو غير مدرج في القائمة الموثوقة.');
  }
  await assertSafePublicHost(host);
  return parsed.toString();
}

export async function downloadStreamToTempFile(
  mediaUrl: string,
  destPath: string,
  maxBytes: number,
  allowedRoots: string[],
  referer = 'https://www.tiktok.com/',
  timeoutMs = 35_000,
): Promise<number> {
  const fetchHeaders = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: referer,
  };

  let currentUrl = await assertSafeCdnDownloadUrl(mediaUrl, allowedRoots);
  let resp: globalThis.Response | null = null;
  for (let hop = 0; hop < 5; hop++) {
    const candidateResp = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: fetchHeaders,
    });
    if (
      candidateResp.status >= 300 &&
      candidateResp.status < 400 &&
      candidateResp.headers.get('location')
    ) {
      const nextLoc = candidateResp.headers.get('location')!;
      currentUrl = await assertSafeCdnDownloadUrl(new URL(nextLoc, currentUrl).toString(), allowedRoots);
      continue;
    }
    resp = candidateResp;
    break;
  }

  if (!resp || !resp.ok || !resp.body) {
    throw new Error(`HTTP ${resp?.status || 'redirect'}`);
  }

  const contentLength = Number(resp.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    throw new Error('حجم الفيديو يتجاوز الحد الأقصى (250 ميجابايت).');
  }

  const fileHandle = await fs.promises.open(destPath, 'w');
  let totalBytes = 0;
  try {
    const reader = resp.body.getReader();
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        throw new Error('حجم الفيديو يتجاوز الحد الأقصى (250 ميجابايت).');
      }
      await fileHandle.write(value);
    }
  } finally {
    await fileHandle.close();
  }

  if (totalBytes < 1024) {
    throw new Error('الملف المحمّل فارغ أو غير صالح.');
  }

  return totalBytes;
}

let ytDlpInstallPromise: Promise<string | null> | null = null;

async function ensureYtDlpBinary(tempDir: string): Promise<string | null> {
  // Prefer system yt-dlp if present
  try {
    await execFileAsync('yt-dlp', ['--version'], {timeout: 3000});
    return 'yt-dlp';
  } catch {
    // Fallback to standalone yt-dlp_linux cached in tempDir
  }

  const binDir = path.join(tempDir, 'bin');
  const binPath = path.join(binDir, 'yt-dlp_linux');
  if (fs.existsSync(binPath)) {
    try {
      const stat = fs.statSync(binPath);
      if (stat.size > 5 * 1024 * 1024) {
        fs.chmodSync(binPath, 0o755);
        return binPath;
      }
    } catch {
      // Re-download
    }
  }

  if (!ytDlpInstallPromise) {
    ytDlpInstallPromise = (async () => {
      const tmpPath = `${binPath}.${process.pid}.tmp`;
      try {
        fs.mkdirSync(binDir, {recursive: true});
        const downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux';
        await downloadStreamToTempFile(
          downloadUrl,
          tmpPath,
          65 * 1024 * 1024,
          ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'],
          'https://github.com/',
          35_000,
        );
        fs.chmodSync(tmpPath, 0o755);
        fs.renameSync(tmpPath, binPath);
        return binPath;
      } catch (err) {
        console.warn('yt-dlp install failed:', err instanceof Error ? err.message : err);
        if (fs.existsSync(tmpPath)) {
          await fs.promises.unlink(tmpPath).catch(() => undefined);
        }
        return null;
      } finally {
        ytDlpInstallPromise = null;
      }
    })();
  }
  return ytDlpInstallPromise;
}

export function prewarmYtDlpBinary(tempDir: string): void {
  void ensureYtDlpBinary(tempDir).catch(() => undefined);
}

async function importTikTokWatermarkFree(
  cleanUrl: string,
  destPath: string,
  maxBytes: number,
): Promise<ImportedVideoMetadata> {
  interface TikWmResponse {
    code?: number;
    data?: {
      title?: string;
      play?: string;
      hdplay?: string;
      wmplay?: string;
      author?: {unique_id?: string};
    };
  }

  const fetchTikWm = async (): Promise<TikWmResponse> => {
    const body = new URLSearchParams({url: cleanUrl, hd: '1'});
    const resp = await fetch('https://www.tikwm.com/api/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': 'Mozilla/5.0 (compatible; TSStickerStudio/1.0)',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return (await resp.json()) as TikWmResponse;
  };

  let meta = await fetchTikWm();
  if (meta.code !== 0 || (!meta.data?.hdplay && !meta.data?.play && !meta.data?.wmplay)) {
    await new Promise((r) => setTimeout(r, 700));
    meta = await fetchTikWm();
  }

  if (meta.code !== 0 || (!meta.data?.hdplay && !meta.data?.play && !meta.data?.wmplay)) {
    throw new Error('تعذر جلب فيديو تيك توك. تأكد أن الفيديو عام وليس خاصاً أو محذوفاً.');
  }

  const candidates = [meta.data.hdplay, meta.data.play, meta.data.wmplay].filter(
    (u): u is string => typeof u === 'string' && u.trim().length > 0,
  );
  const tiktokRoots = [
    'tikwm.com',
    'tiktokcdn.com',
    'tiktokcdn-us.com',
    'tiktokcdn-eu.com',
    'tiktokcdn-in.com',
    'tiktokcdn-asia.com',
    'tiktokv.com',
    'tiktok.com',
    'byteoversea.com',
    'byteicdn.com',
    'bytevcloud.com',
    'ibyteimg.com',
    'muscdn.com',
    'musical.ly',
    'akamaized.net',
  ];

  let downloadedBytes = 0;
  let lastErr: unknown = null;
  for (const candidate of candidates) {
    try {
      downloadedBytes = await downloadStreamToTempFile(
        candidate,
        destPath,
        maxBytes,
        tiktokRoots,
        'https://www.tiktok.com/',
        18_000,
      );
      if (downloadedBytes > 1024) break;
    } catch (err) {
      lastErr = err;
      if (fs.existsSync(destPath)) await fs.promises.unlink(destPath).catch(() => undefined);
    }
  }

  if (!downloadedBytes) {
    throw lastErr instanceof Error
      ? lastErr
      : new Error('تعذر تحميل فيديو تيك توك بدون علامة مائية.');
  }

  const authorHandle = meta.data.author?.unique_id ? `@${meta.data.author.unique_id}` : 'tiktok';
  return {
    platform: 'tiktok',
    filename: `tiktok-${authorHandle}-no-watermark.mp4`.replace(/[^a-zA-Z0-9._@-]/g, '_'),
    title: typeof meta.data.title === 'string' ? meta.data.title.slice(0, 120) : '',
    sizeBytes: downloadedBytes,
  };
}

async function tryTwitterFxApi(
  cleanUrl: string,
  destPath: string,
  maxBytes: number,
): Promise<ImportedVideoMetadata> {
  let targetUrl = cleanUrl;
  const parsedInitial = new URL(cleanUrl);
  if (matchHost(parsedInitial.hostname.toLowerCase(), ['t.co'])) {
    const redir = await fetch(cleanUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(8_000),
      headers: {'User-Agent': 'Mozilla/5.0'},
    });
    if (redir.url) targetUrl = redir.url;
  }

  const m = targetUrl.match(/status\/(\d+)/i);
  if (!m) {
    throw new Error('لم يتم العثور على معرف الفيديو في رابط X.');
  }
  const resp = await fetch(`https://api.fxtwitter.com/status/${m[1]}`, {
    signal: AbortSignal.timeout(10_000),
    headers: {'User-Agent': 'Mozilla/5.0 (compatible; TSStickerStudio/1.0)'},
  });
  if (!resp.ok) throw new Error(`fxtwitter HTTP ${resp.status}`);

  interface FxTwitterPayload {
    tweet?: {
      text?: string;
      media?: {
        videos?: Array<{url?: string; width?: number; height?: number}>;
      };
    };
  }
  const payload = (await resp.json()) as FxTwitterPayload;
  const videos = (payload.tweet?.media?.videos || [])
    .filter((v) => typeof v.url === 'string' && v.url.startsWith('https://'))
    .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));

  if (!videos[0]?.url) {
    throw new Error('لا يحتوي هذا المنشور على فيديو.');
  }

  const sizeBytes = await downloadStreamToTempFile(
    videos[0].url,
    destPath,
    maxBytes,
    ['twimg.com', 'fxtwitter.com', 'twitter.com', 'x.com'],
    'https://x.com/',
    20_000,
  );
  return {
    platform: 'twitter',
    filename: 'x-video-hd.mp4',
    title: typeof payload.tweet?.text === 'string' ? payload.tweet.text.slice(0, 120) : '',
    sizeBytes,
  };
}

async function tryFacebookDirectHtmlFallback(
  cleanUrl: string,
  destPath: string,
  maxBytes: number,
): Promise<number> {
  const fbRoots = ['facebook.com', 'fb.watch', 'fb.com', 'fbcdn.net', 'fbsbx.com'];
  let currentUrl = await assertSafeCdnDownloadUrl(cleanUrl, fbRoots);
  let html = '';

  for (let hop = 0; hop < 6; hop++) {
    const resp = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
        'Sec-Fetch-Mode': 'navigate',
      },
    });
    if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
      const nextLoc = resp.headers.get('location')!;
      currentUrl = await assertSafeCdnDownloadUrl(new URL(nextLoc, currentUrl).toString(), fbRoots);
      continue;
    }
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    html = await resp.text();
    break;
  }

  if (!html) {
    throw new Error('تعذر قراءة صفحة الفيديو.');
  }

  const patterns = [
    /"browser_native_hd_url"\s*:\s*"([^"]+)"/,
    /"playable_url_quality_hd"\s*:\s*"([^"]+)"/,
    /"browser_native_sd_url"\s*:\s*"([^"]+)"/,
    /"playable_url"\s*:\s*"([^"]+)"/,
    /<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+property=["']og:video:secure_url["'][^>]+content=["']([^"']+)["']/i,
  ];

  const candidates: string[] = [];
  for (const pat of patterns) {
    const m = html.match(pat);
    if (m && m[1]) {
      const decoded = m[1]
        .replace(/\\u0025/g, '%')
        .replace(/\\\//g, '/')
        .replace(/&amp;/g, '&');
      if (decoded.startsWith('https://')) {
        candidates.push(decoded);
      }
    }
  }

  for (const mediaUrl of candidates) {
    try {
      const bytes = await downloadStreamToTempFile(
        mediaUrl,
        destPath,
        maxBytes,
        ['fbcdn.net', 'facebook.com'],
        'https://www.facebook.com/',
      );
      if (bytes > 1024) return bytes;
    } catch {
      // Try next candidate
    }
  }

  throw new Error('لم يتم العثور على رابط مباشر للفيديو (تأكد أن المنشور عام وليس خاصاً).');
}

async function tryYouTubeYtdlCore(
  cleanUrl: string,
  destPath: string,
  maxBytes: number,
): Promise<ImportedVideoMetadata> {
  const info = await ytdlClient.getInfo(cleanUrl, {
    signal: AbortSignal.timeout(10_000),
  });
  const mp4Formats = info.formats
    .filter((f: VideoFormat) => f.hasVideo && f.hasAudio && f.container === 'mp4' && Boolean(f.url))
    .sort((a: VideoFormat, b: VideoFormat) => (b.height || 0) - (a.height || 0));

  const chosen =
    mp4Formats[0] ||
    chooseFormat(info.formats, {
      quality: Quality.Highest,
      filter: {hasVideo: true, hasAudio: true},
    });
  if (!chosen?.url) {
    throw new Error('لم يتم العثور على جودة مناسبة من يوتيوب.');
  }

  const sizeBytes = await downloadStreamToTempFile(
    chosen.url,
    destPath,
    maxBytes,
    ['googlevideo.com', 'youtube.com'],
    'https://www.youtube.com/',
    25_000,
  );
  const title = info.videoDetails?.title || 'youtube-video';
  return {
    platform: 'youtube',
    filename: `youtube-${title.slice(0, 32)}.mp4`.replace(/[^a-zA-Z0-9._-]/g, '_'),
    title: title.slice(0, 120),
    sizeBytes,
  };
}

export async function importVideoFromAnyPlatform(
  rawUrl: unknown,
  destPath: string,
  maxBytes: number,
  tempDir: string,
  ffmpegBin: string,
): Promise<ImportedVideoMetadata> {
  const validated = detectAndValidateVideoUrl(rawUrl);
  if (!validated) {
    throw new Error(
      'الرابط غير مدعوم أو غير صحيح. الصق رابط فيديو من تيك توك أو فيسبوك أو إنستجرام أو X أو يوتيوب.',
    );
  }

  const {url: cleanUrl, platform} = validated;
  await assertSafePublicHost(new URL(cleanUrl).hostname);

  // 1. TikTok tries watermark-free HD tikwm first, then falls back cleanly to yt-dlp
  if (platform === 'tiktok') {
    try {
      return await importTikTokWatermarkFree(cleanUrl, destPath, maxBytes);
    } catch (tikErr) {
      console.warn('TikTok primary extractor failed, trying yt-dlp fallback:', tikErr instanceof Error ? tikErr.message : tikErr);
      if (fs.existsSync(destPath)) {
        await fs.promises.unlink(destPath).catch(() => undefined);
      }
    }
  }

  // 2. X / Twitter tries fast direct fxtwitter JSON API first
  if (platform === 'twitter') {
    try {
      return await tryTwitterFxApi(cleanUrl, destPath, maxBytes);
    } catch (twErr) {
      console.warn('Twitter fx API failed, trying yt-dlp fallback:', twErr instanceof Error ? twErr.message : twErr);
      if (fs.existsSync(destPath)) {
        await fs.promises.unlink(destPath).catch(() => undefined);
      }
    }
  }

  // 3. YouTube tries @distube/ytdl-core fast (10s), then yt-dlp (15s) — fail fast if YouTube demands bot check
  let youtubeBotBlocked = false;
  if (platform === 'youtube') {
    try {
      return await tryYouTubeYtdlCore(cleanUrl, destPath, maxBytes);
    } catch (ytErr) {
      const msg = ytErr instanceof Error ? ytErr.message : String(ytErr);
      if (/not a bot|sign in|consent/i.test(msg)) {
        youtubeBotBlocked = true;
      }
      if (fs.existsSync(destPath)) {
        await fs.promises.unlink(destPath).catch(() => undefined);
      }
    }
  }

  // 4. Universal yt-dlp extractor (TikTok fallback, Facebook, Instagram, Twitter/X, YouTube, Vimeo, Reddit, etc.)
  const ytDlp = youtubeBotBlocked ? null : await ensureYtDlpBinary(tempDir);
  if (ytDlp) {
    try {
      const args: string[] = [
        '--no-playlist',
        '--no-warnings',
        '--socket-timeout',
        '15',
        '--max-filesize',
        '250M',
        '--js-runtimes',
        'node',
        '-f',
        'best[height<=1080][ext=mp4]/bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
        '--merge-output-format',
        'mp4',
        '-o',
        destPath,
      ];
      if (ffmpegBin && path.isAbsolute(ffmpegBin)) {
        args.push('--ffmpeg-location', path.dirname(ffmpegBin));
      }
      args.push('--', cleanUrl);

      await execFileAsync(ytDlp, args, {
        timeout: platform === 'youtube' ? 18_000 : 40_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      if (fs.existsSync(destPath)) {
        const stat = await fs.promises.stat(destPath);
        if (stat.size > 1024 && stat.size <= maxBytes) {
          return {
            platform,
            filename: `${platform}-video-hd.mp4`,
            title: '',
            sizeBytes: stat.size,
          };
        }
      }
    } catch (dlpErr) {
      const errDetail = (dlpErr as {stderr?: string})?.stderr || (dlpErr instanceof Error ? dlpErr.message : String(dlpErr));
      console.warn(`yt-dlp failed for ${platform}:`, errDetail.slice(0, 220).replace(/\n/g, ' '));
      if (fs.existsSync(destPath)) {
        await fs.promises.unlink(destPath).catch(() => undefined);
      }
    }
  }

  // 5. Direct HTML fallback for Facebook public links / Reels
  if (platform === 'facebook') {
    const bytes = await tryFacebookDirectHtmlFallback(cleanUrl, destPath, maxBytes);
    return {
      platform: 'facebook',
      filename: 'facebook-video-hd.mp4',
      title: '',
      sizeBytes: bytes,
    };
  }

  if (platform === 'youtube') {
    throw new Error(
      'يوتيوب يمنع التحميل المباشر من الخادم حالياً (تحقق روبوت). نزّل الفيديو على جهازك وارفعه هنا مباشرة وسيعمل بأعلى جودة.',
    );
  }

  if (platform === 'instagram') {
    throw new Error(
      'إنستجرام يحتاج أن يكون الحساب عاماً (أو يمنع السحب المباشر أحياناً). نزّل الريلز على جهازك وارفعه هنا مباشرة.',
    );
  }

  throw new Error(
    'تعذر جلب الفيديو من هذا الرابط. تأكد أن الفيديو عام وليس خاصاً أو محذوفاً، أو ارفعه مباشرة من جهازك.',
  );
}

const COUB_ALLOWED_ROOTS = [
  'coub.com',
  'attachments-cdn-s.coub.com',
  'cdn.coub.com',
  'coub-attachments.akamaized.net',
  'coub-anubis-a.akamaized.net',
  'coubsecure-s.akamaihd.net',
];

export async function importCoubMemeClip(
  mediaUrl: unknown,
  destPath: string,
  maxBytes: number,
  titleHint?: unknown,
): Promise<ImportedVideoMetadata> {
  if (typeof mediaUrl !== 'string' || !mediaUrl.trim() || mediaUrl.length > 1000) {
    throw new Error('رابط فيديو الميمز غير صالح.');
  }

  const cleanTitle = typeof titleHint === 'string' ? titleHint.trim().slice(0, 100) : '';
  const sizeBytes = await downloadStreamToTempFile(
    mediaUrl.trim(),
    destPath,
    maxBytes,
    COUB_ALLOWED_ROOTS,
    'https://coub.com/',
  );

  const safeSlug = cleanTitle
    ? cleanTitle.replace(/[^a-zA-Z0-9\u0600-\u06FF._-]/g, '_').slice(0, 40)
    : 'meme-clip';

  return {
    platform: 'social',
    filename: `${safeSlug || 'meme-clip'}.mp4`,
    title: cleanTitle,
    sizeBytes,
  };
}

export async function extractServerWaveformPeaks(
  ffmpegBin: string,
  videoPath: string,
  barsCount = 72,
): Promise<number[] | null> {
  try {
    const {stdout} = await execFileAsync(
      ffmpegBin,
      ['-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '4000', '-f', 's16le', 'pipe:1'],
      {encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 10_000},
    );
    const totalSamples = Math.floor(stdout.length / 2);
    if (totalSamples < barsCount) return null;

    const blockSize = Math.max(1, Math.floor(totalSamples / barsCount));
    const peaks: number[] = [];
    let maxPeak = 0;

    for (let i = 0; i < barsCount; i++) {
      const start = i * blockSize;
      const end = Math.min(totalSamples, start + blockSize);
      let peak = 0;
      const step = Math.max(1, Math.floor((end - start) / 80));
      for (let s = start; s < end; s += step) {
        const val = Math.abs(stdout.readInt16LE(s * 2)) / 32768;
        if (val > peak) peak = val;
      }
      peaks.push(peak);
      if (peak > maxPeak) maxPeak = peak;
    }

    if (maxPeak < 0.002) {
      return Array(barsCount).fill(0.08);
    }

    return peaks.map((p) => Number(Math.max(0.1, Math.min(1, p / maxPeak)).toFixed(3)));
  } catch {
    return null;
  }
}
