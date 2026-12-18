import { useEffect, useState } from 'react';
import { fillMonths, formatCount, formatMonth, textOn } from '../../lib/wrapped.js';

const MUTED = 'text-slate-500 dark:text-slate-400';
const NEUTRAL = '#475569';
// What each line's monthly counts are, by mode (see generate-wrapped.js).
const CTA_MONTHLY = 'Unplanned CTA alerts and bot-flagged (inferred) problems by month';
const MONTHLY_LABELS = {
  train: CTA_MONTHLY,
  bus: CTA_MONTHLY,
  commuter_rail: 'Train runs 15+ minutes late or cancelled, by month',
};

const MODE_LABELS = {
  train: 'Train lines',
  commuter_rail: 'Commuter rail',
  rail: 'Rail lines',
  streetcar: 'Streetcar',
  bus: 'Bus routes',
};

const lineId = (line) => `${line.mode}:${line.key}`;

function initialSelection(lines) {
  const param = new URLSearchParams(window.location.search).get('line');
  return lineId(lines.find((l) => lineId(l) === param || l.key === param) ?? lines[0]);
}

function Monthly({ line }) {
  const months = fillMonths(line.monthly);
  if (months.length === 0) return null;
  const max = Math.max(...months.map((m) => m.count), 0);
  return (
    <figure className="mt-4">
      <figcaption className={`text-xs mb-2 ${MUTED}`}>
        {line.monthly_label ?? MONTHLY_LABELS[line.mode] ?? 'Recorded by month'} (the first and last
        months may be partial)
      </figcaption>
      <ul className="flex items-stretch gap-1 h-32">
        {months.map((m) => (
          <li key={m.month} className="flex-1 min-w-0 flex flex-col items-center">
            <span className="text-[11px] tabular-nums text-slate-700 dark:text-slate-200">
              {formatCount(m.count)}
            </span>
            <span aria-hidden="true" className="flex-1 w-full max-w-8 flex items-end">
              <span
                className="w-full rounded-t-[4px] dark:ring-1 dark:ring-inset dark:ring-white/25"
                style={{
                  height: `${max > 0 ? (m.count / max) * 100 : 0}%`,
                  backgroundColor: line.color ?? NEUTRAL,
                }}
              />
            </span>
            <span className={`text-[11px] ${MUTED}`}>{formatMonth(m.month)}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

export default function LineExplorer({ lines, id = 'explorer', title = 'Your line or route' }) {
  const [selected, setSelected] = useState(() => initialSelection(lines));
  const line = lines.find((l) => lineId(l) === selected) ?? lines[0];
  const modes = [...new Set(lines.map((l) => l.mode))];
  const buses = lines.filter((l) => l.mode === 'bus');
  // Under an agency heading this is a subsection.
  const Heading = id === 'explorer' ? 'h2' : 'h3';

  // Keep the choice in the URL so a particular line's year can be shared.
  useEffect(() => {
    const param = new URLSearchParams(window.location.search).get('line');
    if (!lines.some((l) => lineId(l) === param || l.key === param)) return;
    document.getElementById(id)?.scrollIntoView?.();
  }, [id, lines]);

  function choose(next) {
    setSelected(next);
    const params = new URLSearchParams(window.location.search);
    params.set('line', next);
    window.history.replaceState(null, '', `${window.location.pathname}?${params}`);
  }

  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-4">
      <Heading id={`${id}-title`} className="text-lg font-bold text-slate-800 dark:text-slate-100">
        {title}
      </Heading>
      <div className="mt-3 bg-white dark:bg-gh-surface rounded-lg border border-slate-200 dark:border-gh-border p-4">
        {modes.map((mode) =>
          mode === 'bus' ? (
            <label key={mode} className={`flex items-center gap-2 text-xs ${MUTED}`}>
              {MODE_LABELS.bus}
              <select
                value={line.mode === 'bus' ? selected : ''}
                onChange={(e) => e.target.value && choose(e.target.value)}
                className="min-w-0 flex-1 sm:flex-none rounded-md border border-slate-300 dark:border-gh-border bg-white dark:bg-gh-canvas text-slate-700 dark:text-slate-200 text-sm px-2 py-1.5"
              >
                <option value="">Choose a route…</option>
                {buses.map((b) => (
                  <option key={b.key} value={lineId(b)}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <fieldset key={mode} className="mb-3">
              <legend className={`text-xs mb-1.5 ${MUTED}`}>{MODE_LABELS[mode] ?? mode}</legend>
              <div className="flex flex-wrap gap-1.5">
                {lines
                  .filter((l) => l.mode === mode)
                  .map((l) => {
                    const active = lineId(l) === selected;
                    const color = l.color ?? NEUTRAL;
                    return (
                      <button
                        type="button"
                        key={l.key}
                        aria-pressed={active}
                        onClick={() => choose(lineId(l))}
                        className={`min-h-[28px] px-2.5 py-0.5 rounded-full text-xs font-semibold transition-opacity ${
                          active
                            ? 'ring-2 ring-offset-2 ring-slate-700 dark:ring-slate-200 dark:ring-offset-gh-surface'
                            : 'hover:opacity-80'
                        }`}
                        style={{ backgroundColor: color, color: textOn(color) }}
                      >
                        {l.name}
                      </button>
                    );
                  })}
              </div>
            </fieldset>
          ),
        )}

        <div
          aria-live="polite"
          className="mt-4 pt-4 border-t border-slate-100 dark:border-gh-border"
        >
          <h3 className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
            <span
              aria-hidden="true"
              className="w-3 h-3 rounded-full shrink-0 dark:ring-1 dark:ring-white/40"
              style={{ backgroundColor: line.color ?? NEUTRAL }}
            />
            {line.name}
          </h3>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
            {line.facts.map((fact) => (
              <div key={fact.label}>
                <dt className={`text-xs ${MUTED}`}>{fact.label}</dt>
                <dd className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>
          <Monthly line={line} />
          {line.href && (
            <a
              href={line.href}
              className="inline-block mt-4 text-sm text-blue-600 dark:text-blue-400 hover:underline"
            >
              Full history for {line.name} →
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
