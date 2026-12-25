import React from 'react';
import {CheckCircle2, Smartphone} from 'lucide-react';
import type {WhatsAppSessionSnapshot} from '../types/sticker';
import {WhatsAppLinkPanel} from './WhatsAppLinkPanel';

interface SetupGuideSectionProps {
  session: WhatsAppSessionSnapshot;
  authToken: string | null;
  getFreshToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onSessionUpdate: (next: WhatsAppSessionSnapshot) => void;
  onManualDisconnect?: () => void;
  onAuthExpired: () => void;
}

export function SetupGuideSection({
  session,
  authToken,
  getFreshToken,
  onSessionUpdate,
  onManualDisconnect,
  onAuthExpired,
}: SetupGuideSectionProps) {
  return (
    <section id="setup-guide" className="cv-auto border-t border-white/[0.08] pt-10 space-y-6">
      <div className="max-w-2xl space-y-2">
        <h2 className="text-xl font-bold text-slate-100">ربط حسابك على واتساب</h2>
        <p className="text-sm text-slate-300 leading-relaxed">
          اربط واتساب الخاص بك هنا مباشرة عبر «الأجهزة المرتبطة» (بمسح رمز QR أو كود رقم الموبايل)، وبعدها يرسل زر الإرسال الملصق الواحد أو كل الملصقات إلى محادثتك فوراً.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6">
          <WhatsAppLinkPanel
            session={session}
            authToken={authToken}
            getFreshToken={getFreshToken}
            onSessionUpdate={onSessionUpdate}
            onManualDisconnect={onManualDisconnect}
            onAuthExpired={onAuthExpired}
          />
        </div>

        <div className="lg:col-span-6 bg-[#11151E]/95 border border-white/[0.08] rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-teal-400 shrink-0" />
            <h3 className="text-base font-bold text-slate-100">كيف يصل الملصق إلى واتسابك؟</h3>
          </div>

          <ul className="space-y-3 text-xs text-slate-300 leading-relaxed">
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <span>
                بمجرد ربط حسابك هنا، يرسل زر <strong className="text-slate-100">«إرسال الملصق لنفسي»</strong> أو <strong className="text-slate-100">«إرسال كل الملصقات»</strong> ملفات <span className="font-mono text-teal-300">.webp</span> مباشرة إلى شاتك الشخصي في واتساب كملصقات متحركة حقيقية.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <span>
                كل ملصق يُضاف له تعريف حزمة واتساب الرسمي (<span className="font-mono text-amber-300">EXIF</span>) لتتمكن من حفظه في مفضلة الملصقات لديك بضغطة واحدة داخل واتساب.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <span>
                يمكنك إلغاء الربط في أي لحظة من زر «إلغاء الربط» هنا أو من قائمة «الأجهزة المرتبطة» في تطبيق واتساب على هاتفك.
              </span>
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
}
