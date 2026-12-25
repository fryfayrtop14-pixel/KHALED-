import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Check,
  CheckCheck,
  Clock,
  Copy,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  RefreshCw,
  Reply,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type {SupportMessageRecord} from '../services/cloudStickers';
import {toSafeHttpsUrl} from '../utils/urlSafety';

export interface UnifiedVisitorRecord {
  id: string;
  firestoreId?: string;
  serverId?: string;
  authType: 'google' | 'passcode' | 'guest';
  displayName: string;
  email: string;
  phone?: string;
  photoURL: string;
  deviceInfo: string;
  ipHint?: string;
  visitCount: number;
  stickerCount: number;
  registeredAt?: number;
  firstVisitAt: number;
  lastVisitAt: number;
}

interface AdminVisitorsPanelProps {
  adminEmail: string;
  visitors: UnifiedVisitorRecord[];
  error: string | null;
  supportMessages: SupportMessageRecord[];
  supportMessagesError: string | null;
  onToggleMessageStatus: (message: SupportMessageRecord) => Promise<void>;
  onMarkMessagesRead: (messageIds: string[]) => Promise<void>;
  onReplyMessage: (message: SupportMessageRecord, replyText: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  isRefreshing: boolean;
  onRefresh: () => void;
  onDeleteVisitor: (visitor: UnifiedVisitorRecord) => Promise<void>;
  onClose?: () => void;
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

export function AdminVisitorsPanel({
  adminEmail,
  visitors,
  error,
  supportMessages,
  supportMessagesError,
  onToggleMessageStatus,
  onMarkMessagesRead,
  onReplyMessage,
  onDeleteMessage,
  isRefreshing,
  onRefresh,
  onDeleteVisitor,
  onClose,
}: AdminVisitorsPanelProps) {
  const [adminTab, setAdminTab] = useState<'visitors' | 'messages'>('visitors');
  const [searchTerm, setSearchTerm] = useState('');
  const [filterType, setFilterType] = useState<'all' | 'google' | 'guest'>('all');
  const [messageFilter, setMessageFilter] = useState<'all' | 'unread' | 'read'>('all');
  const [messageSearch, setMessageSearch] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteMsgId, setConfirmDeleteMsgId] = useState<string | null>(null);
  const [busyMsgId, setBusyMsgId] = useState<string | null>(null);
  const [copiedEmails, setCopiedEmails] = useState(false);

  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [sendingReplyId, setSendingReplyId] = useState<string | null>(null);
  const [replyErrorById, setReplyErrorById] = useState<Record<string, string>>({});
  const autoMarkedReadRef = useRef<Set<string>>(new Set());

  const unreadMessagesCount = useMemo(
    () => supportMessages.filter((m) => m.status === 'unread').length,
    [supportMessages],
  );

  // Automatically mark unread support messages as seen when the admin opens & views the messages inbox
  useEffect(() => {
    if (adminTab !== 'messages') return undefined;
    const pendingUnreadIds = supportMessages
      .filter((m) => m.status === 'unread' && !autoMarkedReadRef.current.has(m.id))
      .map((m) => m.id);
    if (pendingUnreadIds.length === 0) return undefined;

    const timer = setTimeout(() => {
      pendingUnreadIds.forEach((id) => autoMarkedReadRef.current.add(id));
      void onMarkMessagesRead(pendingUnreadIds);
    }, 650);

    return () => clearTimeout(timer);
  }, [adminTab, supportMessages, onMarkMessagesRead]);

  const filteredMessages = useMemo(() => {
    const q = messageSearch.trim().toLowerCase();
    return supportMessages.filter((m) => {
      if (messageFilter === 'unread' && m.status !== 'unread') return false;
      if (messageFilter === 'read' && m.status !== 'read') return false;
      if (!q) return true;
      return (
        m.senderName.toLowerCase().includes(q) ||
        m.senderEmail.toLowerCase().includes(q) ||
        m.phone.toLowerCase().includes(q) ||
        m.message.toLowerCase().includes(q)
      );
    });
  }, [supportMessages, messageFilter, messageSearch]);

  const handleToggleMsg = async (msg: SupportMessageRecord) => {
    setBusyMsgId(msg.id);
    try {
      await onToggleMessageStatus(msg);
    } finally {
      setBusyMsgId(null);
    }
  };

  const handleOpenReplyBox = (msg: SupportMessageRecord) => {
    setReplyingToId((prev) => (prev === msg.id ? null : msg.id));
    setReplyDrafts((prev) => ({
      ...prev,
      [msg.id]: prev[msg.id] ?? msg.adminReply ?? '',
    }));
    setReplyErrorById((prev) => {
      const next = {...prev};
      delete next[msg.id];
      return next;
    });
  };

  const handleSendReply = async (e: React.FormEvent, msg: SupportMessageRecord) => {
    e.preventDefault();
    const draft = (replyDrafts[msg.id] || '').trim();
    if (!draft) {
      setReplyErrorById((prev) => ({...prev, [msg.id]: 'يرجى كتابة نص الرد أولاً.'}));
      return;
    }
    setSendingReplyId(msg.id);
    setReplyErrorById((prev) => {
      const next = {...prev};
      delete next[msg.id];
      return next;
    });
    try {
      await onReplyMessage(msg, draft);
      setReplyingToId(null);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '';
      setReplyErrorById((prev) => ({
        ...prev,
        [msg.id]: errMsg && !errMsg.startsWith('{') ? errMsg : 'تعذر إرسال الرد حالياً؛ حاول مرة أخرى.',
      }));
    } finally {
      setSendingReplyId(null);
    }
  };

  const handleConfirmDeleteMsg = async (messageId: string) => {
    setBusyMsgId(messageId);
    try {
      await onDeleteMessage(messageId);
    } finally {
      setBusyMsgId(null);
      setConfirmDeleteMsgId(null);
    }
  };

  const stats = useMemo(() => {
    const now = Date.now();

    let registeredCount = 0;
    let guestCount = 0;
    let totalStickers = 0;
    let onlineNow = 0;

    for (const v of visitors) {
      if (v.authType === 'google') {
        registeredCount++;
      } else {
        guestCount++;
      }
      totalStickers += v.stickerCount || 0;
      if (now - v.lastVisitAt < 4 * 60 * 1000) {
        onlineNow++;
      }
    }

    return {
      registeredCount,
      guestCount,
      uniqueUsers: visitors.length,
      onlineNow,
      totalStickers,
    };
  }, [visitors]);

  const filteredVisitors = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return visitors.filter((v) => {
      if (filterType === 'google' && v.authType !== 'google') return false;
      if (filterType === 'guest' && v.authType === 'google') return false;
      if (!q) return true;
      return (
        v.displayName.toLowerCase().includes(q) ||
        v.email.toLowerCase().includes(q) ||
        (v.phone || '').toLowerCase().includes(q) ||
        v.deviceInfo.toLowerCase().includes(q) ||
        (v.ipHint || '').toLowerCase().includes(q)
      );
    });
  }, [visitors, searchTerm, filterType]);

  const handleConfirmDelete = async (visitor: UnifiedVisitorRecord) => {
    setDeletingId(visitor.id);
    try {
      await onDeleteVisitor(visitor);
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  const handleCopyEmails = async () => {
    const lines = visitors
      .filter((v) => v.authType === 'google' && v.email)
      .map((v) => `${v.displayName} <${v.email}>${v.phone ? ` (${v.phone})` : ''}`);
    if (lines.length === 0) return;
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedEmails(true);
      setTimeout(() => setCopiedEmails(false), 2500);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <section
      id="admin-panel"
      className="bg-[#11151E]/95 border border-amber-400/30 rounded-2xl p-5 sm:p-6 space-y-5 shadow-2xl"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.08] pb-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0" />
            <h2 className="text-lg sm:text-xl font-extrabold text-slate-100">
              لوحة الإدارة — المسجلون والدعم
            </h2>
            <span className="text-xs font-semibold text-teal-300">· مباشر</span>
          </div>
          <p className="text-xs text-slate-400">
            حصرية لحساب الإدارة:{' '}
            <span dir="ltr" className="font-mono text-amber-300">
              {adminEmail}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {stats.registeredCount > 0 && (
            <button
              type="button"
              onClick={() => void handleCopyEmails()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 bg-[#171C28] text-xs font-medium text-slate-200 hover:bg-[#1E2434] transition-colors cursor-pointer"
            >
              {copiedEmails ? (
                <>
                  <Check className="w-3.5 h-3.5 text-teal-400" />
                  <span className="text-teal-300">تم النسخ</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>نسخ المسجلين</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            disabled={isRefreshing}
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 bg-[#171C28] text-xs font-medium text-slate-200 hover:bg-[#1E2434] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 bg-[#171C28] text-xs font-medium text-slate-200 hover:bg-[#1E2434] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>إغلاق</span>
            </button>
          )}
        </div>
      </div>

      {/* Admin Section Switcher: Visitors vs Customer Service Messages */}
      <div className="grid grid-cols-2 gap-2 p-1.5 bg-[#0B0E15] border border-white/[0.08] rounded-xl">
        <button
          type="button"
          onClick={() => setAdminTab('visitors')}
          className={`inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            adminTab === 'visitors'
              ? 'bg-[#232B3D] text-amber-300'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Users className="w-4 h-4 shrink-0" />
          <span>المسجلون والزوار ({visitors.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setAdminTab('messages')}
          className={`inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            adminTab === 'messages'
              ? 'bg-[#232B3D] text-teal-300'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <MessageSquare className="w-4 h-4 shrink-0" />
          <span>رسائل خدمة العملاء ({supportMessages.length})</span>
          {unreadMessagesCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-extrabold font-mono tabular-nums">
              {unreadMessagesCount} جديد
            </span>
          )}
        </button>
      </div>

      {adminTab === 'visitors' ? (
        <>
          {error && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-950/50 text-amber-200 px-4 py-3 text-xs">
              {error}
            </div>
          )}

          {/* KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-amber-500/25 bg-[#0D1119] p-3.5 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-amber-300 font-semibold">
                <UserCheck className="w-3.5 h-3.5 text-amber-400" />
                <span>المسجلين بحساب</span>
              </div>
              <p className="text-2xl font-extrabold text-slate-100 font-mono tabular-nums">
                {stats.registeredCount}
              </p>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-3.5 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Users className="w-3.5 h-3.5 text-teal-400" />
                <span>إجمالي من دخلوا</span>
              </div>
              <p className="text-2xl font-extrabold text-slate-100 font-mono tabular-nums">
                {stats.uniqueUsers}
              </p>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-3.5 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Clock className="w-3.5 h-3.5 text-teal-400" />
                <span>متصلون الآن</span>
              </div>
              <p className="text-2xl font-extrabold text-teal-300 font-mono tabular-nums">
                {stats.onlineNow}
              </p>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-3.5 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                <span>ملصقات تم تحويلها</span>
              </div>
              <p className="text-2xl font-extrabold text-slate-100 font-mono tabular-nums">
                {stats.totalStickers}
              </p>
            </div>
          </div>

          {/* Filter Tabs + Search Input */}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-xl shrink-0">
              {[
                {id: 'all', label: `الكل (${stats.uniqueUsers})`},
                {id: 'google', label: `جوجل (${stats.registeredCount})`},
                {id: 'guest', label: `زوار (${stats.guestCount})`},
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterType(tab.id as 'all' | 'google' | 'guest')}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    filterType === tab.id
                      ? 'bg-[#232B3D] text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="ابحث بالاسم أو الإيميل أو رقم الواتساب أو الجهاز..."
                className="w-full pr-10 pl-3.5 py-2 rounded-xl border border-white/10 bg-[#0D1119] text-xs sm:text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
              />
            </div>
          </div>

          {/* Visitors & Registered Users List */}
          {filteredVisitors.length === 0 ? (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-8 text-center text-xs sm:text-sm text-slate-400">
              {visitors.length === 0
                ? 'لا يوجد مسجلون أو زوار بعد؛ كل من يسجل في الموقع أو يفتحه سيظهر هنا فوراً.'
                : 'لا توجد نتائج مطابقة للبحث.'}
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-0.5">
              {filteredVisitors.map((visitor) => {
                const initial = (visitor.displayName || visitor.email || 'ز').trim().charAt(0).toUpperCase();
                const isConfirming = confirmDeleteId === visitor.id;
                const isDeleting = deletingId === visitor.id;
                const canDelete = Boolean(visitor.firestoreId || visitor.serverId);
                const joinedAt = visitor.registeredAt || visitor.firstVisitAt;

                const isOnlineNow = Date.now() - visitor.lastVisitAt < 4 * 60 * 1000;

                return (
                  <div
                    key={visitor.id}
                    className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-white/20 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {toSafeHttpsUrl(visitor.photoURL) ? (
                        <img
                          src={toSafeHttpsUrl(visitor.photoURL)}
                          alt={visitor.displayName}
                          className="w-10 h-10 rounded-full object-cover border border-white/15 shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-amber-500/15 border border-amber-400/35 text-amber-200 flex items-center justify-center font-bold text-sm shrink-0">
                          {initial}
                        </div>
                      )}

                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <p className="text-sm font-bold text-slate-100 truncate">
                            {visitor.displayName || 'زائر'}
                          </p>
                          <span aria-hidden="true" className="text-slate-600">·</span>
                          <span className={visitor.authType === 'google' ? 'text-amber-300 font-semibold' : 'text-slate-400'}>
                            {visitor.authType === 'google' ? 'حساب جوجل' : 'زائر'}
                          </span>
                          <span aria-hidden="true" className="text-slate-600">·</span>
                          <span className={isOnlineNow ? 'text-teal-300 font-semibold' : 'text-slate-400 font-medium'}>
                            {isOnlineNow ? 'متصل الآن' : formatRelativeTimeAr(visitor.lastVisitAt)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                          {visitor.email && (
                            <p
                              dir="ltr"
                              className="text-xs font-mono text-slate-300 truncate"
                            >
                              {visitor.email}
                            </p>
                          )}
                          {visitor.phone && (
                            <span
                              dir="ltr"
                              className="inline-flex items-center gap-1 text-xs font-mono text-teal-300"
                            >
                              <Phone className="w-3 h-3" />
                              <span>{visitor.phone}</span>
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400 pt-0.5">
                          <span className="inline-flex items-center gap-1">
                            <Smartphone className="w-3 h-3 text-slate-400" />
                            <span>{visitor.deviceInfo}</span>
                            {visitor.ipHint && (
                              <span dir="ltr" className="font-mono text-slate-500">
                                ({visitor.ipHint})
                              </span>
                            )}
                          </span>
                          <span>
                            {visitor.authType === 'google' ? 'تاريخ التسجيل' : 'أول دخول'}:{' '}
                            {formatArabicDateTime(joinedAt)}
                          </span>
                          <span>آخر ظهور: {formatArabicDateTime(visitor.lastVisitAt)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 border-t sm:border-t-0 border-white/[0.08] pt-2.5 sm:pt-0">
                      <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-slate-300">
                        <span>{visitor.visitCount} دخول</span>
                        {visitor.authType === 'google' && (
                          <>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className="text-teal-300">{visitor.stickerCount} ملصق</span>
                          </>
                        )}
                      </div>

                      {canDelete &&
                        (isConfirming ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => void handleConfirmDelete(visitor)}
                              className="px-2.5 py-1 rounded-lg bg-red-600 text-white text-[11px] font-bold hover:bg-red-500 disabled:opacity-50 cursor-pointer"
                            >
                              {isDeleting ? '...' : 'تأكيد'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 rounded-lg border border-white/10 bg-[#171C28] text-slate-300 text-[11px] cursor-pointer"
                            >
                              إلغاء
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            title="حذف من سجل الدخول"
                            onClick={() => setConfirmDeleteId(visitor.id)}
                            className="p-1.5 rounded-lg border border-white/10 bg-[#171C28] text-slate-400 hover:text-red-400 hover:border-red-500/30 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <div className="space-y-4">
          {supportMessagesError && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-950/50 text-amber-200 px-4 py-3 text-xs">
              {supportMessagesError}
            </div>
          )}

          {/* Filter Tabs + Search for Support Messages */}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0E15] border border-white/[0.08] rounded-xl shrink-0">
              {[
                {id: 'all', label: `الكل (${supportMessages.length})`},
                {id: 'unread', label: `جديد (${unreadMessagesCount})`},
                {id: 'read', label: `مقروء (${Math.max(0, supportMessages.length - unreadMessagesCount)})`},
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMessageFilter(tab.id as 'all' | 'unread' | 'read')}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    messageFilter === tab.id
                      ? 'bg-[#232B3D] text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={messageSearch}
                onChange={(e) => setMessageSearch(e.target.value)}
                placeholder="ابحث داخل الرسائل بالاسم أو الإيميل أو الرقم أو نص الرسالة..."
                className="w-full pr-10 pl-3.5 py-2 rounded-xl border border-white/10 bg-[#0D1119] text-xs sm:text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500"
              />
            </div>
          </div>

          {filteredMessages.length === 0 ? (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-8 text-center text-xs sm:text-sm text-slate-400">
              {supportMessages.length === 0
                ? 'لا توجد رسائل من خدمة العملاء بعد؛ أي رسالة يرسلها مستخدم ستصل هنا فوراً.'
                : 'لا توجد رسائل مطابقة للبحث.'}
            </div>
          ) : (
            <div className="space-y-3 max-h-[540px] overflow-y-auto pr-0.5">
              {filteredMessages.map((msg) => {
                const initial = (msg.senderName || msg.senderEmail || 'م').trim().charAt(0).toUpperCase();
                const isUnread = msg.status === 'unread';
                const isBusy = busyMsgId === msg.id;
                const isConfirmDelete = confirmDeleteMsgId === msg.id;

                return (
                  <div
                    key={msg.id}
                    className={`rounded-xl border p-4 space-y-3 transition-colors ${
                      isUnread
                        ? 'border-amber-500/40 bg-[#151822]'
                        : 'border-white/[0.08] bg-[#0D1119]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {toSafeHttpsUrl(msg.senderPhotoURL) ? (
                          <img
                            src={toSafeHttpsUrl(msg.senderPhotoURL)}
                            alt={msg.senderName}
                            className="w-10 h-10 rounded-full object-cover border border-white/15 shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-full bg-teal-500/15 border border-teal-400/35 text-teal-200 flex items-center justify-center font-bold text-sm shrink-0">
                            {initial}
                          </div>
                        )}

                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <p className="text-sm font-bold text-slate-100 truncate">
                              {msg.senderName}
                            </p>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className={isUnread ? 'font-bold text-amber-300' : 'text-slate-400'}>
                              {isUnread ? 'رسالة جديدة' : 'تمت القراءة'}
                            </span>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className="text-[11px] text-slate-400">
                              {formatRelativeTimeAr(msg.createdAt)} · {formatArabicDateTime(msg.createdAt)}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                            {msg.senderEmail && (
                              <span
                                dir="ltr"
                                className="inline-flex items-center gap-1 text-xs font-mono text-slate-300 truncate"
                              >
                                <Mail className="w-3 h-3 text-slate-400" />
                                <span>{msg.senderEmail}</span>
                              </span>
                            )}
                            {msg.phone && (
                              <span
                                dir="ltr"
                                className="inline-flex items-center gap-1 text-xs font-mono text-teal-300"
                              >
                                <Phone className="w-3 h-3" />
                                <span>{msg.phone}</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleMsg(msg)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                            isUnread
                              ? 'border-teal-500/40 bg-teal-600/20 text-teal-200 hover:bg-teal-600/30'
                              : 'border-white/10 bg-[#171C28] text-slate-300 hover:bg-[#1E2434]'
                          }`}
                        >
                          <CheckCheck className="w-3.5 h-3.5" />
                          <span>{isUnread ? 'تحديد كمقروءة' : 'تحديد كجديدة'}</span>
                        </button>

                        {isConfirmDelete ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleConfirmDeleteMsg(msg.id)}
                              className="px-2.5 py-1.5 rounded-lg bg-red-600 text-white text-[11px] font-bold hover:bg-red-500 disabled:opacity-50 cursor-pointer"
                            >
                              {isBusy ? '...' : 'تأكيد'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMsgId(null)}
                              className="px-2 py-1.5 rounded-lg border border-white/10 bg-[#171C28] text-slate-300 text-[11px] cursor-pointer"
                            >
                              إلغاء
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            title="حذف الرسالة"
                            onClick={() => setConfirmDeleteMsgId(msg.id)}
                            className="p-1.5 rounded-lg border border-white/10 bg-[#171C28] text-slate-400 hover:text-red-400 hover:border-red-500/30 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl border border-white/[0.08] bg-[#080A0F] p-3.5 text-sm text-slate-100 leading-relaxed whitespace-pre-wrap break-words">
                      {msg.message}
                    </div>

                    {msg.adminReply && (
                      <div className="rounded-xl border border-teal-500/35 bg-teal-950/30 p-3.5 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-teal-300">
                          <span className="inline-flex items-center gap-1.5">
                            <Reply className="w-3.5 h-3.5" />
                            <span>رد الإدارة المرسل للمستخدم</span>
                          </span>
                          {msg.repliedAt && (
                            <span className="text-[11px] font-normal text-teal-200/80">
                              {formatRelativeTimeAr(msg.repliedAt)} · {formatArabicDateTime(msg.repliedAt)}
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-teal-50 leading-relaxed whitespace-pre-wrap break-words">
                          {msg.adminReply}
                        </p>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => handleOpenReplyBox(msg)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-teal-500/35 bg-teal-600/15 text-xs font-bold text-teal-300 hover:bg-teal-600/25 transition-colors cursor-pointer"
                      >
                        <Reply className="w-3.5 h-3.5" />
                        <span>{replyingToId === msg.id ? 'إغلاق صندوق الرد' : msg.adminReply ? 'تعديل الرد' : 'رد على المستخدم'}</span>
                      </button>

                      {msg.readAt && (
                        <span className="text-[11px] text-slate-400">
                          تمت المشاهدة: {formatRelativeTimeAr(msg.readAt)}
                        </span>
                      )}
                    </div>

                    {replyingToId === msg.id && (
                      <form
                        onSubmit={(e) => void handleSendReply(e, msg)}
                        className="rounded-xl border border-teal-500/30 bg-[#080A0F] p-3.5 space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor={`reply-${msg.id}`}
                            className="text-xs font-bold text-teal-300"
                          >
                            اكتب رد الإدارة لـ {msg.senderName}
                          </label>
                          <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                            {(replyDrafts[msg.id] || '').length}/1000
                          </span>
                        </div>
                        <textarea
                          id={`reply-${msg.id}`}
                          rows={3}
                          maxLength={1000}
                          value={replyDrafts[msg.id] || ''}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({...prev, [msg.id]: e.target.value}))
                          }
                          placeholder="اكتب الرد الذي سيظهر مباشرة للمستخدم في حسابه..."
                          className="w-full px-3 py-2 rounded-lg border border-white/10 bg-[#11151E] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500 resize-none"
                        />
                        {replyErrorById[msg.id] && (
                          <p className="text-xs text-red-300">{replyErrorById[msg.id]}</p>
                        )}
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setReplyingToId(null)}
                            className="px-3 py-1.5 rounded-lg border border-white/10 bg-[#171C28] text-xs font-semibold text-slate-300 hover:bg-[#1E2434] cursor-pointer"
                          >
                            إلغاء
                          </button>
                          <button
                            type="submit"
                            disabled={sendingReplyId === msg.id || !(replyDrafts[msg.id] || '').trim()}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-bold hover:bg-teal-500 disabled:opacity-50 cursor-pointer"
                          >
                            {sendingReplyId === msg.id ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>جاري الإرسال...</span>
                              </>
                            ) : (
                              <>
                                <Send className="w-3.5 h-3.5" />
                                <span>إرسال الرد للمستخدم</span>
                              </>
                            )}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
