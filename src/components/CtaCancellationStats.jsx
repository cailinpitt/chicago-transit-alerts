import { formatRate, formatServiceDate } from '../lib/ctaCancellations.js';

const CHART_HEIGHT_PX = 64;

function barNote(hasPartial, hasToday) {
  if (hasPartial && hasToday)
    return ' Faded bars are today so far and days the feed wasn’t watched all day, which may undercount.';
  if (hasPartial)
    return ' Faded bars are days the feed wasn’t watched all day, so they may undercount.';
  if (hasToday) return ' The faded bar is today so far.';
  return null;
}

// Per-line / per-route CTA trip cancellations on the CTA line and bus route
// pages, from computeCtaCancellationStats. Counts and shares CTA itself
// published — trips it marked cancelled in its realtime feed — so the copy
// states them plainly; partial-coverage days are marked rather than hidden.
export default function CtaCancellationStats({ stats, loopLine = false }) {
  if (!stats) return null;
  const { daily, worst } = stats;

  const cells = stats.soFarToday
    ? [
        { v: stats.cancelled.toLocaleString(), l: 'trips cancelled by CTA so far today' },
        { v: formatRate(stats.rate), l: 'of today’s scheduled trips' },
      ]
    : [
        { v: stats.cancelled.toLocaleString(), l: 'trips cancelled by CTA' },
        { v: formatRate(stats.rate), l: 'of scheduled trips' },
        {
          v: `${stats.daysWithCancellations} of ${stats.windowDays}`,
          l: 'days with cancellations',
        },
      ];
  if (worst) {
    cells.push({
      v: formatRate(worst.rate),
      l: `worst day (${formatServiceDate(worst.date)}, ${worst.cancelled} of ${worst.scheduled})`,
    });
  }

  const maxRate = daily.reduce((m, d) => (d.rate != null && d.rate > m ? d.rate : m), 0);
  const activeParts = stats.byPartOfDay.filter((p) => p.count > 0);
  const maxPart = activeParts.reduce((m, p) => (p.count > m ? p.count : m), 0);
  const partsTotal = activeParts.reduce((a, p) => a + p.count, 0);
  // Only mention the start of tracking while it's inside the window.
  const trackingStart =
    stats.trackingStartDate && stats.trackingStartDate >= stats.sinceDate
      ? formatServiceDate(stats.trackingStartDate)
      : null;

  return (
    <section>
      <h2 className="text-sm font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-3">
        Trips cancelled ({stats.soFarToday ? 'today so far' : `${stats.windowDays}d`})
      </h2>
      <div className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {cells.map((cell) => (
            <div
              key={cell.l}
              className="rounded-lg border border-slate-200 dark:border-gh-border bg-white dark:bg-gh-surface px-3 py-2"
            >
              <div className="text-base font-semibold text-slate-800 dark:text-slate-100 tabular-nums leading-tight">
                {cell.v}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                {cell.l}
              </div>
            </div>
          ))}
        </div>

        {daily.length > 1 && (
          <div className="bg-white dark:bg-gh-surface rounded-lg border border-slate-200 dark:border-gh-border p-4">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-3">
              Share of scheduled trips cancelled, by day
            </h3>
            <ul
              className="flex items-end gap-0.5 border-b border-slate-200 dark:border-gh-border"
              style={{ height: CHART_HEIGHT_PX }}
              aria-label="Daily share of scheduled trips cancelled"
            >
              {daily.map((d) => {
                const note = d.inProgress ? ' so far today' : d.partial ? ', partly observed' : '';
                const label =
                  d.scheduled > 0
                    ? `${formatServiceDate(d.date)}: ${d.cancelled} of ${d.scheduled} trips cancelled (${formatRate(d.rate)})${note}`
                    : `${formatServiceDate(d.date)}: ${d.cancelled} cancelled${note}`;
                const h =
                  maxRate > 0 && d.rate ? Math.max(4, (d.rate / maxRate) * CHART_HEIGHT_PX) : 0;
                return (
                  <li
                    key={d.date}
                    className="flex-1 h-full flex items-end group"
                    title={label}
                    aria-label={label}
                  >
                    <div
                      className={`w-full rounded-t-[4px] bg-slate-500 dark:bg-slate-400 group-hover:bg-slate-700 dark:group-hover:bg-slate-200 ${
                        d.partial ? 'opacity-40 group-hover:opacity-70' : ''
                      }`}
                      style={{ height: h }}
                    />
                  </li>
                );
              })}
            </ul>
            <div className="flex justify-between text-xs text-slate-400 dark:text-slate-500 mt-1 tabular-nums">
              <span>{formatServiceDate(daily[0].date)}</span>
              <span>{formatServiceDate(daily[daily.length - 1].date)}</span>
            </div>
          </div>
        )}

        {partsTotal >= 3 && (
          <div className="bg-white dark:bg-gh-surface rounded-lg border border-slate-200 dark:border-gh-border p-4">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-3">
              When cancelled trips were scheduled
            </h3>
            <div className="space-y-1.5">
              {activeParts.map((p) => {
                const pct = maxPart > 0 ? (p.count / maxPart) * 100 : 0;
                return (
                  <div key={p.key} className="flex items-center gap-3">
                    <div className="w-32 flex-shrink-0 text-xs text-slate-600 dark:text-slate-300">
                      <span className="capitalize">{p.label}</span>{' '}
                      <span className="text-slate-400 dark:text-slate-500">{p.range}</span>
                    </div>
                    <div className="flex-1 h-4 rounded-sm bg-slate-100 dark:bg-gh-subtle overflow-hidden">
                      <div
                        className="h-full bg-slate-500 dark:bg-slate-400"
                        style={{ width: `${Math.max(pct, 4)}%` }}
                        role="img"
                        aria-label={`${p.label} (${p.range}): ${p.count} cancelled trip${p.count === 1 ? '' : 's'}`}
                      />
                    </div>
                    <div className="w-8 text-right flex-shrink-0 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {p.count}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <p className="text-xs text-slate-500 dark:text-slate-400">
          Trips CTA marked cancelled in its realtime feed, out of the trips its schedule runs.
          {loopLine && ' Each leg of a round trip counts as a trip.'}
          {trackingStart && ` Tracking began ${trackingStart}.`}
          {daily.length > 1 &&
            barNote(
              stats.partialDays > 0,
              daily.some((d) => d.inProgress),
            )}
        </p>
      </div>
    </section>
  );
}
