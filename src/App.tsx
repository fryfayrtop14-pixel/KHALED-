import React, {lazy, Suspense, useEffect, useMemo, useRef, useState} from 'react';
import {getRedirectResult, onIdTokenChanged, signOut, type User} from 'firebase/auth';
import {
  Check,
  CheckCircle2,
  Download,
  Link2,
  Loader2,
  PlayCircle,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Video,
  Wand2,
} from 'lucide-react';
import type {UnifiedVisitorRecord} from './components/AdminVisitorsPanel';
import {Background3DScene} from './components/Background3DScene';
import {BrandLogo} from './components/BrandLogo';
import {GoogleAuthGate} from './components/GoogleAuthGate';
import {OfflineIndicator} from './components/OfflineIndicator';
import {PWAInstallButton} from './components/PWAInstallButton';
import {ShareSiteButton} from './components/ShareSiteButton';
import {StickerPreviewCard} from './components/StickerPreviewCard';
import {VideoTrimmer} from './components/VideoTrimmer';

const AdminVisitorsPanel = lazy(() =>
  import('./components/AdminVisitorsPanel').then((m) => ({default: m.AdminVisitorsPanel})),
);
const AiMemeSearchPanel = lazy(() =>
  import('./components/AiMemeSearchPanel').then((m) => ({default: m.AiMemeSearchPanel})),
);
const CustomerSupportWidget = lazy(() =>
  import('./components/CustomerSupportWidget').then((m) => ({default: m.CustomerSupportWidget})),
);
const HowToUseSection = lazy(() =>
  import('./components/HowToUseSection').then((m) => ({default: m.HowToUseSection})),
);
const SecurityCenterSection = lazy(() =>
  import('./components/SecurityGate').then((m) => ({default: m.SecurityCenterSection})),
);
const SetupGuideSection = lazy(() =>
  import('./components/SetupGuideSection').then((m) => ({default: m.SetupGuideSection})),
);
const WhatsAppLinkPanel = lazy(() =>
  import('./components/WhatsAppLinkPanel').then((m) => ({default: m.WhatsAppLinkPanel})),
);
import {auth} from './firebase';
import {
  ADMIN_EMAIL,
  deleteSiteVisitor,
  deleteStickerFromCloud,
  deleteSupportMessage,
  deleteWhatsAppVault,
  ensureUserDocuments,
  fetchRegisteredUsersForAdmin,
  isAdminUser,
  loadUserSettings,
  loadWhatsAppVault,
  markSupportMessagesAsRead,
  markSupportMessageStatus,
  recordSiteVisitorEntry,
  replyToSupportMessage,
  saveStickerToCloud,
  saveUserSettings,
  saveWhatsAppVault,
  subscribeSavedStickers,
  subscribeSiteVisitors,
  subscribeSupportMessagesForAdmin,
  type CloudWhatsAppVault,
  type RegisteredUserRecord,
  type SiteVisitorRecord,
  type SupportMessageRecord,
} from './services/cloudStickers';
import type {
  CaptionPosition,
  QualityMode,
  SecurityStatusSummary,
  SendMode,
  StickerFit,
  StickerResult,
  StickerShape,
  WhatsAppSessionSnapshot,
} from './types/sticker';
import {safeApiBlob, safeApiJson} from './utils/apiClient';
import {forceUpdateAndReload} from './utils/pwaManager';
import {
  dataUrlToBlob,
  extractAudioWaveform,
  formatBytes,
  formatSeconds,
  generateMaskPngDataUrl,
  generateOverlayPngDataUrl,
} from './utils/stickerCanvas';

const PHONE_STORAGE_KEY = 'stickerwats_my_phone';
const VISITOR_CLIENT_ID_KEY = 'ts_visitor_client_id';
const GUEST_STICKERS_STORAGE_KEY = 'ts_guest_stickers_v1';
const GUEST_WA_VAULT_STORAGE_KEY = 'ts_wa_vault_backup_v1';

function loadGuestWaVaultBackup(): CloudWhatsAppVault | null {
  try {
    const raw = localStorage.getItem(GUEST_WA_VAULT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CloudWhatsAppVault>;
    if (
      typeof parsed?.encryptedVault === 'string' &&
      parsed.encryptedVault.length >= 16 &&
      parsed.encryptedVault.length <= 700_000
    ) {
      return {
        encryptedVault: parsed.encryptedVault,
        connectedPhone: typeof parsed.connectedPhone === 'string' ? parsed.connectedPhone : '',
        connectedName: typeof parsed.connectedName === 'string' ? parsed.connectedName : '',
        vaultHash: typeof parsed.vaultHash === 'string' ? parsed.vaultHash : '',
      };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function saveGuestWaVaultBackup(vault: CloudWhatsAppVault): void {
  try {
    localStorage.setItem(GUEST_WA_VAULT_STORAGE_KEY, JSON.stringify(vault));
  } catch {
    // Ignore storage quota errors
  }
}

function clearGuestWaVaultBackup(): void {
  try {
    localStorage.removeItem(GUEST_WA_VAULT_STORAGE_KEY);
  } catch {
    // Ignore storage failures
  }
}

function loadGuestStickers(): StickerResult[] {
  try {
    const raw = localStorage.getItem(GUEST_STICKERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 6);
  } catch {
    return [];
  }
}

function saveGuestStickers(list: StickerResult[]): void {
  try {
    const compact = list
      .filter((item) => !item.cloudSaved)
      .slice(0, 6)
      .map((item) => ({...item, videoDataUrl: null}));
    localStorage.setItem(GUEST_STICKERS_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

interface ServerVisitorApiEntry {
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
}

function getOrCreateClientVisitorId(): string {
  try {
    const existing = localStorage.getItem(VISITOR_CLIENT_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const created = (
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
    ).replace(/[^a-zA-Z0-9_-]/g, '');
    localStorage.setItem(VISITOR_CLIENT_ID_KEY, created);
    return created;
  } catch {
    return 'web_guest_session';
  }
}

async function createSampleVideoWithAudio(): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas is unavailable');
  }

  const stream = canvas.captureStream(24);
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
  const audioCtx = new AudioCtx();
  const dest = audioCtx.createMediaStreamDestination();

  // Create a clear 3-note chime in the sample video's audio track
  const now = audioCtx.currentTime;
  const notes = [523.25, 659.25, 783.99];
  notes.forEach((freq, idx) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + idx * 0.45);
    gain.gain.setValueAtTime(0.001, now + idx * 0.45);
    gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.45 + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.45 + 0.4);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now + idx * 0.45);
    osc.stop(now + idx * 0.45 + 0.42);
  });

  const combinedStream = new MediaStream([
    ...stream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
    ? 'video/webm;codecs=vp8,opus'
    : 'video/webm';

  const recorder = new MediaRecorder(combinedStream, {mimeType});
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const recordingPromise = new Promise<File>((resolve) => {
    recorder.onstop = () => {
      void audioCtx.close().catch(() => undefined);
      const blob = new Blob(chunks, {type: 'video/webm'});
      resolve(new File([blob], 'sample-video-with-sound.webm', {type: 'video/webm'}));
    };
  });

  recorder.start();
  const startMs = performance.now();
  const durationMs = 2600;

  await new Promise<void>((resolve) => {
    const drawFrame = () => {
      const elapsed = performance.now() - startMs;
      const t = Math.min(1, elapsed / durationMs);

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, 512, 512);

      const radius = 90 + Math.sin(t * Math.PI * 4) * 26;
      ctx.beginPath();
      ctx.arc(256, 230, radius, 0, Math.PI * 2);
      ctx.fillStyle = '#16a34a';
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 42px "Cairo", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('صباح الفل!', 256, 230);

      for (let i = 0; i < 12; i++) {
        const barH = 14 + Math.abs(Math.sin(t * 14 + i * 0.7)) * 46;
        ctx.fillStyle = '#34d399';
        ctx.fillRect(108 + i * 26, 410 - barH / 2, 14, barH);
      }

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

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const settingsLoadedRef = useRef(false);
  const uploadTaskRef = useRef<Promise<string> | null>(null);
  const manualWhatsAppDisconnectedRef = useRef(false);
  const lastSyncedVaultHashRef = useRef<string | null>(null);
  const restoredVaultKeyRef = useRef<string | null>(null);

  const [firebaseReady, setFirebaseReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [firebaseIdToken, setFirebaseIdToken] = useState<string | null>(null);
  const [userDocsReady, setUserDocsReady] = useState(false);
  const [security, setSecurity] = useState<SecurityStatusSummary>({
    passcodeConfigured: false,
    envPasscodeEnforced: false,
    authenticated: false,
    activeSessionsCount: 0,
    blockedAttemptsCount: 0,
  });

  const isVerifiedGoogleUser = Boolean(
    firebaseUser && firebaseUser.emailVerified && firebaseIdToken,
  );
  const effectiveToken = isVerifiedGoogleUser ? firebaseIdToken : null;

  const [cloudApiConfigured, setCloudApiConfigured] = useState(false);
  const [session, setSession] = useState<WhatsAppSessionSnapshot>({
    status: 'disconnected',
    qrDataUrl: null,
    pairingCode: null,
    connectedPhone: null,
    connectedName: null,
    lastError: null,
  });
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [isSendingBatch, setIsSendingBatch] = useState(false);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState<number>(0);
  const [startTime, setStartTime] = useState<number>(0);
  const [endTime, setEndTime] = useState<number>(4);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>(() => Array(72).fill(0.25));
  const [hasAudio, setHasAudio] = useState<boolean>(true);
  const [isDragging, setIsDragging] = useState(false);
  const [isGeneratingSample, setIsGeneratingSample] = useState(false);
  const [socialUrlInput, setSocialUrlInput] = useState('');
  const [isImportingVideo, setIsImportingVideo] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [showUrlBar, setShowUrlBar] = useState(false);
  const [studioInputTab, setStudioInputTab] = useState<'upload' | 'ai_memes'>('upload');
  const [serverUploadId, setServerUploadId] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);

  // Sticker customization state
  const [shape, setShape] = useState<StickerShape>('square');
  const [fit, setFit] = useState<StickerFit>('cover');
  const [speed, setSpeed] = useState<number>(1);
  const [whiteBorder, setWhiteBorder] = useState<boolean>(false);
  const [qualityMode, setQualityMode] = useState<QualityMode>('ultra');
  const [caption, setCaption] = useState<string>('');
  const [captionPosition, setCaptionPosition] = useState<CaptionPosition>('bottom');
  const [captionColor, setCaptionColor] = useState<string>('#ffffff');
  const [isSuggestingCaptions, setIsSuggestingCaptions] = useState(false);
  const [aiSuggestedCaptions, setAiSuggestedCaptions] = useState<string[]>([]);
  const [sendMode, setSendMode] = useState<SendMode>('native_sound_sticker');

  // Conversion & cloud gallery state
  const [isConverting, setIsConverting] = useState(false);
  const convertAbortRef = useRef<AbortController | null>(null);
  const [isExportingClip, setIsExportingClip] = useState(false);
  const [isRefreshingApp, setIsRefreshingApp] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeSticker, setActiveSticker] = useState<StickerResult | null>(null);
  const [stickers, setStickers] = useState<StickerResult[]>(() => loadGuestStickers());

  // Exclusive Admin Panel state (only for aaaassss2017z@gmail.com)
  const isAdmin = isAdminUser(firebaseUser);
  const [showAdminPanel, setShowAdminPanel] = useState(true);
  const [registeredUsers, setRegisteredUsers] = useState<RegisteredUserRecord[]>([]);
  const [cloudVisitors, setCloudVisitors] = useState<SiteVisitorRecord[]>([]);
  const [serverVisitors, setServerVisitors] = useState<ServerVisitorApiEntry[]>([]);
  const [isRefreshingVisitors, setIsRefreshingVisitors] = useState(false);
  const [visitorsError, setVisitorsError] = useState<string | null>(null);
  const [supportMessages, setSupportMessages] = useState<SupportMessageRecord[]>([]);
  const [supportMessagesError, setSupportMessagesError] = useState<string | null>(null);

  const [phone, setPhone] = useState<string>(() => {
    try {
      return localStorage.getItem(PHONE_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(PHONE_STORAGE_KEY, phone);
    } catch {
      // Ignore storage failures
    }
  }, [phone]);

  // Listen to Firebase Google Auth ID Token updates automatically (with safety timeout against slow mobile IndexedDB)
  useEffect(() => {
    let settled = false;
    const fbTimer = setTimeout(() => {
      if (!settled) {
        setFirebaseReady(true);
      }
    }, 1000);

    void getRedirectResult(auth).catch(() => undefined);

    const unsub = onIdTokenChanged(auth, async (user) => {
      settled = true;
      clearTimeout(fbTimer);
      if (user) {
        try {
          const token = await user.getIdToken();
          setFirebaseUser(user);
          setFirebaseIdToken(token);
          setSecurity((prev) => ({...prev, authenticated: true}));
        } catch {
          setFirebaseUser(null);
          setFirebaseIdToken(null);
        }
      } else {
        setFirebaseUser(null);
        setFirebaseIdToken(null);
        settingsLoadedRef.current = false;
      }
      setFirebaseReady(true);
    });
    return () => {
      clearTimeout(fbTimer);
      unsub();
    };
  }, []);

  // Fetch server security stats
  useEffect(() => {
    let cancelled = false;
    safeApiJson<SecurityStatusSummary>(
      '/api/auth/status',
      () => ({method: 'GET'}),
      {authToken: effectiveToken, timeoutMs: 5000},
    )
      .then((res) => {
        if (!cancelled && res.ok && typeof res.data.blockedAttemptsCount === 'number') {
          setSecurity({...res.data, authenticated: Boolean(effectiveToken || res.data.authenticated)});
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [effectiveToken]);

  // Universal site-entry & live-presence ping (records pre-login visitors + verified Google users)
  useEffect(() => {
    const sendServerVisitPing = () => {
      const clientVisitorId = getOrCreateClientVisitorId();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TS-Studio',
      };
      if (effectiveToken) {
        headers.Authorization = `Bearer ${effectiveToken}`;
      }
      fetch('/api/visit', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify({
          clientVisitorId,
          displayName: firebaseUser?.displayName || undefined,
          photoURL: firebaseUser?.photoURL || undefined,
        }),
      }).catch(() => undefined);
    };

    sendServerVisitPing();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        sendServerVisitPing();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    const heartbeat = setInterval(() => {
      if (document.visibilityState === 'visible') {
        sendServerVisitPing();
      }
    }, 180_000);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(heartbeat);
    };
  }, [effectiveToken, firebaseUser?.uid, firebaseUser?.displayName, firebaseUser?.photoURL]);

  // Sync Google User profile, private settings, visitor record, and real-time sticker library
  useEffect(() => {
    setUserDocsReady(false);
    if (!firebaseReady || !firebaseUser?.uid || !firebaseUser.emailVerified) return undefined;

    const uid = firebaseUser.uid;
    let cancelled = false;
    let unsubscribeStickers: (() => void) | null = null;

    // Log site entry to Firestore with automatic short retry in case auth token propagation raced
    const syncFirestoreVisitor = async (isHeartbeat: boolean) => {
      try {
        await recordSiteVisitorEntry(firebaseUser, isHeartbeat);
      } catch {
        if (!isHeartbeat && !cancelled) {
          setTimeout(() => {
            if (!cancelled) {
              void recordSiteVisitorEntry(firebaseUser, false).catch(() => undefined);
            }
          }, 2500);
        }
      }
    };

    void syncFirestoreVisitor(false);
    const visitorHeartbeat = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncFirestoreVisitor(true);
      }
    }, 300_000);

    (async () => {
      try {
        await ensureUserDocuments(firebaseUser);
        if (cancelled) return;
        setUserDocsReady(true);

        const saved = await loadUserSettings(uid);
        if (!cancelled) {
          if (saved) {
            if (saved.defaultPhone) setPhone(saved.defaultPhone);
            if (saved.defaultSendMode) setSendMode(saved.defaultSendMode);
          }
          settingsLoadedRef.current = true;
        }

        unsubscribeStickers = subscribeSavedStickers(
          uid,
          (cloudStickers) => {
            if (!cancelled) {
              setStickers(cloudStickers);
            }
          },
          () => {
            if (!cancelled) {
              setErrorMsg('تعذر تحديث قائمة الملصقات السحابية مؤقتاً.');
            }
          },
        );
      } catch {
        if (!cancelled) {
          setErrorMsg('تعذر تهيئة الحفظ السحابي للملصقات، يرجى تحديث الصفحة.');
        }
      }
    })();

    return () => {
      cancelled = true;
      setUserDocsReady(false);
      clearInterval(visitorHeartbeat);
      if (unsubscribeStickers) {
        unsubscribeStickers();
      }
    };
  }, [firebaseReady, firebaseUser?.uid, firebaseUser?.emailVerified]);

  const fetchServerVisitorsForAdmin = async () => {
    if (!isAdmin || !effectiveToken) return;
    setIsRefreshingVisitors(true);
    try {
      const [serverRes, usersList] = await Promise.all([
        safeApiJson<{visitors?: ServerVisitorApiEntry[]; error?: string}>(
          '/api/admin/visitors',
          () => ({method: 'GET'}),
          {authToken: effectiveToken, getFreshToken, timeoutMs: 8000},
        ),
        fetchRegisteredUsersForAdmin().catch((err) => {
          console.warn('Registered users fetch error:', err instanceof Error ? err.message : err);
          return null;
        }),
      ]);
      if (serverRes.ok && Array.isArray(serverRes.data.visitors)) {
        setServerVisitors(serverRes.data.visitors);
      }
      if (usersList) {
        setRegisteredUsers(usersList);
        setVisitorsError(null);
      }
    } finally {
      setIsRefreshingVisitors(false);
    }
  };

  // Exclusive real-time registered users, visitors & customer support messages feed for Admin
  useEffect(() => {
    if (!firebaseReady || !isAdmin) {
      setRegisteredUsers([]);
      setCloudVisitors([]);
      setServerVisitors([]);
      setVisitorsError(null);
      setSupportMessages([]);
      setSupportMessagesError(null);
      return undefined;
    }

    let cancelled = false;
    setVisitorsError(null);
    setSupportMessagesError(null);

    const unsubscribeVisitors = subscribeSiteVisitors(
      (rows) => {
        if (!cancelled) {
          setCloudVisitors(rows);
          setVisitorsError(null);
        }
      },
      (err) => {
        if (!cancelled) {
          console.warn('Firestore visitors error:', err.message);
          setVisitorsError('بعض السجلات السحابية غير متاحة حالياً؛ يتم عرض السجل المتوفر.');
        }
      },
    );

    const unsubscribeMessages = subscribeSupportMessagesForAdmin(
      (msgs) => {
        if (!cancelled) {
          setSupportMessages(msgs);
          setSupportMessagesError(null);
        }
      },
      (err) => {
        if (!cancelled) {
          console.warn('Firestore support messages error:', err.message);
          setSupportMessagesError('تعذر تحميل رسائل خدمة العملاء حالياً.');
        }
      },
    );

    void fetchServerVisitorsForAdmin();
    const timer = setInterval(() => {
      if (!isAdmin || !effectiveToken || !showAdminPanel || document.visibilityState !== 'visible') {
        return;
      }
      void safeApiJson<{visitors?: ServerVisitorApiEntry[]; error?: string}>(
        '/api/admin/visitors',
        () => ({method: 'GET'}),
        {authToken: effectiveToken, getFreshToken, timeoutMs: 8000},
      ).then((res) => {
        if (!cancelled && res.ok && Array.isArray(res.data.visitors)) {
          setServerVisitors(res.data.visitors);
        }
      });
    }, 45_000);

    return () => {
      cancelled = true;
      clearInterval(timer);
      unsubscribeVisitors();
      unsubscribeMessages();
    };
  }, [firebaseReady, isAdmin, effectiveToken]);

  const mergedVisitors = useMemo<UnifiedVisitorRecord[]>(() => {
    const map = new Map<string, UnifiedVisitorRecord>();

    // 1. All registered Google accounts from /users + /private/settings (including historical sign-ups)
    for (const ru of registeredUsers) {
      map.set(`g_${ru.uid}`, {
        id: `g_${ru.uid}`,
        authType: 'google',
        displayName: ru.displayName,
        email: ru.email,
        phone: ru.defaultPhone || undefined,
        photoURL: ru.photoURL,
        deviceInfo: 'حساب جوجل مسجل',
        visitCount: 1,
        stickerCount: ru.stickerCount,
        registeredAt: ru.createdAt,
        firstVisitAt: ru.createdAt,
        lastVisitAt: ru.updatedAt,
      });
    }

    // 2. Real-time siteVisitors records (enrich with deviceInfo, visitCount, and newer entries)
    for (const cv of cloudVisitors) {
      const key = `g_${cv.uid}`;
      const existing = map.get(key);
      if (existing) {
        map.set(key, {
          ...existing,
          firestoreId: cv.uid,
          displayName: cv.displayName || existing.displayName,
          email: cv.email || existing.email,
          photoURL: cv.photoURL || existing.photoURL,
          deviceInfo: cv.deviceInfo || existing.deviceInfo,
          visitCount: Math.max(existing.visitCount, cv.visitCount),
          stickerCount: Math.max(existing.stickerCount, cv.stickerCount),
          firstVisitAt: Math.min(existing.firstVisitAt, cv.firstVisitAt),
          lastVisitAt: Math.max(existing.lastVisitAt, cv.lastVisitAt),
        });
      } else {
        map.set(key, {
          id: key,
          firestoreId: cv.uid,
          authType: 'google',
          displayName: cv.displayName,
          email: cv.email,
          photoURL: cv.photoURL,
          deviceInfo: cv.deviceInfo,
          visitCount: cv.visitCount,
          stickerCount: cv.stickerCount,
          registeredAt: cv.firstVisitAt,
          firstVisitAt: cv.firstVisitAt,
          lastVisitAt: cv.lastVisitAt,
        });
      }
    }

    // 3. Live server visitor entries (adds ipHint, pre-login guests, and passcode sessions)
    for (const sv of serverVisitors) {
      const key = sv.authType === 'google' && sv.uid ? `g_${sv.uid}` : sv.id;
      const existing = map.get(key);
      if (existing) {
        map.set(key, {
          ...existing,
          serverId: sv.id,
          displayName: existing.displayName || sv.displayName,
          email: existing.email || sv.email,
          photoURL: existing.photoURL || sv.photoURL,
          deviceInfo:
            existing.deviceInfo === 'حساب جوجل مسجل' && sv.deviceInfo
              ? sv.deviceInfo
              : existing.deviceInfo || sv.deviceInfo,
          ipHint: sv.ipHint || existing.ipHint,
          visitCount: Math.max(existing.visitCount, sv.visitCount),
          firstVisitAt: Math.min(existing.firstVisitAt, sv.firstVisitAt),
          lastVisitAt: Math.max(existing.lastVisitAt, sv.lastVisitAt),
        });
      } else {
        map.set(key, {
          id: key,
          serverId: sv.id,
          authType: sv.authType,
          displayName: sv.displayName,
          email: sv.email,
          photoURL: sv.photoURL,
          deviceInfo: sv.deviceInfo,
          ipHint: sv.ipHint,
          visitCount: sv.visitCount,
          stickerCount: 0,
          firstVisitAt: sv.firstVisitAt,
          lastVisitAt: sv.lastVisitAt,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => b.lastVisitAt - a.lastVisitAt);
  }, [registeredUsers, cloudVisitors, serverVisitors]);

  const handleDeleteAdminVisitor = async (visitor: UnifiedVisitorRecord) => {
    if (visitor.firestoreId) {
      await deleteSiteVisitor(visitor.firestoreId).catch(() => undefined);
    }
    const serverTargetId = visitor.serverId || visitor.id;
    if (serverTargetId && effectiveToken) {
      await safeApiJson(
        `/api/admin/visitors/${encodeURIComponent(serverTargetId)}`,
        () => ({method: 'DELETE'}),
        {authToken: effectiveToken, getFreshToken},
      ).catch(() => undefined);
      setServerVisitors((prev) => prev.filter((item) => item.id !== serverTargetId));
    }
  };

  const handleToggleSupportMessageStatus = async (msg: SupportMessageRecord) => {
    const nextStatus = msg.status === 'unread' ? 'read' : 'unread';
    await markSupportMessageStatus(msg.id, nextStatus).catch(() => undefined);
  };

  const handleMarkSupportMessagesRead = async (messageIds: string[]) => {
    await markSupportMessagesAsRead(messageIds).catch(() => undefined);
  };

  const handleReplySupportMessage = async (msg: SupportMessageRecord, replyText: string) => {
    await replyToSupportMessage(
      msg.id,
      replyText,
      firebaseUser?.email || ADMIN_EMAIL,
      msg.readAt,
    );
  };

  const handleDeleteSupportMessage = async (messageId: string) => {
    await deleteSupportMessage(messageId).catch(() => undefined);
  };

  const unreadSupportCount = useMemo(
    () => supportMessages.filter((m) => m.status === 'unread').length,
    [supportMessages],
  );

  // Debounce saving user preferences to Firestore
  useEffect(() => {
    if (!firebaseReady || !firebaseUser?.uid || !settingsLoadedRef.current) return undefined;
    const uid = firebaseUser.uid;
    const email = firebaseUser.email || '';
    const timer = setTimeout(() => {
      void saveUserSettings(uid, email, phone, sendMode).catch(() => undefined);
    }, 1500);
    return () => clearTimeout(timer);
  }, [phone, sendMode, firebaseReady, firebaseUser?.uid, firebaseUser?.email]);

  const handleAuthExpired = async () => {
    if (auth.currentUser) {
      try {
        const refreshed = await auth.currentUser.getIdToken(true);
        setFirebaseIdToken(refreshed);
        return;
      } catch {
        // Fall through to clear session
      }
    }
    setFirebaseIdToken(null);
    setSecurity((prev) => ({...prev, authenticated: false}));
    setShowLinkModal(false);
  };

  const handleLockNow = async () => {
    setFirebaseIdToken(null);
    setActiveSticker(null);
    setStickers([]);
    setShowLinkModal(false);
    restoredVaultKeyRef.current = null;
    setSession({
      status: 'disconnected',
      qrDataUrl: null,
      pairingCode: null,
      connectedPhone: null,
      connectedName: null,
      lastError: null,
    });
    setSecurity((prev) => ({...prev, authenticated: false}));
    if (auth.currentUser) {
      await signOut(auth).catch(() => undefined);
    }
  };

  const handleManualWhatsAppDisconnect = () => {
    manualWhatsAppDisconnectedRef.current = true;
    lastSyncedVaultHashRef.current = null;
    clearGuestWaVaultBackup();
    if (firebaseUser?.uid) {
      void deleteWhatsAppVault(firebaseUser.uid).catch(() => undefined);
    }
  };

  useEffect(() => {
    if (!firebaseReady || !isVerifiedGoogleUser || !effectiveToken || !firebaseUser?.uid) {
      return undefined;
    }
    const uid = firebaseUser.uid;
    const identityKey = uid;
    let cancelled = false;

    const fetchStatus = () => {
      safeApiJson<{
        cloudApiConfigured?: boolean;
        session?: WhatsAppSessionSnapshot;
      }>('/api/whatsapp/status', () => ({method: 'GET'}), {
        authToken: effectiveToken,
        getFreshToken,
        timeoutMs: 8000,
      })
        .then(async (res) => {
          if (cancelled) return;
          if (res.authExpired) {
            await handleAuthExpired();
            return;
          }
          if (!res.ok) return;
          setCloudApiConfigured(Boolean(res.data.cloudApiConfigured));
          if (res.data.session) {
            const nextSession = res.data.session;
            setSession(nextSession);

            if (nextSession.status === 'connected' && nextSession.connectedPhone) {
              setPhone((prev) => (prev.trim() ? prev : nextSession.connectedPhone || ''));
            }

            // If user truly logged out from their phone's WhatsApp Linked Devices list, clear saved backup
            if (
              nextSession.status === 'disconnected' &&
              nextSession.lastError?.includes('تم إلغاء الربط من تطبيق واتساب')
            ) {
              manualWhatsAppDisconnectedRef.current = true;
              lastSyncedVaultHashRef.current = null;
              clearGuestWaVaultBackup();
              if (uid) {
                void deleteWhatsAppVault(uid).catch(() => undefined);
              }
              if (!showLinkModal) {
                setSession({...nextSession, lastError: null});
              }
              return;
            }

            // If server restarted & user hasn't explicitly disconnected, auto-restore from cloud/local vault
            if (
              nextSession.status === 'disconnected' &&
              !manualWhatsAppDisconnectedRef.current &&
              restoredVaultKeyRef.current !== identityKey
            ) {
              try {
                const cloudVault = uid ? await loadWhatsAppVault(uid) : null;
                const backupVault = cloudVault?.encryptedVault
                  ? cloudVault
                  : loadGuestWaVaultBackup();
                if (!backupVault?.encryptedVault) {
                  restoredVaultKeyRef.current = identityKey;
                } else if (!cancelled) {
                  const restoreRes = await safeApiJson<{session?: WhatsAppSessionSnapshot}>(
                    '/api/whatsapp/link/restore',
                    () => ({
                      method: 'POST',
                      headers: {'Content-Type': 'application/json'},
                      body: JSON.stringify({encryptedVault: backupVault.encryptedVault}),
                    }),
                    {authToken: effectiveToken, getFreshToken, timeoutMs: 12000},
                  );
                  if (restoreRes.ok) {
                    restoredVaultKeyRef.current = identityKey;
                    if (!cancelled && restoreRes.data.session) {
                      setSession(restoreRes.data.session);
                    }
                  }
                }
              } catch {
                // Retry automatically on next status poll
              }
            }
          }
        })
        .catch(() => {
          if (!cancelled) setCloudApiConfigured(false);
        });
    };

    fetchStatus();

    const intervalMs =
      showLinkModal || session.status === 'qr' || session.status === 'connecting' ? 3000 : 45000;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchStatus();
      }
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [firebaseReady, effectiveToken, isVerifiedGoogleUser, firebaseUser?.uid, showLinkModal, session.status]);

  // Keep encrypted WhatsApp session synced whenever linked (Firestore for Google users + encrypted backup)
  useEffect(() => {
    if (!isVerifiedGoogleUser || !effectiveToken || session.status !== 'connected') return undefined;
    manualWhatsAppDisconnectedRef.current = false;
    const uid = firebaseUser?.uid || null;
    let cancelled = false;

    const syncVault = async () => {
      try {
        const res = await safeApiJson<{vault?: CloudWhatsAppVault | null}>(
          '/api/whatsapp/vault',
          () => ({method: 'GET'}),
          {authToken: effectiveToken, getFreshToken, timeoutMs: 8000},
        );
        if (cancelled || !res.ok || !res.data.vault) return;
        const vault = res.data.vault;
        if (lastSyncedVaultHashRef.current === vault.vaultHash) return;

        saveGuestWaVaultBackup(vault);
        if (uid) {
          await saveWhatsAppVault(uid, vault);
        }
        if (!cancelled) {
          lastSyncedVaultHashRef.current = vault.vaultHash;
        }
      } catch {
        // Best-effort vault backup
      }
    };

    const initialTimer = setTimeout(() => void syncVault(), 250);
    const settleTimer = setTimeout(() => void syncVault(), 3500);
    const periodicTimer = setInterval(() => void syncVault(), 120_000);
    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearTimeout(settleTimer);
      clearInterval(periodicTimer);
    };
  }, [effectiveToken, isVerifiedGoogleUser, firebaseUser?.uid, session.status]);

  useEffect(() => {
    if (session.status === 'connected' && showLinkModal) {
      const t = setTimeout(() => setShowLinkModal(false), 900);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [session.status, showLinkModal]);

  useEffect(() => {
    return () => {
      if (videoUrl) {
        URL.revokeObjectURL(videoUrl);
      }
    };
  }, [videoUrl]);

  const cleanupServerUpload = (id: string | null) => {
    if (!id) return;
    const tok = effectiveToken;
    const headers: Record<string, string> = {'X-Requested-With': 'TS-Studio'};
    if (tok) {
      headers.Authorization = `Bearer ${tok}`;
    }
    fetch(`/api/upload/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers,
      credentials: 'same-origin',
    }).catch(() => undefined);
  };

  const getFreshToken = async (forceRefresh = false): Promise<string | null> => {
    if (auth.currentUser) {
      try {
        const tok = await auth.currentUser.getIdToken(forceRefresh);
        setFirebaseIdToken(tok);
        return tok;
      } catch {
        return firebaseIdToken;
      }
    }
    return null;
  };

  const uploadFileInChunks = async (file: File, signal?: AbortSignal): Promise<string> => {
    setUploadProgress(0);
    const initRes = await safeApiJson<{
      uploadId?: string;
      chunkSize?: number;
      error?: string;
    }>(
      '/api/upload/init',
      () => ({
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          filename: file.name,
          sizeBytes: file.size,
          mimeType: file.type || 'video/mp4',
        }),
        ...(signal ? {signal} : {}),
      }),
      {authToken: effectiveToken, getFreshToken, timeoutMs: 30_000},
    );
    if (signal?.aborted) {
      throw new Error('CANCELLED');
    }
    if (initRes.authExpired) {
      await handleAuthExpired();
      throw new Error('AUTH_EXPIRED');
    }
    const initData = initRes.data;
    if (!initRes.ok || !initData.uploadId) {
      throw new Error(initRes.error || initData.error || 'تعذر بدء رفع الفيديو عالي الجودة.');
    }

    const chunkSize = initData.chunkSize || 4 * 1024 * 1024;
    let offset = 0;
    while (offset < file.size) {
      if (signal?.aborted) {
        throw new Error('CANCELLED');
      }
      const end = Math.min(file.size, offset + chunkSize);
      const slice = file.slice(offset, end);
      const isFinal = end >= file.size;

      const chunkRes = await safeApiJson<{error?: string}>(
        '/api/upload/chunk',
        () => ({
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'x-upload-id': initData.uploadId!,
            'x-final-chunk': isFinal ? '1' : '0',
          },
          body: slice,
          ...(signal ? {signal} : {}),
        }),
        {authToken: effectiveToken, getFreshToken, timeoutMs: 45_000},
      );
      if (signal?.aborted) {
        throw new Error('CANCELLED');
      }
      if (chunkRes.authExpired) {
        await handleAuthExpired();
        throw new Error('AUTH_EXPIRED');
      }
      if (!chunkRes.ok) {
        throw new Error(chunkRes.error || 'فشل رفع جزء من الفيديو.');
      }
      offset = end;
      setUploadProgress(Math.min(100, Math.round((offset / file.size) * 100)));
    }

    setServerUploadId(initData.uploadId);
    setUploadProgress(null);
    return initData.uploadId;
  };

  const handleLoadVideoFile = async (
    file: File,
    existingUploadId: string | null = null,
    knownHasAudio?: boolean,
    serverPeaks?: number[] | null,
  ) => {
    setErrorMsg(null);
    if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|mkv|avi|m4v|3gp)$/i.test(file.name)) {
      setErrorMsg('يرجى اختيار ملف فيديو صالح (MP4 أو MOV أو WebM).');
      return;
    }
    if (file.size > 500 * 1024 * 1024) {
      setErrorMsg('حجم الفيديو يتجاوز 500 ميجابايت. يرجى اختيار فيديو أصغر.');
      return;
    }

    if (serverUploadId && serverUploadId !== existingUploadId) {
      cleanupServerUpload(serverUploadId);
    }
    setServerUploadId(existingUploadId);
    uploadTaskRef.current = null;

    if (videoUrl) {
      URL.revokeObjectURL(videoUrl);
    }
    const nextUrl = URL.createObjectURL(file);
    setVideoFile(file);
    setVideoUrl(nextUrl);
    setStartTime(0);
    setEndTime(8);
    setDuration(0);
    setShowUrlBar(false);
    setStudioInputTab('upload');

    if (serverPeaks && serverPeaks.length > 0) {
      setWaveformPeaks(serverPeaks);
      setHasAudio(typeof knownHasAudio === 'boolean' ? knownHasAudio : true);
      return;
    }

    if (file.size <= 12 * 1024 * 1024) {
      const wave = await extractAudioWaveform(file, 72);
      setWaveformPeaks(wave.peaks);
      setHasAudio(typeof knownHasAudio === 'boolean' ? knownHasAudio : wave.hasAudio);
      return;
    }

    // Large HD video (> 12 MB): skip freezing client PCM decode, upload in chunks cleanly & get server waveform
    setWaveformPeaks(Array(72).fill(0.32));
    setHasAudio(typeof knownHasAudio === 'boolean' ? knownHasAudio : true);

    if (!existingUploadId) {
      const task = uploadFileInChunks(file);
      uploadTaskRef.current = task;
      try {
        const uploadedId = await task;
        const wfRes = await safeApiJson<{peaks?: number[] | null}>(
          `/api/upload/waveform/${encodeURIComponent(uploadedId)}`,
          () => ({method: 'GET'}),
          {authToken: effectiveToken, getFreshToken},
        );
        if (wfRes.ok && wfRes.data.peaks && wfRes.data.peaks.length > 0) {
          setWaveformPeaks(wfRes.data.peaks);
        }
      } catch {
        // Handled cleanly if user clicks Convert later
      } finally {
        if (uploadTaskRef.current === task) {
          uploadTaskRef.current = null;
        }
      }
    }
  };

  const handleImportVideoUrl = async (e?: React.FormEvent, overrideUrl?: string) => {
    if (e) e.preventDefault();
    const raw = (overrideUrl ?? socialUrlInput).trim();
    if (!raw) {
      const msg = 'يرجى لصق رابط الفيديو أولاً (تيك توك، فيسبوك، إنستجرام، X، يوتيوب).';
      setUrlError(msg);
      setErrorMsg(msg);
      return;
    }
    setIsImportingVideo(true);
    setUrlError(null);
    setErrorMsg(null);

    try {
      const importRes = await safeApiJson<{
        uploadId?: string;
        platform?: string;
        filename?: string;
        title?: string;
        hasAudio?: boolean;
        waveformPeaks?: number[] | null;
        error?: string;
      }>(
        '/api/import-video',
        () => ({
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({url: raw}),
        }),
        {authToken: effectiveToken, getFreshToken, timeoutMs: 65_000},
      );

      if (importRes.authExpired) {
        await handleAuthExpired();
        return;
      }

      const data = importRes.data;
      if (!importRes.ok || !data.uploadId) {
        const msg = importRes.error || data.error || 'تعذر جلب الفيديو من الرابط.';
        setUrlError(msg);
        setErrorMsg(msg);
        return;
      }

      const fileRes = await safeApiBlob(
        `/api/upload/file/${encodeURIComponent(data.uploadId)}`,
        () => ({method: 'GET'}),
        {authToken: effectiveToken, getFreshToken},
      );
      if (fileRes.authExpired) {
        await handleAuthExpired();
        return;
      }
      if (!fileRes.ok || !fileRes.blob) {
        const msg = fileRes.error || 'تعذر تحميل الفيديو المستخرج للمعاينة.';
        setUrlError(msg);
        setErrorMsg(msg);
        return;
      }

      const importedFile = new File([fileRes.blob], data.filename || 'imported-video-hd.mp4', {
        type: 'video/mp4',
      });
      await handleLoadVideoFile(
        importedFile,
        data.uploadId,
        data.hasAudio,
        data.waveformPeaks || null,
      );
      setSocialUrlInput('');
      setUrlError(null);
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      const msg = isTimeout
        ? 'استغرق جلب الفيديو وقتاً طويلاً؛ تأكد من الرابط أو نزّل الفيديو وارفعه هنا مباشرة.'
        : 'حدث خطأ أثناء الاتصال بخدمة استيراد الفيديو.';
      setUrlError(msg);
      setErrorMsg(msg);
    } finally {
      setIsImportingVideo(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void handleLoadVideoFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleLoadVideoFile(file);
    }
  };

  const handleDurationLoaded = (dur: number) => {
    setDuration(dur);
    const maxClip = Math.min(dur, 15.0 * speed);
    setStartTime(0);
    setEndTime(Number(Math.max(0.5, maxClip).toFixed(2)));
  };

  const handleSpeedChange = (nextSpeed: number) => {
    setSpeed(nextSpeed);
    const maxSource = 15.0 * nextSpeed;
    if (endTime - startTime > maxSource) {
      setEndTime(Number(Math.min(duration || endTime, startTime + maxSource).toFixed(2)));
    }
  };

  const handleCreateSample = async () => {
    setIsGeneratingSample(true);
    setErrorMsg(null);
    try {
      const sampleFile = await createSampleVideoWithAudio();
      await handleLoadVideoFile(sampleFile);
    } catch {
      setErrorMsg('تعذر إنشاء الفيديو التجريبي في هذا المتصفح. يمكنك رفع أي فيديو من جهازك.');
    } finally {
      setIsGeneratingSample(false);
    }
  };

  const handleSuggestAiCaptions = async () => {
    if (isSuggestingCaptions) return;
    setIsSuggestingCaptions(true);
    setErrorMsg(null);
    try {
      const contextText =
        caption.trim() ||
        videoFile?.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') ||
        'فيديو ميمز وريأكشن مصري';
      const res = await safeApiJson<{
        captions?: string[];
        recommendedShape?: StickerShape;
        recommendedColor?: string;
        recommendedPosition?: CaptionPosition;
        error?: string;
      }>(
        '/api/ai/sticker-captions',
        () => ({
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({context: contextText}),
        }),
        {authToken: effectiveToken, getFreshToken},
      );
      if (res.authExpired) {
        await handleAuthExpired();
        return;
      }
      if (!res.ok) {
        setErrorMsg(res.error || 'تعذر توليد اقتراحات الكلام بالذكاء الاصطناعي حالياً.');
        return;
      }
      const list = Array.isArray(res.data.captions) ? res.data.captions : [];
      setAiSuggestedCaptions(list);
      if (list[0] && !caption.trim()) {
        setCaption(list[0]);
      }
      if (res.data.recommendedShape) setShape(res.data.recommendedShape);
      if (res.data.recommendedColor) setCaptionColor(res.data.recommendedColor);
      if (res.data.recommendedPosition) setCaptionPosition(res.data.recommendedPosition);
    } catch {
      setErrorMsg('تعذر الاتصال بخدمة اقتراح الكلام بالذكاء الاصطناعي.');
    } finally {
      setIsSuggestingCaptions(false);
    }
  };

  const resolveUploadIdForServer = async (
    file: File,
    signal?: AbortSignal,
  ): Promise<string | null> => {
    if (serverUploadId) return serverUploadId;
    if (uploadTaskRef.current) {
      return uploadTaskRef.current;
    }
    if (file.size > 12 * 1024 * 1024) {
      return uploadFileInChunks(file, signal);
    }
    return null;
  };

  const handleCancelConvert = () => {
    if (convertAbortRef.current) {
      convertAbortRef.current.abort();
      convertAbortRef.current = null;
    }
    setIsConverting(false);
    setUploadProgress(null);
    setErrorMsg(null);
  };

  const handleConvertSticker = async (overrideSendMode?: SendMode) => {
    if (!videoFile) return;
    const effectiveSendMode = overrideSendMode ?? sendMode;
    convertAbortRef.current?.abort();
    const abortController = new AbortController();
    convertAbortRef.current = abortController;
    let clientTimeoutId: number | null = null;

    setIsConverting(true);
    setErrorMsg(null);

    try {
      const uploadIdToUse = await resolveUploadIdForServer(videoFile, abortController.signal);
      if (abortController.signal.aborted) return;
      setUploadProgress(null);

      clientTimeoutId = window.setTimeout(() => {
        abortController.abort('TIMEOUT');
      }, 60_000);

      const safeStart =
        duration > 0.35 ? Math.min(startTime, Math.max(0, duration - 0.35)) : startTime;
      const safeEnd =
        duration > 0.35
          ? Math.max(safeStart + 0.3, Math.min(endTime, duration))
          : Math.max(safeStart + 0.3, endTime);

      const maskPng = generateMaskPngDataUrl(shape);
      const overlayPng = generateOverlayPngDataUrl({
        shape,
        whiteBorder,
        caption,
        captionPosition,
        captionColor,
      });

      const buildConvertForm = (overrideUploadId: string | null) => {
        const form = new FormData();
        if (overrideUploadId) {
          form.append('uploadId', overrideUploadId);
        } else {
          form.append('video', videoFile);
        }
        form.append('startTime', String(safeStart));
        form.append('endTime', String(safeEnd));
        form.append('speed', String(speed));
        form.append('fit', fit);
        form.append('shape', shape);
        form.append('qualityMode', qualityMode);
        form.append('sendMode', effectiveSendMode);
        form.append('includeVideo', effectiveSendMode === 'video_with_audio' ? '1' : '0');
        if (maskPng) form.append('maskPngBase64', maskPng);
        if (overlayPng) form.append('overlayPngBase64', overlayPng);
        return form;
      };

      type ConvertResponsePayload = {
        error?: string;
        stickerDataUrl?: string;
        audioDataUrl?: string | null;
        videoDataUrl?: string | null;
        sizeBytes?: number;
        width?: number;
        height?: number;
        durationSec?: number;
        fpsUsed?: number;
        qualityUsed?: number;
        hasAudio?: boolean;
        whatsappCompliant?: boolean;
      };

      let convertRes = await safeApiJson<ConvertResponsePayload>(
        '/api/convert-sticker',
        () => ({
          method: 'POST',
          body: buildConvertForm(uploadIdToUse),
          signal: abortController.signal,
        }),
        {authToken: effectiveToken, getFreshToken},
      );

      // Only retry once when the cached server uploadId expired (400/404); never double-wait on server timeouts (5xx)
      if (
        !convertRes.ok &&
        !convertRes.authExpired &&
        !abortController.signal.aborted &&
        uploadIdToUse &&
        (convertRes.status === 400 || convertRes.status === 404)
      ) {
        setServerUploadId(null);
        const retryUploadId =
          videoFile.size > 20 * 1024 * 1024 ? await uploadFileInChunks(videoFile) : null;
        if (abortController.signal.aborted) return;
        setUploadProgress(null);
        convertRes = await safeApiJson<ConvertResponsePayload>(
          '/api/convert-sticker',
          () => ({
            method: 'POST',
            body: buildConvertForm(retryUploadId),
            signal: abortController.signal,
          }),
          {authToken: effectiveToken, getFreshToken},
        );
      }

      if (convertRes.authExpired) {
        await handleAuthExpired();
        return;
      }

      const data = convertRes.data;
      if (!convertRes.ok || !data.stickerDataUrl) {
        setErrorMsg(convertRes.error || data.error || 'فشل تحويل الفيديو إلى ملصق.');
        return;
      }

      const result: StickerResult = {
        id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
        stickerDataUrl: data.stickerDataUrl,
        audioDataUrl: data.audioDataUrl || null,
        videoDataUrl: data.videoDataUrl || null,
        sizeBytes: data.sizeBytes || 0,
        width: data.width || 512,
        height: data.height || 512,
        durationSec: data.durationSec || 0,
        fpsUsed: data.fpsUsed || 15,
        qualityUsed: data.qualityUsed || 70,
        hasAudio: Boolean(data.hasAudio),
        whatsappCompliant: Boolean(data.whatsappCompliant),
        caption: caption.trim(),
        createdAt: Date.now(),
        cloudSaved: false,
      };

      setActiveSticker(result);

      if (isVerifiedGoogleUser && firebaseUser?.uid) {
        try {
          const {savedId, saved} = await saveStickerToCloud(firebaseUser.uid, result);
          if (saved) {
            setActiveSticker({...result, id: savedId, cloudSaved: true});
          } else {
            setStickers((prev) => {
              const next = [{...result, videoDataUrl: null}, ...prev];
              saveGuestStickers(next);
              return next;
            });
          }
        } catch {
          setStickers((prev) => {
            const next = [{...result, videoDataUrl: null}, ...prev];
            saveGuestStickers(next);
            return next;
          });
          setErrorMsg('تم التحويل بنجاح، لكن تعذر حفظ الملصق سحابياً في حسابك.');
        }
      } else {
        setStickers((prev) => {
          const next = [{...result, videoDataUrl: null}, ...prev];
          saveGuestStickers(next);
          return next;
        });
      }
    } catch (err) {
      if (err instanceof Error && (err.message === 'AUTH_EXPIRED' || err.message === 'CANCELLED')) {
        return;
      }
      if (abortController.signal.aborted) {
        if (abortController.signal.reason === 'TIMEOUT') {
          setErrorMsg('استغرق التحويل وقتاً أطول من المتوقع. جرّب تقصير المدة أو اختيار «تحويل سريع» ثم حاول مجدداً.');
        }
        return;
      }
      setErrorMsg(err instanceof Error && err.message ? err.message : 'حدث خطأ أثناء الاتصال بخادم التحويل.');
    } finally {
      if (clientTimeoutId !== null) {
        window.clearTimeout(clientTimeoutId);
      }
      if (convertAbortRef.current === abortController) {
        convertAbortRef.current = null;
        setIsConverting(false);
        setUploadProgress(null);
      }
    }
  };

  const handleDownloadSticker = (sticker: StickerResult) => {
    const blob = dataUrlToBlob(sticker.stickerDataUrl);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ts-malik-magal-${sticker.id.slice(0, 6)}.webp`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15_000);
  };

  const handleDeleteSticker = async (item: StickerResult) => {
    if (activeSticker?.id === item.id) {
      setActiveSticker(null);
    }
    if (isVerifiedGoogleUser && firebaseUser?.uid && item.cloudSaved) {
      try {
        await deleteStickerFromCloud(firebaseUser.uid, item.id);
      } catch {
        setErrorMsg('تعذر حذف الملصق من حسابك السحابي.');
      }
      return;
    }
    setStickers((prev) => {
      const next = prev.filter((s) => s.id !== item.id);
      saveGuestStickers(next);
      return next;
    });
  };

  const handleExportAudioClip = async () => {
    if (!videoFile) return;
    setIsExportingClip(true);
    setErrorMsg(null);
    try {
      const uploadIdToUse = await resolveUploadIdForServer(videoFile);

      const buildClipForm = () => {
        const form = new FormData();
        if (uploadIdToUse) {
          form.append('uploadId', uploadIdToUse);
        } else {
          form.append('video', videoFile);
        }
        form.append('startTime', String(startTime));
        form.append('endTime', String(endTime));
        return form;
      };

      const clipRes = await safeApiBlob(
        '/api/export-clip',
        () => ({
          method: 'POST',
          body: buildClipForm(),
        }),
        {authToken: effectiveToken, getFreshToken},
      );

      if (clipRes.authExpired) {
        await handleAuthExpired();
        return;
      }

      if (!clipRes.ok || !clipRes.blob) {
        setErrorMsg(clipRes.error || 'تعذر تصدير المقطع بالصوت.');
        return;
      }

      const url = URL.createObjectURL(clipRes.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'whatsapp-clip-with-sound.mp4';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15_000);
    } catch (err) {
      if (err instanceof Error && err.message === 'AUTH_EXPIRED') return;
      setErrorMsg(err instanceof Error && err.message ? err.message : 'حدث خطأ أثناء تصدير المقطع بالصوت.');
    } finally {
      setIsExportingClip(false);
      setUploadProgress(null);
    }
  };

  const handleSendAllStickers = async () => {
    if (stickers.length === 0) return;
    if (session.status !== 'connected') {
      setShowLinkModal(true);
      return;
    }

    setIsSendingBatch(true);
    setBatchMessage(null);
    setErrorMsg(null);
    try {
      const payloadBody = JSON.stringify({
        phone: phone.trim() || undefined,
        sendMode,
        items: stickers.slice(0, 20).map((s) => ({
          stickerDataUrl: s.stickerDataUrl,
          audioDataUrl: s.audioDataUrl || null,
          videoDataUrl: sendMode === 'video_with_audio' ? s.videoDataUrl || null : null,
          durationSec: s.durationSec,
        })),
      });

      const batchRes = await safeApiJson<{
        success?: boolean;
        sentCount?: number;
        sentWithSoundCount?: number;
        to?: string;
        linked?: boolean;
        error?: string;
      }>(
        '/api/whatsapp/send-batch',
        () => ({
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: payloadBody,
        }),
        {authToken: effectiveToken, getFreshToken},
      );

      if (batchRes.authExpired) {
        await handleAuthExpired();
        return;
      }

      const data = batchRes.data;
      if (batchRes.status === 503 && data.linked === false) {
        setErrorMsg(batchRes.error || data.error || 'يرجى ربط حسابك على واتساب أولاً.');
        setShowLinkModal(true);
        return;
      }

      if (!batchRes.ok || !data.success) {
        setErrorMsg(batchRes.error || data.error || 'تعذر إرسال الملصقات.');
        return;
      }
      const soundSuffix =
        data.sentWithSoundCount && data.sentWithSoundCount > 0
          ? ` (منها ${data.sentWithSoundCount} بالصوت)`
          : '';
      setBatchMessage(`تم إرسال ${data.sentCount} ملصق${soundSuffix} بنجاح إلى واتساب (+${data.to})!`);
    } catch {
      setErrorMsg('حدث خطأ أثناء إرسال الملصقات.');
    } finally {
      setIsSendingBatch(false);
    }
  };

  if (!firebaseReady) {
    return <div className="min-h-screen bg-[#090B10]" />;
  }

  if (!isVerifiedGoogleUser) {
    return (
      <GoogleAuthGate
        reasonMessage={
          firebaseUser && !firebaseUser.emailVerified
            ? 'يرجى تسجيل الدخول بحساب جوجل ببريد إلكتروني موثّق للمتابعة.'
            : null
        }
      />
    );
  }

  return (
    <div className="min-h-screen relative text-slate-100">
      <Background3DScene />
      <OfflineIndicator />

      <div className="relative z-10 min-h-screen flex flex-col">
        {/* Hidden File Input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="video/*"
          onChange={handleFileInputChange}
          className="hidden"
        />

        {/* Compact 1-Row Sticky 3-Zone Navigation Bar */}
        <header className="sticky top-0 z-30 bg-[#090B10]/98 border-b border-white/[0.08]">
          <div className="max-w-7xl mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-6">
            <a href="#studio" className="shrink-0">
              <BrandLogo size="sm" />
            </a>

            <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-300">
              <a
                href="#studio"
                className="hover:text-amber-300 transition-colors whitespace-nowrap shrink-0"
              >
                المحول
              </a>
              <a
                href="#my-stickers"
                className="hover:text-amber-300 transition-colors whitespace-nowrap shrink-0"
              >
                ملصقاتي
              </a>
              <a
                href="#how-to-use"
                className="hover:text-amber-300 transition-colors whitespace-nowrap shrink-0"
              >
                الشرح والربط
              </a>
              <a
                href="#security"
                className="hover:text-amber-300 transition-colors whitespace-nowrap shrink-0"
              >
                الأمان
              </a>
            </nav>

            <div className="flex items-center gap-2 shrink-0">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setShowAdminPanel((v) => !v);
                    window.scrollTo({top: 0, behavior: 'smooth'});
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    showAdminPanel
                      ? 'border-amber-400/70 bg-amber-500/15 text-amber-200'
                      : 'border-white/15 bg-[#11151E] text-slate-200 hover:bg-[#19202D]'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                  <span>الإدارة</span>
                  <span className="px-1.5 py-0.5 rounded bg-[#090B10] text-[10px] font-mono tabular-nums text-teal-300">
                    {mergedVisitors.length}
                  </span>
                  {unreadSupportCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-extrabold font-mono tabular-nums">
                      {unreadSupportCount} رسالة
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                disabled={isRefreshingApp}
                onClick={() => {
                  setIsRefreshingApp(true);
                  void forceUpdateAndReload();
                }}
                title="تحديث الموقع وتحميل أحدث نسخة"
                aria-label="تحديث الموقع"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-2.5 sm:px-3 rounded-xl border border-white/15 bg-[#11151E] text-slate-200 hover:bg-[#19202D] hover:text-amber-300 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-teal-300 ${isRefreshingApp ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">{isRefreshingApp ? 'جاري التحديث' : 'تحديث'}</span>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl bg-amber-500 text-slate-950 text-xs font-extrabold hover:bg-amber-400 transition-colors cursor-pointer whitespace-nowrap shrink-0 shadow-lg shadow-amber-500/15"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>إضافة فيديو</span>
              </button>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-7 sm:py-9 space-y-12">
          {isAdmin && showAdminPanel && (
            <Suspense fallback={null}>
              <AdminVisitorsPanel
                adminEmail={ADMIN_EMAIL}
                visitors={mergedVisitors}
                error={visitorsError}
                supportMessages={supportMessages}
                supportMessagesError={supportMessagesError}
                onToggleMessageStatus={handleToggleSupportMessageStatus}
                onMarkMessagesRead={handleMarkSupportMessagesRead}
                onReplyMessage={handleReplySupportMessage}
                onDeleteMessage={handleDeleteSupportMessage}
                isRefreshing={isRefreshingVisitors}
                onRefresh={() => void fetchServerVisitorsForAdmin()}
                onDeleteVisitor={handleDeleteAdminVisitor}
                onClose={() => setShowAdminPanel(false)}
              />
            </Suspense>
          )}

          {/* Hero Split + Integrated Action Utility Dock + Swapped Studio Workbench */}
          <section id="studio" className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
              <div className="lg:col-span-7 space-y-3">
                <h1
                  className="text-2xl sm:text-4xl font-extrabold text-slate-100 leading-tight"
                  style={{textWrap: 'balance'}}
                >
                  استوديو <span className="ts-brand-shimmer ts-name-spin-3d">TS ملك مجال</span> لتحويل الفيديو بصوت إلى ملصق واتساب
                </h1>
                <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-2xl">
                  {firebaseUser
                    ? `مرحباً ${firebaseUser.displayName || firebaseUser.email} — جميع ملصقاتك تُحفظ تلقائياً في حسابك مع دعم الاستيراد بدون علامة مائية.`
                    : 'اسمع صوت الفيديو وحدد اللحظة المناسبة من موجة الصوت حتى 15 ثانية، وحوّله فوراً بأعلى جودة لواتساب.'}
                </p>
              </div>

              {/* Integrated Quick Utility Dock */}
              <div className="lg:col-span-5 bg-[#11151E]/95 border border-white/[0.08] rounded-2xl p-4 space-y-3 shadow-xl shadow-black/25">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <PWAInstallButton compact />
                  <ShareSiteButton compact />
                </div>

                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => setShowLinkModal(true)}
                    className={`inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      session.status === 'connected'
                        ? 'border-teal-400/40 bg-teal-500/15 text-teal-200 hover:bg-teal-500/25'
                        : 'border-amber-400/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate" dir="ltr">
                      {session.status === 'connected' && session.connectedPhone
                        ? `+${session.connectedPhone}`
                        : 'ربط واتساب'}
                    </span>
                  </button>

                  <a
                    href="#how-to-use"
                    className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-white/15 bg-[#0D1119] text-slate-200 text-xs font-bold hover:border-amber-400/40 hover:text-amber-200 transition-colors whitespace-nowrap"
                  >
                    <PlayCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>شرح الاستخدام</span>
                  </a>
                </div>
              </div>
            </div>

            {/* Clean 3-Step Workflow Strip */}
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-y border-white/[0.07] py-3 text-xs text-slate-400">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <strong className="text-amber-300 font-mono">01</strong> مصدر الفيديو أو رابط HD
                </span>
                <span aria-hidden="true" className="text-slate-700">·</span>
                <span>
                  <strong className="text-teal-300 font-mono">02</strong> قصّ وتخصيص حتى 15 ثانية
                </span>
                <span aria-hidden="true" className="text-slate-700">·</span>
                <span>
                  <strong className="text-amber-300 font-mono">03</strong> حفظ وإرسال بالصوت
                </span>
              </div>
              <span className="text-[11px] font-mono text-slate-500" dir="ltr">
                512×512 WebP · OGG Voice
              </span>
            </div>

            {errorMsg && (
              <div className="border border-red-500/35 bg-red-950/55 text-red-200 rounded-xl px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-2">
                <span className="flex-1 min-w-[200px]">{errorMsg}</span>
                <div className="flex items-center gap-2 shrink-0">
                  {errorMsg.includes('تحديث الصفحة') && (
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className="px-3 py-1.5 rounded-lg bg-red-600/80 hover:bg-red-500 text-white text-xs font-semibold cursor-pointer"
                    >
                      تحديث الصفحة الآن
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="إغلاق الرسالة"
                    onClick={() => setErrorMsg(null)}
                    className="px-2.5 py-1 rounded-lg border border-red-400/25 bg-red-900/40 hover:bg-red-800/60 text-red-100 text-xs font-semibold cursor-pointer"
                  >
                    إغلاق
                  </button>
                </div>
              </div>
            )}

            {/* Main 2-Column Studio Workspace — Sticky Preview on Start, Workbench on End */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Column 1 (Start, Sticky): Sticker Preview & WhatsApp Self-Send */}
              <div className="lg:col-span-5 lg:sticky lg:top-20 order-1">
                <StickerPreviewCard
                  sticker={activeSticker}
                  isConverting={isConverting}
                  isExportingClip={isExportingClip}
                  cloudApiConfigured={cloudApiConfigured}
                  session={session}
                  authToken={effectiveToken}
                  getFreshToken={getFreshToken}
                  sendMode={sendMode}
                  onSendModeChange={setSendMode}
                  phone={phone}
                  onPhoneChange={setPhone}
                  onOpenLinkModal={() => setShowLinkModal(true)}
                  onAuthExpired={() => void handleAuthExpired()}
                  onDownloadSticker={handleDownloadSticker}
                  onExportAudioClip={handleExportAudioClip}
                  hasVideoLoaded={Boolean(videoFile)}
                  uploadProgress={uploadProgress}
                  onCancelConvert={handleCancelConvert}
                  onPrepareVideoMode={() => void handleConvertSticker('video_with_audio')}
                />
              </div>

              {/* Column 2 (End): Creation Workbench — Upload, URL, AI Memes, Trimmer & Styling */}
              <div className="lg:col-span-7 order-2 bg-[#11151E]/95 border border-white/[0.08] rounded-2xl p-6 space-y-6">
                {/* Source Switcher Tabs */}
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-xl">
                  <button
                    type="button"
                    onClick={() => setStudioInputTab('upload')}
                    className={`inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      studioInputTab === 'upload'
                        ? 'bg-[#232B3D] text-amber-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{videoUrl && videoFile ? 'المحول والتعديل' : 'رفع فيديو أو رابط'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStudioInputTab('ai_memes')}
                    className={`inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      studioInputTab === 'ai_memes'
                        ? 'bg-[#232B3D] text-teal-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    <span>استوديو AI للملصقات</span>
                  </button>
                </div>

                {studioInputTab === 'ai_memes' ? (
                  <Suspense
                    fallback={
                      <div className="py-12 flex items-center justify-center text-slate-400 text-xs gap-2">
                        <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                        <span>جاري فتح استوديو AI...</span>
                      </div>
                    }
                  >
                    <AiMemeSearchPanel
                      authToken={effectiveToken}
                      getFreshToken={getFreshToken}
                      onAuthExpired={() => void handleAuthExpired()}
                      onSelectCaption={(cap) => setCaption(cap)}
                      onApplyAiRecipe={(recipe) => {
                        if (typeof recipe.caption === 'string') setCaption(recipe.caption);
                        if (recipe.shape) setShape(recipe.shape);
                        if (recipe.captionColor) setCaptionColor(recipe.captionColor);
                      }}
                      onMemeLoaded={handleLoadVideoFile}
                      onImportExternalUrl={async (url) => {
                        await handleImportVideoUrl(undefined, url);
                      }}
                    />
                  </Suspense>
                ) : !videoUrl || !videoFile ? (
                  <div className="space-y-4">
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsDragging(true);
                      }}
                      onDragLeave={() => setIsDragging(false)}
                      onDrop={handleDrop}
                      className={`border-2 border-dashed rounded-xl p-8 sm:p-10 text-center transition-colors ${
                        isDragging
                          ? 'border-amber-400 bg-amber-500/10'
                          : 'border-white/15 bg-[#0D1119]/90 hover:border-amber-400/40'
                      }`}
                    >
                      <div className="mx-auto w-12 h-12 rounded-xl bg-[#19202D] border border-amber-400/25 flex items-center justify-center text-amber-300 mb-4">
                        <Video className="w-6 h-6" />
                      </div>
                      <h2 className="text-base font-bold text-slate-100">
                        اسحب الفيديو هنا أو اضغط لاختياره من جهازك
                      </h2>
                      <p className="text-xs text-slate-400 mt-1.5 max-w-md mx-auto leading-relaxed">
                        يدعم MP4 و MOV و WebM بجودة HD/4K حتى 500 ميجابايت، ولمدة تصل إلى 15 ثانية بدون تهنيج.
                      </p>

                      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 text-slate-950 text-sm font-extrabold hover:bg-amber-400 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Upload className="w-4 h-4" />
                          <span>اختيار فيديو بصوت</span>
                        </button>

                        <button
                          type="button"
                          disabled={isGeneratingSample}
                          onClick={handleCreateSample}
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-teal-500/35 bg-teal-500/10 text-teal-200 text-sm font-semibold hover:bg-teal-500/20 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          {isGeneratingSample ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Sparkles className="w-4 h-4 text-teal-300" />
                          )}
                          <span>تجربة سريعة بفيديو جاهز</span>
                        </button>
                      </div>
                    </div>

                    {/* Multi-Platform Watermark-Free Video Importer */}
                    <form
                      onSubmit={handleImportVideoUrl}
                      className="border border-white/[0.08] rounded-xl bg-[#0D1119]/90 p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label htmlFor="social-url-input" className="text-xs font-bold text-slate-100">
                          أو الصق رابط فيديو من أي تطبيق
                        </label>
                        <span className="text-[11px] text-teal-300 font-medium">
                          تيك توك بدون علامة · فيس · يوتيوب · إنستجرام · X
                        </span>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          id="social-url-input"
                          type="text"
                          inputMode="url"
                          dir="ltr"
                          value={socialUrlInput}
                          onChange={(e) => {
                            setSocialUrlInput(e.target.value);
                            if (urlError) setUrlError(null);
                          }}
                          placeholder="https://www.tiktok.com/... | facebook.com/... | x.com/..."
                          className="flex-1 px-3.5 py-2.5 rounded-lg border border-white/15 bg-[#090B10] text-sm text-slate-100 placeholder:text-slate-500 font-mono focus:outline-none focus:ring-2 focus:ring-amber-400/30 focus:border-amber-400"
                        />
                        <button
                          type="submit"
                          disabled={isImportingVideo}
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-teal-600 text-white text-xs font-bold hover:bg-teal-500 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {isImportingVideo ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>جاري الاستيراد...</span>
                            </>
                          ) : (
                            <>
                              <Link2 className="w-4 h-4" />
                              <span>جلب الفيديو HD</span>
                            </>
                          )}
                        </button>
                      </div>
                      {urlError && (
                        <p className="text-xs text-red-300 bg-red-950/45 border border-red-500/30 rounded-lg px-3 py-2 leading-relaxed">
                          {urlError}
                        </p>
                      )}
                    </form>
                  </div>
                ) : (
                  <>
                    {/* Loaded Video Header */}
                    <div className="space-y-3 border-b border-white/[0.08] pb-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-slate-100 truncate max-w-xs sm:max-w-sm">
                            {videoFile.name}
                          </p>
                          <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5 flex items-center gap-1.5">
                            <span dir="ltr">{formatBytes(videoFile.size)}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-sans">{hasAudio ? 'يحتوي على صوت' : 'فيديو صامت'}</span>
                            {uploadProgress !== null && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-sans text-amber-300">جاري التجهيز {uploadProgress}%</span>
                              </>
                            )}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setShowUrlBar((v) => !v)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-[#19202D] text-xs font-medium text-slate-200 hover:bg-[#232B3D] transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <Link2 className="w-3.5 h-3.5 text-teal-300" />
                            <span>رابط فيديو</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="px-3 py-1.5 rounded-lg border border-white/15 bg-[#19202D] text-xs font-medium text-slate-200 hover:bg-[#232B3D] transition-colors cursor-pointer whitespace-nowrap"
                          >
                            تغيير الفيديو
                          </button>
                        </div>
                      </div>

                      {showUrlBar && (
                        <form onSubmit={handleImportVideoUrl} className="flex flex-col sm:flex-row gap-2 pt-1">
                          <input
                            type="text"
                            inputMode="url"
                            dir="ltr"
                            value={socialUrlInput}
                            onChange={(e) => setSocialUrlInput(e.target.value)}
                            placeholder="تيك توك بدون علامة مائية، فيسبوك، إنستجرام، يوتيوب..."
                            className="flex-1 px-3 py-2 rounded-lg border border-white/15 bg-[#090B10] text-xs text-slate-100 placeholder:text-slate-500 font-mono focus:outline-none focus:ring-2 focus:ring-amber-400/30 focus:border-amber-400"
                          />
                          <button
                            type="submit"
                            disabled={isImportingVideo}
                            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-600 text-white text-xs font-bold hover:bg-teal-500 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            {isImportingVideo ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Link2 className="w-3.5 h-3.5" />
                            )}
                            <span>جلب HD</span>
                          </button>
                        </form>
                      )}
                    </div>

                    {/* Audio-Aware Zero-Lag Video Trimmer */}
                    <VideoTrimmer
                      videoUrl={videoUrl}
                      duration={duration || 10}
                      startTime={startTime}
                      endTime={endTime}
                      speed={speed}
                      shape={shape}
                      fit={fit}
                      whiteBorder={whiteBorder}
                      caption={caption}
                      captionPosition={captionPosition}
                      captionColor={captionColor}
                      waveformPeaks={waveformPeaks}
                      hasAudio={hasAudio}
                      onRangeChange={(s, e) => {
                        setStartTime(s);
                        setEndTime(e);
                      }}
                      onDurationLoaded={handleDurationLoaded}
                    />

                    {/* Sticker Customization Controls */}
                    <div className="border-t border-white/[0.08] pt-5 space-y-5">
                      <h3 className="text-sm font-bold text-slate-100">تخصيص شكل الملصق والكلام</h3>

                      {/* Caption from audio */}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label htmlFor="sticker-caption" className="block text-xs font-medium text-slate-300">
                            اكتب الجملة من الصوت على الملصق (اختياري)
                          </label>
                          <button
                            type="button"
                            disabled={isSuggestingCaptions}
                            onClick={() => void handleSuggestAiCaptions()}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-amber-400/35 bg-amber-500/10 text-amber-200 text-[11px] font-bold hover:bg-amber-500/20 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            {isSuggestingCaptions ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Sparkles className="w-3 h-3 text-amber-400" />
                            )}
                            <span>{isSuggestingCaptions ? 'جاري الاقتراح...' : 'اقتراح كلام وتصميم AI'}</span>
                          </button>
                        </div>
                        <input
                          id="sticker-caption"
                          type="text"
                          value={caption}
                          onChange={(e) => setCaption(e.target.value)}
                          maxLength={60}
                          placeholder="مثال: صباح الفل، أو جملة مضحكة من الفيديو..."
                          className="w-full px-3.5 py-2.5 rounded-lg border border-white/15 bg-[#090B10] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/30 focus:border-amber-400"
                        />

                        {aiSuggestedCaptions.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {aiSuggestedCaptions.map((sug) => (
                              <button
                                key={sug}
                                type="button"
                                onClick={() => setCaption(sug)}
                                className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                                  caption === sug
                                    ? 'border-amber-400 bg-amber-500/15 text-amber-200'
                                    : 'border-white/10 bg-[#0B0E15] text-slate-300 hover:border-amber-400/40 hover:text-amber-200'
                                }`}
                              >
                                {sug}
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-3 pt-1">
                          <div className="flex items-center gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-lg">
                            <button
                              type="button"
                              onClick={() => setCaptionPosition('bottom')}
                              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                captionPosition === 'bottom'
                                  ? 'bg-[#232B3D] text-amber-300'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              النص أسفل
                            </button>
                            <button
                              type="button"
                              onClick={() => setCaptionPosition('top')}
                              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                captionPosition === 'top'
                                  ? 'bg-[#232B3D] text-amber-300'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              النص أعلى
                            </button>
                          </div>

                          <div className="flex items-center gap-1.5">
                            {[
                              {color: '#ffffff', label: 'أبيض'},
                              {color: '#fde047', label: 'أصفر'},
                              {color: '#6ee7b7', label: 'فيروزي'},
                            ].map((swatch) => (
                              <button
                                key={swatch.color}
                                type="button"
                                onClick={() => setCaptionColor(swatch.color)}
                                title={swatch.label}
                                className={`w-7 h-7 rounded-full border cursor-pointer flex items-center justify-center ${
                                  captionColor === swatch.color
                                    ? 'border-amber-400 ring-2 ring-amber-400/35'
                                    : 'border-white/25'
                                }`}
                                style={{backgroundColor: swatch.color}}
                              >
                                {captionColor === swatch.color && (
                                  <Check className="w-3.5 h-3.5 text-slate-900" />
                                )}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      {/* Shape, Fit, Speed, Quality, Border */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <span className="block text-xs font-medium text-slate-300">شكل الملصق</span>
                          <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-lg">
                            {[
                              {id: 'square', label: 'مربع كامل'},
                              {id: 'rounded', label: 'منحني'},
                              {id: 'circle', label: 'دائري'},
                            ].map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => setShape(item.id as StickerShape)}
                                className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                  shape === item.id
                                    ? 'bg-[#232B3D] text-amber-300'
                                    : 'text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <span className="block text-xs font-medium text-slate-300">مقاس الفيديو</span>
                          <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-lg">
                            <button
                              type="button"
                              onClick={() => setFit('cover')}
                              className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                fit === 'cover'
                                  ? 'bg-[#232B3D] text-amber-300'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              ملء المربع
                            </button>
                            <button
                              type="button"
                              onClick={() => setFit('contain')}
                              className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                fit === 'contain'
                                  ? 'bg-[#232B3D] text-amber-300'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              إظهار كامل
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <span className="block text-xs font-medium text-slate-300">سرعة الحركة</span>
                          <div className="grid grid-cols-4 gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-lg font-mono">
                            {[1, 1.25, 1.5, 2].map((val) => (
                              <button
                                key={val}
                                type="button"
                                onClick={() => handleSpeedChange(val)}
                                className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                  speed === val
                                    ? 'bg-[#232B3D] text-amber-300'
                                    : 'text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                {val}x
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <span className="block text-xs font-medium text-slate-300">جودة وسرعة التحويل</span>
                          <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-lg">
                            <button
                              type="button"
                              onClick={() => setQualityMode('ultra')}
                              className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                qualityMode === 'ultra'
                                  ? 'bg-[#232B3D] text-amber-300'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              جودة فائقة HD
                            </button>
                            <button
                              type="button"
                              onClick={() => setQualityMode('fast')}
                              className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                qualityMode === 'fast'
                                  ? 'bg-[#232B3D] text-amber-300'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              تحويل سريع
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1.5 sm:col-span-2">
                          <span className="block text-xs font-medium text-slate-300">إطار الملصق</span>
                          <button
                            type="button"
                            onClick={() => setWhiteBorder((b) => !b)}
                            className={`w-full py-2 px-3 rounded-lg border text-xs font-medium flex items-center justify-between transition-colors cursor-pointer ${
                              whiteBorder
                                ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                                : 'border-white/10 bg-[#0B0E15] text-slate-300 hover:border-white/20'
                            }`}
                          >
                            <span>إطار أبيض حول الملصق</span>
                            <span>{whiteBorder ? 'مفعّل' : 'بدون'}</span>
                          </button>
                        </div>
                      </div>

                      {/* Convert Primary Action */}
                      <button
                        type="button"
                        disabled={isConverting}
                        onClick={() => void handleConvertSticker()}
                        className="w-full inline-flex items-center justify-center gap-2.5 px-6 py-3.5 rounded-xl bg-amber-500 text-slate-950 text-sm font-extrabold hover:bg-amber-400 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap shadow-lg shadow-amber-500/20"
                      >
                        {isConverting ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>
                              {uploadProgress !== null
                                ? `جاري رفع الفيديو عالي الجودة... ${uploadProgress}%`
                                : 'جاري تحويل الفيديو بأعلى جودة...'}
                            </span>
                          </>
                        ) : (
                          <>
                            <Wand2 className="w-4 h-4" />
                            <span>تحويل وحفظ ملصق واتساب</span>
                          </>
                        )}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </section>

          {/* Promoted Cloud / Session Sticker Gallery Directly Below Studio */}
          <section id="my-stickers" className="cv-auto border-t border-white/[0.08] pt-10 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-slate-100">
                  {firebaseUser ? 'مكتبة ملصقاتي المحفوظة (Google Cloud)' : 'ملصقاتي المحوّلة'}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {firebaseUser
                    ? 'جميع ملصقاتك الصوتية محفوظة تلقائياً بحساب جوجل لتصل إليها في أي وقت ومن أي جهاز.'
                    : 'اضغط على أي ملصق لإعادة معاينته، أو أرسل كل الملصقات دفعة واحدة إلى واتساب.'}
                </p>
              </div>
              {stickers.length > 0 && (
                <div className="flex items-center gap-3">
                  <span className="text-xs text-slate-400 font-mono tabular-nums">
                    {stickers.length} ملصق
                  </span>
                  <button
                    type="button"
                    disabled={isSendingBatch}
                    onClick={handleSendAllStickers}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-teal-600 text-white text-xs font-bold hover:bg-teal-500 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {isSendingBatch ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>جاري إرسال الكل...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        <span>إرسال كل الملصقات ({stickers.length})</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            {batchMessage && (
              <div className="flex items-center gap-2 rounded-xl border border-teal-500/35 bg-teal-950/50 text-teal-200 px-4 py-3 text-xs font-medium">
                <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0" />
                <span>{batchMessage}</span>
              </div>
            )}

            {stickers.length === 0 ? (
              <div className="bg-[#11151E]/95 border border-white/[0.08] rounded-2xl p-8 text-center text-sm text-slate-400">
                ستظهر هنا الملصقات التي تحوّلها وتُحفظ تلقائياً في حسابك لتتمكن من إرسالها أو تحميلها في أي وقت.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {stickers.map((item) => {
                  const isSelected = activeSticker?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => setActiveSticker(item)}
                      className={`group bg-[#11151E]/95 border rounded-xl p-3 space-y-2.5 cursor-pointer transition-colors ${
                        isSelected
                          ? 'border-amber-400 ring-2 ring-amber-400/20'
                          : 'border-white/[0.08] hover:border-white/25'
                      }`}
                    >
                      <div className="aspect-square rounded-lg sticker-checkerboard flex items-center justify-center p-2 overflow-hidden">
                        <img
                          src={item.stickerDataUrl}
                          alt={item.caption || 'ملصق واتساب'}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
                        <div className="flex items-center gap-1" dir="rtl">
                          <span dir="ltr">{formatBytes(item.sizeBytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatSeconds(item.durationSec)}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            title="تحميل"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDownloadSticker(item);
                            }}
                            className="p-1 text-slate-400 hover:text-amber-300 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            title="حذف"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteSticker(item);
                            }}
                            className="p-1 text-slate-400 hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* How To Use Tutorial Video Section */}
          <Suspense fallback={null}>
            <HowToUseSection />
          </Suspense>

          {/* Linked WhatsApp Setup Section */}
          <Suspense fallback={null}>
            <SetupGuideSection
              session={session}
              authToken={effectiveToken}
              getFreshToken={getFreshToken}
              onSessionUpdate={setSession}
              onManualDisconnect={handleManualWhatsAppDisconnect}
              onAuthExpired={() => void handleAuthExpired()}
            />
          </Suspense>

          {/* Account & Security Center */}
          <Suspense fallback={null}>
            <SecurityCenterSection
              security={security}
              googleEmail={firebaseUser?.email}
              googleName={firebaseUser?.displayName}
              isGoogleSignedIn={Boolean(isVerifiedGoogleUser)}
              onSignOut={() => void handleLockNow()}
            />
          </Suspense>
        </main>

        {/* WhatsApp Link Modal */}
        {showLinkModal && (
          <div
            className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
            onClick={() => setShowLinkModal(false)}
          >
            <div onClick={(e) => e.stopPropagation()} className="w-full max-w-md">
              <Suspense fallback={null}>
                <WhatsAppLinkPanel
                  session={session}
                  authToken={effectiveToken}
                  getFreshToken={getFreshToken}
                  onSessionUpdate={setSession}
                  onManualDisconnect={handleManualWhatsAppDisconnect}
                  onAuthExpired={() => void handleAuthExpired()}
                  onClose={() => setShowLinkModal(false)}
                  isModal
                />
              </Suspense>
            </div>
          </div>
        )}

        {/* Quiet Footer */}
        <footer className="border-t border-white/[0.08] bg-[#090B10]/95 py-6">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-400">
            <span>TS ملك مجال — استوديو تحويل الفيديو بصوت إلى ملصق واتساب (512×512 WebP)</span>
            <span>عزل تام للجلسات وحفظ دائم لربط واتساب</span>
          </div>
        </footer>
      </div>

      {/* Floating Circular Customer Support Button + Modal */}
      <Suspense fallback={null}>
        <CustomerSupportWidget user={firebaseUser} userDocsReady={userDocsReady} defaultPhone={phone} />
      </Suspense>
    </div>
  );
}
