export type AiStickerMotion = 'bounce' | 'shake' | 'pulse' | 'zoom' | 'swing';
export type AiStickerTheme =
  | 'obsidian_gold'
  | 'crimson_drama'
  | 'teal_electric'
  | 'emerald_comedy'
  | 'sunset_fire';
export type AiStickerSoundMood =
  | 'comedy_pop'
  | 'dramatic_boom'
  | 'sad_wah'
  | 'victory_chime'
  | 'sarcastic_boing';

export interface AiStickerDesignSpec {
  id: string;
  headlineAr: string;
  punchlineAr: string;
  emoji: string;
  motion: AiStickerMotion;
  theme: AiStickerTheme;
  soundMood: AiStickerSoundMood;
  shape: 'square' | 'rounded' | 'circle';
  captionColor: '#ffffff' | '#fde047' | '#6ee7b7';
}

interface ThemePalette {
  bgCenter: string;
  bgEdge: string;
  ring: string;
  headlineColor: string;
  punchlineColor: string;
  barColor: string;
}

const THEME_PALETTES: Record<AiStickerTheme, ThemePalette> = {
  obsidian_gold: {
    bgCenter: '#1f2433',
    bgEdge: '#090b10',
    ring: '#f59e0b',
    headlineColor: '#fde047',
    punchlineColor: '#ffffff',
    barColor: '#f59e0b',
  },
  crimson_drama: {
    bgCenter: '#3b0d19',
    bgEdge: '#0b060a',
    ring: '#ef4444',
    headlineColor: '#ffffff',
    punchlineColor: '#fde047',
    barColor: '#f87171',
  },
  teal_electric: {
    bgCenter: '#0f2d36',
    bgEdge: '#070b10',
    ring: '#14b8a6',
    headlineColor: '#5eead4',
    punchlineColor: '#ffffff',
    barColor: '#2dd4bf',
  },
  emerald_comedy: {
    bgCenter: '#0e2d24',
    bgEdge: '#070b0a',
    ring: '#10b981',
    headlineColor: '#fde047',
    punchlineColor: '#d1fae5',
    barColor: '#34d399',
  },
  sunset_fire: {
    bgCenter: '#3a1a0d',
    bgEdge: '#0b0709',
    ring: '#fb923c',
    headlineColor: '#fef08a',
    punchlineColor: '#ffffff',
    barColor: '#fb923c',
  },
};

function wrapArabicLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2,
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

function scheduleSoundMood(
  audioCtx: AudioContext,
  dest: MediaStreamAudioDestinationNode,
  soundMood: AiStickerSoundMood,
): void {
  const now = audioCtx.currentTime + 0.05;

  const playTone = (
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    startOffset: number,
    dur: number,
    peakGain = 0.25,
  ) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, now + startOffset);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + startOffset + dur);

    gain.gain.setValueAtTime(0.001, now + startOffset);
    gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + dur);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(now + startOffset);
    osc.stop(now + startOffset + dur + 0.02);
  };

  switch (soundMood) {
    case 'dramatic_boom':
      playTone('sawtooth', 190, 55, 0.0, 0.75, 0.28);
      playTone('triangle', 320, 110, 0.12, 0.55, 0.22);
      playTone('sine', 440, 220, 0.9, 0.5, 0.18);
      break;
    case 'sad_wah':
      playTone('sawtooth', 392, 370, 0.0, 0.42, 0.18);
      playTone('sawtooth', 370, 349, 0.44, 0.42, 0.18);
      playTone('sawtooth', 349, 311, 0.88, 0.45, 0.18);
      playTone('sawtooth', 311, 220, 1.35, 0.85, 0.2);
      break;
    case 'victory_chime':
      playTone('triangle', 523.25, 523.25, 0.0, 0.24, 0.22);
      playTone('triangle', 659.25, 659.25, 0.22, 0.24, 0.22);
      playTone('triangle', 783.99, 783.99, 0.44, 0.28, 0.24);
      playTone('sine', 1046.5, 1046.5, 0.72, 0.75, 0.26);
      break;
    case 'sarcastic_boing':
      playTone('sine', 260, 740, 0.05, 0.35, 0.25);
      playTone('sine', 720, 290, 0.42, 0.45, 0.22);
      playTone('triangle', 480, 620, 1.05, 0.35, 0.18);
      break;
    case 'comedy_pop':
    default:
      playTone('sine', 340, 920, 0.05, 0.18, 0.24);
      playTone('sine', 440, 1180, 0.32, 0.18, 0.24);
      playTone('triangle', 587.33, 880, 0.65, 0.32, 0.22);
      playTone('sine', 783.99, 1046.5, 1.15, 0.45, 0.2);
      break;
  }
}

export async function renderAiStickerToVideoFile(spec: AiStickerDesignSpec): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas unavailable');
  }

  const stream = canvas.captureStream(24);
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => undefined);
  }
  const dest = audioCtx.createMediaStreamDestination();
  scheduleSoundMood(audioCtx, dest, spec.soundMood);

  const combinedStream = new MediaStream([
    ...stream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
    ? 'video/webm;codecs=vp8,opus'
    : 'video/webm';

  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: 1_500_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const recordingPromise = new Promise<File>((resolve) => {
    recorder.onstop = () => {
      void audioCtx.close().catch(() => undefined);
      const blob = new Blob(chunks, {type: 'video/webm'});
      const safeSlug =
        spec.headlineAr
          .replace(/[^\p{L}\p{N}_-]+/gu, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 28) || 'ai-sticker';
      resolve(new File([blob], `${safeSlug}.webm`, {type: 'video/webm'}));
    };
  });

  const palette = THEME_PALETTES[spec.theme] || THEME_PALETTES.obsidian_gold;
  const durationMs = 2600;
  const startMs = performance.now();

  recorder.start();

  await new Promise<void>((resolve) => {
    const drawFrame = () => {
      const elapsed = performance.now() - startMs;
      const t = Math.min(1, elapsed / durationMs);
      const phase = t * Math.PI * 2;

      // Radial studio backdrop
      const grad = ctx.createRadialGradient(256, 230, 20, 256, 256, 360);
      grad.addColorStop(0, palette.bgCenter);
      grad.addColorStop(1, palette.bgEdge);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 512, 512);

      // Subtle glowing halo ring behind emoji
      const pulseScale = 1 + Math.sin(phase * 3) * 0.08;
      ctx.save();
      ctx.translate(256, 224);
      ctx.scale(pulseScale, pulseScale);
      ctx.beginPath();
      ctx.arc(0, 0, 124, 0, Math.PI * 2);
      ctx.strokeStyle = palette.ring;
      ctx.globalAlpha = 0.28 + Math.abs(Math.sin(phase * 2)) * 0.22;
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.restore();

      // Animated Emoji Centerpiece
      ctx.save();
      let dx = 0;
      let dy = 0;
      let rot = 0;
      let scale = 1;

      if (spec.motion === 'bounce') {
        dy = -Math.abs(Math.sin(phase * 3)) * 22;
        scale = 1 + Math.sin(phase * 6) * 0.06;
      } else if (spec.motion === 'shake') {
        dx = Math.sin(phase * 8) * 14;
        rot = Math.sin(phase * 8) * 0.11;
      } else if (spec.motion === 'zoom') {
        scale = 0.92 + Math.abs(Math.sin(phase * 2)) * 0.24;
      } else if (spec.motion === 'swing') {
        rot = Math.sin(phase * 3) * 0.18;
      } else {
        scale = 1 + Math.sin(phase * 3) * 0.12;
      }

      ctx.translate(256 + dx, 224 + dy);
      ctx.rotate(rot);
      ctx.scale(scale, scale);
      ctx.font = '136px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(spec.emoji || '😂', 0, 6);
      ctx.restore();

      // Top Headline
      ctx.save();
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 42px "Cairo", "Tajawal", system-ui, sans-serif';
      const topLines = wrapArabicLines(ctx, spec.headlineAr, 456, 2);
      topLines.forEach((line, i) => {
        const y = topLines.length === 1 ? 66 : 48 + i * 44;
        ctx.lineJoin = 'round';
        ctx.lineWidth = 10;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
        ctx.strokeText(line, 256, y);
        ctx.fillStyle = palette.headlineColor;
        ctx.fillText(line, 256, y);
      });

      // Bottom Punchline
      if (spec.punchlineAr.trim()) {
        ctx.font = '800 34px "Cairo", "Tajawal", system-ui, sans-serif';
        const bottomLines = wrapArabicLines(ctx, spec.punchlineAr, 456, 2);
        const baseY = bottomLines.length === 1 ? 396 : 374;
        bottomLines.forEach((line, i) => {
          const y = baseY + i * 38;
          ctx.lineJoin = 'round';
          ctx.lineWidth = 9;
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
          ctx.strokeText(line, 256, y);
          ctx.fillStyle = palette.punchlineColor;
          ctx.fillText(line, 256, y);
        });
      }
      ctx.restore();

      // Bottom Audio Spectrum Bars
      ctx.save();
      ctx.fillStyle = palette.barColor;
      ctx.globalAlpha = 0.85;
      for (let i = 0; i < 14; i++) {
        const h = 10 + Math.abs(Math.sin(t * 16 + i * 0.65)) * 28;
        ctx.fillRect(102 + i * 23, 474 - h / 2, 12, h);
      }
      ctx.restore();

      if (elapsed < durationMs) {
        requestAnimationFrame(drawFrame);
      } else {
        recorder.stop();
        resolve();
      }
    };
    requestAnimationFrame(drawFrame);
  });

  return recordingPromise;
}
