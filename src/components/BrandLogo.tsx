import React from 'react';

interface BrandLogoProps {
  size?: 'sm' | 'lg';
  showSubtitle?: boolean;
}

export function BrandLogo({size = 'sm', showSubtitle = false}: BrandLogoProps) {
  const isLarge = size === 'lg';

  return (
    <div
      className={`inline-flex items-center select-none ${
        isLarge ? 'flex-col gap-3 text-center' : 'gap-2.5'
      }`}
    >
      {/* Royal Crest + Soundwave SVG Emblem */}
      <div
        className={`relative flex items-center justify-center rounded-2xl bg-[#11151E] shadow-sm border border-amber-400/40 shrink-0 ${
          isLarge ? 'w-16 h-16' : 'w-9 h-9 rounded-xl'
        }`}
      >
        <svg
          viewBox="0 0 64 64"
          className={isLarge ? 'w-12 h-12' : 'w-7 h-7'}
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="tsGoldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#fde68a" />
              <stop offset="48%" stopColor="#f59e0b" />
              <stop offset="100%" stopColor="#2dd4bf" />
            </linearGradient>
          </defs>

          {/* Crown Peak */}
          <path
            d="M17 20L22 10L32 17L42 10L47 20H17Z"
            fill="url(#tsGoldGrad)"
          />
          {/* Outer Sound Ring */}
          <rect
            x="9"
            y="22"
            width="46"
            height="32"
            rx="9"
            stroke="url(#tsGoldGrad)"
            strokeWidth="2.2"
            fill="#0D1119"
          />
          {/* Crisp TS Monogram */}
          <text
            x="24"
            y="43"
            textAnchor="middle"
            fill="#ffffff"
            fontFamily="Cairo, sans-serif"
            fontWeight="800"
            fontSize="18"
          >
            TS
          </text>
          {/* Animated Soundwave Bars */}
          <rect
            x="40"
            y="34"
            width="3.2"
            height="12"
            rx="1.6"
            fill="#2dd4bf"
            className="ts-wave-bar-1"
          />
          <rect
            x="45.2"
            y="29"
            width="3.2"
            height="17"
            rx="1.6"
            fill="#fbbf24"
            className="ts-wave-bar-2"
          />
          <rect
            x="50.4"
            y="35"
            width="3.2"
            height="11"
            rx="1.6"
            fill="#14b8a6"
            className="ts-wave-bar-3"
          />
        </svg>
      </div>

      {/* Animated Shimmer Wordmark */}
      <div className={isLarge ? 'space-y-1' : 'flex items-baseline gap-1.5'}>
        <span
          className={`font-extrabold tracking-tight ts-brand-shimmer whitespace-nowrap ${
            isLarge ? 'text-3xl sm:text-4xl block' : 'text-lg leading-none'
          }`}
        >
          TS ملك مجال
        </span>
        {showSubtitle && (
          <span className="block text-xs font-medium text-slate-400">
            استوديو الملصقات الناطقة عالي الجودة
          </span>
        )}
      </div>
    </div>
  );
}
