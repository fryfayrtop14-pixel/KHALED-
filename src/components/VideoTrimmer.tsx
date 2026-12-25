import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Pause, Play, RotateCcw, Volume2, VolumeX} from 'lucide-react';
import type {CaptionPosition, StickerFit, StickerShape} from '../types/sticker';
import {formatSeconds} from '../utils/stickerCanvas';

interface VideoTrimmerProps {
  videoUrl: string;
  duration: number;
  startTime: number;
  endTime: number;
  speed: number;
  shape: StickerShape;
  fit: StickerFit;
  whiteBorder: boolean;
  caption: string;
  captionPosition: CaptionPosition;
  captionColor: string;
  waveformPeaks: number[];
  hasAudio: boolean;
  onRangeChange: (nextStart: number, nextEnd: number) => void;
  onDurationLoaded: (dur: number) => void;
}

export function VideoTrimmer({
  videoUrl,
  duration,
  startTime,
  endTime,
  speed,
  shape,
  fit,
  whiteBorder,
  caption,
  captionPosition,
  captionColor,
  waveformPeaks,
  hasAudio,
  onRangeChange,
  onDurationLoaded,
}: VideoTrimmerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastLoopSeekAtRef = useRef<number>(0);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);

  const maxClipSourceSeconds = 15.0 * speed;
  const outputDuration = Math.max(0.3, (endTime - startTime) / speed);

  const syncPlayheadDom = (timeSec: number) => {
    if (!playheadRef.current || duration <= 0) return;
    const pct = Math.max(0, Math.min(100, (timeSec / duration) * 100));
    playheadRef.current.style.left = `${pct}%`;
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = isMuted;
  }, [isMuted]);

  // Direct DOM playhead animation loop (zero React re-renders during playback)
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    const tick = () => {
      const video = videoRef.current;
      if (video) {
        const now = performance.now();
        if (video.currentTime >= endTime && !video.seeking && now - lastLoopSeekAtRef.current > 180) {
          lastLoopSeekAtRef.current = now;
          video.currentTime = startTime;
        }
        syncPlayheadDom(video.currentTime);
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPlaying, startTime, endTime, duration]);

  useEffect(() => {
    syncPlayheadDom(startTime);
  }, [startTime, duration]);

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    if (Number.isFinite(video.duration) && video.duration > 0) {
      onDurationLoaded(video.duration);
      return;
    }
    if (video.duration === Number.POSITIVE_INFINITY) {
      const fixInfinityDuration = () => {
        if (!Number.isFinite(video.duration) || video.duration <= 0) return;
        video.removeEventListener('durationchange', fixInfinityDuration);
        const resolved = video.duration;
        video.currentTime = 0;
        onDurationLoaded(resolved);
      };
      video.addEventListener('durationchange', fixInfinityDuration);
      try {
        video.currentTime = 1e10;
      } catch {
        video.removeEventListener('durationchange', fixInfinityDuration);
      }
    }
  };

  const handleDurationChange = () => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    if (Math.abs(duration - video.duration) > 0.25 && duration === 0) {
      onDurationLoaded(video.duration);
    }
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    const now = performance.now();
    if (video.currentTime >= endTime && !video.seeking && now - lastLoopSeekAtRef.current > 180) {
      lastLoopSeekAtRef.current = now;
      video.currentTime = startTime;
    }
    if (!isPlaying) {
      syncPlayheadDom(video.currentTime);
    }
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      if (video.currentTime < startTime || video.currentTime >= endTime) {
        video.currentTime = startTime;
      }
      video.playbackRate = speed;
      void video.play().catch(() => undefined);
      setIsPlaying(true);
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const restartClip = () => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = startTime;
    video.playbackRate = speed;
    syncPlayheadDom(startTime);
    void video.play().catch(() => undefined);
    setIsPlaying(true);
  };

  const handleTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!trackRef.current || duration <= 0) return;
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const clickedTime = ratio * duration;
    const span = endTime - startTime;
    const nextStart = Math.max(0, Math.min(duration - span, clickedTime - span / 2));
    const nextEnd = Math.min(duration, nextStart + span);
    onRangeChange(Number(nextStart.toFixed(2)), Number(nextEnd.toFixed(2)));
    if (videoRef.current) {
      videoRef.current.currentTime = nextStart;
      syncPlayheadDom(nextStart);
    }
  };

  const handleStartInput = (rawVal: number) => {
    const safeDuration = Math.max(1, duration || 15);
    const clampedStart = Math.max(0, Math.min(rawVal, safeDuration - 0.5));
    let nextEnd = endTime;
    if (nextEnd <= clampedStart + 0.4) {
      nextEnd = Math.min(safeDuration, clampedStart + 0.5);
    }
    if (nextEnd - clampedStart > maxClipSourceSeconds) {
      nextEnd = Math.min(safeDuration, clampedStart + maxClipSourceSeconds);
    }
    onRangeChange(Number(clampedStart.toFixed(2)), Number(nextEnd.toFixed(2)));
    if (videoRef.current) {
      videoRef.current.currentTime = clampedStart;
      syncPlayheadDom(clampedStart);
    }
  };

  const handleEndInput = (rawVal: number) => {
    const safeDuration = Math.max(1, duration || 15);
    const clampedEnd = Math.min(safeDuration, Math.max(rawVal, 0.5));
    let nextStart = startTime;
    if (nextStart >= clampedEnd - 0.4) {
      nextStart = Math.max(0, clampedEnd - 0.5);
    }
    if (clampedEnd - nextStart > maxClipSourceSeconds) {
      nextStart = Math.max(0, clampedEnd - maxClipSourceSeconds);
    }
    onRangeChange(Number(nextStart.toFixed(2)), Number(clampedEnd.toFixed(2)));
    if (videoRef.current) {
      videoRef.current.currentTime = nextStart;
      syncPlayheadDom(nextStart);
    }
  };

  const shapeClass =
    shape === 'circle'
      ? 'rounded-full'
      : shape === 'rounded'
      ? 'rounded-[36px]'
      : 'rounded-lg';

  const startPct = duration > 0 ? (startTime / duration) * 100 : 0;
  const endPct = duration > 0 ? (endTime / duration) * 100 : 100;

  const waveformBars = useMemo(
    () =>
      waveformPeaks.map((peak, index) => {
        const barPct = ((index + 0.5) / waveformPeaks.length) * 100;
        const inWindow = barPct >= startPct && barPct <= endPct;
        return (
          <div
            key={index}
            className={`flex-1 rounded-full ${inWindow ? 'bg-teal-400' : 'bg-slate-700/70'}`}
            style={{height: `${Math.round(peak * 82)}%`}}
          />
        );
      }),
    [waveformPeaks, startPct, endPct],
  );

  return (
    <div className="space-y-5">
      {/* Live 1:1 WYSIWYG Sticker Frame Preview with Audio */}
      <div className="flex flex-col items-center gap-4">
        <div className="relative w-full max-w-[320px] aspect-square sticker-checkerboard border border-white/[0.08] rounded-2xl p-3 flex items-center justify-center">
          <div
            onClick={togglePlay}
            className={`relative w-full h-full overflow-hidden cursor-pointer select-none transition-all duration-150 ${shapeClass} ${
              whiteBorder ? 'ring-4 ring-white shadow-sm' : ''
            } ${fit === 'contain' ? 'bg-[#0D1119]' : 'bg-[#090B10]'}`}
          >
            <video
              ref={videoRef}
              src={videoUrl}
              preload="auto"
              playsInline
              onLoadedMetadata={handleLoadedMetadata}
              onDurationChange={handleDurationChange}
              onTimeUpdate={handleTimeUpdate}
              onEnded={() => setIsPlaying(false)}
              className={`w-full h-full ${fit === 'contain' ? 'object-contain' : 'object-cover'}`}
            />

            {/* Live Arabic Caption Preview */}
            {caption.trim() && (
              <div
                className={`pointer-events-none absolute inset-x-3 flex justify-center ${
                  captionPosition === 'top' ? 'top-4' : 'bottom-4'
                }`}
              >
                <p
                  className="text-center font-extrabold text-xl leading-snug px-2 break-words"
                  style={{
                    color: captionColor,
                    textShadow:
                      '-2px -2px 0 #090b10, 2px -2px 0 #090b10, -2px 2px 0 #090b10, 2px 2px 0 #090b10, 0 3px 6px rgba(9,11,16,0.75)',
                  }}
                >
                  {caption}
                </p>
              </div>
            )}

            {/* Center Play Hint when paused */}
            {!isPlaying && (
              <div className="absolute inset-0 bg-black/35 flex items-center justify-center">
                <span className="w-12 h-12 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center shadow-md">
                  <Play className="w-5 h-5 fill-current mr-0.5" />
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Playback & Audio Controls */}
        <div className="w-full flex flex-wrap items-center justify-between gap-3 px-1">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-teal-600 text-white text-sm font-bold hover:bg-teal-500 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              <span>{isPlaying ? 'إيقاف مؤقت' : 'تشغيل بالصوت'}</span>
            </button>

            <button
              type="button"
              onClick={restartClip}
              title="إعادة من بداية المقطع"
              className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-white/10 bg-[#171C28] text-slate-200 hover:bg-[#1F2636] transition-colors cursor-pointer shrink-0"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              title={isMuted ? 'تشغيل الصوت' : 'كتم الصوت'}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                isMuted
                  ? 'border-amber-500/40 bg-amber-950/50 text-amber-200'
                  : 'border-white/10 bg-[#171C28] text-slate-200 hover:bg-[#1F2636]'
              }`}
            >
              {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-teal-400" />}
              <span>{isMuted ? 'مكتوم' : hasAudio ? 'الصوت شغال' : 'بدون مسار صوت'}</span>
            </button>
          </div>

          <div className="text-xs text-slate-400 font-mono tabular-nums">
            <span>{formatSeconds(startTime)}</span>
            <span className="mx-1.5">—</span>
            <span>{formatSeconds(endTime)}</span>
            <span className="mx-1.5">·</span>
            <span className={outputDuration > 15.05 ? 'text-red-400 font-semibold' : 'text-amber-300 font-semibold'}>
              مدة الملصق: {formatSeconds(outputDuration)}
            </span>
          </div>
        </div>
      </div>

      {/* Audio Waveform & Trim Window */}
      <div className="border border-white/[0.08] rounded-xl bg-[#0D1119] p-4 space-y-4">
        <div className="flex items-center justify-between text-xs text-slate-300">
          <span className="font-medium text-slate-100">موجة الصوت وتحديد الجزء المطلوب (المدة المتاحة حتى 15 ثانية)</span>
          <span className="font-mono tabular-nums text-slate-400">الإجمالي: {formatSeconds(duration)}</span>
        </div>

        {outputDuration > 8 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] leading-relaxed text-amber-200/90 bg-amber-950/35 border border-amber-500/20 rounded-lg px-3 py-2">
            <span>
              لأعلى وضوح وأسلس حركة بدون لاج خالص، يُفضّل <strong>3 إلى 7 ثوانٍ</strong> لأن واتساب يحدد حجم الملصق بـ 500 KB.
            </span>
            <button
              type="button"
              onClick={() => {
                const safeDuration = Math.max(1, duration || 15);
                const nextEnd = Math.min(safeDuration, startTime + 6 * speed);
                onRangeChange(Number(startTime.toFixed(2)), Number(nextEnd.toFixed(2)));
              }}
              className="px-2.5 py-1 rounded-md bg-amber-500 text-slate-950 font-bold hover:bg-amber-400 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              خلّيها 6 ثوانٍ بدون لاج
            </button>
          </div>
        )}

        {/* Waveform Timeline (LTR for standard time progression) */}
        <div
          ref={trackRef}
          dir="ltr"
          onClick={handleTrackClick}
          className="relative h-16 bg-[#080A0F] border border-white/[0.08] rounded-lg overflow-hidden cursor-pointer select-none flex items-center px-1 gap-0.5"
          title="اضغط على أي مكان في الموجة لتحريك نافذة القص"
        >
          {/* Dimmed unselected left/right regions */}
          <div
            className="absolute inset-y-0 left-0 bg-black/50 pointer-events-none"
            style={{width: `${startPct}%`}}
          />
          <div
            className="absolute inset-y-0 right-0 bg-black/50 pointer-events-none"
            style={{width: `${Math.max(0, 100 - endPct)}%`}}
          />

          {/* Active trim window highlight */}
          <div
            className="absolute inset-y-0 border-x-2 border-teal-400 bg-teal-500/15 pointer-events-none"
            style={{
              left: `${startPct}%`,
              width: `${Math.max(2, endPct - startPct)}%`,
            }}
          />

          {/* Memoized Waveform Bars */}
          {waveformBars}

          {/* Zero-rerender Playhead */}
          <div
            ref={playheadRef}
            className="absolute inset-y-0 w-0.5 bg-amber-400 pointer-events-none will-change-[left]"
            style={{left: `${startPct}%`}}
          />
        </div>

        {/* Precision Start & End Sliders */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" dir="ltr">
          <label className="block space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400" dir="rtl">
              <span>بداية المقطع</span>
              <span className="font-mono tabular-nums text-teal-300 font-medium">{startTime.toFixed(1)}s</span>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(0.5, duration - 0.4)}
              step={0.1}
              value={startTime}
              onChange={(e) => handleStartInput(Number(e.target.value))}
              className="w-full accent-teal-500 cursor-pointer"
            />
          </label>

          <label className="block space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400" dir="rtl">
              <span>نهاية المقطع</span>
              <span className="font-mono tabular-nums text-amber-300 font-medium">{endTime.toFixed(1)}s</span>
            </div>
            <input
              type="range"
              min={0.5}
              max={Math.max(0.5, duration)}
              step={0.1}
              value={endTime}
              onChange={(e) => handleEndInput(Number(e.target.value))}
              className="w-full accent-amber-500 cursor-pointer"
            />
          </label>
        </div>
      </div>
    </div>
  );
}
