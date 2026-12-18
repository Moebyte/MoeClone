import React from "react";

/**
 * MoeClone vector icon — matching Moebyte / FlowBar / MoeFlyout / RustSearch's
 * #2563EB / #FFFFFF / #A5F3FC visual system.
 */
export const MoeCloneIcon: React.FC<{ className?: string }> = ({
  className = "h-8 w-8",
}) => (
  <svg
    viewBox="0 0 128 128"
    fill="none"
    className={className}
    aria-label="MoeClone Icon"
  >
    <rect x="4" y="4" width="120" height="120" rx="32" fill="#2563EB" />
    {/* White cloud */}
    <circle cx="44" cy="60" r="16" fill="#FFFFFF" />
    <circle cx="65" cy="47" r="21" fill="#FFFFFF" />
    <circle cx="84" cy="59" r="16" fill="#FFFFFF" />
    <rect x="42" y="54" width="44" height="22" fill="#FFFFFF" />
    {/* Cyan mounted drive bar */}
    <rect x="30" y="84" width="68" height="18" rx="9" fill="#A5F3FC" />
    <circle cx="86" cy="93" r="4" fill="#2563EB" />
  </svg>
);

export const MoeCloneWordmark: React.FC<{ className?: string }> = ({
  className = "text-base",
}) => (
  <span className={`font-extrabold tracking-tight ${className}`}>
    <span className="text-[#172B4D] dark:text-slate-100">Moe</span>
    <span className="text-[#2563EB] dark:text-blue-400">Clone</span>
  </span>
);

export const MoebyteBadge: React.FC<{ compact?: boolean }> = ({
  compact = false,
}) => (
  <div className="inline-flex items-center gap-2">
    <svg
      viewBox="0 0 128 128"
      fill="none"
      className={compact ? "h-5 w-5" : "h-9 w-9"}
      aria-label="Moebyte Brand Icon"
    >
      <rect x="4" y="4" width="120" height="120" rx="32" fill="#2563EB" />
      <path
        d="M64 72 L86 44 C90 39 98 42 98 49 V88"
        stroke="#A5F3FC"
        strokeWidth="18"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M30 88 V49 C30 42 38 39 42 44 L66 74"
        stroke="#FFFFFF"
        strokeWidth="18"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
    <span
      className={`font-extrabold tracking-tight ${compact ? "text-xs" : "text-lg"}`}
    >
      <span className="text-[#172B4D] dark:text-slate-100">Moe</span>
      <span className="text-[#2563EB] dark:text-blue-400">byte</span>
    </span>
  </div>
);
