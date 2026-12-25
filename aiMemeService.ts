import {GoogleGenAI} from '@google/genai';
import {detectAndValidateVideoUrl, type VideoPlatform} from './videoImportService.ts';

export class AiMemeError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 500) {
    super(message);
    this.statusCode = statusCode;
  }
}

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

export interface AiStickerConcept {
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

export interface AiMemeSearchResponse {
  query: string;
  intentSummaryAr: string;
  moodCategoryAr?: string;
  recommendedShape?: 'square' | 'rounded' | 'circle';
  recommendedColor?: '#ffffff' | '#fde047' | '#6ee7b7';
  englishQueries: string[];
  suggestedCaptions: string[];
  aiStickers: AiStickerConcept[];
  clips: PlayableMemeClip[];
  externalLinks: GroundedMemeLink[];
}

export interface AiStickerCaptionAssistResponse {
  captions: string[];
  recommendedShape: 'square' | 'rounded' | 'circle';
  recommendedColor: '#ffffff' | '#fde047' | '#6ee7b7';
  recommendedPosition: 'top' | 'bottom';
}

interface DeepGeminiIntentPayload {
  intentSummaryAr?: string;
  moodCategoryAr?: string;
  recommendedShape?: string;
  recommendedColor?: string;
  arabicQueries?: string[];
  specificQueries?: string[];
  broadReactionQueries?: string[];
  viralSocialQueries?: string[];
  suggestedCaptions?: string[];
  aiStickers?: Array<{
    headlineAr?: string;
    punchlineAr?: string;
    emoji?: string;
    motion?: string;
    theme?: string;
    soundMood?: string;
    shape?: string;
  }>;
  isSpecificArabicCharacterOrScene?: boolean;
}

interface CoubCandidate extends PlayableMemeClip {
  tags: string[];
  viewsCount: number;
  fromArabicQuery: boolean;
  hasBakedAudio: boolean;
  baseTierScore: number;
}

interface CoubSearchApiResponse {
  coubs?: Array<{
    id?: number | string;
    permalink?: string;
    title?: string;
    duration?: number;
    likes_count?: number;
    views_count?: number;
    tags?: Array<{title?: string}>;
    file_versions?: {
      share?: {
        default?: string;
      };
      html5?: {
        video?: {
          high?: {url?: string};
          med?: {url?: string};
        };
      };
    };
    image_versions?: {
      template?: string;
    };
    first_frame_versions?: {
      template?: string;
    };
  }>;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey =
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim();
  if (!apiKey) {
    throw new AiMemeError(
      'مفتاح Gemini AI غير مضبوط في إعدادات الخادم (Settings > Secrets).',
      503,
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function mapGeminiError(err: unknown): AiMemeError {
  if (err instanceof AiMemeError) return err;
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  const statusMatch = rawMessage.match(/\b(400|401|403|404|429|500|502|503)\b/);
  const numericStatus = statusMatch ? Number(statusMatch[1]) : 0;

  if (
    numericStatus === 403 ||
    rawMessage.includes('PERMISSION_DENIED') ||
    rawMessage.includes('API_KEY_INVALID')
  ) {
    return new AiMemeError(
      'مفتاح Gemini API غير صالح أو لا يملك الصلاحية المطلوبة؛ راجع لوحة Settings > Secrets.',
      403,
    );
  }
  if (numericStatus === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return new AiMemeError(
      'تم تجاوز حد طلبات Gemini API المؤقت؛ حاول بعد لحظات أو راجع خطة المفتاح في Settings > Secrets.',
      429,
    );
  }
  return new AiMemeError('تعذر تحليل طلب البحث عبر Gemini AI حالياً؛ حاول مرة أخرى.', 502);
}

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;
const VALID_MOTIONS = new Set<AiStickerMotion>(['bounce', 'shake', 'pulse', 'zoom', 'swing']);
const VALID_THEMES = new Set<AiStickerTheme>([
  'obsidian_gold',
  'crimson_drama',
  'teal_electric',
  'emerald_comedy',
  'sunset_fire',
]);
const VALID_SOUNDS = new Set<AiStickerSoundMood>([
  'comedy_pop',
  'dramatic_boom',
  'sad_wah',
  'victory_chime',
  'sarcastic_boing',
]);
const VALID_SHAPES = new Set<'square' | 'rounded' | 'circle'>(['square', 'rounded', 'circle']);
const VALID_COLORS = new Set<'#ffffff' | '#fde047' | '#6ee7b7'>(['#ffffff', '#fde047', '#6ee7b7']);

function sanitizeMotion(val: unknown, idx: number): AiStickerMotion {
  if (typeof val === 'string' && VALID_MOTIONS.has(val as AiStickerMotion)) {
    return val as AiStickerMotion;
  }
  const fallback: AiStickerMotion[] = ['bounce', 'shake', 'pulse'];
  return fallback[idx % fallback.length];
}

function sanitizeTheme(val: unknown, idx: number): AiStickerTheme {
  if (typeof val === 'string' && VALID_THEMES.has(val as AiStickerTheme)) {
    return val as AiStickerTheme;
  }
  const fallback: AiStickerTheme[] = ['obsidian_gold', 'crimson_drama', 'teal_electric'];
  return fallback[idx % fallback.length];
}

function sanitizeSoundMood(val: unknown, idx: number): AiStickerSoundMood {
  if (typeof val === 'string' && VALID_SOUNDS.has(val as AiStickerSoundMood)) {
    return val as AiStickerSoundMood;
  }
  const fallback: AiStickerSoundMood[] = ['comedy_pop', 'dramatic_boom', 'sarcastic_boing'];
  return fallback[idx % fallback.length];
}

function sanitizeShape(val: unknown): 'square' | 'rounded' | 'circle' {
  if (typeof val === 'string' && VALID_SHAPES.has(val as 'square' | 'rounded' | 'circle')) {
    return val as 'square' | 'rounded' | 'circle';
  }
  return 'rounded';
}

function sanitizeColor(val: unknown): '#ffffff' | '#fde047' | '#6ee7b7' {
  if (typeof val === 'string' && VALID_COLORS.has(val as '#ffffff' | '#fde047' | '#6ee7b7')) {
    return val as '#ffffff' | '#fde047' | '#6ee7b7';
  }
  return '#fde047';
}

function sanitizeAiStickers(
  rawStickers: DeepGeminiIntentPayload['aiStickers'],
  userQuery: string,
  suggestedCaptions: string[],
): AiStickerConcept[] {
  const list = Array.isArray(rawStickers) ? rawStickers : [];
  const cleaned: AiStickerConcept[] = [];

  for (let i = 0; i < Math.min(3, list.length); i++) {
    const item = list[i];
    const headline =
      typeof item?.headlineAr === 'string' && item.headlineAr.trim()
        ? item.headlineAr.trim().slice(0, 38)
        : suggestedCaptions[i] || userQuery.slice(0, 34);
    const punchline =
      typeof item?.punchlineAr === 'string' && item.punchlineAr.trim()
        ? item.punchlineAr.trim().slice(0, 42)
        : '';
    const emoji =
      typeof item?.emoji === 'string' && item.emoji.trim()
        ? Array.from(item.emoji.trim()).slice(0, 2).join('')
        : ['😂', '😱', '🔥'][i % 3];
    const theme = sanitizeTheme(item?.theme, i);

    cleaned.push({
      id: `ai-sticker-${i + 1}-${Date.now().toString(36)}`,
      headlineAr: headline,
      punchlineAr: punchline,
      emoji,
      motion: sanitizeMotion(item?.motion, i),
      theme,
      soundMood: sanitizeSoundMood(item?.soundMood, i),
      shape: sanitizeShape(item?.shape),
      captionColor:
        theme === 'crimson_drama' || theme === 'obsidian_gold' ? '#fde047' : '#ffffff',
    });
  }

  if (cleaned.length === 0) {
    cleaned.push({
      id: `ai-sticker-fallback-${Date.now().toString(36)}`,
      headlineAr: suggestedCaptions[0] || userQuery.slice(0, 34),
      punchlineAr: suggestedCaptions[1] || 'ملصق TS بالذكاء الاصطناعي',
      emoji: '😂',
      motion: 'bounce',
      theme: 'obsidian_gold',
      soundMood: 'comedy_pop',
      shape: 'rounded',
      captionColor: '#fde047',
    });
  }

  return cleaned;
}

async function understandMemeIntentDeep(
  ai: GoogleGenAI,
  userQuery: string,
): Promise<{
  intentSummaryAr: string;
  moodCategoryAr: string;
  recommendedShape: 'square' | 'rounded' | 'circle';
  recommendedColor: '#ffffff' | '#fde047' | '#6ee7b7';
  isSpecificArabicCharacterOrScene: boolean;
  arabicQueries: string[];
  specificQueries: string[];
  broadReactionQueries: string[];
  viralSocialQueries: string[];
  suggestedCaptions: string[];
  aiStickers: AiStickerConcept[];
}> {
  let lastErr: unknown = null;

  const systemPrompt =
    'أنت مصمم ملصقات واتساب محترف وخبير ميمز مصرية وعربية وعالمية من الطراز الأول (عادل إمام، محمد سعد اللمبي، هنيدي، أحمد مكي، إبراهيم الأبيض، تامر الجيار، بهجت صابر، ميمز الكورة، تريندات تيك توك مصر والخليج). ' +
    'مهمتك فهم نية المستخدم بدقة حتى لو كتب بالعامية المصرية أو الفرانكو أو وصف موقفاً، ثم تنفيذ مهمتين معاً في JSON واحد:\n' +
    '1) تصميم 3 ملصقات واتساب متحركة جاهزة ومضحكة جداً (aiStickers) مكتوبة بالعامية المصرية الأصيلة وذكية وخفيفة الدم تناسب طلب المستخدم مباشرةً (كل ملصق فيه headlineAr جملة قصيرة قوية، punchlineAr تعليق مضحك مكمل، emoji تعبيري كبير، motion حركة مناسبة، theme لون خلفية، soundMood تأثير صوتي مناسب، shape).\n' +
    '2) تجهيز استعلامات بحث ذكية لجلب مقاطع فيديو ميمز بالصوت (Coub + Google Search):\n' +
    '- لا تكتب أبداً أسماء ممثلين عرب بحروف إنجليزية في specificQueries (مثل "adel emam") لأنها تجلب نتائج أجنبية خاطئة؛ ضع أسماء الشخصيات العربية بالعربية في arabicQueries فقط.\n' +
    '- في specificQueries و broadReactionQueries: اكتب قوالب ميمز عالمية مشهورة بالصوت (مثل "shocked face meme", "cat side eye", "laughing meme", "facepalm meme", "wait a minute meme") تطابق نفس الموقف الكوميدي.\n' +
    '- في viralSocialQueries: اكتب 3 عبارات بحث عربية دقيقة لجلب أشهر مقاطع تيك توك وريلز ويوتيوب شورتس المصرية بالصوت.\n' +
    '- في suggestedCaptions: اكتب 4 جمل مصرية قصيرة (2-5 كلمات) مضحكة تتحط ككابشن فوق الملصق.';

  const strictSchema = {
    type: 'object',
    properties: {
      intentSummaryAr: {
        type: 'string',
        description: 'ملخص عربي ذكي للموقف الكوميدي وطابع الملصقات المصممة.',
      },
      moodCategoryAr: {
        type: 'string',
        description: 'تصنيف المود في 2-3 كلمات (مثال: "ضحك وسخرية مصرية").',
      },
      recommendedShape: {
        type: 'string',
        enum: ['square', 'rounded', 'circle'],
      },
      recommendedColor: {
        type: 'string',
        enum: ['#ffffff', '#fde047', '#6ee7b7'],
      },
      isSpecificArabicCharacterOrScene: {
        type: 'boolean',
        description: 'true إذا طلب المستخدم شخصية عربية محددة أو فيلماً عربياً بالاسم.',
      },
      arabicQueries: {
        type: 'array',
        items: {type: 'string'},
        description: '3 عبارات بحث عربية قصيرة لمحرك Coub.',
      },
      specificQueries: {
        type: 'array',
        items: {type: 'string'},
        description: '3 قوالب ميمز إنجليزية مشهورة (2-3 كلمات) مطابقة للمعنى الكوميدي.',
      },
      broadReactionQueries: {
        type: 'array',
        items: {type: 'string'},
        description: 'عبارتا بحث إنجليزية لريأكشن بديل قوي.',
      },
      viralSocialQueries: {
        type: 'array',
        items: {type: 'string'},
        description: '3 عبارات بحث عربية لجلب ميمز تيك توك وريلز ويوتيوب بالصوت.',
      },
      suggestedCaptions: {
        type: 'array',
        items: {type: 'string'},
        description: '4 جمل مصرية قصيرة مضحكة تتحط فوق الملصق.',
      },
      aiStickers: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            headlineAr: {type: 'string', description: 'جملة مصرية قصيرة قوية (2-5 كلمات).'},
            punchlineAr: {type: 'string', description: 'رد كوميدي مكمل قصير (2-5 كلمات).'},
            emoji: {type: 'string', description: 'إيموجي واحد أو اثنان معبران.'},
            motion: {type: 'string', enum: ['bounce', 'shake', 'pulse', 'zoom', 'swing']},
            theme: {
              type: 'string',
              enum: [
                'obsidian_gold',
                'crimson_drama',
                'teal_electric',
                'emerald_comedy',
                'sunset_fire',
              ],
            },
            soundMood: {
              type: 'string',
              enum: [
                'comedy_pop',
                'dramatic_boom',
                'sad_wah',
                'victory_chime',
                'sarcastic_boing',
              ],
            },
            shape: {type: 'string', enum: ['square', 'rounded', 'circle']},
          },
          required: ['headlineAr', 'punchlineAr', 'emoji', 'motion', 'theme', 'soundMood', 'shape'],
        },
        description: '3 تصاميم ملصقات واتساب متحركة جاهزة ومضحكة تناسب الطلب.',
      },
    },
    required: [
      'intentSummaryAr',
      'moodCategoryAr',
      'recommendedShape',
      'recommendedColor',
      'isSpecificArabicCharacterOrScene',
      'arabicQueries',
      'specificQueries',
      'broadReactionQueries',
      'viralSocialQueries',
      'suggestedCaptions',
      'aiStickers',
    ],
  };

  const thinkingAttempts: Array<'medium' | 'low'> = ['medium', 'low'];

  for (let attempt = 0; attempt < thinkingAttempts.length; attempt++) {
    try {
      const useStrictSchema = attempt === 0;
      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: `صمّم 3 ملصقات واتساب مصرية مضحكة وحلل طلب البحث بعمق: "${userQuery}"`,
        system_instruction: systemPrompt,
        generation_config: {
          thinking_level: thinkingAttempts[attempt],
        },
        store: false,
        response_format: useStrictSchema
          ? {
              type: 'text',
              mime_type: 'application/json',
              schema: strictSchema,
            }
          : {
              type: 'text',
              mime_type: 'application/json',
            },
      });

      const rawText = (interaction.output_text ?? '{}')
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      const parsed = JSON.parse(rawText || '{}') as DeepGeminiIntentPayload;

      const cleanStrings = (arr: unknown, maxLen: number, maxCount: number): string[] =>
        Array.isArray(arr)
          ? arr
              .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
              .map((v) => v.trim().slice(0, maxLen))
              .slice(0, maxCount)
          : [];

      const arabicQueries = cleanStrings(parsed.arabicQueries, 60, 3);
      const specificQueries = cleanStrings(parsed.specificQueries, 60, 3);
      const broadReactionQueries = cleanStrings(parsed.broadReactionQueries, 60, 2);
      const viralSocialQueries = cleanStrings(parsed.viralSocialQueries, 80, 3);
      const suggestedCaptions = cleanStrings(parsed.suggestedCaptions, 48, 4);

      if (arabicQueries.length === 0 && ARABIC_CHAR_RE.test(userQuery)) {
        arabicQueries.push(userQuery);
      }
      if (specificQueries.length === 0 && broadReactionQueries.length === 0) {
        specificQueries.push('funny reaction meme');
      }

      const aiStickers = sanitizeAiStickers(parsed.aiStickers, userQuery, suggestedCaptions);

      return {
        intentSummaryAr:
          typeof parsed.intentSummaryAr === 'string' && parsed.intentSummaryAr.trim()
            ? parsed.intentSummaryAr.trim().slice(0, 180)
            : `تصاميم وميمز مطابقة لـ: ${userQuery}`,
        moodCategoryAr:
          typeof parsed.moodCategoryAr === 'string' && parsed.moodCategoryAr.trim()
            ? parsed.moodCategoryAr.trim().slice(0, 48)
            : 'ملصقات وميمز AI',
        recommendedShape: sanitizeShape(parsed.recommendedShape),
        recommendedColor: sanitizeColor(parsed.recommendedColor),
        isSpecificArabicCharacterOrScene: Boolean(parsed.isSpecificArabicCharacterOrScene),
        arabicQueries,
        specificQueries,
        broadReactionQueries,
        viralSocialQueries: viralSocialQueries.length ? viralSocialQueries : [userQuery],
        suggestedCaptions,
        aiStickers,
      };
    } catch (err) {
      lastErr = err;
      console.error(
        `[aiMemeService] Gemini intent attempt ${attempt + 1} failed:`,
        err instanceof Error ? err.message : err,
      );
      const mapped = mapGeminiError(err);
      if (mapped.statusCode === 403 || mapped.statusCode === 429) {
        throw mapped;
      }
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }

  throw mapGeminiError(lastErr);
}

function normalizeImageTemplate(template: string | undefined): string {
  if (typeof template !== 'string' || !template.startsWith('https://')) return '';
  return template.replace('%{version}', 'med');
}

const COUB_BROWSER_HEADERS = {
  Accept: 'application/json',
  'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://coub.com/',
};

async function fetchCoubMemesForQuery(
  query: string,
  perPage = 10,
  orderBy: 'likes_count' | 'views_count' = 'likes_count',
  fromArabicQuery = false,
  baseTierScore = 1000,
): Promise<CoubCandidate[]> {
  try {
    const endpoint = `https://coub.com/api/v2/search/coubs?q=${encodeURIComponent(query)}&per_page=${perPage}&order_by=${orderBy}`;
    const resp = await fetch(endpoint, {
      headers: COUB_BROWSER_HEADERS,
      signal: AbortSignal.timeout(8_500),
    });
    if (!resp.ok) {
      return [];
    }

    const data = (await resp.json()) as CoubSearchApiResponse;
    const coubs = Array.isArray(data.coubs) ? data.coubs : [];
    const results: CoubCandidate[] = [];

    for (const item of coubs) {
      const shareMp4 = item.file_versions?.share?.default;
      const fallbackMp4 =
        item.file_versions?.html5?.video?.high?.url ||
        item.file_versions?.html5?.video?.med?.url;
      const hasBakedAudio = typeof shareMp4 === 'string' && shareMp4.startsWith('https://');
      const mp4Candidate = hasBakedAudio ? shareMp4 : fallbackMp4;
      const duration = typeof item.duration === 'number' ? item.duration : 0;

      if (
        typeof mp4Candidate !== 'string' ||
        !mp4Candidate.startsWith('https://') ||
        duration < 0.7 ||
        duration > 15
      ) {
        continue;
      }

      const id = String(item.id || '').trim();
      if (!id) continue;

      const thumb =
        normalizeImageTemplate(item.first_frame_versions?.template) ||
        normalizeImageTemplate(item.image_versions?.template);
      const permalink =
        typeof item.permalink === 'string' && item.permalink.trim()
          ? `https://coub.com/view/${item.permalink.trim()}`
          : 'https://coub.com';

      const tags = Array.isArray(item.tags)
        ? item.tags
            .map((t) => (typeof t?.title === 'string' ? t.title.trim() : ''))
            .filter(Boolean)
            .slice(0, 8)
        : [];

      results.push({
        id,
        title:
          typeof item.title === 'string' && item.title.trim()
            ? item.title.trim().slice(0, 90)
            : 'مقطع ميمز',
        durationSec: Number(duration.toFixed(1)),
        mp4Url: mp4Candidate,
        thumbnailUrl: thumb,
        likesCount: typeof item.likes_count === 'number' ? item.likes_count : 0,
        viewsCount: typeof item.views_count === 'number' ? item.views_count : 0,
        sourcePageUrl: permalink,
        tags,
        fromArabicQuery,
        hasBakedAudio,
        baseTierScore,
      });
    }

    return results;
  } catch {
    return [];
  }
}

async function resolveGroundingRedirectUrl(uri: string): Promise<string> {
  if (!uri.startsWith('https://vertexaisearch.cloud.google.com/')) {
    return uri;
  }
  try {
    const resp = await fetch(uri, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(3500),
    });
    const loc = resp.headers.get('location');
    if (loc && loc.startsWith('https://')) {
      return loc;
    }
  } catch {
    // Ignore redirect resolution failures
  }
  return uri;
}

async function searchGroundedExternalMemeLinks(
  ai: GoogleGenAI,
  userQuery: string,
  viralSocialQueries: string[],
): Promise<GroundedMemeLink[]> {
  try {
    const topicsLine = viralSocialQueries.slice(0, 3).join(' | ');
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input:
        `ابحث في Google عن أقوى وأشهر فيديوهات ميمز وريأكشنات عربية/مصرية قصيرة بصوت على TikTok وFacebook Reels وInstagram Reels وYouTube Shorts تناسب تماماً: "${userQuery}". ` +
        `عبارات مقترحة: ${topicsLine}.`,
      system_instruction:
        'أعد روابط فيديوهات ميمز وريأكشنات عربية قصيرة حقيقية ومباشرة من TikTok / Facebook / Instagram / YouTube Shorts / X مطابقة لوصف المستخدم.',
      tools: [{type: 'google_search'}],
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
    });

    const candidatePairs: Array<{uri: string; title: string}> = [];
    for (const step of interaction.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url && ann.url.startsWith('https://')) {
                candidatePairs.push({uri: ann.url, title: ann.title || ''});
              }
            }
          }
        }
      }
    }

    const limitedPairs = candidatePairs.slice(0, 14);
    const resolvedUris = await Promise.all(
      limitedPairs.map((item) => resolveGroundingRedirectUrl(item.uri)),
    );

    const seenUrls = new Set<string>();
    const links: GroundedMemeLink[] = [];

    for (let i = 0; i < limitedPairs.length; i++) {
      const validated = detectAndValidateVideoUrl(resolvedUris[i]);
      if (!validated) continue;
      if (
        validated.platform !== 'tiktok' &&
        validated.platform !== 'facebook' &&
        validated.platform !== 'instagram' &&
        validated.platform !== 'twitter' &&
        validated.platform !== 'youtube'
      ) {
        continue;
      }
      if (seenUrls.has(validated.url)) continue;
      seenUrls.add(validated.url);

      const title = limitedPairs[i].title;
      links.push({
        title:
          typeof title === 'string' && title.trim()
            ? title.trim().slice(0, 95)
            : 'مقطع ميمز رائج بالصوت',
        url: validated.url,
        platform: validated.platform,
      });
    }

    const platformPriority: Record<VideoPlatform, number> = {
      tiktok: 5,
      facebook: 4,
      instagram: 3,
      youtube: 2,
      twitter: 2,
      social: 1,
    };
    links.sort((a, b) => (platformPriority[b.platform] || 0) - (platformPriority[a.platform] || 0));

    return links.slice(0, 8);
  } catch {
    return [];
  }
}

const memeSearchCache = new Map<string, {expiresAt: number; payload: AiMemeSearchResponse}>();
const MEME_CACHE_TTL_MS = 60_000;

export async function searchMemesWithAi(rawQuery: unknown): Promise<AiMemeSearchResponse> {
  const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  if (!query || query.length < 2 || query.length > 160) {
    throw new AiMemeError('اكتب نوع أو وصف الميمز المطلوب (من 2 إلى 160 حرفاً).', 400);
  }

  const cacheKey = query.toLowerCase();
  const cached = memeSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }

  const ai = getGeminiClient();
  const intent = await understandMemeIntentDeep(ai, query);

  const querySpecs: Array<{
    q: string;
    fromArabic: boolean;
    tierScore: number;
    orderBy: 'likes_count' | 'views_count';
  }> = [];

  if (ARABIC_CHAR_RE.test(query) && query.length <= 48) {
    querySpecs.push({
      q: query,
      fromArabic: true,
      tierScore: 2400,
      orderBy: 'likes_count',
    });
  }

  intent.arabicQueries.forEach((q, idx) => {
    querySpecs.push({
      q,
      fromArabic: true,
      tierScore: 2200 - idx * 140,
      orderBy: 'likes_count',
    });
  });

  intent.specificQueries.forEach((q, idx) => {
    querySpecs.push({
      q,
      fromArabic: false,
      tierScore: (intent.isSpecificArabicCharacterOrScene ? 1500 : 2100) - idx * 140,
      orderBy: 'likes_count',
    });
  });

  intent.broadReactionQueries.forEach((q, idx) => {
    querySpecs.push({
      q,
      fromArabic: false,
      tierScore: 1200 - idx * 120,
      orderBy: 'likes_count',
    });
  });

  if (intent.specificQueries[0]) {
    querySpecs.push({
      q: intent.specificQueries[0],
      fromArabic: false,
      tierScore: 1700,
      orderBy: 'views_count',
    });
  }

  const uniqueSpecMap = new Map<string, (typeof querySpecs)[number]>();
  for (const spec of querySpecs) {
    const key = `${spec.q.toLowerCase()}__${spec.orderBy}`;
    const prev = uniqueSpecMap.get(key);
    if (!prev || spec.tierScore > prev.tierScore) {
      uniqueSpecMap.set(key, spec);
    }
  }
  const finalSpecs = Array.from(uniqueSpecMap.values()).slice(0, 8);

  const [coubBatches, externalLinks] = await Promise.all([
    Promise.all(
      finalSpecs.map((spec) =>
        fetchCoubMemesForQuery(spec.q, 9, spec.orderBy, spec.fromArabic, spec.tierScore),
      ),
    ),
    searchGroundedExternalMemeLinks(ai, query, intent.viralSocialQueries),
  ]);

  const keywordSet = new Set(
    [...intent.arabicQueries, ...intent.specificQueries, query]
      .join(' ')
      .toLowerCase()
      .split(/\s+/)
      .filter(
        (w) =>
          w.length >= 2 &&
          w !== 'meme' &&
          w !== 'memes' &&
          w !== 'funny' &&
          w !== 'reaction' &&
          w !== 'ميمز' &&
          w !== 'رياكشن',
      ),
  );

  const candidateMap = new Map<string, {clip: CoubCandidate; score: number; keywordHits: number}>();
  coubBatches.forEach((batch, batchIdx) => {
    const spec = finalSpecs[batchIdx];
    batch.forEach((clip, itemIdx) => {
      const searchableText = `${clip.title} ${clip.tags.join(' ')}`.toLowerCase();
      let keywordHits = 0;
      for (const kw of keywordSet) {
        if (searchableText.includes(kw)) keywordHits++;
      }

      const audioBonus = clip.hasBakedAudio ? 950 : -800;
      const arabicQueryBonus = clip.fromArabicQuery ? 520 : 0;
      const sweetSpotBonus = clip.durationSec >= 1.2 && clip.durationSec <= 9.5 ? 300 : 0;
      const popularityBonus = Math.min(950, Math.round(Math.log10(clip.likesCount + 10) * 195));
      const lowLikesPenalty = clip.likesCount < 5 ? -400 : 0;
      const score =
        (spec?.tierScore ?? 1000) +
        audioBonus +
        arabicQueryBonus +
        keywordHits * 360 +
        sweetSpotBonus +
        popularityBonus +
        lowLikesPenalty -
        itemIdx * 22;

      const existing = candidateMap.get(clip.id);
      if (!existing || score > existing.score) {
        candidateMap.set(clip.id, {clip, score, keywordHits});
      }
    });
  });

  const sortedAll = Array.from(candidateMap.values()).sort((a, b) => b.score - a.score);
  const audioOnly = sortedAll.filter((c) => c.clip.hasBakedAudio);
  const chosenList = audioOnly.length >= 3 ? audioOnly : sortedAll;

  const clips: PlayableMemeClip[] = chosenList
    .slice(0, 9)
    .map(({clip, score, keywordHits}, idx) => {
      const relevanceScore =
        keywordHits >= 2 || score >= 3800 ? 9 : keywordHits >= 1 || score >= 3100 ? 7 : 5;
      return {
        id: clip.id,
        title: clip.title,
        durationSec: clip.durationSec,
        mp4Url: clip.mp4Url,
        thumbnailUrl: clip.thumbnailUrl,
        likesCount: clip.likesCount,
        sourcePageUrl: clip.sourcePageUrl,
        relevanceScore,
        hasBakedAudio: clip.hasBakedAudio,
        recommendedCaption:
          intent.suggestedCaptions[idx % Math.max(1, intent.suggestedCaptions.length)] || '',
      };
    });

  const payload: AiMemeSearchResponse = {
    query,
    intentSummaryAr: intent.intentSummaryAr,
    moodCategoryAr: intent.moodCategoryAr,
    recommendedShape: intent.recommendedShape,
    recommendedColor: intent.recommendedColor,
    englishQueries: [
      ...intent.arabicQueries,
      ...intent.specificQueries,
      ...intent.broadReactionQueries,
    ],
    suggestedCaptions: intent.suggestedCaptions,
    aiStickers: intent.aiStickers,
    clips,
    externalLinks,
  };

  memeSearchCache.set(cacheKey, {expiresAt: Date.now() + MEME_CACHE_TTL_MS, payload});
  if (memeSearchCache.size > 40) {
    const firstKey = memeSearchCache.keys().next().value;
    if (firstKey) memeSearchCache.delete(firstKey);
  }

  return payload;
}

export async function suggestStickerCaptionsWithAi(
  rawContext: unknown,
): Promise<AiStickerCaptionAssistResponse> {
  const context =
    typeof rawContext === 'string' && rawContext.trim()
      ? rawContext.trim().slice(0, 160)
      : 'فيديو ميمز وريأكشن مصري مضحك';

  const ai = getGeminiClient();

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: `اقترح 4 جمل مصرية قصيرة مضحكة تتحط على ملصق واتساب لفيديو بعنوان أو وصف: "${context}"`,
      system_instruction:
        'أنت كاتب كابشنات ميمز مصرية محترف لملصقات واتساب. أخرج فقط JSON فيه 4 جمل مصرية قصيرة (2-5 كلمات) تخلي اللي يشوف الملصق يضحك فوراً، مع ترشيح الشكل واللون ومكان النص المناسب.',
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            captions: {
              type: 'array',
              items: {type: 'string'},
              description: '4 جمل مصرية قصيرة مضحكة لملصق واتساب.',
            },
            recommendedShape: {
              type: 'string',
              enum: ['square', 'rounded', 'circle'],
            },
            recommendedColor: {
              type: 'string',
              enum: ['#ffffff', '#fde047', '#6ee7b7'],
            },
            recommendedPosition: {
              type: 'string',
              enum: ['top', 'bottom'],
            },
          },
          required: ['captions', 'recommendedShape', 'recommendedColor', 'recommendedPosition'],
        },
      },
    });

    const rawText = (interaction.output_text ?? '{}')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(rawText || '{}') as Partial<AiStickerCaptionAssistResponse>;

    const captions = Array.isArray(parsed.captions)
      ? parsed.captions
          .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
          .map((c) => c.trim().slice(0, 48))
          .slice(0, 4)
      : [];

    return {
      captions:
        captions.length > 0
          ? captions
          : ['أيوة كده يا معلم', 'أنا مش مصدق نفسي', 'على وضعك يا نجم', 'الموضوع خرج عن السيطرة'],
      recommendedShape: sanitizeShape(parsed.recommendedShape),
      recommendedColor: sanitizeColor(parsed.recommendedColor),
      recommendedPosition: parsed.recommendedPosition === 'top' ? 'top' : 'bottom',
    };
  } catch (err) {
    throw mapGeminiError(err);
  }
}
