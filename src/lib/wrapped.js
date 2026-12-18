// Helpers for the /2026-wrapped year-in-review page. The page renders whatever
// public/data/wrapped-2026.json contains (written by scripts/generate-wrapped.js);
// nothing here computes a statistic of its own. The file ships with the site, so
// it's fetched same-origin rather than from the R2 data origin.

export const WRAPPED_YEAR = 2026;
export const WRAPPED_DATA_URL = `/data/wrapped-${WRAPPED_YEAR}.json`;
export const WRAPPED_SCHEMA_VERSION = 1;

export async function loadWrapped() {
  const res = await fetch(WRAPPED_DATA_URL, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data?.schema_version !== WRAPPED_SCHEMA_VERSION) {
    throw new Error(`Unsupported wrapped schema ${data?.schema_version}`);
  }
  return data;
}

const MONTH_NAMES = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/** "2026-04-26" → "Apr 26". Calendar dates, so no time zone math. */
export function formatDay(date) {
  const [, m, d] = String(date).split('-').map(Number);
  return m && d ? `${MONTH_NAMES[m - 1]} ${d}` : String(date);
}

/** "2026-04" → "Apr". */
export function formatMonth(month) {
  return MONTH_NAMES[Number(String(month).slice(5, 7)) - 1] ?? String(month);
}

export function formatCount(n) {
  return Number(n).toLocaleString('en-US');
}

export function formatHour(h) {
  if (h === 0) return '12am';
  if (h === 12) return '12pm';
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}

/**
 * Sort a line's monthly counts and fill months missing *between* its first and
 * last entry with zero. Months outside that span are left out: we can't tell a
 * quiet month from one the archive didn't cover.
 */
export function fillMonths(monthly = []) {
  if (monthly.length === 0) return [];
  const counts = new Map(monthly.map((m) => [m.month, m.count]));
  const keys = [...counts.keys()].sort();
  const out = [];
  let [y, m] = keys[0].split('-').map(Number);
  for (;;) {
    const month = `${y}-${String(m).padStart(2, '0')}`;
    out.push({ month, count: counts.get(month) ?? 0 });
    if (month >= keys[keys.length - 1]) return out;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
}

/**
 * Group calendar days into Sunday-first month grids. A day inside the data's
 * span with no entry has `value: null` (no data), which is distinct from 0.
 */
export function buildMonthGrids(days = []) {
  if (days.length === 0) return [];
  const values = new Map(days.map((d) => [d.date, d.value]));
  const months = [...new Set(days.map((d) => d.date.slice(0, 7)))].sort();
  return months.map((month) => {
    const [y, m] = month.split('-').map(Number);
    const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = Array.from({ length: lead }, (_, i) => ({ key: `pad-${i}`, pad: true }));
    for (let d = 1; d <= length; d++) {
      const date = `${month}-${String(d).padStart(2, '0')}`;
      cells.push({ key: date, date, value: values.get(date) ?? null });
    }
    return { month, cells };
  });
}

/** Single-hue sequential fill, so "more" reads the same in light and dark. */
export function intensity(value, max) {
  if (value == null || value <= 0 || max <= 0) return 'var(--timeline-empty)';
  const alpha = 0.18 + 0.82 * Math.min(value / max, 1);
  return `rgba(37, 99, 235, ${alpha.toFixed(2)})`;
}

/**
 * Where a heatmap's color scale starts. Counts start at zero; measurements that
 * never get near it (minutes per mile) start at their minimum, or every cell
 * would look alike. The legend prints both ends.
 */
export function scaleFloor(values) {
  const min = Math.min(...values);
  return min > Math.max(...values) * 0.3 ? min : 0;
}

/** Heatmap fill between `floor` and `max`. */
export function heatColor(value, floor, max) {
  if (floor === 0) return intensity(value, max);
  return intensity(value - floor + (max - floor) * 0.02, max - floor);
}

/** Black or white, whichever reads better on a `#rrggbb` background. */
export function textOn(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return '#fff';
  const n = Number.parseInt(m[1], 16);
  const lin = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return luminance > 0.3 ? '#000' : '#fff';
}

/**
 * True when values only go one way, i.e. the list is a ranking. A long list
 * that isn't one is a series (speed by hour, say) and reads better as columns.
 */
export function isRanking(items) {
  return (
    items.every((item, i) => i === 0 || item.value <= items[i - 1].value) ||
    items.every((item, i) => i === 0 || item.value >= items[i - 1].value)
  );
}

/** Fill a thread post's `{name}` placeholders. Throws on one it has no value for. */
export function fillTemplate(template, vars = {}) {
  return String(template).replace(/\{(\w+)\}/g, (_, name) => {
    if (vars[name] == null) throw new Error(`no value for {${name}} in "${template}"`);
    return vars[name];
  });
}

/** "Highest: 3am, 14.1 • Lowest: 4pm, 8.5 mph" */
export function hoursNote(values, unit) {
  const max = Math.max(...values);
  const min = Math.min(...values);
  const at = (v) => `${formatHour(values.indexOf(v))}, ${formatCount(v)}`;
  const note = min > 0 ? `Highest: ${at(max)} • Lowest: ${at(min)}` : `Highest: ${at(max)}`;
  if (!unit) return note;
  // The unit follows the last figure, so "1 bunch" stays singular.
  const last = min > 0 ? min : max;
  return `${note} ${last === 1 ? unit.replace(/(ch)es$|s$/, '$1') : unit}`;
}
