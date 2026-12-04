import { PART_OF_DAY } from './aggregate.js';
import { dataUrl } from './dataSource.js';

// CTA trip cancellations from cancellations.json (published by cta-insights'
// bin/export-cancellations.js): per service day, per line/route, trips CTA
// marked cancelled in its realtime feed vs trips the schedule runs.

// Below this share of the day polled, a day may undercount cancellations.
export const FULL_COVERAGE = 0.95;
const LOOP_LINES = new Set(['brown', 'orange', 'pink', 'purple', 'yellow']);
const DAY_MS = 24 * 60 * 60 * 1000;

let pending = null;

/** Fetch cancellations.json once per page load. */
export function fetchCtaCancellations() {
  pending ??= fetch(dataUrl('cancellations.json'), { cache: 'no-store' })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .catch((e) => {
      pending = null;
      throw e;
    });
  return pending;
}

export const isLoopLine = (line) => LOOP_LINES.has(line);

function chicagoDate(ts) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts));
}

/** "Dec 4" for a YYYY-MM-DD service date. */
export function formatServiceDate(date) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** "3.2%", or "0.4%" / "12%" depending on size. */
export function formatRate(rate) {
  if (rate == null) return '—';
  const pct = rate * 100;
  return `${pct > 0 && pct < 10 ? pct.toFixed(1) : Math.round(pct)}%`;
}

/**
 * Cancellation stats for one CTA line (`kind: 'train'`, full line name) or bus
 * route (`kind: 'bus'`) over the last `windowDays` service days. Null when the
 * payload has nothing for it (route not tracked, or no data yet).
 */
export function computeCtaCancellationStats(
  payload,
  { kind, route, windowDays = 30, now = Date.now() } = {},
) {
  if (!payload?.days?.length || route == null) return null;
  const cutoff = chicagoDate(now - (windowDays - 1) * DAY_MS);
  // The service day runs 3 AM to 3 AM; the current one is still in progress.
  const today = chicagoDate(now - 3 * 60 * 60 * 1000);
  const daily = payload.days
    .filter((d) => d.date >= cutoff)
    .map((d) => {
      const e = d[kind]?.[String(route)];
      return {
        date: d.date,
        cancelled: e?.cancelled ?? 0,
        scheduled: e?.scheduled ?? null,
        rate: e?.scheduled ? (e.cancelled ?? 0) / e.scheduled : null,
        inProgress: d.date === today,
        partial: d.date === today || (d.coverage != null && d.coverage < FULL_COVERAGE),
        byHour: e?.by_hour ?? {},
        tracked: e != null,
      };
    });
  if (!daily.some((d) => d.tracked)) return null;

  // Summary figures use completed service days: today's cancellations so far
  // against its full-day schedule would understate the rate. Until a full day
  // exists (the first day of tracking), report today, labeled as so far.
  const complete = daily.filter((d) => !d.inProgress);
  const soFarToday = complete.length === 0;
  const basis = soFarToday ? daily : complete;
  const cancelled = basis.reduce((a, d) => a + d.cancelled, 0);
  const withSchedule = basis.filter((d) => d.scheduled > 0);
  const scheduled = withSchedule.reduce((a, d) => a + d.scheduled, 0);
  const cancelledOfScheduled = withSchedule.reduce((a, d) => a + d.cancelled, 0);
  const worst = soFarToday
    ? null
    : withSchedule
        .filter((d) => d.cancelled > 0)
        .reduce((w, d) => (!w || d.rate > w.rate ? d : w), null);

  const partCounts = new Map(PART_OF_DAY.map((p) => [p.key, 0]));
  for (const d of basis) {
    for (const [hour, n] of Object.entries(d.byHour)) {
      const part = PART_OF_DAY.find((p) => +hour >= p.lo && +hour <= p.hi);
      if (part) partCounts.set(part.key, partCounts.get(part.key) + n);
    }
  }

  return {
    windowDays: basis.length,
    soFarToday,
    sinceDate: daily[0].date,
    trackingStartDate: payload.data_start_ts != null ? chicagoDate(payload.data_start_ts) : null,
    cancelled,
    scheduled,
    rate: scheduled > 0 ? cancelledOfScheduled / scheduled : null,
    daysWithCancellations: basis.filter((d) => d.cancelled > 0).length,
    worst,
    partialDays: daily.filter((d) => d.partial && !d.inProgress).length,
    daily,
    byPartOfDay: PART_OF_DAY.map((p) => ({
      key: p.key,
      label: p.label,
      range: p.range,
      count: partCounts.get(p.key),
    })),
  };
}
