import React, {useState} from 'react';
import {CheckCircle2, PlayCircle, RefreshCw, Smartphone} from 'lucide-react';

const TUTORIAL_VIDEO_URL = '/assets/aistudio/VID-20261208-WA0023_1__e3764d3e.mp4?v=h264';

export function HowToUseSection() {
  const [videoError, setVideoError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  return (
    <section id="how-to-use" className="cv-auto border-t border-white/[0.08] pt-10 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-2xl space-y-1.5">
          <div className="flex items-center gap-2.5">
            <PlayCircle className="w-5 h-5 text-amber-400 shrink-0" />
            <h2 className="text-xl font-bold text-slate-100">كيفية استخدام التطبيق</h2>
          </div>
          <p className="text-sm text-slate-300 leading-relaxed">
            شاهد فيديو الشرح الكامل لمعرفة طريقة اختيار الفيديو أو الميمز وقصه وتحويله إلى ملصق بصوت ثم ربط واتساب وإرساله.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center bg-[#11151E]/95 border border-white/[0.08] rounded-2xl p-5 sm:p-6">
        <div className="lg:col-span-7 space-y-5 order-2 lg:order-1">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-teal-400 shrink-0" />
            <h3 className="text-base font-bold text-slate-100">خطوات الاستخدام السريع</h3>
          </div>

          <ul className="space-y-4 text-xs sm:text-sm text-slate-300 leading-relaxed">
            <li className="flex items-start gap-3">
              <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0 mt-1" />
              <span>
                <strong className="text-slate-100">01. اختر الفيديو:</strong>{' '}
                ارفع أي فيديو من هاتفك، أو الصق رابط تيك توك/فيسبوك/يوتيوب، أو استخدم تبويب «بحث AI عن ميمز».
              </span>
            </li>
            <li className="flex items-start gap-3">
              <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0 mt-1" />
              <span>
                <strong className="text-slate-100">02. قصّ وخصّص الملصق:</strong>{' '}
                حدد اللقطة حتى 15 ثانية، واختر الشكل والسرعة وأضف الكلام إن أردت، ثم اضغط «تحويل وحفظ ملصق واتساب».
              </span>
            </li>
            <li className="flex items-start gap-3">
              <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-1" />
              <span>
                <strong className="text-slate-100">03. اربط واتساب وأرسل بالصوت:</strong>{' '}
                ادخل إلى «ربط حسابك على واتساب»، اطلب كود الربط برقم هاتفك وسجّله في «الأجهزة المرتبطة»، وبعدها أرسل أي ملصق أو كل الملصقات بضغطة واحدة.
              </span>
            </li>
          </ul>
        </div>

        <div className="lg:col-span-5 flex flex-col items-center gap-3 order-1 lg:order-2">
          <div className="w-full max-w-[320px] rounded-2xl overflow-hidden border border-amber-400/25 bg-black shadow-2xl">
            <video
              key={reloadNonce}
              controls
              playsInline
              preload="none"
              onLoadedData={() => setVideoError(false)}
              onError={() => setVideoError(true)}
              aria-label="فيديو شرح كيفية استخدام التطبيق"
              className="w-full max-h-[520px] object-contain bg-black block"
            >
              <source
                src={reloadNonce > 0 ? `${TUTORIAL_VIDEO_URL}&r=${reloadNonce}` : TUTORIAL_VIDEO_URL}
                type="video/mp4"
              />
            </video>
          </div>
          {videoError && (
            <button
              type="button"
              onClick={() => {
                setVideoError(false);
                setReloadNonce((n) => n + 1);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-950/50 text-amber-200 text-xs font-semibold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>إعادة تحميل الفيديو</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
