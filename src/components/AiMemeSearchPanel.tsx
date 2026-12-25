import React, {useEffect, useState} from 'react';
import {
  AlertTriangle,
  Check,
  ExternalLink,
  Film,
  Loader2,
  Pencil,
  Search,
  Sparkles,
  Volume2,
  Wand2,
} from 'lucide-react';
import type {StickerShape, VideoPlatform} from '../types/sticker';
import {
  renderAiStickerToVideoFile,
  type AiStickerDesignSpec,
  type AiStickerTheme,
} from '../utils/aiStickerRenderer';
import {safeApiBlob, safeApiJson} from '../utils/apiClient';
import {toSafeHttpsUrl} from '../utils/urlSafety';

export interface PlayableMemeClip {
  id: string;
  title: string;
  durationSec: number;
  mp4Url: string;
  thumbnailUrl: string;
  likesCount: number;
  sourcePageUrl: string;
  relevanceScore?: number;
  hasBakedAudio?: boolean;
  recommendedCaption?: string;
}

export interface GroundedMemeLink {
  title: string;
  url: string;
  platform: VideoPlatform;
}

export interface AiRecipeRecommendation {
  caption?: string;
  shape?: StickerShape;
  captionColor?: string;
}

interface AiMemeSearchResult {
  query: string;
  intentSummaryAr: string;
  moodCategoryAr?: string;
  recommendedShape?: StickerShape;
  recommendedColor?: string;
  englishQueries: string[];
  suggestedCaptions: string[];
  aiStickers: AiStickerDesignSpec[];
  clips: PlayableMemeClip[];
  externalLinks: GroundedMemeLink[];
}

interface AiMemeSearchPanelProps {
  authToken: string | null;
  getFreshToken: (forceRefresh?: boolean) => Promise<string | null>;
  onAuthExpired: () => void;
  onSelectCaption: (caption: string) => void;
  onApplyAiRecipe?: (recipe: AiRecipeRecommendation) => void;
  onMemeLoaded: (
    file: File,
    uploadId: string | null,
    hasAudio: boolean,
    peaks: number[] | null,
  ) => Promise<void> | void;
  onImportExternalUrl: (url: string) => Promise<void>;
}

const QUICK_MEME_PROMPTS = [
  'صاحبي لما يستلف فلوس',
  'رياكشن عادل إمام',
  'صباح الفل يا رجالة',
  'المدير لما يطلب شغل بالليل',
  'ضحك هستيري',
  'صدمة وذهول',
  'قطط مصدومة',
  'كورة وحماس',
];

const PLATFORM_LABELS: Record<VideoPlatform, string> = {
  tiktok: 'تيك توك',
  youtube: 'يوتيوب',
  facebook: 'فيسبوك',
  instagram: 'إنستجرام',
  twitter: 'منصة X',
  social: 'ويب',
};

const THEME_CARD_BG: Record<AiStickerTheme, string> = {
  obsidian_gold: 'from-[#1f2433] via-[#131722] to-[#090b10] border-amber-400/40',
  crimson_drama: 'from-[#3b0d19] via-[#210912] to-[#0b060a] border-red-400/40',
  teal_electric: 'from-[#0f2d36] via-[#0a1d24] to-[#070b10] border-teal-400/40',
  emerald_comedy: 'from-[#0e2d24] via-[#0a1e18] to-[#070b0a] border-emerald-400/40',
  sunset_fire: 'from-[#3a1a0d] via-[#211009] to-[#0b0709] border-orange-400/40',
};

export function AiMemeSearchPanel({
  authToken,
  getFreshToken,
  onAuthExpired,
  onSelectCaption,
  onApplyAiRecipe,
  onMemeLoaded,
  onImportExternalUrl,
}: AiMemeSearchPanelProps) {
  const [query, setQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [renderingStickerId, setRenderingStickerId] = useState<string | null>(null);
  const [editingStickerId, setEditingStickerId] = useState<string | null>(null);
  const [importingClipId, setImportingClipId] = useState<string | null>(null);
  const [importingUrl, setImportingUrl] = useState<string | null>(null);
  const [appliedCaption, setAppliedCaption] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aiConfigured, setAiConfigured] = useState<boolean>(true);
  const [result, setResult] = useState<AiMemeSearchResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    safeApiJson<{aiConfigured?: boolean}>('/api/health', () => ({method: 'GET'}), {timeoutMs: 4000})
      .then((res) => {
        if (!cancelled && res.ok && typeof res.data.aiConfigured === 'boolean') {
          setAiConfigured(res.data.aiConfigured);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const runAiSearch = async (searchQuery: string) => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setError('اكتب فكرة الملصق أو وصف الميمز المطلوب (حرفان على الأقل).');
      return;
    }

    setQuery(trimmed);
    setIsSearching(true);
    setEditingStickerId(null);
    setError(null);

    try {
      const apiRes = await safeApiJson<Partial<AiMemeSearchResult> & {error?: string}>(
        '/api/ai/memes',
        () => ({
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({query: trimmed}),
        }),
        {authToken, getFreshToken},
      );

      if (apiRes.authExpired) {
        onAuthExpired();
        return;
      }

      if (!apiRes.ok) {
        setError(
          apiRes.error ||
            (apiRes.status === 503
              ? 'مفتاح Gemini AI غير مضبوط في إعدادات الخادم (Settings > Secrets).'
              : 'تعذر إتمام عمل الذكاء الاصطناعي حالياً؛ حاول مرة أخرى.'),
        );
        return;
      }

      const data = apiRes.data;
      setResult({
        query: data.query || trimmed,
        intentSummaryAr: data.intentSummaryAr || `تصاميم وميمز مطابقة لـ: ${trimmed}`,
        moodCategoryAr: data.moodCategoryAr,
        recommendedShape: data.recommendedShape,
        recommendedColor: data.recommendedColor,
        englishQueries: Array.isArray(data.englishQueries) ? data.englishQueries : [],
        suggestedCaptions: Array.isArray(data.suggestedCaptions) ? data.suggestedCaptions : [],
        aiStickers: Array.isArray(data.aiStickers) ? data.aiStickers : [],
        clips: Array.isArray(data.clips) ? data.clips : [],
        externalLinks: Array.isArray(data.externalLinks) ? data.externalLinks : [],
      });
    } catch {
      setError('حدث خطأ في الاتصال بخدمة الذكاء الاصطناعي.');
    } finally {
      setIsSearching(false);
    }
  };

  const handleUpdateAiStickerText = (
    stickerId: string,
    field: 'headlineAr' | 'punchlineAr' | 'emoji',
    value: string,
  ) => {
    setResult((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        aiStickers: prev.aiStickers.map((s) => (s.id === stickerId ? {...s, [field]: value} : s)),
      };
    });
  };

  const handleRenderAiSticker = async (spec: AiStickerDesignSpec) => {
    setRenderingStickerId(spec.id);
    setError(null);
    try {
      const renderedFile = await renderAiStickerToVideoFile(spec);
      if (onApplyAiRecipe) {
        onApplyAiRecipe({
          caption: '',
          shape: spec.shape,
          captionColor: spec.captionColor,
        });
      }
      await onMemeLoaded(renderedFile, null, true, null);
    } catch {
      setError('تعذر توليد فيديو الملصق المتحرك على هذا المتصفح؛ جرّب تحديث الصفحة.');
    } finally {
      setRenderingStickerId(null);
    }
  };

  const handleUseClipInStudio = async (clip: PlayableMemeClip) => {
    setImportingClipId(clip.id);
    setError(null);

    try {
      const apiRes = await safeApiJson<{
        uploadId?: string;
        filename?: string;
        hasAudio?: boolean;
        waveformPeaks?: number[] | null;
        error?: string;
      }>(
        '/api/import-meme-clip',
        () => ({
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            mediaUrl: clip.mp4Url,
            title: clip.title,
          }),
        }),
        {authToken, getFreshToken},
      );

      if (apiRes.authExpired) {
        onAuthExpired();
        return;
      }

      const data = apiRes.data;
      if (!apiRes.ok || !data.uploadId) {
        setError(apiRes.error || data.error || 'تعذر تجهيز مقطع الميمز المختار للمحول.');
        return;
      }

      const fileRes = await safeApiBlob(
        `/api/upload/file/${encodeURIComponent(data.uploadId)}`,
        () => ({method: 'GET'}),
        {authToken, getFreshToken},
      );
      if (fileRes.authExpired) {
        onAuthExpired();
        return;
      }
      if (!fileRes.ok || !fileRes.blob) {
        setError(fileRes.error || 'تعذر تنزيل مقطع الميمز للمعاينة.');
        return;
      }

      if (onApplyAiRecipe) {
        onApplyAiRecipe({
          caption: clip.recommendedCaption || result?.suggestedCaptions[0] || '',
          shape: result?.recommendedShape || 'rounded',
          captionColor: result?.recommendedColor || '#fde047',
        });
      }

      const loadedFile = new File([fileRes.blob], data.filename || `${clip.id}-meme.mp4`, {
        type: 'video/mp4',
      });
      await onMemeLoaded(
        loadedFile,
        data.uploadId,
        typeof data.hasAudio === 'boolean' ? data.hasAudio : true,
        data.waveformPeaks || null,
      );
    } catch {
      setError('حدث خطأ أثناء جلب مقطع الميمز إلى الاستوديو.');
    } finally {
      setImportingClipId(null);
    }
  };

  const handleUseExternalLink = async (url: string) => {
    setImportingUrl(url);
    setError(null);
    try {
      if (onApplyAiRecipe && result) {
        onApplyAiRecipe({
          caption: result.suggestedCaptions[0] || '',
          shape: result.recommendedShape || 'rounded',
          captionColor: result.recommendedColor || '#fde047',
        });
      }
      await onImportExternalUrl(url);
    } finally {
      setImportingUrl(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-amber-500/25 bg-[#0D1119] p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
              <span>استوديو AI لصناعة الملصقات والبحث عن ميمز بالصوت</span>
            </h3>
            <p className="text-xs text-slate-300 mt-1 leading-relaxed">
              اكتب أي موقف مصري أو جملة أو اسم ميمز، وسيصمم الذكاء الاصطناعي لك 3 ملصقات متحركة بالصوت فوراً، بالإضافة إلى جلب أفضل الفيديوهات والتريندات المطابقة.
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runAiSearch(query);
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              maxLength={160}
              placeholder="مثال: صاحبي لما يستلف فلوس، عادل إمام مصدوم، صباح الخير..."
              className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-white/10 bg-[#080A0F] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
            />
          </div>
          <button
            type="submit"
            disabled={isSearching}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-extrabold hover:bg-amber-400 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {isSearching ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>جاري التصميم والبحث...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>اصنع وابحث بالـ AI</span>
              </>
            )}
          </button>
        </form>

        {!aiConfigured && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-950/50 text-amber-200 px-3 py-2 text-[11px] flex items-start gap-2 leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              لتشغيل الذكاء الاصطناعي على الموقع، تأكد من إضافة مفتاح <span dir="ltr" className="font-mono">GEMINI_API_KEY</span> داخل إعدادات المشروع (Settings &gt; Secrets).
            </span>
          </div>
        )}

        {/* Quick-Pick Prompt Buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_MEME_PROMPTS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={isSearching}
              onClick={() => void runAiSearch(preset)}
              className="px-2.5 py-1 rounded-lg border border-white/[0.08] bg-[#171C28] text-[11px] font-medium text-slate-300 hover:border-amber-400/50 hover:text-amber-300 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {preset}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/35 bg-red-950/50 text-red-200 px-3.5 py-2.5 text-xs leading-relaxed flex flex-wrap items-center justify-between gap-2">
          <span>{error}</span>
          {error.includes('تحديث الصفحة') && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3 py-1 rounded-lg bg-red-600/80 hover:bg-red-500 text-white font-semibold cursor-pointer shrink-0"
            >
              تحديث الصفحة الآن
            </button>
          )}
        </div>
      )}

      {isSearching && (
        <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-8 flex flex-col items-center justify-center gap-3 text-center">
          <Loader2 className="w-7 h-7 animate-spin text-amber-400" />
          <p className="text-xs font-semibold text-slate-300">
            يقوم الذكاء الاصطناعي بتصميم 3 ملصقات مصرية متحركة وجلب أشهر الفيديوهات بالصوت...
          </p>
        </div>
      )}

      {!isSearching && result && (
        <div className="space-y-4">
          {/* AI Understanding + Captions */}
          {(result.intentSummaryAr || result.moodCategoryAr || result.suggestedCaptions.length > 0) && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-3.5 space-y-2.5">
              {(result.intentSummaryAr || result.moodCategoryAr) && (
                <p className="text-xs font-semibold text-slate-200 leading-relaxed">
                  {result.moodCategoryAr && (
                    <>
                      <span className="text-amber-300">{result.moodCategoryAr}</span>
                      <span aria-hidden="true" className="mx-1.5 text-slate-500">·</span>
                    </>
                  )}
                  <span className="font-normal text-slate-300">{result.intentSummaryAr}</span>
                </p>
              )}

              {result.suggestedCaptions.length > 0 && (
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-slate-400">
                    جمل مضحكة مقترحة (اضغط لإضافتها فوق أي ملصق):
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {result.suggestedCaptions.map((cap) => {
                      const isApplied = appliedCaption === cap;
                      return (
                        <button
                          key={cap}
                          type="button"
                          onClick={() => {
                            onSelectCaption(cap);
                            setAppliedCaption(cap);
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            isApplied
                              ? 'border-amber-400/60 bg-amber-950/50 text-amber-200'
                              : 'border-white/[0.08] bg-[#171C28] text-slate-300 hover:bg-[#1E2434]'
                          }`}
                        >
                          {isApplied && <Check className="w-3 h-3 text-amber-400" />}
                          <span>{cap}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* NEW: AI-Designed Ready Animated Stickers With Sound */}
          {result.aiStickers.length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-[#0D1119] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  <span>ملصقات AI متحركة بالصوت (مصممة خصيصاً لك — جاهزة للتحويل فوراً)</span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {result.aiStickers.map((spec) => {
                  const isRendering = renderingStickerId === spec.id;
                  const isEditing = editingStickerId === spec.id;
                  const cardThemeClass =
                    THEME_CARD_BG[spec.theme] || THEME_CARD_BG.obsidian_gold;

                  return (
                    <div
                      key={spec.id}
                      className={`rounded-xl border bg-gradient-to-br ${cardThemeClass} p-3 flex flex-col justify-between gap-2.5`}
                    >
                      {isEditing ? (
                        <div className="space-y-2 py-1">
                          <input
                            type="text"
                            value={spec.headlineAr}
                            maxLength={38}
                            onChange={(e) =>
                              handleUpdateAiStickerText(spec.id, 'headlineAr', e.target.value)
                            }
                            placeholder="الجملة الرئيسية"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#090B10] text-xs text-amber-200 focus:outline-none focus:border-amber-400"
                          />
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              value={spec.emoji}
                              maxLength={4}
                              onChange={(e) =>
                                handleUpdateAiStickerText(spec.id, 'emoji', e.target.value)
                              }
                              className="w-14 px-2 py-1.5 rounded-lg border border-white/15 bg-[#090B10] text-center text-sm focus:outline-none focus:border-amber-400"
                            />
                            <input
                              type="text"
                              value={spec.punchlineAr}
                              maxLength={42}
                              onChange={(e) =>
                                handleUpdateAiStickerText(spec.id, 'punchlineAr', e.target.value)
                              }
                              placeholder="التعليق السفلي"
                              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#090B10] text-xs text-slate-100 focus:outline-none focus:border-amber-400"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="aspect-square rounded-lg bg-black/25 border border-white/10 p-3 flex flex-col items-center justify-between text-center select-none relative overflow-hidden">
                          <span className="text-xs sm:text-sm font-black text-amber-300 leading-snug drop-shadow">
                            {spec.headlineAr}
                          </span>
                          <span className="text-5xl leading-none animate-bounce my-1">
                            {spec.emoji}
                          </span>
                          <span className="text-[11px] font-bold text-white leading-snug drop-shadow">
                            {spec.punchlineAr}
                          </span>
                          <span className="text-[9px] font-mono text-teal-300/80 flex items-center gap-1">
                            <Volume2 className="w-2.5 h-2.5" />
                            <span>تأثير صوتي + حركة</span>
                          </span>
                        </div>
                      )}

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={Boolean(renderingStickerId)}
                          onClick={() => void handleRenderAiSticker(spec)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-amber-500 text-slate-950 text-[11px] font-extrabold hover:bg-amber-400 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          {isRendering ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>جاري الصنع...</span>
                            </>
                          ) : (
                            <>
                              <Wand2 className="w-3.5 h-3.5" />
                              <span>صنع الملصق</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingStickerId(isEditing ? null : spec.id)}
                          title={isEditing ? 'حفظ النص' : 'تعديل النص'}
                          className={`p-2 rounded-lg border text-xs transition-colors cursor-pointer ${
                            isEditing
                              ? 'border-teal-400 bg-teal-500/20 text-teal-200'
                              : 'border-white/15 bg-[#11151E] text-slate-300 hover:text-amber-300'
                          }`}
                        >
                          {isEditing ? <Check className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Grounded External TikTok / Facebook / Reels / YouTube Shorts Meme Links */}
          {result.externalLinks.length > 0 && (
            <div className="rounded-xl border border-teal-500/25 bg-[#0D1119] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
                  <Film className="w-3.5 h-3.5 text-teal-400" />
                  <span>تريندات تيك توك وريلز ويوتيوب بالصوت (استيراد تلقائي للمحول)</span>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {result.externalLinks.map((link) => {
                  const safeHref = toSafeHttpsUrl(link.url);
                  if (!safeHref) return null;
                  const isLoadingLink = importingUrl === safeHref;
                  return (
                    <div
                      key={safeHref}
                      className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#171C28] p-2.5"
                    >
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold text-slate-100 truncate" title={link.title}>
                          {link.title}
                        </p>
                        <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-0.5">
                          <span className="text-teal-300 font-semibold">
                            {PLATFORM_LABELS[link.platform]}
                          </span>
                          <a
                            href={safeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 text-slate-300 hover:text-amber-300 hover:underline"
                          >
                            <span>مشاهدة</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(importingUrl)}
                        onClick={() => void handleUseExternalLink(safeHref)}
                        className="px-2.5 py-1.5 rounded-lg bg-teal-600 text-white text-[11px] font-bold hover:bg-teal-500 disabled:opacity-55 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {isLoadingLink ? 'جاري الجلب...' : 'جلب وتصميم'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Playable Video Memes Grid */}
          {result.clips.length > 0 && (
            <div className="space-y-2">
              <span className="block text-xs font-bold text-slate-300">
                مقاطع فيديو ميمز سريعة بالصوت:
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {result.clips.map((clip) => {
                  const safeVideoSrc = toSafeHttpsUrl(clip.mp4Url);
                  if (!safeVideoSrc) return null;
                  const safePosterSrc = toSafeHttpsUrl(clip.thumbnailUrl) || undefined;
                  const isBusy = importingClipId === clip.id;
                  const isTopMatch =
                    typeof clip.relevanceScore === 'number' && clip.relevanceScore >= 7;
                  return (
                    <div
                      key={clip.id}
                      className={`rounded-xl border bg-[#0D1119] overflow-hidden flex flex-col justify-between ${
                        isTopMatch ? 'border-amber-500/40' : 'border-white/[0.08]'
                      }`}
                    >
                      <div className="relative aspect-square bg-[#080A0F] overflow-hidden">
                        <video
                          src={safeVideoSrc}
                          poster={safePosterSrc}
                          controls
                          playsInline
                          preload="none"
                          className="w-full h-full object-cover"
                        />
                        <div className="pointer-events-none absolute top-2 left-2 px-1.5 py-0.5 rounded bg-[#090B10]/85 text-slate-100 text-[10px] font-mono tabular-nums flex items-center gap-1 border border-white/10">
                          <Volume2 className="w-3 h-3 text-teal-400" />
                          <span dir="rtl">{clip.durationSec.toFixed(1)} ث</span>
                        </div>
                        {isTopMatch && (
                          <div className="pointer-events-none absolute top-2 right-2 px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[10px] font-extrabold">
                            تطابق قوي
                          </div>
                        )}
                      </div>

                      <div className="p-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-bold text-slate-100 truncate" title={clip.title}>
                            {clip.title}
                          </p>
                          {clip.likesCount > 0 && (
                            <span className="text-[10px] font-mono text-slate-400 shrink-0 tabular-nums">
                              {clip.likesCount} ♥
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(importingClipId)}
                          onClick={() => void handleUseClipInStudio(clip)}
                          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-500 text-slate-950 text-xs font-extrabold hover:bg-amber-400 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          {isBusy ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>جاري التجهيز...</span>
                            </>
                          ) : (
                            <>
                              <Wand2 className="w-3.5 h-3.5" />
                              <span>تجهيز ذكي بالصوت</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
