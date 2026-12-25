import type {CaptionPosition, StickerShape} from '../types/sticker';

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function generateMaskPngDataUrl(shape: StickerShape): string | null {
  if (shape === 'square') return null;

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Black exterior becomes alpha = 0 in ffmpeg alphamerge
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, 512, 512);

  // White interior becomes alpha = 255
  ctx.fillStyle = '#ffffff';
  if (shape === 'circle') {
    ctx.beginPath();
    ctx.arc(256, 256, 248, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
  } else {
    drawRoundedRectPath(ctx, 8, 8, 496, 496, 68);
    ctx.fill();
  }

  return canvas.toDataURL('image/png');
}

function wrapArabicLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 3);
}

export function generateOverlayPngDataUrl(options: {
  shape: StickerShape;
  whiteBorder: boolean;
  caption: string;
  captionPosition: CaptionPosition;
  captionColor: string;
}): string | null {
  const trimmedCaption = options.caption.trim();
  if (!options.whiteBorder && !trimmedCaption) {
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, 512, 512);

  if (options.whiteBorder) {
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 14;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (options.shape === 'circle') {
      ctx.beginPath();
      ctx.arc(256, 256, 241, 0, Math.PI * 2);
      ctx.stroke();
    } else if (options.shape === 'rounded') {
      drawRoundedRectPath(ctx, 15, 15, 482, 482, 62);
      ctx.stroke();
    } else {
      ctx.strokeRect(7, 7, 498, 498);
    }
    ctx.restore();
  }

  if (trimmedCaption) {
    ctx.save();
    ctx.font = '800 40px "Cairo", "IBM Plex Sans Arabic", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.direction = 'rtl';
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.miterLimit = 2;

    const lines = wrapArabicLines(ctx, trimmedCaption, 430);
    const lineHeight = 48;
    const totalHeight = lines.length * lineHeight;
    const startY =
      options.captionPosition === 'top'
        ? 56 + lineHeight / 2
        : 512 - 42 - totalHeight + lineHeight / 2;

    for (let i = 0; i < lines.length; i++) {
      const y = startY + i * lineHeight;
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 11;
      ctx.strokeText(lines[i], 256, y);

      ctx.fillStyle = options.captionColor || '#ffffff';
      ctx.fillText(lines[i], 256, y);
    }
    ctx.restore();
  }

  return canvas.toDataURL('image/png');
}

export async function extractAudioWaveform(
  file: File,
  barsCount = 72,
): Promise<{peaks: number[]; hasAudio: boolean}> {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) {
      return {peaks: Array(barsCount).fill(0.2), hasAudio: true};
    }

    // Avoid decoding large HD files into raw PCM in browser memory (prevents mobile lag)
    if (file.size > 12 * 1024 * 1024) {
      return {peaks: Array(barsCount).fill(0.32), hasAudio: true};
    }

    const arrayBuffer = await file.arrayBuffer();
    const audioCtx = new AudioCtx();
    try {
      const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
      const channelData = audioBuffer.getChannelData(0);
      const blockSize = Math.max(1, Math.floor(channelData.length / barsCount));
      const peaks: number[] = [];

      let maxPeak = 0;
      for (let i = 0; i < barsCount; i++) {
        const start = i * blockSize;
        const end = Math.min(channelData.length, start + blockSize);
        let peak = 0;
        const step = Math.max(1, Math.floor((end - start) / 120));
        for (let j = start; j < end; j += step) {
          const val = Math.abs(channelData[j]);
          if (val > peak) peak = val;
        }
        peaks.push(peak);
        if (peak > maxPeak) maxPeak = peak;
      }

      if (maxPeak < 0.002) {
        return {peaks: Array(barsCount).fill(0.08), hasAudio: false};
      }

      const normalized = peaks.map((p) => Math.max(0.1, Math.min(1, p / maxPeak)));
      return {peaks: normalized, hasAudio: true};
    } finally {
      await audioCtx.close().catch(() => undefined);
    }
  } catch {
    return {peaks: Array(barsCount).fill(0.25), hasAudio: false};
  }
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mimeMatch = header.match(/data:(.*?);base64/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/webp';
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], {type: mime});
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0.0 ث';
  return `${sec.toFixed(1)} ث`;
}
