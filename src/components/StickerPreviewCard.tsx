import React, {useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Film,
  Link2,
  Loader2,
  Play,
  Send,
  Share2,
  Volume2,
} from 'lucide-react';
import type {SendMode, StickerResult, WhatsAppSessionSnapshot} from '../types/sticker';
import {safeApiJson} from '../utils/apiClient';
import {dataUrlToBlob, formatBytes, formatSeconds} from '../utils/stickerCanvas';

interface StickerPreviewCardProps {
  sticker: StickerResult | null;
  isConverting: boolean;
  isExportingClip: boolean;
  cloudApiConfigured: boolean;
  session: WhatsAppSessionSnapshot;
  authToken: string | null;
  getFreshToken?: (forceRefresh?: boolean) => Promise<string | null>;
  sendMode: SendMode;
  onSendModeChange: (mode: SendMode) => void;
  phone: string;
  onPhoneChange: (phone: string) => void;
  onOpenLinkModal: () => void;
  onAuthExpired: () => void;
  onDownloadSticker: (sticker: StickerResult) => void;
  onExportAudioClip: () => void;
  hasVideoLoaded: boolean;
  uploadProgress?: number | null;
  onCancelConvert?: () => void;
  onPrepareVideoMode?: () => void;
}

export const StickerPreviewCard = React.memo(function StickerPreviewCard({
  sticker,
  isConverting,
  isExportingClip,
  cloudApiConfigured,
  session,
  authToken,
  getFreshToken,
  sendMode,
  onSendModeChange,
  phone,
  onPhoneChange,
  onOpenLinkModal,
  onAuthExpired,
  onDownloadSticker,
  onExportAudioClip,
  hasVideoLoaded,
  uploadProgress = null,
  onCancelConvert,
  onPrepareVideoMode,
}: StickerPreviewCardProps) {
  const [convertElapsedSec, setConvertElapsedSec] = useState(0);
  const [previewMode, setPreviewMode] = useState<'whatsapp' | 'transparent'>('whatsapp');
  const [isSending, setIsSending] = useState(false);
  const [replayNonce, setReplayNonce] = useState(0);
  const [stickerBlobUrl, setStickerBlobUrl] = useState<string | null>(null);
  const [audioBlobUrl, setAudioBlobUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pendingAudioSyncRef = useRef(false);

  useEffect(() => {
    if (!isConverting) {
      setConvertElapsedSec(0);
      return undefined;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setConvertElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isConverting]);
  const [sendFeedback, setSendFeedback] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
    waLink?: string;
  } | null>(null);

  const isLinked = session.status === 'connected';
  const canDirectSend = isLinked || cloudApiConfigured;

  useEffect(() => {
    if (sendMode === 'video_with_audio' && sticker?.videoDataUrl && sendFeedback?.type === 'info') {
      setSendFeedback({
        type: 'success',
        text: 'تم تجهيز الفيديو بالصوت بنجاح — اضغط زر الإرسال الآن.',
      });
    }
  }, [sendMode, sticker?.videoDataUrl, sendFeedback?.type]);

  useEffect(() => {
    setReplayNonce(0);
    if (!sticker?.stickerDataUrl) {
      setStickerBlobUrl(null);
      return;
    }
    const blob = dataUrlToBlob(sticker.stickerDataUrl);
    const url = URL.createObjectURL(blob);
    setStickerBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [sticker?.id, sticker?.stickerDataUrl]);

  useEffect(() => {
    if (!sticker?.audioDataUrl) {
      setAudioBlobUrl(null);
      return;
    }
    const blob = dataUrlToBlob(sticker.audioDataUrl);
    const url = URL.createObjectURL(blob);
    setAudioBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [sticker?.id, sticker?.audioDataUrl]);

  const handlePlaySyncedPreview = () => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
      pendingAudioSyncRef.current = true;
    }
    setReplayNonce((n) => n + 1);
  };

  const normalizeForWaLink = (raw: string): string => {
    let digits = raw.replace(/[\s\-().+]/g, '');
    if (/^01[0125]\d{8}$/.test(digits)) {
      digits = '2' + digits;
    } else if (digits.startsWith('00')) {
      digits = digits.slice(2);
    }
    return digits;
  };

  const handleSendToMyWhatsApp = async () => {
    if (!sticker) return;
    setSendFeedback(null);

    const trimmedPhone = phone.trim();
    const waDigits = normalizeForWaLink(trimmedPhone);

    if (canDirectSend) {
      if (sendMode === 'native_sound_sticker' && !sticker.audioDataUrl) {
        setSendFeedback({
          type: 'error',
          text: 'هذا الفيديو صامت لا يحتوي على صوت لدمجه داخل الملصق؛ اختر فيديو بصوت أو بدّل إلى «ملصق صامت».',
        });
        return;
      }

      if (sendMode === 'video_with_audio' && !sticker.videoDataUrl) {
        if (hasVideoLoaded && onPrepareVideoMode) {
          setSendFeedback({
            type: 'info',
            text: 'جاري تجهيز نسخة الفيديو بالصوت الآن، وبعد الانتهاء اضغط إرسال مرة أخرى.',
          });
          onPrepareVideoMode();
          return;
        }
        setSendFeedback({
          type: 'error',
          text: 'اضغط «تحويل وحفظ ملصق واتساب» مرة أخرى لتجهيز نسخة الفيديو بالصوت، أو استخدم زر «حفظ المقطع بالصوت (MP4)».',
        });
        return;
      }

      if (!isLinked && (!waDigits || waDigits.length < 7)) {
        setSendFeedback({
          type: 'error',
          text: 'اكتب رقم واتساب الخاص بك مع كود الدولة أولاً (مثال: 01016992853).',
        });
        return;
      }

      setIsSending(true);
      try {
        const buildSendForm = () => {
          const stickerBlob = dataUrlToBlob(sticker.stickerDataUrl);
          const form = new FormData();
          if (trimmedPhone) {
            form.append('phone', trimmedPhone);
          }
          form.append('sendMode', sendMode);
          form.append('durationSec', String(sticker.durationSec || 3));
          if (sticker.caption) {
            form.append('caption', sticker.caption);
          }
          form.append('sticker', stickerBlob, 'whatsapp-sticker.webp');

          if ((sendMode === 'native_sound_sticker' || sendMode === 'sticker_and_audio') && sticker.audioDataUrl) {
            const audioBlob = dataUrlToBlob(sticker.audioDataUrl);
            form.append('audio', audioBlob, 'voice-note.ogg');
          }
          if (sendMode === 'video_with_audio' && sticker.videoDataUrl) {
            const videoBlob = dataUrlToBlob(sticker.videoDataUrl);
            form.append('videoClip', videoBlob, 'clip.mp4');
          }
          return form;
        };

        const apiRes = await safeApiJson<{
          success?: boolean;
          sentWithSound?: boolean;
          nativeSoundSticker?: boolean;
          to?: string;
          linked?: boolean;
          error?: string;
        }>(
          '/api/whatsapp/send-sticker',
          () => ({
            method: 'POST',
            body: buildSendForm(),
          }),
          {authToken, getFreshToken, timeoutMs: 35_000},
        );

        if (apiRes.authExpired) {
          onAuthExpired();
          return;
        }

        const data = apiRes.data;

        if (apiRes.status === 503 && data.linked === false) {
          setSendFeedback({
            type: 'error',
            text: apiRes.error || data.error || 'حساب واتساب غير مربوط حالياً. اربطه الآن لإرسال الملصق.',
          });
          onOpenLinkModal();
          return;
        }

        if (!apiRes.ok || !data.success) {
          const fallbackMsg =
            apiRes.status === 413
              ? 'حجم الملف أكبر من الحد المسموح للإرسال المباشر.'
              : apiRes.status === 502 || apiRes.status === 504
              ? 'خادم واتساب يستغرق وقتاً للاتصال أو إعادة الربط؛ حاول مجدداً بعد لحظات.'
              : 'تعذر إرسال الملصق عبر واتساب.';
          setSendFeedback({
            type: 'error',
            text: apiRes.error || data.error || fallbackMsg,
          });
          return;
        }

        const successText =
          data.nativeSoundSticker && data.sentWithSound
            ? `تم إرسال الملصق الناطق بالصوت بداخله مباشرة إلى واتساب (+${data.to})!`
            : sendMode === 'video_with_audio' && data.sentWithSound
            ? `تم إرسال الفيديو بالصوت مباشرة إلى واتساب (+${data.to})!`
            : data.sentWithSound
            ? `تم إرسال الملصق + البصمة الصوتية مباشرة إلى واتساب (+${data.to})!`
            : `تم إرسال الملصق مباشرة إلى واتساب (+${data.to})!`;

        setSendFeedback({
          type: 'success',
          text: successText,
          waLink: `https://wa.me/${data.to}`,
        });
      } catch (err) {
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        const isTimeout =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        const msg = offline
          ? 'انقطع اتصال الإنترنت على جهازك أثناء الإرسال.'
          : isTimeout
          ? 'انتهت مهلة الإرسال إلى واتساب؛ تأكد من الإنترنت واستقرار ربط واتساب ثم حاول مجدداً.'
          : err instanceof Error && err.message && !err.message.includes('JSON')
          ? `تعذر إكمال الإرسال: ${err.message}`
          : 'تعذر الوصول للخادم أثناء الإرسال؛ تحقق من الإنترنت وحاول مجدداً.';
        setSendFeedback({
          type: 'error',
          text: msg,
        });
      } finally {
        setIsSending(false);
      }
      return;
    }

    onOpenLinkModal();
  };

  const handleDirectDownload = () => {
    if (!sticker) return;
    if (sendMode === 'video_with_audio' && sticker.videoDataUrl) {
      const videoBlob = dataUrlToBlob(sticker.videoDataUrl);
      const url = URL.createObjectURL(videoBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ts-malik-magal-${sticker.id.slice(0, 6)}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15_000);
      return;
    }
    onDownloadSticker(sticker);
  };

  const handleQuickShare = async () => {
    if (!sticker) return;
    if (sendMode === 'video_with_audio' && sticker.videoDataUrl) {
      const videoBlob = dataUrlToBlob(sticker.videoDataUrl);
      const videoFile = new File([videoBlob], 'whatsapp-sticker-with-sound.mp4', {type: 'video/mp4'});
      if (typeof navigator !== 'undefined' && navigator.canShare && navigator.canShare({files: [videoFile]})) {
        try {
          await navigator.share({files: [videoFile], title: 'ملصق فيديو بالصوت'});
          return;
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
        }
      }
      handleDirectDownload();
      return;
    }

    const blob = dataUrlToBlob(sticker.stickerDataUrl);
    const file = new File([blob], 'whatsapp-sticker.webp', {type: 'image/webp'});
    if (typeof navigator !== 'undefined' && navigator.canShare && navigator.canShare({files: [file]})) {
      try {
        await navigator.share({files: [file], title: 'ملصق واتساب'});
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    onDownloadSticker(sticker);
  };

  return (
    <div className="bg-[#11151E]/95 border border-white/[0.08] rounded-2xl p-5 sm:p-6 space-y-5 shadow-xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-100">معاينة الملصق والإرسال</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            مقاس 512×512 بجودة عالية بدون جوانب بيضاء
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-xl shrink-0 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setPreviewMode('whatsapp')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              previewMode === 'whatsapp'
                ? 'bg-[#232B3D] text-teal-300 shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            داخل واتساب
          </button>
          <button
            type="button"
            onClick={() => setPreviewMode('transparent')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              previewMode === 'transparent'
                ? 'bg-[#232B3D] text-amber-300 shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            خلفية شفافة
          </button>
        </div>
      </div>

      {/* Preview Stage */}
      <div
        className={`relative rounded-xl border border-white/[0.08] min-h-[260px] flex flex-col items-center justify-center p-6 ${
          previewMode === 'whatsapp' ? 'whatsapp-chat-pattern' : 'sticker-checkerboard'
        }`}
      >
        {isConverting ? (
          <div className="flex flex-col items-center gap-3 text-slate-200 text-center max-w-xs">
            <Loader2 className="w-8 h-8 animate-spin text-amber-400" />
            <p className="text-sm font-semibold">
              {uploadProgress !== null
                ? `جاري رفع الفيديو... ${uploadProgress}%`
                : 'جاري تجهيز الملصق والصوت بدقة 512×512...'}
            </p>
            <p className="text-[11px] text-slate-400 font-mono tabular-nums" dir="ltr">
              {convertElapsedSec}s
            </p>
            {convertElapsedSec >= 18 && uploadProgress === null && (
              <p className="text-[11px] text-amber-300/90 leading-relaxed">
                جاري ضغط اللقطة بدقة 512×512 لتناسب حجم واتساب — ثوانٍ قليلة وتنتهي.
              </p>
            )}
            {onCancelConvert && (
              <button
                type="button"
                onClick={onCancelConvert}
                className="px-3.5 py-1.5 rounded-lg border border-white/15 bg-[#171C28] text-slate-200 text-xs font-semibold hover:bg-[#22293A] transition-colors cursor-pointer"
              >
                إلغاء التحويل
              </button>
            )}
          </div>
        ) : sticker ? (
          <div className="flex flex-col items-center gap-3 w-full">
            {sendMode === 'video_with_audio' && sticker.videoDataUrl ? (
              <video
                src={sticker.videoDataUrl}
                controls
                loop
                playsInline
                className="w-48 h-48 rounded-lg object-cover bg-[#090B10]"
              />
            ) : (
              <img
                key={`${sticker.id}-${replayNonce}`}
                src={stickerBlobUrl || sticker.stickerDataUrl}
                alt={sticker.caption || 'ملصق واتساب متحرك'}
                className="w-48 h-48 object-contain select-none cursor-pointer"
                onClick={handlePlaySyncedPreview}
                onLoad={() => {
                  if (!pendingAudioSyncRef.current) return;
                  pendingAudioSyncRef.current = false;
                  const audio = audioRef.current;
                  if (audio) {
                    audio.currentTime = 0;
                    void audio.play().catch(() => undefined);
                  }
                }}
                title="اضغط لإعادة تشغيل الملصق مع الصوت متزامناً"
              />
            )}

            {/* Extracted Audio Preview with Zero-Desync Start */}
            {(audioBlobUrl || sticker.audioDataUrl) &&
              (sendMode === 'native_sound_sticker' || sendMode === 'sticker_and_audio') && (
                <div className="w-full max-w-xs space-y-2">
                  <button
                    type="button"
                    onClick={handlePlaySyncedPreview}
                    className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg bg-teal-500/15 border border-teal-400/35 text-teal-200 text-xs font-semibold hover:bg-teal-500/25 transition-colors cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>تشغيل الملصق مع الصوت متزامن (0ms)</span>
                  </button>
                  <div className="bg-[#11151E]/95 border border-white/10 rounded-xl px-3 py-2 flex items-center gap-2">
                    <Volume2 className="w-4 h-4 text-teal-400 shrink-0" />
                    <audio
                      ref={audioRef}
                      controls
                      src={audioBlobUrl || sticker.audioDataUrl || undefined}
                      onPlay={() => {
                        if (audioRef.current && audioRef.current.currentTime < 0.12) {
                          setReplayNonce((n) => n + 1);
                        }
                      }}
                      className="w-full h-7"
                    />
                  </div>
                </div>
              )}

            {!sticker.hasAudio && sendMode !== 'sticker_only' && (
              <div className="w-full max-w-xs bg-amber-950/60 border border-amber-500/35 text-amber-200 rounded-lg px-3 py-2 text-[11px] text-center">
                الفيديو الأصلي صامت بدون مسار صوتي.
              </div>
            )}

            {previewMode === 'whatsapp' && (
              <div className="text-[11px] text-slate-300 font-mono tabular-nums flex items-center gap-1.5">
                <span className="font-sans">معاينة محادثة واتساب</span>
                <span aria-hidden="true">·</span>
                <span dir="ltr">{formatBytes(sticker.sizeBytes)}</span>
              </div>
            )}
          </div>
        ) : (
          <div className="text-center max-w-xs space-y-2">
            <p className="text-sm font-semibold text-slate-200">لم يتم تحويل الملصق بعد</p>
            <p className="text-xs text-slate-400 leading-relaxed">
              ارفع الفيديو وحدد المقطع من موجة الصوت، ثم اضغط «تحويل وحفظ ملصق واتساب» ليظهر هنا جاهزاً للإرسال بالصوت.
            </p>
          </div>
        )}
      </div>

      {/* Sticker Specs Metadata */}
      {sticker && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300 font-mono tabular-nums border-b border-white/[0.08] pb-4">
          <span dir="ltr">
            {sticker.width}×{sticker.height} px
          </span>
          <span aria-hidden="true">·</span>
          <span dir="ltr" className={sticker.whatsappCompliant ? 'text-teal-300 font-medium' : 'text-amber-300'}>
            {formatBytes(sticker.sizeBytes)}
          </span>
          <span aria-hidden="true">·</span>
          <span>{formatSeconds(sticker.durationSec)}</span>
          <span aria-hidden="true">·</span>
          <span dir="ltr" className="text-slate-300">
            {sticker.fpsUsed} fps
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-sans text-teal-300">جودة {sticker.qualityUsed}%</span>
          <span aria-hidden="true">·</span>
          <span className="font-sans">{sticker.hasAudio ? 'مع صوت جاهز' : 'بدون صوت'}</span>
          {sticker.cloudSaved && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-300 font-sans">محفوظ بحسابك</span>
            </>
          )}
        </div>
      )}

      {/* Send Mode Selector */}
      <div className="space-y-2">
        <span className="block text-xs font-semibold text-slate-200">طريقة الإرسال على واتساب</span>
        <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-xl">
          <button
            type="button"
            onClick={() => onSendModeChange('native_sound_sticker')}
            className={`py-2 px-2 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              sendMode === 'native_sound_sticker'
                ? 'bg-[#232B3D] text-teal-300 shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            ملصق بالصوت مدمج
          </button>
          <button
            type="button"
            onClick={() => onSendModeChange('sticker_and_audio')}
            className={`py-2 px-2 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              sendMode === 'sticker_and_audio'
                ? 'bg-[#232B3D] text-teal-300 shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            ملصق + بصمة منفصلة
          </button>
          <button
            type="button"
            onClick={() => onSendModeChange('video_with_audio')}
            className={`py-2 px-2 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              sendMode === 'video_with_audio'
                ? 'bg-[#232B3D] text-amber-300 shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            فيديو بالصوت
          </button>
          <button
            type="button"
            onClick={() => onSendModeChange('sticker_only')}
            className={`py-2 px-2 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              sendMode === 'sticker_only'
                ? 'bg-[#232B3D] text-slate-100 shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            ملصق صامت فقط
          </button>
        </div>
        <p className="text-[11px] text-slate-400 leading-relaxed">
          {sendMode === 'native_sound_sticker'
            ? 'يرسل ملصق واتساب رسمي مدمج بداخله الصوت (Sound Sticker) بأيقونة السماعة على الملصق نفسه بدون أي تسجيل منفصل أو فيديو.'
            : sendMode === 'sticker_and_audio'
            ? 'يرسل الملصق الصامت وبجانبه البصمة الصوتية كردّ مباشر عليه (للهواتف أو النسخ القديمة التي لا تدعم الملصقات الناطقة).'
            : sendMode === 'video_with_audio'
            ? 'يرسل مقطعاً مربعاً مقاس 512×512 بجودة HD مع الصوت مدمجاً بداخله كفيديو.'
            : 'يرسل الملصق المتحرك (.webp) فقط بدون صوت.'}
        </p>
        {sticker && sticker.durationSec > 9 && sendMode === 'native_sound_sticker' && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-950/35 px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-amber-200 leading-relaxed">
            <span>
              في ملصقات 10–15 ثانية واتساب يفرض حد 500 KB للصورة ويشغّل الصوت في مسار منفصل، لذلك قد يتأخر الصوت أو يقطع على أندرويد.
            </span>
            <button
              type="button"
              onClick={() => onSendModeChange('video_with_audio')}
              className="px-2.5 py-1 rounded-md bg-amber-500/20 border border-amber-400/40 text-amber-200 font-bold hover:bg-amber-500/30 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              فيديو بالصوت (بدون لاج)
            </button>
          </div>
        )}
      </div>

      {/* Linked WhatsApp Status Banner */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold text-slate-100">
            {isLinked ? 'حسابك على واتساب مربوط' : 'حساب واتساب غير مربوط'}
          </p>
          <p className="text-[11px] text-slate-400 truncate mt-0.5 font-mono" dir={isLinked ? 'ltr' : 'rtl'}>
            {isLinked
              ? `+${session.connectedPhone}${session.connectedName ? ` · ${session.connectedName}` : ''}`
              : 'اربط حسابك مرة واحدة ليصلك الملصق والصوت فوراً'}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenLinkModal}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            isLinked
              ? 'border border-white/10 bg-[#171C28] text-teal-300 hover:bg-[#1E2434]'
              : 'bg-teal-600 text-white hover:bg-teal-500'
          }`}
        >
          <Link2 className="w-3.5 h-3.5" />
          <span>{isLinked ? 'إدارة الربط' : 'ربط واتساب الآن'}</span>
        </button>
      </div>

      {/* Target Phone & Send Action */}
      <div className="space-y-3.5">
        <div className="space-y-1.5">
          <label htmlFor="wa-phone" className="block text-xs font-semibold text-slate-200">
            {isLinked
              ? 'رقم المستلم (اتركه فارغاً للإرسال لنفسك تلقائياً)'
              : 'رقم واتساب الخاص بك'}
          </label>
          <input
            id="wa-phone"
            type="tel"
            dir="ltr"
            value={phone}
            onChange={(e) => onPhoneChange(e.target.value)}
            placeholder={isLinked ? `تلقائي: +${session.connectedPhone}` : '01016992853'}
            className="w-full px-3.5 py-2.5 rounded-xl border border-white/10 bg-[#0D1119] text-slate-100 placeholder:text-slate-500 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500"
          />
        </div>

        <button
          type="button"
          disabled={!sticker || isSending || isConverting}
          onClick={handleSendToMyWhatsApp}
          className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-3.5 rounded-xl bg-teal-600 text-white text-sm font-bold text-center leading-snug hover:bg-teal-500 disabled:bg-[#171C28] disabled:text-slate-500 transition-colors cursor-pointer disabled:cursor-not-allowed shadow-lg shadow-teal-500/15"
        >
          {isSending ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>جاري الإرسال إلى واتساب...</span>
            </>
          ) : canDirectSend ? (
            <>
              <Send className="w-4 h-4 shrink-0" />
              <span>
                {sendMode === 'native_sound_sticker'
                  ? 'إرسال الملصق بالصوت مدمجاً لنفسي على واتساب'
                  : sendMode === 'video_with_audio'
                  ? !sticker?.videoDataUrl && hasVideoLoaded
                    ? 'تجهيز الفيديو بالصوت الآن'
                    : 'إرسال الفيديو بالصوت لنفسي على واتساب'
                  : sendMode === 'sticker_and_audio' && sticker?.audioDataUrl
                  ? 'إرسال الملصق + البصمة لنفسي على واتساب'
                  : 'إرسال الملصق لنفسي على واتساب'}
              </span>
            </>
          ) : (
            <>
              <Link2 className="w-4 h-4 shrink-0" />
              <span>اربط واتساب للإرسال المباشر</span>
            </>
          )}
        </button>

        {sendFeedback && (
          <div
            className={`rounded-xl border p-3.5 text-xs leading-relaxed space-y-2 ${
              sendFeedback.type === 'success'
                ? 'border-teal-500/35 bg-teal-950/50 text-teal-200'
                : sendFeedback.type === 'error'
                ? 'border-red-500/35 bg-red-950/50 text-red-200'
                : 'border-white/10 bg-[#0D1119] text-slate-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {sendFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              ) : sendFeedback.type === 'error' ? (
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              ) : (
                <Share2 className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
              )}
              <p>{sendFeedback.text}</p>
            </div>

            {sendFeedback.waLink && (
              <a
                href={sendFeedback.waLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 font-semibold text-teal-300 hover:underline"
              >
                <span>فتح محادثتي على واتساب</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}

            {sendFeedback.type === 'error' && sendFeedback.text.includes('تحديث الصفحة') && (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600/80 hover:bg-red-500 text-white font-semibold cursor-pointer"
              >
                <span>تحديث الصفحة الآن</span>
              </button>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={!sticker || isConverting}
            onClick={handleDirectDownload}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-200 text-xs font-bold hover:bg-amber-500/20 disabled:opacity-45 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            <span>
              {sendMode === 'video_with_audio' && sticker?.videoDataUrl
                ? 'تحميل سريع (.mp4)'
                : 'تحميل سريع (.webp)'}
            </span>
          </button>

          <button
            type="button"
            disabled={!hasVideoLoaded || isExportingClip}
            onClick={onExportAudioClip}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-white/10 bg-[#171C28] text-slate-200 text-xs font-semibold hover:bg-[#1E2434] disabled:opacity-45 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            {isExportingClip ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Film className="w-4 h-4 text-teal-400" />
            )}
            <span>حفظ المقطع بالصوت (MP4)</span>
          </button>
        </div>

        {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
          <button
            type="button"
            disabled={!sticker || isConverting}
            onClick={handleQuickShare}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl border border-white/[0.08] bg-[#0D1119] text-slate-300 text-xs font-medium hover:bg-[#171C28] disabled:opacity-45 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span>مشاركة مباشرة عبر تطبيقات الجهاز</span>
          </button>
        )}
      </div>
    </div>
  );
});
