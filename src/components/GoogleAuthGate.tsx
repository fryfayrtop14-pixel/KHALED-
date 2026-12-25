import React, {useState} from 'react';
import {AlertCircle, Loader2, Lock, ShieldCheck} from 'lucide-react';
import {signInWithPopup, signInWithRedirect} from 'firebase/auth';
import {auth, googleProvider} from '../firebase';
import {Background3DScene} from './Background3DScene';
import {BrandLogo} from './BrandLogo';
import {OfflineIndicator} from './OfflineIndicator';
import {PWAInstallButton} from './PWAInstallButton';
import {ShareSiteButton} from './ShareSiteButton';

interface GoogleAuthGateProps {
  reasonMessage?: string | null;
}

export function GoogleAuthGate({reasonMessage}: GoogleAuthGateProps) {
  const [signingIn, setSigningIn] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleGoogleLogin = async () => {
    setErrorMsg(null);
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as {code?: unknown}).code)
          : '';

      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch {
          setErrorMsg('تعذر فتح صفحة تسجيل الدخول بحساب جوجل؛ حاول مجدداً من متصفح Chrome.');
        }
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMsg('تم إغلاق نافذة تسجيل الدخول قبل إتمام العملية. اضغط للمحاولة مرة أخرى.');
      } else if (code === 'auth/network-request-failed') {
        setErrorMsg('تعذر الاتصال بخدمة جوجل؛ تحقق من اتصال الإنترنت وحاول مجدداً.');
      } else {
        setErrorMsg('تعذر تسجيل الدخول بحساب جوجل حالياً؛ تأكد من السماح بالنوافذ المنبثقة وحاول مجدداً.');
      }
    } finally {
      setSigningIn(false);
    }
  };

  const activeError = errorMsg || reasonMessage || null;

  return (
    <div className="min-h-screen relative text-slate-100 flex flex-col">
      <Background3DScene />
      <OfflineIndicator />

      <div className="relative z-10 min-h-screen flex flex-col">
        {/* Compact 1-Row Header matching main Studio */}
        <header className="sticky top-0 z-30 bg-[#090B10]/98 border-b border-white/[0.08]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
            <BrandLogo size="sm" />
            <div className="flex items-center gap-2.5 shrink-0">
              <PWAInstallButton compact />
              <ShareSiteButton compact />
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 py-10">
          <div className="w-full max-w-md bg-[#11151E]/95 border border-white/[0.08] rounded-3xl p-6 sm:p-8 space-y-6 shadow-2xl">
            <div className="flex flex-col items-center text-center space-y-3">
              <BrandLogo size="lg" showSubtitle />
              <div className="space-y-1.5 pt-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                  <Lock className="w-3.5 h-3.5" />
                  <span>بوابة الدخول المحمية</span>
                </span>
                <h1
                  className="text-xl sm:text-2xl font-extrabold text-slate-100"
                  style={{textWrap: 'balance'}}
                >
                  تسجيل الدخول بحساب جوجل مطلوب
                </h1>
                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                  سجّل دخولك بحساب Google لحفظ ملصقاتك الصوتية سحابياً، وتفعيل البحث الذكي، وربط واتساب بأمان كامل.
                </p>
              </div>
            </div>

            {activeError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-500/35 bg-red-950/55 px-3.5 py-2.5 text-xs text-red-200 leading-relaxed">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{activeError}</span>
              </div>
            )}

            <button
              type="button"
              disabled={signingIn}
              onClick={() => void handleGoogleLogin()}
              className="w-full inline-flex items-center justify-center gap-3 px-5 py-3.5 rounded-xl bg-amber-500 text-slate-950 hover:bg-amber-400 active:scale-[0.99] text-sm font-extrabold transition-all cursor-pointer disabled:opacity-60 shadow-lg shadow-amber-500/15"
            >
              {signingIn ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
              ) : (
                <svg className="w-5 h-5 shrink-0 bg-white rounded-full p-0.5" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M12 5c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 1.79 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84C6.71 7.21 9.14 5 12 5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58l3.7 2.87c2.16-1.99 3.72-4.93 3.72-8.69z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.7-2.87c-.98.66-2.23 1.06-3.58 1.06-2.86 0-5.29-2.21-6.16-5.02H2.18v2.9C3.99 20.53 7.7 23 12 23z"
                  />
                </svg>
              )}
              <span>{signingIn ? 'جاري تسجيل الدخول...' : 'المتابعة بحساب Google'}</span>
            </button>

            <div className="border-t border-white/[0.08] pt-4 flex items-start gap-2.5 text-[11px] text-slate-400 leading-relaxed">
              <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <span>
                بمجرد تسجيل الدخول تبقى جلستك وربط الواتساب محفوظين في حسابك تلقائياً دون إعادة ربط.
              </span>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
