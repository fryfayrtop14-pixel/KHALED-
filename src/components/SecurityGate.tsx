import React, {useEffect, useState} from 'react';
import {
  ArrowUpCircle,
  CheckCircle2,
  Loader2,
  LogOut,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import type {SecurityStatusSummary} from '../types/sticker';
import {
  forceUpdateAndReload,
  getPWAUpdateState,
  subscribePWAUpdateState,
  type PWAUpdateState,
} from '../utils/pwaManager';
import {PWAInstallButton} from './PWAInstallButton';

interface SecurityCenterSectionProps {
  security: SecurityStatusSummary;
  googleEmail?: string | null;
  googleName?: string | null;
  isGoogleSignedIn: boolean;
  onSignOut: () => void;
}

export function SecurityCenterSection({
  security,
  googleEmail,
  googleName,
  isGoogleSignedIn,
  onSignOut,
}: SecurityCenterSectionProps) {
  const {isInstalled} = usePWAInstall();
  const [updateState, setUpdateState] = useState<PWAUpdateState>(() => getPWAUpdateState());

  useEffect(() => {
    return subscribePWAUpdateState(setUpdateState);
  }, []);

  const isCheckingOrUpdating =
    updateState.phase === 'checking' || updateState.phase === 'updating';

  return (
    <section id="security" className="border-t border-white/[0.08] pt-10 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-2xl space-y-1.5">
          <h2 className="text-xl font-bold text-slate-100">الحساب والأمان والتطبيق</h2>
          <p className="text-sm text-slate-300">
            تم التحقق من دخولك بحساب جوجل ({googleName || googleEmail || 'موثّق'}) — جميع ملصقاتك وجلسة واتساب محفوظة بأمان في حسابك.
          </p>
        </div>

        {isGoogleSignedIn && (
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-white/10 bg-[#171C28] text-xs font-semibold text-slate-100 hover:bg-[#1E2434] cursor-pointer whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5 text-amber-400" />
            <span>تسجيل الخروج</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6 bg-[#11151E]/95 border border-white/[0.08] rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0" />
            <h3 className="text-base font-bold text-slate-100">طبقات الحماية المفعّلة</h3>
          </div>

          <ul className="space-y-3 text-xs text-slate-300 leading-relaxed">
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <span>
                <strong className="text-slate-100">دخول إلزامي بحساب جوجل:</strong> لا يمكن الدخول إلى الاستوديو أو استخدام أي أداة إلا بعد تسجيل الدخول بحساب جوجل موثّق.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <span>
                <strong className="text-slate-100">عزل جلسات واتساب والملفات:</strong> كل حساب جوجل يملك جلسة واتساب وملفات فيديو معزولة وموقّعة رقمياً ولا يمكن لأي مستخدم آخر الوصول إليها.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <span>
                <strong className="text-slate-100">حفظ ربط واتساب الدائم:</strong> بمجرد ربط واتساب مرة واحدة تبقى جلستك محفوظة ومشفرة في حسابك ولا تُفك إلا عند ضغطك على «إلغاء الربط».
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <span>
                <strong className="text-slate-100">فحص حقيقي وحماية الطلبات:</strong> فحص بنية الفيديو عبر <span className="font-mono text-amber-300">ffmpeg</span> وحماية الطلبات من المصادر الخارجية وتكرار الطلبات.
              </span>
            </li>
          </ul>
        </div>

        <div className="lg:col-span-6 space-y-6">
          <div className="bg-[#11151E]/95 border border-white/[0.08] rounded-2xl p-6 space-y-3">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="w-5 h-5 text-teal-400 shrink-0" />
              <h3 className="text-base font-bold text-slate-100">تفاصيل الجلسة الحالية</h3>
            </div>
            <div className="space-y-2 text-xs text-slate-300">
              <p>
                البريد الموثّق:{' '}
                <span dir="ltr" className="font-mono text-amber-300">
                  {googleEmail || '—'}
                </span>
              </p>
              {googleName && <p>الاسم: {googleName}</p>}
              <p className="text-teal-300/90">حالة الدخول: موثّق ومربوط بحساب جوجل</p>
            </div>
            {security.blockedAttemptsCount > 0 && (
              <div className="border-t border-white/[0.08] pt-3 text-xs text-slate-400 font-mono tabular-nums">
                <span>محاولات غير مصرح بها محظورة: {security.blockedAttemptsCount}</span>
              </div>
            )}
          </div>

          <div className="bg-[#11151E]/95 border border-white/[0.08] rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Smartphone className="w-5 h-5 text-amber-400 shrink-0" />
                <h3 className="text-base font-bold text-slate-100">تطبيق الهاتف والتحديثات</h3>
              </div>
              <span className="text-xs font-medium text-teal-300">
                {isInstalled ? 'مثبّت كتطبيق مستقل' : 'جاهز للتنزيل'}
              </span>
            </div>

            <div className="space-y-2.5">
              {!isInstalled && (
                <PWAInstallButton fullWidth label="تنزيل التطبيق على الهاتف" />
              )}

              <button
                type="button"
                disabled={isCheckingOrUpdating}
                onClick={() => void forceUpdateAndReload()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#0D1119] hover:bg-[#171C28] px-4 py-2.5 text-xs font-bold text-slate-100 transition-colors cursor-pointer disabled:opacity-65"
              >
                {isCheckingOrUpdating ? (
                  <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                ) : (
                  <ArrowUpCircle className="w-4 h-4 text-amber-400 shrink-0" />
                )}
                <span>
                  {updateState.phase === 'checking'
                    ? 'جاري فحص التحديثات...'
                    : updateState.phase === 'updating'
                    ? 'جاري تثبيت التحديث...'
                    : 'تحديث التطبيق الآن'}
                </span>
              </button>

              <p
                className={`text-xs text-center ${
                  updateState.phase === 'error'
                    ? 'text-red-300'
                    : updateState.phase === 'updating'
                    ? 'text-teal-300'
                    : 'text-slate-400'
                }`}
              >
                {updateState.message}
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
