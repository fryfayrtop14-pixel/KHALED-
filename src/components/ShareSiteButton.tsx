import React, {useState} from 'react';
import {Check, Share2} from 'lucide-react';

interface ShareSiteButtonProps {
  compact?: boolean;
}

export function ShareSiteButton({compact = false}: ShareSiteButtonProps) {
  const [sharedState, setSharedState] = useState<'idle' | 'copied' | 'shared'>('idle');

  const handleShare = async () => {
    const shareUrl = window.location.origin || window.location.href;
    const shareData = {
      title: 'TS ملك مجال — استوديو ملصقات واتساب',
      text: 'حوّل أي فيديو بصوت إلى ملصق واتساب متحرك أو ابحث عن ميمز بالذكاء الاصطناعي في موقع TS ملك مجال!',
      url: shareUrl,
    };

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share(shareData);
        setSharedState('shared');
        setTimeout(() => setSharedState('idle'), 2400);
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }

    let copied = false;
    try {
      await navigator.clipboard.writeText(shareUrl);
      copied = true;
    } catch {
      try {
        const tempInput = document.createElement('input');
        tempInput.value = shareUrl;
        document.body.appendChild(tempInput);
        tempInput.select();
        copied = document.execCommand('copy');
        tempInput.remove();
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setSharedState('copied');
      setTimeout(() => setSharedState('idle'), 2400);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleShare()}
      className={`inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#171C28] hover:bg-[#1E2434] text-slate-100 font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
        compact ? 'px-3 py-2 text-xs' : 'px-4 py-2.5 text-xs'
      }`}
    >
      {sharedState === 'idle' ? (
        <>
          <Share2 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>مشاركة الرابط</span>
        </>
      ) : (
        <>
          <Check className="w-3.5 h-3.5 text-teal-400 shrink-0" />
          <span className="text-teal-300">
            {sharedState === 'copied' ? 'تم نسخ الرابط!' : 'تمت المشاركة!'}
          </span>
        </>
      )}
    </button>
  );
}
