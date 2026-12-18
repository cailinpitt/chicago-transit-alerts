import { useState } from 'react';
import { WRAPPED_YEAR } from '../lib/wrapped.js';

export const DISMISS_KEY = `wrappedBannerDismissed-${WRAPPED_YEAR}`;

// Storage can be blocked, the banner should still show and close.
function wasDismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Homepage pointer to the year in review, gone for good once closed. */
export default function WrappedBanner() {
  const [dismissed, setDismissed] = useState(wasDismissed);
  if (dismissed) return null;

  function dismiss() {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, 'true');
    } catch {
      // Closed for this visit only.
    }
  }

  return (
    <aside
      aria-label={`${WRAPPED_YEAR} Wrapped`}
      className="flex items-center gap-3 rounded-lg border-2 border-blue-500 bg-blue-50 dark:bg-blue-950/40 pl-4 pr-2 py-2"
    >
      <span aria-hidden="true" className="text-2xl">
        🎁
      </span>
      <a href={`/${WRAPPED_YEAR}-wrapped`} className="min-w-0 flex-1 py-1 group">
        <span className="block font-bold text-slate-900 dark:text-slate-50">
          {WRAPPED_YEAR} Wrapped
        </span>
        <span className="block text-sm text-blue-700 dark:text-blue-300 group-hover:underline">
          See the year on CTA and Metra →
        </span>
      </a>
      <button
        type="button"
        onClick={dismiss}
        aria-label={`Dismiss the ${WRAPPED_YEAR} Wrapped banner`}
        className="shrink-0 w-9 h-9 rounded-full text-xl leading-none text-slate-500 dark:text-slate-300 hover:bg-blue-100 dark:hover:bg-blue-900/60"
      >
        ×
      </button>
    </aside>
  );
}
