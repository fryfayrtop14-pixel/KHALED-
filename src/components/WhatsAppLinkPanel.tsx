import React, {useState} from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  LogOut,
  QrCode,
  RefreshCw,
  Smartphone,
  X,
} from 'lucide-react';
import type {WhatsAppSessionSnapshot} from '../types/sticker';
import {safeApiJson} from '../utils/apiClient';

interface WhatsAppLinkPanelProps {
  session: WhatsAppSessionSnapshot;
  authToken: string | null;
  getFreshToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onSessionUpdate: (next: WhatsAppSessionSnapshot) => void;
  onManualDisconnect?: () => void;
  onAuthExpired: () => void;
  onClose?: () => void;
  isModal?: boolean;
}

const PAIRING_PHONE_STORAGE_KEY = 'ts_wa_pairing_phone';
const PAIRING_MODE_STORAGE_KEY = 'ts_wa_link_mode';

export function WhatsAppLinkPanel({
  session,
  authToken,
  getFreshToken,
  onSessionUpdate,
  onManualDisconnect,
  onAuthExpired,
  onClose,
  isModal = false,
}: WhatsAppLinkPanelProps) {
  const [mode, setMode] = useState<'qr' | 'phone'>(() => {
    try {
      return localStorage.getItem(PAIRING_MODE_STORAGE_KEY) === 'phone' ? 'phone' : 'qr';
    } catch {
      return 'qr';
    }
  });
  const [pairingPhone, setPairingPhone] = useState(() => {
    try {
      return localStorage.getItem(PAIRING_PHONE_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const selectMode = (nextMode: 'qr' | 'phone') => {
    setMode(nextMode);
    setLocalError(null);
    try {
      localStorage.setItem(PAIRING_MODE_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage failures
    }
  };

  const handleStartQr = async () => {
    setLoading(true);
    setLocalError(null);
    if (session.lastError) {
      onSessionUpdate({...session, lastError: null});
    }
    try {
      const apiRes = await safeApiJson<{session?: WhatsAppSessionSnapshot; error?: string}>(
        '/api/whatsapp/link/start',
        () => ({
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({}),
        }),
        {authToken, getFreshToken, timeoutMs: 15000},
      );
      if (apiRes.authExpired) {
        onAuthExpired();
        return;
      }
      if (!apiRes.ok || !apiRes.data.session) {
        setLocalError(apiRes.error || apiRes.data.error || 'تعذر بدء الربط مع واتساب.');
        return;
      }
      onSessionUpdate(apiRes.data.session);
    } catch {
      setLocalError('تعذر الاتصال بالخادم.');
    } finally {
      setLoading(false);
    }
  };

  const handleStartPairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPhone = pairingPhone.trim();
    if (!cleanPhone) {
      setLocalError('أدخل رقم واتساب الخاص بك مع كود الدولة (مثال: 01016992853).');
      return;
    }
    try {
      localStorage.setItem(PAIRING_PHONE_STORAGE_KEY, cleanPhone);
      localStorage.setItem(PAIRING_MODE_STORAGE_KEY, 'phone');
    } catch {
      // Ignore storage failures
    }
    setLoading(true);
    setLocalError(null);
    setCopiedCode(false);
    if (session.lastError) {
      onSessionUpdate({...session, lastError: null});
    }
    try {
      const apiRes = await safeApiJson<{session?: WhatsAppSessionSnapshot; error?: string}>(
        '/api/whatsapp/link/start',
        () => ({
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({phone: pairingPhone.trim()}),
        }),
        {authToken, getFreshToken, timeoutMs: 20000},
      );
      if (apiRes.authExpired) {
        onAuthExpired();
        return;
      }
      if (!apiRes.ok || !apiRes.data.session) {
        setLocalError(apiRes.error || apiRes.data.error || 'تعذر استخراج كود الربط.');
        return;
      }
      onSessionUpdate(apiRes.data.session);
    } catch {
      setLocalError('تعذر الاتصال بالخادم.');
    } finally {
      setLoading(false);
    }
  };

  const handleCopyCode = async () => {
    if (!session.pairingCode) return;
    try {
      await navigator.clipboard.writeText(session.pairingCode.replace(/[-\s]/g, ''));
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleDisconnect = async () => {
    setLoading(true);
    setLocalError(null);
    try {
      const apiRes = await safeApiJson<{session?: WhatsAppSessionSnapshot; error?: string}>(
        '/api/whatsapp/link/disconnect',
        () => ({method: 'POST'}),
        {authToken, getFreshToken},
      );
      if (apiRes.authExpired) {
        onAuthExpired();
        return;
      }
      if (apiRes.data.session) {
        onSessionUpdate(apiRes.data.session);
        onManualDisconnect?.();
      } else if (!apiRes.ok) {
        setLocalError(apiRes.error || 'تعذر فصل الحساب.');
      }
    } catch {
      setLocalError('تعذر فصل الحساب.');
    } finally {
      setLoading(false);
    }
  };

  const formattedPairingCode =
    session.pairingCode && session.pairingCode.length === 8
      ? `${session.pairingCode.slice(0, 4)}-${session.pairingCode.slice(4)}`
      : session.pairingCode;

  return (
    <div className={`bg-[#11151E]/95 ${isModal ? 'rounded-2xl p-6 max-w-md w-full border border-white/10 shadow-2xl' : 'border border-white/[0.08] rounded-2xl p-6'} space-y-5`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-100">ربط حسابك الشخصي على واتساب</h3>
          <p className="text-xs text-slate-400 mt-1 leading-relaxed">
            اربط واتساب الخاص بك مرة واحدة عبر الأجهزة المرتبطة ليصل كل ملصق إلى محادثتك فوراً بضغطة زر.
          </p>
        </div>
        {isModal && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-slate-400 hover:bg-[#171C28] hover:text-slate-100 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {session.status === 'connected' ? (
        <div className="rounded-xl border border-teal-500/35 bg-teal-950/35 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-teal-400 shrink-0" />
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <p className="text-sm font-bold text-teal-200">
                    حسابك مربوط ومحفوظ تلقائياً
                  </p>
                  <span aria-hidden="true" className="text-teal-400/60">·</span>
                  <span className="font-semibold text-amber-300">محفوظ في الحساب</span>
                </div>
                <p className="text-xs text-teal-300 font-mono tabular-nums mt-0.5" dir="ltr">
                  +{session.connectedPhone} {session.connectedName ? `· ${session.connectedName}` : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={handleDisconnect}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-400/30 bg-[#171C28] text-xs font-semibold text-red-200 hover:bg-red-950/60 hover:border-red-400/50 cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>إلغاء الربط</span>
            </button>
          </div>
          <p className="text-xs text-teal-200/90 leading-relaxed">
            تم حفظ ربط واتساب في حسابك — حتى لو أغلقت الموقع أو التطبيق ورجعت تاني هيفضل مربوط تلقائياً ولن يُفك إلا إذا ضغطت على «إلغاء الربط».
          </p>
        </div>
      ) : session.status === 'connecting' && Boolean(session.connectedPhone) && !session.qrDataUrl && !session.pairingCode ? (
        <div className="rounded-xl border border-teal-500/30 bg-teal-950/30 p-4 flex items-center gap-3">
          <Loader2 className="w-5 h-5 text-teal-400 animate-spin shrink-0" />
          <div className="space-y-0.5">
            <p className="text-sm font-bold text-teal-200">
              جاري استعادة ربط واتساب تلقائياً...
            </p>
            <p className="text-xs text-slate-300">
              {`يتم الآن تنشيط الجلسة المحفوظة للرقم +${session.connectedPhone} بدون إعادة مسح.`}
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Mode Tabs: QR vs Phone Pairing Code */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-xl">
            <button
              type="button"
              onClick={() => selectMode('qr')}
              className={`inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'qr'
                  ? 'bg-[#232B3D] text-teal-300 shadow-xs'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>مسح رمز QR</span>
            </button>
            <button
              type="button"
              onClick={() => selectMode('phone')}
              className={`inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'phone'
                  ? 'bg-[#232B3D] text-amber-300 shadow-xs'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>كود برقم الموبايل</span>
            </button>
          </div>

          {mode === 'qr' ? (
            <div className="space-y-4">
              {session.qrDataUrl ? (
                <div className="flex flex-col items-center gap-3 p-4 rounded-xl border border-white/[0.08] bg-[#0D1119]">
                  <img
                    src={session.qrDataUrl}
                    alt="رمز QR لربط واتساب"
                    className="w-52 h-52 rounded-lg bg-white p-2 border border-white/20"
                  />
                  <ol className="text-xs text-slate-300 space-y-1 list-decimal list-inside text-right w-full">
                    <li>افتح واتساب على موبايلك ← القائمة (⋮) أو الإعدادات</li>
                    <li>اختر <strong className="text-slate-100">الأجهزة المرتبطة</strong> ← <strong className="text-slate-100">ربط جهاز</strong></li>
                    <li>وجّه الكاميرا على رمز QR بالأعلى (لو فاتح من نفس الموبايل افتحه من شاشة تانية وامسحه مرة واحدة فقط)</li>
                  </ol>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleStartQr}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-300 hover:text-teal-200 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                    <span>تحديث الرمز</span>
                  </button>
                </div>
              ) : (
                <div className="text-center p-5 rounded-xl border border-white/[0.08] bg-[#0D1119] space-y-3">
                  <p className="text-xs text-slate-300 leading-relaxed">
                    اضغط الزر بالأسفل لإظهار رمز QR، ثم امسحه من واتساب على هاتفك في قسم «الأجهزة المرتبطة».
                  </p>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleStartQr}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-teal-600 text-white text-sm font-bold hover:bg-teal-500 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>جاري تجهيز رمز QR...</span>
                      </>
                    ) : (
                      <>
                        <QrCode className="w-4 h-4" />
                        <span>إظهار رمز QR لربط واتساب</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleStartPairingCode} className="space-y-3">
              {(() => {
                const quota = session.pairingQuota;
                const isUnlimited = Boolean(quota?.unlimited);
                const quotaExhausted = Boolean(quota && !isUnlimited && quota.remaining <= 0);
                const formatResetCountdown = (resetAt: number | null) => {
                  if (!resetAt) return '24 ساعة';
                  const mins = Math.max(1, Math.ceil((resetAt - Date.now()) / 60_000));
                  const hrs = Math.floor(mins / 60);
                  const remMins = mins % 60;
                  if (hrs > 0 && remMins > 0) return `${hrs} ساعة و${remMins} دقيقة`;
                  if (hrs > 0) return `${hrs} ساعة`;
                  return `${remMins} دقيقة`;
                };

                return (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="pair-phone" className="block text-xs font-semibold text-slate-300">
                        رقم واتساب الخاص بك (مناسب لو فاتح الموقع من نفس الموبايل)
                      </label>
                      {quota && (
                        <span
                          className={`text-[11px] font-semibold whitespace-nowrap ${
                            quotaExhausted ? 'text-amber-300' : 'text-teal-300/90'
                          }`}
                        >
                          {isUnlimited
                            ? 'مفتوح بدون حد (حساب الإدارة)'
                            : quotaExhausted
                              ? `مغلق (${quota.limit}/${quota.limit})`
                              : `المتبقي اليوم: ${quota.remaining} من ${quota.limit}`}
                        </span>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <input
                        id="pair-phone"
                        type="tel"
                        dir="ltr"
                        disabled={quotaExhausted}
                        value={pairingPhone}
                        onChange={(e) => setPairingPhone(e.target.value)}
                        placeholder="01016992853"
                        className="flex-1 px-3 py-2 rounded-xl border border-white/10 bg-[#0D1119] text-sm font-mono text-slate-100 placeholder:text-slate-500 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500"
                      />
                      <button
                        type="submit"
                        disabled={loading || quotaExhausted}
                        className="px-4 py-2 rounded-xl bg-teal-600 text-white text-xs font-bold hover:bg-teal-500 disabled:opacity-55 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {loading ? 'جاري الاستخراج...' : 'استخراج كود'}
                      </button>
                    </div>
                    {quotaExhausted && quota && (
                      <p className="text-[11px] text-amber-200 bg-amber-950/45 border border-amber-500/30 rounded-lg px-3 py-2 leading-relaxed">
                        استنفدت الحد الأقصى (5 أكواد كل 24 ساعة) لحماية حسابك. يتاح استخراج كود جديد بعد{' '}
                        {formatResetCountdown(quota.resetAt)}.
                      </p>
                    )}
                  </div>
                );
              })()}

              {formattedPairingCode && (
                <div className="rounded-xl border border-teal-500/35 bg-teal-950/35 p-4 text-center space-y-2.5">
                  <p className="text-xs font-medium text-teal-200">أدخل هذا الكود في واتساب:</p>
                  <p className="text-2xl font-mono font-bold tracking-[0.16em] text-amber-200 select-all" dir="ltr">
                    {formattedPairingCode}
                  </p>
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-teal-400/30 bg-teal-900/40 text-xs font-semibold text-teal-100 hover:bg-teal-900/60 cursor-pointer"
                  >
                    {copiedCode ? <Check className="w-3.5 h-3.5 text-teal-300" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCode ? 'تم نسخ الكود' : 'نسخ الكود'}</span>
                  </button>
                  <p className="text-[11px] text-teal-200/85 leading-relaxed">
                    افتح واتساب ← الأجهزة المرتبطة ← ربط جهاز ← اختر بالأسفل «الربط برقم الهاتف بدلاً من ذلك».
                  </p>
                </div>
              )}
            </form>
          )}

          {(localError || session.lastError) && (
            <div className="text-xs text-red-200 bg-red-950/50 border border-red-500/35 rounded-lg px-3 py-2.5 space-y-2">
              <p className="leading-relaxed">{localError || session.lastError}</p>
              {mode === 'phone' && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    selectMode('qr');
                    if (!session.qrDataUrl) {
                      void handleStartQr();
                    }
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-teal-600 text-white text-xs font-bold hover:bg-teal-500 transition-colors cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>الربط الفوري عبر رمز QR الآن</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
