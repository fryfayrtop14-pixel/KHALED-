import React, {useEffect, useMemo, useState} from 'react';
import type {User} from 'firebase/auth';
import {
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  Headset,
  Loader2,
  MessageSquareText,
  Reply,
  Send,
  X,
} from 'lucide-react';
import {
  computeSupportQuotaStatus,
  fetchUserSupportQuota,
  sendSupportMessage,
  SUPPORT_DAILY_LIMIT,
  subscribeUserSupportMessages,
  type SupportMessageRecord,
  type SupportQuotaStatus,
} from '../services/cloudStickers';

const DEFAULT_SUPPORT_QUOTA: SupportQuotaStatus = {
  used: 0,
  limit: SUPPORT_DAILY_LIMIT,
  remaining: SUPPORT_DAILY_LIMIT,
  resetAt: null,
};

interface CustomerSupportWidgetProps {
  user: User | null;
  userDocsReady?: boolean;
  defaultPhone: string;
}

function formatArabicDateTime(ms: number): string {
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

function formatRelativeTimeAr(ms: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'الآن';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `منذ ${diffMin} دقيقة`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `منذ ${diffHr} ساعة`;
  const diffDay = Math.floor(diffHr / 24);
  return `منذ ${diffDay} يوم`;
}

function formatRemainingWaitAr(resetAt: number | null): string {
  if (!resetAt) return '24 ساعة';
  const diffMs = Math.max(60_000, resetAt - Date.now());
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours} ساعة و${minutes} دقيقة`;
  if (hours > 0) return `${hours} ساعة`;
  return `${minutes} دقيقة`;
}

function getAckStorageKey(uid: string): string {
  return `ts_support_last_ack_${uid}`;
}

function readAckTimestamp(uid: string): number {
  try {
    const raw = localStorage.getItem(getAckStorageKey(uid));
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeAckTimestamp(uid: string, ts: number): void {
  try {
    localStorage.setItem(getAckStorageKey(uid), String(ts));
  } catch {
    // Ignore storage errors
  }
}

export function CustomerSupportWidget({
  user,
  userDocsReady = true,
  defaultPhone,
}: CustomerSupportWidgetProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'compose' | 'history'>('compose');
  const [phoneInput, setPhoneInput] = useState(defaultPhone);
  const [messageText, setMessageText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [sentSuccess, setSentSuccess] = useState(false);

  const [myMessages, setMyMessages] = useState<SupportMessageRecord[]>([]);
  const [quota, setQuota] = useState<SupportQuotaStatus>(DEFAULT_SUPPORT_QUOTA);
  const [lastAckAt, setLastAckAt] = useState<number>(0);

  useEffect(() => {
    setPhoneInput(defaultPhone || '');
  }, [user?.uid, defaultPhone]);

  useEffect(() => {
    if (!user || !user.emailVerified || !userDocsReady) {
      setMyMessages([]);
      setQuota(DEFAULT_SUPPORT_QUOTA);
      setLastAckAt(0);
      return undefined;
    }

    const uid = user.uid;
    setLastAckAt(readAckTimestamp(uid));
    let cancelled = false;

    const unsub = subscribeUserSupportMessages(
      uid,
      (msgs) => {
        if (cancelled) return;
        setMyMessages(msgs);
        setQuota(computeSupportQuotaStatus(null, msgs.map((m) => m.createdAt)));
      },
      () => {
        // Non-fatal subscription error
      },
    );

    return () => {
      cancelled = true;
      unsub();
    };
  }, [user?.uid, user?.emailVerified, userDocsReady]);

  const unseenUpdatesCount = useMemo(() => {
    if (!user) return 0;
    return myMessages.filter((m) => {
      const hasUpdate = m.status === 'read' || Boolean(m.adminReply);
      return hasUpdate && m.updatedAt > lastAckAt;
    }).length;
  }, [myMessages, lastAckAt, user]);

  useEffect(() => {
    if (!isOpen || !user) return;
    if (activeTab === 'history' || myMessages.some((m) => m.status === 'read' || m.adminReply)) {
      const nowAck = Date.now();
      writeAckTimestamp(user.uid, nowAck);
      setLastAckAt(nowAck);
    }
  }, [isOpen, activeTab, myMessages, user]);

  if (!user || !user.emailVerified) {
    return null;
  }

  const quotaExhausted = quota.remaining <= 0;

  const handleOpen = () => {
    setErrorText(null);
    setSentSuccess(false);
    if (unseenUpdatesCount > 0 || (quotaExhausted && myMessages.length > 0)) {
      setActiveTab('history');
    }
    const nowAck = Date.now();
    writeAckTimestamp(user.uid, nowAck);
    setLastAckAt(nowAck);
    setIsOpen(true);
    void fetchUserSupportQuota(user.uid, myMessages)
      .then((q) => setQuota(q))
      .catch(() => undefined);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (quotaExhausted) {
      setErrorText(
        `وصلت للحد الأقصى (رسالتان كل 24 ساعة). يمكنك إرسال رسالة جديدة بعد ${formatRemainingWaitAr(quota.resetAt)}.`,
      );
      return;
    }

    const clean = messageText.trim();
    if (!clean) {
      setErrorText('يرجى كتابة رسالتك قبل الإرسال.');
      return;
    }

    setIsSending(true);
    setErrorText(null);
    try {
      await sendSupportMessage(user, {
        phone: phoneInput.trim(),
        message: clean,
      });
      setMessageText('');
      setSentSuccess(true);
      const updatedQuota = await fetchUserSupportQuota(user.uid).catch(() => null);
      if (updatedQuota) setQuota(updatedQuota);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
        setErrorText(
          'وصلت للحد الأقصى المسموح به (رسالتان كل 24 ساعة) أو تعذر الإرسال حالياً. يرجى المحاولة لاحقاً.',
        );
      } else {
        setErrorText(msg && !msg.startsWith('{') ? msg : 'حدث خطأ أثناء إرسال الرسالة. حاول مجدداً.');
      }
    } finally {
      setIsSending(false);
    }
  };

  return (
    <>
      {/* Floating Circular Customer Support Button positioned neatly in right thumb corner */}
      <button
        type="button"
        onClick={handleOpen}
        aria-label="خدمة العملاء — أرسل رسالة للإدارة وتابع الردود"
        title="خدمة العملاء"
        className="group fixed bottom-5 right-4 sm:bottom-6 sm:right-6 z-40 w-14 h-14 rounded-full bg-amber-500 hover:bg-amber-400 text-slate-950 border-2 border-amber-200/70 shadow-2xl shadow-amber-500/20 flex items-center justify-center transition-transform hover:scale-105 active:scale-95 cursor-pointer"
      >
        <Headset className="w-6 h-6" />
        {unseenUpdatesCount > 0 && (
          <span className="absolute -top-1 -left-1 min-w-5 h-5 px-1 rounded-full bg-teal-400 text-slate-950 text-[11px] font-extrabold font-mono tabular-nums flex items-center justify-center border border-slate-950 shadow-md">
            {unseenUpdatesCount}
          </span>
        )}
        <span className="pointer-events-none hidden sm:inline-flex items-center px-2.5 py-1 rounded-lg bg-[#11151E] border border-white/10 text-slate-100 text-xs font-bold whitespace-nowrap shadow-lg opacity-0 group-hover:opacity-100 transition-opacity absolute right-16">
          {unseenUpdatesCount > 0 ? `خدمة العملاء (${unseenUpdatesCount} تحديث جديد)` : 'خدمة العملاء'}
        </span>
      </button>

      {/* Customer Support Modal */}
      {isOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setIsOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] flex flex-col bg-[#11151E] border border-white/10 rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl overflow-hidden"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3.5 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-full bg-amber-500/15 border border-amber-400/40 flex items-center justify-center text-amber-300 shrink-0">
                  <Headset className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-slate-100">خدمة العملاء</h2>
                  <p className="text-xs text-slate-400">
                    أرسل للإدارة وتابع حالة المشاهدة والرد فوراً
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="إغلاق"
                className="p-1.5 rounded-lg border border-white/10 bg-[#171C28] text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Daily Limit Banner */}
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 shrink-0 ${
                quotaExhausted
                  ? 'border-amber-500/35 bg-amber-950/45 text-amber-200'
                  : 'border-teal-500/30 bg-teal-950/35 text-teal-200'
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {quotaExhausted
                    ? `استنفدت رسالتين اليوم — يتاح الإرسال بعد ${formatRemainingWaitAr(quota.resetAt)}`
                    : `المتبقي لك اليوم: ${quota.remaining} من ${quota.limit} رسائل`}
                </span>
              </div>
              <span className="font-mono text-[11px] opacity-85">الحد: 2/يوم</span>
            </div>

            {/* Tabs: Compose vs My Messages & Replies */}
            <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-xl shrink-0">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('compose');
                  setSentSuccess(false);
                }}
                className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  activeTab === 'compose'
                    ? 'bg-[#232B3D] text-amber-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Send className="w-3.5 h-3.5" />
                <span>رسالة جديدة</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  activeTab === 'history'
                    ? 'bg-[#232B3D] text-teal-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <MessageSquareText className="w-3.5 h-3.5" />
                <span>رسائلي والردود ({myMessages.length})</span>
              </button>
            </div>

            {/* Body */}
            <div className="overflow-y-auto pr-0.5 space-y-4">
              {activeTab === 'compose' ? (
                sentSuccess ? (
                  <div className="py-4 text-center space-y-4">
                    <div className="w-12 h-12 rounded-full bg-teal-500/20 border border-teal-500/40 text-teal-300 flex items-center justify-center mx-auto">
                      <CheckCircle2 className="w-6 h-6" />
                    </div>
                    <div className="space-y-1">
                      <h3 className="text-base font-bold text-slate-100">تم إرسال رسالتك بنجاح!</h3>
                      <p className="text-xs text-slate-300 leading-relaxed">
                        وصلت رسالتك إلى لوحة الإدارة. يمكنك متابعة ما إذا تمت مشاهدتها وقراءة رد الإدارة من تبويب «رسائلي والردود».
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSentSuccess(false);
                          setActiveTab('history');
                        }}
                        className="px-4 py-2 rounded-xl bg-teal-600 text-white text-xs font-bold hover:bg-teal-500 cursor-pointer"
                      >
                        متابعة حالة الرسالة والردود
                      </button>
                      {!quotaExhausted && (
                        <button
                          type="button"
                          onClick={() => setSentSuccess(false)}
                          className="px-4 py-2 rounded-xl border border-white/10 bg-[#171C28] text-xs font-semibold text-slate-200 hover:bg-[#1E2434] cursor-pointer"
                        >
                          إرسال رسالة ثانية ({quota.remaining} متبقية)
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] px-3.5 py-2.5 text-xs text-slate-300 space-y-0.5">
                      <p className="font-semibold text-slate-200 truncate">
                        الاسم: {user.displayName || 'مستخدم'}
                      </p>
                      {user.email && (
                        <p dir="ltr" className="font-mono text-[11px] text-slate-400 truncate text-right">
                          {user.email}
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="support-phone" className="block text-xs font-medium text-slate-300">
                        رقم الواتساب للتواصل معك (اختياري)
                      </label>
                      <input
                        id="support-phone"
                        type="tel"
                        dir="ltr"
                        disabled={quotaExhausted}
                        value={phoneInput}
                        onChange={(e) => setPhoneInput(e.target.value)}
                        maxLength={32}
                        placeholder="+2010xxxxxxxx"
                        className="w-full px-3.5 py-2 rounded-xl border border-white/10 bg-[#0D1119] text-sm text-slate-100 placeholder:text-slate-500 font-mono disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="support-message" className="block text-xs font-medium text-slate-300">
                          رسالتك أو استفسارك
                        </label>
                        <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                          {messageText.length}/1000
                        </span>
                      </div>
                      <textarea
                        id="support-message"
                        rows={4}
                        disabled={quotaExhausted}
                        value={messageText}
                        onChange={(e) => setMessageText(e.target.value)}
                        maxLength={1000}
                        required
                        placeholder={
                          quotaExhausted
                            ? 'تم استخدام الرسالتين المسموح بهما اليوم. يمكنك متابعة الردود من التبويب الثاني.'
                            : 'اكتب مشكلتك أو طلبك هنا بالتفصيل...'
                        }
                        className="w-full px-3.5 py-2.5 rounded-xl border border-white/10 bg-[#0D1119] text-sm text-slate-100 placeholder:text-slate-500 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 resize-none"
                      />
                    </div>

                    {errorText && (
                      <div className="rounded-lg border border-red-500/30 bg-red-950/60 text-red-200 px-3 py-2 text-xs">
                        {errorText}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={isSending || quotaExhausted || !messageText.trim()}
                      className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-amber-500 text-slate-950 text-sm font-extrabold hover:bg-amber-400 disabled:opacity-55 transition-colors cursor-pointer"
                    >
                      {isSending ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>جاري إرسال الرسالة...</span>
                        </>
                      ) : quotaExhausted ? (
                        <>
                          <Clock className="w-4 h-4" />
                          <span>تم الوصول للحد اليومي (2 رسالة)</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4" />
                          <span>إرسال إلى الإدارة</span>
                        </>
                      )}
                    </button>
                  </form>
                )
              ) : myMessages.length === 0 ? (
                <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-6 text-center space-y-2">
                  <MessageSquareText className="w-7 h-7 text-slate-500 mx-auto" />
                  <p className="text-xs text-slate-400">
                    لم ترسل أي رسائل لخدمة العملاء بعد. عند إرسال رسالة ستعرف هنا لحظة بلحظة إذا تمت مشاهدتها أم لا، كما ستظهر ردود الإدارة هنا.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {myMessages.map((msg) => {
                    const isRead = msg.status === 'read';
                    const hasReply = Boolean(msg.adminReply.trim());
                    const seenAtMs = msg.readAt || msg.updatedAt;

                    return (
                      <div
                        key={msg.id}
                        className={`rounded-xl border p-3.5 space-y-2.5 ${
                          hasReply
                            ? 'border-teal-500/40 bg-[#0E171D]'
                            : isRead
                              ? 'border-amber-500/30 bg-[#0D1119]'
                              : 'border-white/[0.08] bg-[#0D1119]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="text-slate-400">
                            {formatRelativeTimeAr(msg.createdAt)} · {formatArabicDateTime(msg.createdAt)}
                          </span>

                          {hasReply ? (
                            <span className="inline-flex items-center gap-1 font-bold text-teal-300">
                              <CheckCheck className="w-3.5 h-3.5" />
                              <span>تمت المشاهدة وتم الرد</span>
                            </span>
                          ) : isRead ? (
                            <span className="inline-flex items-center gap-1 font-bold text-amber-300">
                              <CheckCheck className="w-3.5 h-3.5" />
                              <span>تمت المشاهدة من الإدارة</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-semibold text-slate-400">
                              <Check className="w-3.5 h-3.5" />
                              <span>تم الإرسال — لم تُشاهد بعد</span>
                            </span>
                          )}
                        </div>

                        <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-wrap break-words">
                          {msg.message}
                        </p>

                        {isRead && !hasReply && (
                          <p className="text-[11px] text-amber-300/85">
                            تمت مشاهدة رسالتك بواسطة الإدارة {formatRelativeTimeAr(seenAtMs)}.
                          </p>
                        )}

                        {hasReply && (
                          <div className="rounded-lg border border-teal-500/35 bg-teal-950/35 p-3 space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-teal-300">
                              <span className="inline-flex items-center gap-1">
                                <Reply className="w-3.5 h-3.5" />
                                <span>رد الإدارة</span>
                              </span>
                              {msg.repliedAt && (
                                <span className="font-normal text-teal-200/80">
                                  {formatRelativeTimeAr(msg.repliedAt)} · {formatArabicDateTime(msg.repliedAt)}
                                </span>
                              )}
                            </div>
                            <p className="text-sm text-teal-50 leading-relaxed whitespace-pre-wrap break-words">
                              {msg.adminReply}
                            </p>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
