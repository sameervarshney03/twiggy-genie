import React from "react";

export function BrandLogo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        width={compact ? 28 : 30}
        height={compact ? 28 : 30}
        viewBox="0 0 32 32"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="32" height="32" rx="10" fill="var(--tg-accent)" />
        <path
          d="M8.5 19.5C8.5 15.08 11.86 11.5 16 11.5C20.14 11.5 23.5 15.08 23.5 19.5H8.5Z"
          fill="#FFFFFF"
        />
        <rect x="7" y="21" width="18" height="2.4" rx="1.2" fill="#FFFFFF" />
        <circle cx="16" cy="9" r="1.9" fill="#FFFFFF" />
      </svg>
      <span className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--tg-ink)]">
        Twiggy <span className="text-[var(--tg-accent)]">Genie</span>
      </span>
    </span>
  );
}
