import React, {useState} from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  MoreVertical,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
  label?: string;
}

export function PWAInstallButton({
  compact = false,
  fullWidth = false,
  label,
}: PWAInstallButtonProps) {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroid,
    isAndroidWebView,
    isAndroidCustomTab,
    isInIframe,
    openedInstallIntent,
    install,
  } = usePWAInstall();
  const [isTriggering, setIsTriggering] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [showChromeModal, setShowChromeModal] = useState(false);
  const [showManualMenuModal, setShowManualMenuModal] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const getDirectInstallUrl = () => {
    if (typeof window === 'undefined') return '/';
    const url = new URL(window.location.href);
    url.searchParams.set('install', '1');
    return url.toString();
  };

  const getAndroidChromeIntentUrl = () => {
    if (typeof window === 'undefined') return '/';
    const url = new URL(window.location.href);
    url.searchParams.set('install', '1');
    const withoutScheme = `${url.host}${url.pathname}${url.search}`;
    const fallback = encodeURIComponent(url.toString());
    return `intent://${withoutScheme}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${fallback};end`;
  };

  const showTemporaryNotice = (msg: string, durationMs = 4500) => {
    setStatusNotice(msg);
    setTimeout(() => {
      setStatusNotice((prev) => (prev === msg ? null : prev));
    }, durationMs);
  };

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    setStatusNotice(null);
    setShowChromeModal(false);
    setShowManualMenuModal(false);

    if (isIOS && !isInstallable) {
      setShowIOSGuide(true);
      return;
    }

    setIsTriggering(true);
    try {
      const outcome = await install();
      if (outcome === 'accepted') {
        showTemporaryNotice('تم بدء تنزيل وتثبيت TS STORE — سيظهر على شاشة هاتفك خلال ثوانٍ.');
        return;
      }
      if (outcome === 'already_installed') {
        showTemporaryNotice('التطبيق يعمل الآن في وضع التطبيق المستقل.');
        return;
      }
      if (outcome === 'dismissed') {
        return;
      }
      if (outcome === 'open_in_chrome') {
        setShowChromeModal(true);
        return;
      }
      if (outcome === 'manual_chrome_menu') {
        setShowManualMenuModal(true);
        return;
      }
      showTemporaryNotice('افتح الموقع في متصفح Chrome لتنزيل TS STORE كتطبيق.');
    } finally {
      setIsTriggering(false);
    }
  };

  const highlightReady = openedInstallIntent && isInstallable;
  const buttonText =
    label || (highlightReady ? 'اضغط لتنزيل TS STORE الآن' : 'تنزيل التطبيق');

  const buttonClasses = `inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold shadow-sm border transition-all cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-70 ${
    highlightReady
      ? 'border-amber-300 ring-2 ring-amber-400/50'
      : 'border-teal-400/30'
  } ${fullWidth ? 'w-full py-2.5 px-4 text-xs' : compact ? 'px-3 py-2 text-xs' : 'px-4 py-2.5 text-xs'}`;

  // Inside preview iframe (where browsers block PWA install): open top-level Chrome tab on tap
  if (isInIframe && !isInstallable) {
    return (
      <a
        href={getDirectInstallUrl()}
        target="_blank"
        rel="noopener noreferrer"
        className={buttonClasses}
      >
        <Download className="w-3.5 h-3.5 shrink-0 text-amber-200" />
        <span>{buttonText}</span>
      </a>
    );
  }

  // Inside Android in-app WebView or Custom Tab: jump straight into full standalone Chrome
  if ((isAndroidWebView || isAndroidCustomTab) && !isInstallable) {
    return (
      <a href={getAndroidChromeIntentUrl()} className={buttonClasses}>
        <Download className="w-3.5 h-3.5 shrink-0 text-amber-200" />
        <span>{buttonText}</span>
      </a>
    );
  }

  return (
    <div className={`relative ${fullWidth ? 'w-full' : 'inline-flex items-center'}`}>
      <button
        type="button"
        disabled={isTriggering}
        onClick={() => void handleClick()}
        className={buttonClasses}
      >
        {isTriggering ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-amber-200" />
        ) : (
          <Download className="w-3.5 h-3.5 shrink-0 text-amber-200" />
        )}
        <span>{buttonText}</span>
      </button>

      {statusNotice && (
        <div className="absolute top-full right-0 mt-1.5 z-50 max-w-xs rounded-lg border border-teal-400/35 bg-[#11151E] px-3 py-1.5 text-[11px] font-medium text-teal-200 shadow-lg flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-teal-400 shrink-0" />
          <span>{statusNotice}</span>
        </div>
      )}

      {showManualMenuModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setShowManualMenuModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-teal-400/35 bg-[#11151E] p-5 space-y-4 shadow-2xl text-right"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-teal-400 shrink-0" />
                <h3 className="text-sm font-bold text-slate-100">تنزيل تطبيق TS STORE على الهاتف</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowManualMenuModal(false)}
                aria-label="إغلاق"
                className="p-1 rounded-lg text-slate-400 hover:bg-[#171C28] hover:text-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 text-xs text-slate-200 leading-relaxed">
              <p className="text-slate-300">
                {isAndroid
                  ? 'إذا لم يظهر مربع التثبيت التلقائي من Chrome فوراً، يمكنك تثبيته في خطوتين من أعلى المتصفح:'
                  : 'يمكنك تثبيت TS STORE كتطبيق مستقل من شريط المتصفح:'}
              </p>
              <div className="rounded-xl border border-white/[0.08] bg-[#0D1119] p-3 space-y-2">
                <p className="flex items-center gap-1.5">
                  <span className="font-bold text-amber-300">1.</span>
                  <span>اضغط زر القائمة</span>
                  <span className="inline-flex items-center justify-center rounded bg-[#171C28] px-1.5 py-0.5 text-slate-100">
                    <MoreVertical className="w-3.5 h-3.5" />
                  </span>
                  <span>في أعلى يمين Chrome.</span>
                </p>
                <p className="flex items-start gap-1.5">
                  <span className="font-bold text-amber-300">2.</span>
                  <span>
                    اختر <strong className="text-white">«تثبيت التطبيق»</strong> أو{' '}
                    <strong className="text-white">«إضافة إلى الشاشة الرئيسية»</strong> ثم اضغط{' '}
                    <strong className="text-teal-300">تثبيت</strong>.
                  </span>
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              {isInstallable && (
                <button
                  type="button"
                  onClick={() => {
                    setShowManualMenuModal(false);
                    void handleClick();
                  }}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-500 px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>تثبيت الآن</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowManualMenuModal(false)}
                className="w-full rounded-xl border border-white/10 bg-[#171C28] hover:bg-[#1E2434] py-2 text-xs font-semibold text-slate-200 cursor-pointer"
              >
                حسناً
              </button>
            </div>
          </div>
        </div>
      )}

      {showChromeModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setShowChromeModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-teal-400/35 bg-[#11151E] p-5 space-y-4 shadow-2xl text-right"
          >
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-slate-100">تنزيل تطبيق TS STORE</h3>
              <button
                type="button"
                onClick={() => setShowChromeModal(false)}
                aria-label="إغلاق"
                className="p-1 rounded-lg text-slate-400 hover:bg-[#171C28] hover:text-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-200 leading-relaxed">
              هذا المتصفح الداخلي لا يسمح بتنزيل التطبيق مباشرة. افتح الموقع في تطبيق Chrome الأساسي لتثبيت TS STORE على هاتفك:
            </p>
            <a
              href={getAndroidChromeIntentUrl()}
              onClick={() => setShowChromeModal(false)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-500 px-4 py-2.5 text-xs font-bold text-white"
            >
              <ExternalLink className="w-4 h-4 shrink-0" />
              <span>فتح في Chrome لتنزيل التطبيق</span>
            </a>
          </div>
        </div>
      )}

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setShowIOSGuide(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#11151E] p-5 space-y-3 shadow-2xl text-right"
          >
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-slate-100">تثبيت التطبيق على iPhone</h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="إغلاق"
                className="p-1 rounded-lg text-slate-400 hover:bg-[#171C28] hover:text-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-200 leading-relaxed">
              اضغط زر{' '}
              <span className="inline-flex items-center gap-1 font-bold text-teal-300">
                <Share className="w-3.5 h-3.5" /> مشاركة
              </span>{' '}
              في شريط Safari ثم اختر <strong>«إضافة إلى الشاشة الرئيسية»</strong>.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
