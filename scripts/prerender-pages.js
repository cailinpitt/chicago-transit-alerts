// Prerender per-page HTML stubs and OG images for /line/:id, /route/:id,
// /station/:slug, /calendar, and /stats so social media crawlers get
// page-specific cards instead of the generic homepage one. Same pattern as
// prerender-events.js: emit an HTML stub at <route>/index.html with
// rewritten OG meta, plus og.png next to it. PNGs are signature-cached so
// unchanged pages skip Playwright.
//
// Scope (intentionally bounded — generating 150+ bus routes when only a few
// are ever shared would be wasteful):
//   - All 8 train lines + all 11 Metra lines (stable sets, always rendered)
//   - Bus routes that appear in alerts/observations within the 90-day window
//   - Stations from buildStationIndex (already filtered to >=1 incident)
//   - /calendar (singleton, always rendered)
//   - /stats (singleton, always rendered)
//   - /compare (singleton, always rendered)
//   - /system/trains, /system/buses, and /system/metra (singletons, always rendered)
//   - /stations and /routes (A–Z directory indexes, singletons)
//
// Anything outside the scope falls back to the generic homepage OG card,
// which the SPA shell at the unknown route serves by default.

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildWeekSummary, computeStatsLeaderboards, listWeeks } from '../src/lib/aggregate.js';
import { breadcrumbJsonLd, dayTrail, topLevelTrail, weekTrail } from '../src/lib/breadcrumbs.js';
import { BUS_ROUTE_NAMES } from '../src/lib/busRoutes.js';
import { buildCalendarMonths, maxCountAcrossMonths } from '../src/lib/calendar.js';
import { TRAIN_LINE_ORDER, TRAIN_LINES } from '../src/lib/ctaLines.js';
import {
  chicagoDayIsoUTC,
  chicagoDayUTC,
  formatChicagoDay,
  formatDuration,
  formatWeekRange,
} from '../src/lib/format.js';
import {
  formatRoutesLabel,
  groupIncidentRecords,
  incidentRecords,
  legacyKind,
} from '../src/lib/incidents.js';
import { gateIncidents } from '../src/lib/metraGate.js';
import { METRA_LINE_ORDER, METRA_LINES } from '../src/lib/metraLines.js';
import { buildMetraStationIndex } from '../src/lib/metraStations.js';
import { buildStationIndex } from '../src/lib/stations.js';
import trainStations from '../src/lib/trainStations.json' with { type: 'json' };

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST = resolve(ROOT, 'dist');
const DATA = resolve(DIST, 'data', 'alerts.json');
const DAILY_DATA = resolve(DIST, 'data', 'daily-counts.json');
const SHELL = resolve(DIST, 'index.html');
const LINE_TPL = resolve(__dirname, 'og-line-template.html');
const STATION_TPL = resolve(__dirname, 'og-station-template.html');
const CALENDAR_TPL = resolve(__dirname, 'og-calendar-template.html');
const STATS_TPL = resolve(__dirname, 'og-stats-template.html');
const COMPARE_TPL = resolve(__dirname, 'og-compare-template.html');
const ACCESSIBILITY_TPL = resolve(__dirname, 'og-accessibility-template.html');
const DAY_TPL = resolve(__dirname, 'og-day-template.html');
const WEEK_TPL = resolve(__dirname, 'og-week-template.html');
const SYSTEM_TPL = resolve(__dirname, 'og-system-template.html');
const INDEX_TPL = resolve(__dirname, 'og-index-template.html');
const WRAPPED_TPL = resolve(__dirname, 'og-wrapped-template.html');
const WRAPPED_DATA = resolve(DIST, 'data', 'wrapped-2026.json');
const CACHE = resolve(ROOT, '.og-cache-pages');
const CONCURRENCY = Number(process.env.PRERENDER_CONCURRENCY ?? 6);

const SITE = 'https://chicagotransitalerts.app';
const BUS_ACCENT = { color: '#475569', soft: 'rgba(71, 85, 105, 0.18)', text: '#fff' };

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 90;

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function softColor(hex, alpha = 0.18) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return `rgba(148, 163, 184, ${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

// Mirrors CalendarPage's cellBg — five intensity stops keyed off max. Kept
// inline here (not imported) because the page consumes it as a CSS variable;
// here we want a literal color string for HTML style attributes.
function calendarCellColor(count, maxCount) {
  if (count === 0 || maxCount <= 0) return '#e2e8f0';
  const ratio = count / maxCount;
  if (ratio < 0.2) return 'rgba(100, 116, 139, 0.25)';
  if (ratio < 0.4) return 'rgba(100, 116, 139, 0.45)';
  if (ratio < 0.7) return 'rgba(100, 116, 139, 0.65)';
  if (ratio < 0.9) return 'rgba(100, 116, 139, 0.85)';
  return 'rgb(71, 85, 105)';
}

// Render the 12-month grid as HTML the OG template can drop in. Uses the
// same buildCalendarMonths logic the live page uses, so the share image
// shows the actual data — busy days dark, sparse months mostly empty.
function buildCalendarGridHtml(dailyPayload) {
  const months = buildCalendarMonths(dailyPayload?.days ?? [], {
    monthsBack: 12,
    dataStartTs: dailyPayload?.data_start_ts ?? null,
  });
  const maxCount = maxCountAcrossMonths(months);
  const labelFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    year: 'numeric',
  });
  const rows = months.map((m) => {
    const label = labelFmt.format(new Date(Date.UTC(m.year, m.month - 1, 1)));
    const cells = m.cells
      .map((cell) => {
        if (cell.placeholder || cell.future) return '<div class="cell future"></div>';
        if (cell.noData) return '<div class="cell no-data"></div>';
        const bg = calendarCellColor(cell.count, maxCount);
        return `<div class="cell" style="background:${bg}"></div>`;
      })
      .join('');
    return `<div class="month-row"><div class="month-label">${escHtml(label)}</div>${cells}</div>`;
  });
  return rows.join('');
}

// Render the four-stat leaderboard as HTML for the OG card. Mirrors the
// shape of StatsPage but flattened to two label/value rows per cell.
const STATS_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function statsHour(h) {
  if (h === 0) return '12am';
  if (h === 12) return '12pm';
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}

function buildStatsHtml(leaders) {
  const items = [];
  if (leaders.worstDay) {
    items.push({
      label: 'Worst day',
      value: `${formatChicagoDay(leaders.worstDay.dayUtc)} · ${leaders.worstDay.count} incident${leaders.worstDay.count === 1 ? '' : 's'}`,
    });
  } else {
    items.push({ label: 'Worst day', value: 'Not enough data yet' });
  }
  if (leaders.worstHour) {
    items.push({
      label: 'Worst hour',
      value: `${STATS_DAYS[leaders.worstHour.weekday]} ${statsHour(leaders.worstHour.hour)} · ${leaders.worstHour.count} incident${leaders.worstHour.count === 1 ? '' : 's'}`,
    });
  } else {
    items.push({ label: 'Worst hour', value: 'Not enough data yet' });
  }
  if (leaders.worstStation) {
    items.push({
      label: 'Most-affected station',
      value: `${leaders.worstStation.name} · ${leaders.worstStation.count} incident${leaders.worstStation.count === 1 ? '' : 's'}`,
    });
  } else {
    items.push({ label: 'Most-affected station', value: 'No station data yet' });
  }
  if (leaders.longestIncident) {
    const routes = formatRoutesLabel(leaders.longestIncident.kind, leaders.longestIncident.routes);
    items.push({
      label: 'Longest incident',
      value: `${routes} · ${formatDuration(leaders.longestIncident.durationMs)}`,
    });
  } else {
    items.push({ label: 'Longest incident', value: 'No resolved incidents yet' });
  }
  return items
    .map(
      (it) =>
        `<div class="stat"><p class="stat-eyebrow">${escHtml(it.label)}</p><p class="stat-value">${escHtml(it.value)}</p></div>`,
    )
    .join('');
}

function statsSubtitle(payload) {
  const total = (payload.officialRecords?.length ?? 0) + (payload.detectionRecords?.length ?? 0);
  if (total === 0) return 'Worst days, hours, stations, and longest incidents on record.';
  return `Worst days, hours, stations, and longest incidents — across ${total} record${total === 1 ? '' : 's'}.`;
}

function calendarSubtitle(dailyPayload) {
  let total = 0;
  for (const d of dailyPayload?.days ?? []) {
    total += (d.train_count || 0) + (d.bus_count || 0);
  }
  const span = (dailyPayload?.days ?? []).length;
  if (total === 0) return 'Daily incident heatmap';
  return `${total} incident${total === 1 ? '' : 's'} across ${span} day${span === 1 ? '' : 's'}`;
}

// Headline figures for the /2026-wrapped card, taken from the page's own stories
// (the ones picked for the share thread first).
function buildWrappedStatsHtml(wrapped) {
  const stories = wrapped.sections.flatMap((s) => s.stories);
  // Round-robin across the modes' threads so no one mode fills the card.
  const threads = Object.values(Object.groupBy(wrapped.share ?? [], (s) => s.mode ?? '')).map(
    (list) => list.map((s) => stories.find((st) => st.id === s.story_id)).filter((st) => st?.stat),
  );
  const shared = Array.from({ length: Math.max(0, ...threads.map((t) => t.length)) }, (_, i) =>
    threads.map((t) => t[i]),
  ).flat();
  return [...new Set([...shared, ...stories])]
    .filter((s) => s?.stat)
    .slice(0, 4)
    .map(
      (s) =>
        `<div class="stat"><p class="stat-value">${escHtml(s.stat.value)}</p><p class="stat-label">${escHtml(s.stat.label)}</p></div>`,
    )
    .join('');
}

// Compute which train lines and bus routes currently have an active
// disruption (alert or observation that hasn't resolved). The OG card
// switches into an "Active disruption" variant for those, so a shared
// link surfaces the in-progress state instead of a stale-looking card.
function activeRoutesByKind(payload) {
  const trains = new Set();
  const buses = new Set();
  for (const a of payload.officialRecords ?? []) {
    if (!a.active) continue;
    if (a.kind === 'train') for (const r of a.routes ?? []) trains.add(r);
    else if (a.kind === 'bus') for (const r of a.routes ?? []) buses.add(String(r));
  }
  for (const o of payload.detectionRecords ?? []) {
    if (!o.active || !o.line) continue;
    if (o.kind === 'train') trains.add(o.line);
    else if (o.kind === 'bus') buses.add(String(o.line));
  }
  return { trains, buses };
}

// Build the list of line/route/station "pages" to render. Each item carries
// everything the renderer needs: a stable slug for the cache key and output
// path, the raw input fields, and the kind so we pick the right template.
function planPages(payload, dailyPayload, metraFlat = { alerts: [], observations: [] }) {
  const now = Date.now();
  const cutoff = now - WINDOW_DAYS * DAY_MS;
  const pages = [];
  const { trains: activeTrains, buses: activeBuses } = activeRoutesByKind(payload);

  // Active Metra lines (ungated) — drives the "Active disruption" card variant.
  const activeMetra = new Set();
  for (const a of metraFlat.officialRecords ?? []) {
    if (a.active) for (const r of a.routes ?? []) activeMetra.add(r);
  }
  for (const o of metraFlat.detectionRecords ?? []) {
    if (o.active && o.line) activeMetra.add(o.line);
  }

  // Calendar — singleton page. Always rendered so a fresh deploy never
  // ships without its share card. The grid HTML is computed up front and
  // baked into the signature so a content change re-renders the PNG.
  if (dailyPayload) {
    const gridHtml = buildCalendarGridHtml(dailyPayload);
    const subtitle = calendarSubtitle(dailyPayload);
    pages.push({
      kind: 'calendar',
      slug: 'calendar',
      outDir: resolve(DIST, 'calendar'),
      url: `${SITE}/calendar`,
      path: '/calendar',
      ogTitle: '12-Month Calendar · Chicago Transit Alerts',
      desc: 'A 12-month heatmap of daily CTA service alerts and bot-detected disruptions — archived on chicagotransitalerts.app.',
      subtitle,
      gridHtml,
    });
  }

  // Year in review — only once the generator has written its data file.
  if (existsSync(WRAPPED_DATA)) {
    const wrapped = JSON.parse(readFileSync(WRAPPED_DATA, 'utf8'));
    pages.push({
      kind: 'wrapped',
      slug: '2026-wrapped',
      outDir: resolve(DIST, '2026-wrapped'),
      url: `${SITE}/2026-wrapped`,
      path: '/2026-wrapped',
      ogTitle: `${wrapped.year} Wrapped · Chicago Transit Alerts`,
      desc: `The ${wrapped.year} year in review for CTA and Metra, by line and route: disruptions, outages, and service patterns recorded by chicagotransitalerts.app (unofficial).`,
      statsHtml: buildWrappedStatsHtml(wrapped),
    });
  }

  // Compare — singleton page. Template is fully static (no per-build data
  // baked into the card); we just emit it so /compare gets its own OG image
  // for social sharing instead of the homepage card. Skipped if the template
  // file is missing (defensive — the template ships with the repo).
  if (existsSync(COMPARE_TPL)) {
    pages.push({
      kind: 'compare',
      slug: 'compare',
      outDir: resolve(DIST, 'compare'),
      url: `${SITE}/compare`,
      path: '/compare',
      ogTitle: 'Compare CTA lines · Chicago Transit Alerts',
      desc: 'Side-by-side reliability, signal mix, and resolution time for up to 3 CTA train lines or bus routes — archived on chicagotransitalerts.app.',
      subtitle: '',
    });
  }

  if (existsSync(ACCESSIBILITY_TPL)) {
    pages.push({
      kind: 'accessibility',
      slug: 'accessibility',
      outDir: resolve(DIST, 'accessibility'),
      url: `${SITE}/accessibility`,
      path: '/accessibility',
      ogTitle: 'Accessibility · Chicago Transit Alerts',
      desc: 'CTA and Metra elevator, escalator, entrance, and ADA outage status and recent station accessibility history — archived on chicagotransitalerts.app.',
      subtitle:
        'CTA and Metra elevator, escalator, entrance, and ADA outage status, archived separately from service disruptions.',
    });
  }

  // System-health pages — one card per mode (train / bus). Trains get the
  // 8 brand-color line pills; buses get the top-N most-active route pills,
  // capped so the card never overflows. Both share a single template.
  {
    const trainPills = TRAIN_LINE_ORDER.map((lineId) => {
      const info = TRAIN_LINES[lineId];
      if (!info) return '';
      return `<span class="pill" style="background:${info.color};color:${info.textColor}">${escHtml(info.label)}</span>`;
    }).join('');
    // Bus pill set: generic service-type categories rather than specific
    // route numbers. Naming a handful of routes on the card implied those
    // were the only ones covered — they're not; every route with recent
    // activity gets a row on the page. Categories convey the breadth of
    // the bus network without singling anyone out.
    const BUS_CATEGORIES = ['Local', 'Express', 'Limited', 'Owl service'];
    const busPills = BUS_CATEGORIES.map(
      (label) =>
        `<span class="pill" style="background:#475569;color:#fff">${escHtml(label)}</span>`,
    ).join('');
    // Total bus-route count drives the subtitle. Computed across the same
    // 90-day window the page itself uses, so the card's claim matches what
    // a visitor sees when they arrive.
    const busRoutesInWindow = new Set();
    const cutoffNinety = now - WINDOW_DAYS * DAY_MS;
    for (const a of payload.officialRecords ?? []) {
      if (a.kind !== 'bus' || (a.first_seen_ts ?? 0) < cutoffNinety) continue;
      for (const r of a.routes ?? []) busRoutesInWindow.add(String(r));
    }
    for (const o of payload.detectionRecords ?? []) {
      if (o.kind !== 'bus' || !o.line || (o.ts ?? 0) < cutoffNinety) continue;
      busRoutesInWindow.add(String(o.line));
    }
    const totalBusRoutes = busRoutesInWindow.size;

    pages.push({
      kind: 'system',
      mode: 'train',
      slug: 'system-trains',
      outDir: resolve(DIST, 'system', 'trains'),
      url: `${SITE}/system/trains`,
      path: '/system/trains',
      ogTitle: 'Train system health · Chicago Transit Alerts',
      desc: 'System-wide health for the L: active disruptions, per-line incident counts, disruption hours, and 30-day trends — archived on chicagotransitalerts.app.',
      title: 'Train system health',
      subtitle:
        'All eight L lines at a glance — active disruptions, recent activity, and 30-day disruption time.',
      pillHtml: trainPills,
      // Trains: a wash of the L brand colors across the card, plus a
      // vertical multi-stop bar mirroring the same palette so the card
      // reads as "the L" at a glance.
      bgGradient:
        'linear-gradient(120deg, rgba(198, 12, 48, 0.12) 0%, rgba(249, 70, 28, 0.10) 28%, rgba(0, 161, 222, 0.12) 55%, rgba(82, 35, 152, 0.12) 82%, rgba(0, 155, 58, 0.10) 100%)',
      accentBar:
        'linear-gradient(180deg, #C60C30 0%, #F9461C 18%, #62361B 32%, #009B3A 50%, #00A1DE 68%, #522398 82%, #E27EA6 92%, #F9E300 100%)',
    });
    pages.push({
      kind: 'system',
      mode: 'bus',
      slug: 'system-buses',
      outDir: resolve(DIST, 'system', 'buses'),
      url: `${SITE}/system/buses`,
      path: '/system/buses',
      ogTitle: 'Bus system health · Chicago Transit Alerts',
      desc: 'System-wide health for CTA buses: active disruptions, per-route incident counts, disruption hours, and 30-day trends — archived on chicagotransitalerts.app.',
      title: 'Bus system health',
      subtitle:
        totalBusRoutes > 0
          ? `${totalBusRoutes} bus route${totalBusRoutes === 1 ? '' : 's'} with recent activity — active disruptions, incident counts, and 30-day disruption time.`
          : 'Active disruptions, incident counts, and 30-day disruption time for every bus route on record.',
      pillHtml: busPills,
      // Buses share the muted slate identity used for bus pills on the
      // site itself, with a hint of warmth toward the bottom to keep the
      // card from reading as monochrome.
      bgGradient:
        'linear-gradient(135deg, rgba(71, 85, 105, 0.18) 0%, rgba(100, 116, 139, 0.10) 45%, rgba(249, 115, 22, 0.10) 100%)',
      accentBar: 'linear-gradient(180deg, #334155 0%, #64748b 60%, #f97316 100%)',
    });

    // Metra system card — the 11 lines as compact route-code pills (full names
    // overflow). Palette washes a few Metra brand colors so the card reads as
    // "Metra" at a glance.
    const metraPills = METRA_LINE_ORDER.map((line) => {
      const info = METRA_LINES[line];
      if (!info) return '';
      return `<span class="pill" style="background:${info.color};color:${info.textColor}">${escHtml(line.toUpperCase())}</span>`;
    }).join('');
    pages.push({
      kind: 'system',
      mode: 'metra',
      slug: 'system-metra',
      outDir: resolve(DIST, 'system', 'metra'),
      url: `${SITE}/system/metra`,
      path: '/system/metra',
      ogTitle: 'Metra system health · Chicago Transit Alerts',
      desc: 'System-wide health for Metra commuter rail: active disruptions, per-line cancellations and delays, and 30-day trends — archived on chicagotransitalerts.app.',
      title: 'Metra system health',
      subtitle:
        'Every Metra line at a glance — active disruptions, cancellations, and delays over the last 30 days.',
      pillHtml: metraPills,
      bgGradient:
        'linear-gradient(120deg, rgba(0, 128, 0, 0.12) 0%, rgba(235, 92, 0, 0.10) 30%, rgba(224, 36, 0, 0.10) 55%, rgba(0, 66, 168, 0.12) 80%, rgba(255, 230, 0, 0.10) 100%)',
      accentBar:
        'linear-gradient(180deg, #29C233 0%, #EB5C00 22%, #E02400 42%, #9785BC 60%, #0042A8 78%, #FFE600 100%)',
    });
  }

  // Stats / leaderboards — also a singleton. Reuses the same leaderboard
  // function the live page calls so the share image and the page agree.
  const leaders = computeStatsLeaderboards(
    payload.officialRecords ?? [],
    payload.detectionRecords ?? [],
    {
      now,
      windowDays: WINDOW_DAYS,
    },
  );
  const statsHtml = buildStatsHtml(leaders);
  pages.push({
    kind: 'stats',
    slug: 'stats',
    outDir: resolve(DIST, 'stats'),
    url: `${SITE}/stats`,
    path: '/stats',
    ogTitle: 'Stats · Chicago Transit Alerts',
    desc: 'Worst days, hours, stations, and longest incidents on the CTA — archived on chicagotransitalerts.app.',
    subtitle: statsSubtitle(payload),
    statsHtml,
  });

  // Directory index pages (/stations, /routes) — singletons backed by the
  // static roster, so they always render. They're the canonical A–Z entry
  // points into every station/line/route page, hence their own share cards
  // rather than the generic homepage one. Pills wash the L palette so the card
  // reads as "the whole system".
  const indexTrainPills = TRAIN_LINE_ORDER.map((lineId) => {
    const info = TRAIN_LINES[lineId];
    if (!info) return '';
    return `<span class="pill" style="background:${info.color};color:${info.textColor}">${escHtml(info.label)}</span>`;
  }).join('');
  const busRouteCount = Object.keys(BUS_ROUTE_NAMES).length;
  pages.push({
    kind: 'index',
    slug: 'stations-index',
    outDir: resolve(DIST, 'stations'),
    url: `${SITE}/stations`,
    path: '/stations',
    title: 'All stations',
    ogTitle: 'All stations · Chicago Transit Alerts',
    desc: `A–Z index of all ${trainStations.length} CTA 'L' stations, each linking to its service-alert and disruption history — archived on chicagotransitalerts.app.`,
    subtitle: `Every CTA 'L' station, A–Z — ${trainStations.length} stops across the eight lines, each with its full alert history.`,
    pillHtml: indexTrainPills,
  });
  pages.push({
    kind: 'index',
    slug: 'routes-index',
    outDir: resolve(DIST, 'routes'),
    url: `${SITE}/routes`,
    path: '/routes',
    title: 'All routes',
    ogTitle: 'All routes · Chicago Transit Alerts',
    desc: `Index of every CTA train line and bus route, each linking to its service-alert and disruption history — archived on chicagotransitalerts.app.`,
    subtitle: `Every CTA line and route in one place — 8 train lines and ${busRouteCount} bus routes, each with its full alert history.`,
    pillHtml:
      indexTrainPills +
      ['Local', 'Express', 'Limited', 'Owl service']
        .map(
          (label) =>
            `<span class="pill" style="background:#475569;color:#fff">${escHtml(label)}</span>`,
        )
        .join(''),
  });

  // Train lines: always all of them — small stable set, deserves full coverage.
  for (const lineId of TRAIN_LINE_ORDER) {
    const info = TRAIN_LINES[lineId];
    if (!info) continue;
    const active = activeTrains.has(lineId);
    pages.push({
      kind: 'line',
      slug: `line-${lineId}`,
      outDir: resolve(DIST, 'line', lineId),
      url: `${SITE}/line/${lineId}`,
      path: `/line/${lineId}`,
      feedPath: `/feed/line/${lineId}.xml`,
      label: `${info.label} Line`,
      // Train pill already says "Red Line"; an additional headline would
      // be redundant. Leave the title empty so the template hides it.
      title: '',
      ogTitle: `${info.label} Line · Chicago Transit Alerts`,
      desc: `Service alerts and bot-detected disruptions on the ${info.label} Line — archived on chicagotransitalerts.app.`,
      subtitle: active
        ? 'Active disruption right now — see live status.'
        : 'Service alerts and bot-detected disruptions, archived.',
      accent: { color: info.color, soft: softColor(info.color, 0.22), text: info.textColor },
      active,
    });
  }

  // Metra lines — stable set of 11, always rendered. The pill carries the short
  // route code (UP-N) and the full line name goes in the headline slot, since
  // Metra's full names ("Union Pacific Northwest") are too long for the pill.
  for (const lineId of METRA_LINE_ORDER) {
    const info = METRA_LINES[lineId];
    if (!info) continue;
    const active = activeMetra.has(lineId);
    pages.push({
      kind: 'line',
      slug: `metra-line-${lineId}`,
      outDir: resolve(DIST, 'metra', 'line', lineId),
      url: `${SITE}/metra/line/${lineId}`,
      path: `/metra/line/${lineId}`,
      feedPath: `/feed/metra/line/${lineId}.xml`,
      label: lineId.toUpperCase(),
      crumbLabel: `${info.label} (Metra)`,
      title: info.label,
      ogTitle: `${info.label} · Metra · Chicago Transit Alerts`,
      desc: `Cancellations, delays, and service alerts on the Metra ${info.label} line — archived on chicagotransitalerts.app.`,
      subtitle: active
        ? 'Active disruption right now — see live status.'
        : 'Cancellations, delays, and service alerts, archived.',
      accent: { color: info.color, soft: softColor(info.color, 0.22), text: info.textColor },
      active,
    });
  }

  // Bus routes with at least one incident in the window. Sorted leading-numeric
  // for deterministic build output (helps caching when nothing's changed).
  const busRoutes = new Set();
  for (const o of payload.detectionRecords || []) {
    if (o.kind === 'bus' && o.line && o.ts >= cutoff) busRoutes.add(o.line);
  }
  for (const a of payload.officialRecords || []) {
    if (a.kind !== 'bus' || a.first_seen_ts < cutoff) continue;
    for (const r of a.routes || []) busRoutes.add(r);
  }
  for (const route of [...busRoutes].sort()) {
    const name = BUS_ROUTE_NAMES[route] ?? BUS_ROUTE_NAMES[String(route)];
    // Pill stays compact ("#10") so it doesn't overflow with long CTA route
    // names like "Obama Presidential Center/Museum of Science & Industry".
    // The full name lives in the title slot underneath, where it can wrap
    // and clamp gracefully.
    const ogLabel = name ? `#${route} ${name}` : `#${route}`;
    const active = activeBuses.has(String(route));
    pages.push({
      kind: 'route',
      slug: `route-${route}`,
      outDir: resolve(DIST, 'route', String(route)),
      url: `${SITE}/route/${route}`,
      path: `/route/${route}`,
      feedPath: `/feed/route/${route}.xml`,
      label: `#${route}`,
      title: name ?? '',
      ogTitle: `${ogLabel} · Chicago Transit Alerts`,
      desc: `Service alerts and bot-detected disruptions on the ${ogLabel} bus route — archived on chicagotransitalerts.app.`,
      subtitle: active
        ? 'Active disruption right now — see live status.'
        : 'Service alerts and bot-detected disruptions, archived.',
      accent: BUS_ACCENT,
      active,
    });
  }

  // Day pages — every Chicago calendar day in the rolling window that had at
  // least one incident. Skipped when the merge step yields nothing for that
  // day, so a zero-incident day doesn't claim a share card.
  const DAY_PRERENDER_WINDOW_DAYS = 30;
  const { merged, standaloneAlerts, standaloneObs } = groupIncidentRecords(
    payload.officialRecords ?? [],
    payload.detectionRecords ?? [],
  );
  const daysWithIncidents = new Map(); // dayUtc → { trainLines: Set, busRoutes: Set, count }
  function bumpDay(ts, kind, routes) {
    if (ts == null) return;
    const day = chicagoDayUTC(ts);
    if (day < chicagoDayUTC(now) - (DAY_PRERENDER_WINDOW_DAYS - 1) * DAY_MS) return;
    if (day > chicagoDayUTC(now)) return;
    let entry = daysWithIncidents.get(day);
    if (!entry) {
      entry = { trainLines: new Set(), busRoutes: new Set(), count: 0 };
      daysWithIncidents.set(day, entry);
    }
    entry.count += 1;
    for (const r of routes ?? []) {
      if (kind === 'train') entry.trainLines.add(r);
      else if (kind === 'bus') entry.busRoutes.add(String(r));
    }
  }
  for (const m of merged) bumpDay(m.first_seen_ts, m.kind, m.routes);
  for (const a of standaloneAlerts) bumpDay(a.first_seen_ts, a.kind, a.routes);
  for (const o of standaloneObs) bumpDay(o.first_seen_ts ?? o.ts, o.kind, o.line ? [o.line] : []);

  for (const [dayUtc, entry] of [...daysWithIncidents].sort((a, b) => b[0] - a[0])) {
    const d = new Date(dayUtc);
    const isoDate = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    const pillHtml = [
      ...[...entry.trainLines]
        .map((line) => {
          const info = TRAIN_LINES[line];
          if (!info) return null;
          return `<span class="line-pill" style="background:${info.color};color:${info.textColor}">${escHtml(info.label)}</span>`;
        })
        .filter(Boolean),
      ...[...entry.busRoutes]
        .sort()
        .slice(0, 8)
        .map(
          (route) =>
            `<span class="line-pill" style="background:#475569;color:#fff">#${escHtml(route)}</span>`,
        ),
    ].join('');
    pages.push({
      kind: 'day',
      slug: `day-${isoDate}`,
      outDir: resolve(DIST, 'day', isoDate),
      url: `${SITE}/day/${isoDate}`,
      path: `/day/${isoDate}`,
      dayUtc,
      ogTitle: `${formatChicagoDay(dayUtc)} · Chicago Transit Alerts`,
      desc: `CTA service alerts and bot-detected disruptions on ${formatChicagoDay(dayUtc)} — archived on chicagotransitalerts.app.`,
      title: formatChicagoDay(dayUtc),
      subtitle: `${entry.count} incident${entry.count === 1 ? '' : 's'} across ${entry.trainLines.size + entry.busRoutes.size} line${entry.trainLines.size + entry.busRoutes.size === 1 ? '' : 's'}/route${entry.trainLines.size + entry.busRoutes.size === 1 ? '' : 's'}`,
      pillHtml,
    });
  }

  // Week pages — the /week archive. One card per Sun–Sat week since data
  // start, plus a /week landing card for the current week. Content comes from
  // buildWeekSummary so the card and the live page agree.
  const weeks = listWeeks({ dataStartTs: payload.data_start_ts ?? null, now });
  function weekPillsHtml(summary) {
    return summary.mostAffected
      .slice(0, 8)
      .map((m) => {
        if (m.kind === 'train') {
          const info = TRAIN_LINES[m.id];
          if (!info) return null;
          return `<span class="line-pill" style="background:${info.color};color:${info.textColor}">${escHtml(info.label)}</span>`;
        }
        return `<span class="line-pill" style="background:#475569;color:#fff">#${escHtml(m.id)}</span>`;
      })
      .filter(Boolean)
      .join('');
  }
  for (const weekStartUtc of weeks) {
    const iso = chicagoDayIsoUTC(weekStartUtc);
    const range = formatWeekRange(weekStartUtc, { year: true });
    const summary = buildWeekSummary(
      payload.officialRecords ?? [],
      payload.detectionRecords ?? [],
      weekStartUtc,
      now,
    );
    const subtitle =
      summary.total === 0
        ? 'No incidents started this week'
        : `${summary.total} incident${summary.total === 1 ? '' : 's'} · ${summary.trainCount} train, ${summary.busCount} bus`;
    const desc =
      summary.total === 0
        ? `Service alerts and bot-detected disruptions on the CTA for the week of ${range} (Sunday–Saturday) — archived on chicagotransitalerts.app.`
        : `${summary.total} CTA incident${summary.total === 1 ? '' : 's'} during the week of ${range} (Sunday–Saturday) — ${summary.trainCount} train, ${summary.busCount} bus. Archived on chicagotransitalerts.app.`;
    const common = {
      kind: 'week',
      weekStartUtc,
      title: `Week of ${range}`,
      subtitle,
      pillHtml: weekPillsHtml(summary),
      ogTitle: `Week of ${range} · Chicago Transit Alerts`,
      desc,
    };
    pages.push({
      ...common,
      slug: `week-${iso}`,
      outDir: resolve(DIST, 'week', iso),
      url: `${SITE}/week/${iso}`,
      path: `/week/${iso}`,
    });
    // The most recent week also backs the /week landing page.
    if (weekStartUtc === weeks[0]) {
      pages.push({
        ...common,
        slug: 'week-current',
        outDir: resolve(DIST, 'week'),
        url: `${SITE}/week`,
        path: '/week',
      });
    }
  }

  // Stations from the index (already filtered to >=1 incident in 90d).
  const stationIndex = buildStationIndex(payload.officialRecords, payload.detectionRecords, {
    now,
    windowDays: WINDOW_DAYS,
  });
  for (const [slug, rec] of [...stationIndex].sort((a, b) => a[0].localeCompare(b[0]))) {
    const linePills = rec.lines
      .map((line) => {
        const info = TRAIN_LINES[line];
        if (!info) return null;
        return `<span class="line-pill" style="background:${info.color};color:${info.textColor}">${escHtml(info.label)}</span>`;
      })
      .filter(Boolean)
      .join('');
    pages.push({
      kind: 'station',
      slug: `station-${slug}`,
      outDir: resolve(DIST, 'station', slug),
      url: `${SITE}/station/${slug}`,
      path: `/station/${slug}`,
      stationName: rec.name,
      linePills,
      ogTitle: `${rec.name} · Chicago Transit Alerts`,
      desc: `Service alerts and bot-detected disruptions at ${rec.name} — archived on chicagotransitalerts.app.`,
      subtitle: `Train station · ${rec.count} incident${rec.count === 1 ? '' : 's'} on record (90d)`,
    });
  }

  // Metra stations — same card, built from the Metra incident index (metraFlat,
  // since the CTA payload above has Metra stripped). They live under the
  // /metra/station/ namespace, so applyDisclaimer's path check gives them the
  // Metra disclaimer automatically.
  const metraStationIndex = buildMetraStationIndex(
    metraFlat.officialRecords,
    metraFlat.detectionRecords,
    {
      now,
      windowDays: WINDOW_DAYS,
    },
  );
  for (const [slug, rec] of [...metraStationIndex].sort((a, b) => a[0].localeCompare(b[0]))) {
    const linePills = rec.lines
      .map((line) => {
        const info = METRA_LINES[line];
        if (!info) return null;
        return `<span class="line-pill" style="background:${info.color};color:${info.textColor}">${escHtml(info.label)}</span>`;
      })
      .filter(Boolean)
      .join('');
    pages.push({
      kind: 'station',
      slug: `metra-station-${slug}`,
      outDir: resolve(DIST, 'metra', 'station', slug),
      url: `${SITE}/metra/station/${slug}`,
      path: `/metra/station/${slug}`,
      stationName: rec.name,
      linePills,
      ogTitle: `${rec.name} · Metra · Chicago Transit Alerts`,
      desc: `Metra cancellations, delays, and service alerts at ${rec.name} — archived on chicagotransitalerts.app.`,
      subtitle: `Metra station · ${rec.count} incident${rec.count === 1 ? '' : 's'} on record (90d)`,
    });
  }

  return pages;
}

// Breadcrumb trail for a page kind — mirrors the visible trail each page
// renders via lib/breadcrumbs, so structured data and UI stay in sync.
function trailFor(page) {
  switch (page.kind) {
    case 'day':
      return dayTrail(page.dayUtc);
    case 'week':
      return weekTrail(page.weekStartUtc);
    case 'station':
      return topLevelTrail(page.stationName);
    case 'system':
      return topLevelTrail(page.title);
    case 'calendar':
      return topLevelTrail('Calendar');
    case 'compare':
      return topLevelTrail('Compare');
    case 'accessibility':
      return topLevelTrail('Accessibility');
    case 'stats':
      return topLevelTrail('Stats');
    case 'wrapped':
      return topLevelTrail('2026 Wrapped');
    case 'index':
      return topLevelTrail(page.title);
    case 'line':
    case 'route':
      return topLevelTrail(page.crumbLabel ?? page.label);
    default:
      return null;
  }
}

// JSON-LD <script> tags for a page: a WebPage/CollectionPage node describing
// the page itself (#11) plus a BreadcrumbList trail (#12). Pages that collect
// incidents (line/route/station/day) are CollectionPage; the rest are WebPage.
function structuredDataTags(page, ogTitle, desc) {
  const collection = ['line', 'route', 'station', 'day', 'week', 'index'].includes(page.kind);
  const blocks = [
    {
      '@context': 'https://schema.org',
      '@type': collection ? 'CollectionPage' : 'WebPage',
      '@id': page.url,
      url: page.url,
      name: ogTitle,
      description: desc,
      inLanguage: 'en-US',
      isPartOf: { '@type': 'WebSite', '@id': `${SITE}/#website` },
    },
  ];
  const trail = trailFor(page);
  if (trail) blocks.push(breadcrumbJsonLd(trail, SITE));
  return blocks
    .map(
      (b) =>
        `<script type="application/ld+json">${JSON.stringify(b).replaceAll('<', '\\u003c')}</script>`,
    )
    .join('\n    ');
}

function buildHtmlStub(shell, page) {
  const image = `${page.url}/og.png`;
  const ogTitle = page.ogTitle.slice(0, 200);
  const desc = page.desc.slice(0, 280);
  const ldTags = structuredDataTags(page, ogTitle, desc);
  // Feed autodiscovery: line/route pages advertise their per-line/route Atom
  // feed so readers can subscribe straight from the page. Appended after the
  // canonical link (only for pages that carry a feedPath).
  const feedLink = page.feedPath
    ? `\n    <link rel="alternate" type="application/atom+xml" title="${escAttr(ogTitle)}" href="${escAttr(`${SITE}${page.feedPath}`)}" />`
    : '';
  return shell
    .replace(/<title>[^<]*<\/title>/, `<title>${escHtml(ogTitle)}</title>`)
    .replace(
      /<link rel="canonical"[^>]*>/,
      `<link rel="canonical" href="${escAttr(page.url)}" />${feedLink}`,
    )
    .replace(
      /<meta name="description"[^>]*>/,
      `<meta name="description" content="${escAttr(desc)}" />`,
    )
    .replace(
      /<meta property="og:title"[^>]*>/,
      `<meta property="og:title" content="${escAttr(ogTitle)}" />`,
    )
    .replace(
      /<meta property="og:description"[^>]*>/,
      `<meta property="og:description" content="${escAttr(desc)}" />`,
    )
    .replace(
      /<meta property="og:url"[^>]*>/,
      `<meta property="og:url" content="${escAttr(page.url)}" />`,
    )
    .replace(
      /<meta property="og:image"[^>]*>/g,
      `<meta property="og:image" content="${escAttr(image)}" />`,
    )
    .replace(
      /<meta property="og:image:alt"[^>]*>/,
      `<meta property="og:image:alt" content="${escAttr(ogTitle)}" />`,
    )
    .replace(
      /<meta name="twitter:title"[^>]*>/,
      `<meta name="twitter:title" content="${escAttr(ogTitle)}" />`,
    )
    .replace(
      /<meta name="twitter:description"[^>]*>/,
      `<meta name="twitter:description" content="${escAttr(desc)}" />`,
    )
    .replace(
      /<meta name="twitter:image"[^>]*>/g,
      `<meta name="twitter:image" content="${escAttr(image)}" />`,
    )
    .replace(
      /<meta name="twitter:image:alt"[^>]*>/,
      `<meta name="twitter:image:alt" content="${escAttr(ogTitle)}" />`,
    )
    .replace('</head>', `${ldTags}\n  </head>`);
}

const ACTIVE_RIBBON_HTML =
  '<div class="active-ribbon"><span class="dot"></span>Active disruption</div>';

// Swap the static "…with the CTA" disclaimer to "…with Metra" on Metra cards,
// keeping the shared templates otherwise untouched.
function applyDisclaimer(html, page) {
  if (page.path?.startsWith('/metra/') || page.mode === 'metra') {
    return html.replace('Not affiliated with the CTA', 'Not affiliated with Metra');
  }
  return html;
}

function fillLineTemplate(tpl, page) {
  const html = tpl
    .replaceAll('__ACCENT__', page.accent.color)
    .replaceAll('__ACCENT_SOFT__', page.accent.soft)
    .replaceAll('__ACCENT_TEXT__', page.accent.text)
    .replaceAll('__LABEL__', escHtml(page.label))
    .replaceAll('__TITLE__', escHtml(page.title ?? ''))
    .replaceAll('__SUBTITLE__', escHtml(page.subtitle))
    .replaceAll('__PATH__', escHtml(page.path))
    .replaceAll('__ACTIVE_RIBBON__', page.active ? ACTIVE_RIBBON_HTML : '');
  return applyDisclaimer(html, page);
}

function fillStationTemplate(tpl, page) {
  const html = tpl
    .replaceAll('__STATION_NAME__', escHtml(page.stationName))
    .replaceAll('__LINE_PILLS__', page.linePills)
    .replaceAll('__SUBTITLE__', escHtml(page.subtitle))
    .replaceAll('__PATH__', escHtml(page.path));
  return applyDisclaimer(html, page);
}

function fillCalendarTemplate(tpl, page) {
  return tpl
    .replaceAll('__SUBTITLE__', escHtml(page.subtitle))
    .replaceAll('__GRID__', page.gridHtml);
}

function fillStatsTemplate(tpl, page) {
  return tpl
    .replaceAll('__SUBTITLE__', escHtml(page.subtitle))
    .replaceAll('__STATS__', page.statsHtml);
}

// Compare template is static — no placeholders to fill. The function exists
// for symmetry with the others and to give us a hook if we ever want to
// make the card per-combination later.
function fillCompareTemplate(tpl) {
  return tpl;
}

function fillAccessibilityTemplate(tpl, page) {
  return tpl.replaceAll('__SUBTITLE__', escHtml(page.subtitle));
}

function fillSystemTemplate(tpl, page) {
  const html = tpl
    .replaceAll('__BG_GRADIENT__', page.bgGradient)
    .replaceAll('__ACCENT_BAR__', page.accentBar)
    .replaceAll('__TITLE__', escHtml(page.title))
    .replaceAll('__SUBTITLE__', escHtml(page.subtitle))
    .replaceAll('__PILLS__', page.pillHtml)
    .replaceAll('__PATH__', escHtml(page.path));
  return applyDisclaimer(html, page);
}

// Directory-index card shares the system card's TITLE/SUBTITLE/PILLS/PATH
// slots; the gradient and accent bar are baked into the template.
function fillIndexTemplate(tpl, page) {
  return tpl
    .replaceAll('__TITLE__', escHtml(page.title))
    .replaceAll('__SUBTITLE__', escHtml(page.subtitle))
    .replaceAll('__PILLS__', page.pillHtml)
    .replaceAll('__PATH__', escHtml(page.path));
}

function fillDayTemplate(tpl, page) {
  return tpl
    .replaceAll('__TITLE__', escHtml(page.title))
    .replaceAll('__SUBTITLE__', escHtml(page.subtitle))
    .replaceAll('__PILLS__', page.pillHtml)
    .replaceAll('__PATH__', escHtml(page.path));
}

// Week card shares the day card's TITLE/SUBTITLE/PILLS/PATH slots.
function fillWeekTemplate(tpl, page) {
  return tpl
    .replaceAll('__TITLE__', escHtml(page.title))
    .replaceAll('__SUBTITLE__', escHtml(page.subtitle))
    .replaceAll('__PILLS__', page.pillHtml)
    .replaceAll('__PATH__', escHtml(page.path));
}

function signatureFor(page, templateHash) {
  const h = createHash('sha256');
  // Hash the fields that actually affect the rendered PNG; keep the URL out
  // so identical content under a renamed slug would still cache-hit (it
  // won't happen in practice, but principle: PNG content depends on visual
  // fields only).
  let payload;
  if (page.kind === 'station') {
    payload = {
      kind: 'station',
      name: page.stationName,
      pills: page.linePills,
      sub: page.subtitle,
    };
  } else if (page.kind === 'calendar') {
    payload = { kind: 'calendar', sub: page.subtitle, grid: page.gridHtml };
  } else if (page.kind === 'stats') {
    payload = { kind: 'stats', sub: page.subtitle, stats: page.statsHtml };
  } else if (page.kind === 'wrapped') {
    payload = { kind: 'wrapped', stats: page.statsHtml };
  } else if (page.kind === 'compare') {
    // Static template — content is fully baked in. The template hash
    // (mixed in below) is the only thing that can change the PNG.
    payload = { kind: 'compare' };
  } else if (page.kind === 'accessibility') {
    payload = { kind: 'accessibility', sub: page.subtitle };
  } else if (page.kind === 'index') {
    payload = { kind: 'index', title: page.title, sub: page.subtitle, pills: page.pillHtml };
  } else if (page.kind === 'day') {
    payload = { kind: 'day', title: page.title, sub: page.subtitle, pills: page.pillHtml };
  } else if (page.kind === 'week') {
    payload = { kind: 'week', title: page.title, sub: page.subtitle, pills: page.pillHtml };
  } else if (page.kind === 'system') {
    payload = {
      kind: 'system',
      mode: page.mode,
      title: page.title,
      sub: page.subtitle,
      pills: page.pillHtml,
      bg: page.bgGradient,
      bar: page.accentBar,
    };
  } else {
    payload = {
      kind: page.kind,
      label: page.label,
      title: page.title ?? '',
      accent: page.accent,
      sub: page.subtitle,
      active: !!page.active,
    };
  }
  // The Metra disclaimer swap (applyDisclaimer) changes the rendered PNG without
  // touching any field above, so fold it into the signature to bust the cache.
  if (page.path?.startsWith('/metra/') || page.mode === 'metra') payload.disc = 'metra';
  h.update(JSON.stringify({ ...payload, templateHash }));
  return h.digest('hex');
}

async function renderPng(page, html, outPath) {
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({
    path: outPath,
    type: 'png',
    clip: { x: 0, y: 0, width: 1200, height: 630 },
  });
}

async function workerPool(items, size, worker) {
  const queue = items.slice();
  const runners = Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      if (!item) return;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

async function main() {
  if (!existsSync(DATA)) {
    console.warn(`prerender-pages: ${DATA} missing — skipping`);
    return;
  }
  const raw = JSON.parse(readFileSync(DATA, 'utf8'));
  // The CTA aggregates (stats, calendar, day/week, system trains/buses) read the
  // gated payload — gateIncidents is CTA-only in Node, so Metra is stripped from
  // those cards. Metra's own roster cards (line pages + /system/metra) are driven
  // by this separate ungated slice so they can show the active-disruption variant.
  const allIncidents = raw.incidents || [];
  const metraFlat = incidentRecords(allIncidents.filter((inc) => legacyKind(inc) === 'metra'));
  raw.incidents = gateIncidents(allIncidents);
  const payload = { ...raw, ...incidentRecords(raw.incidents || []) };
  // daily-counts.json is optional — if it's missing (e.g. during a build
  // before the cron has dropped one in), skip the calendar OG card rather
  // than failing the whole step.
  const dailyPayload = existsSync(DAILY_DATA) ? JSON.parse(readFileSync(DAILY_DATA, 'utf8')) : null;
  const shell = readFileSync(SHELL, 'utf8');
  const lineTpl = readFileSync(LINE_TPL, 'utf8');
  const stationTpl = readFileSync(STATION_TPL, 'utf8');
  const calendarTpl = existsSync(CALENDAR_TPL) ? readFileSync(CALENDAR_TPL, 'utf8') : null;
  const statsTpl = existsSync(STATS_TPL) ? readFileSync(STATS_TPL, 'utf8') : null;
  const compareTpl = existsSync(COMPARE_TPL) ? readFileSync(COMPARE_TPL, 'utf8') : null;
  const accessibilityTpl = existsSync(ACCESSIBILITY_TPL)
    ? readFileSync(ACCESSIBILITY_TPL, 'utf8')
    : null;
  // DAY_TPL is required (ships in the repo). Treat like LINE_TPL/STATION_TPL.
  const dayTpl = readFileSync(DAY_TPL, 'utf8');
  const weekTpl = readFileSync(WEEK_TPL, 'utf8');
  const systemTpl = readFileSync(SYSTEM_TPL, 'utf8');
  const indexTpl = readFileSync(INDEX_TPL, 'utf8');
  const wrappedTpl = readFileSync(WRAPPED_TPL, 'utf8');
  const wrappedHash = createHash('sha256').update(wrappedTpl).digest('hex').slice(0, 16);
  const lineHash = createHash('sha256').update(lineTpl).digest('hex').slice(0, 16);
  const stationHash = createHash('sha256').update(stationTpl).digest('hex').slice(0, 16);
  const calendarHash = calendarTpl
    ? createHash('sha256').update(calendarTpl).digest('hex').slice(0, 16)
    : '';
  const statsHash = statsTpl
    ? createHash('sha256').update(statsTpl).digest('hex').slice(0, 16)
    : '';
  const compareHash = compareTpl
    ? createHash('sha256').update(compareTpl).digest('hex').slice(0, 16)
    : '';
  const accessibilityHash = accessibilityTpl
    ? createHash('sha256').update(accessibilityTpl).digest('hex').slice(0, 16)
    : '';
  const dayHash = createHash('sha256').update(dayTpl).digest('hex').slice(0, 16);
  const weekHash = createHash('sha256').update(weekTpl).digest('hex').slice(0, 16);
  const systemHash = createHash('sha256').update(systemTpl).digest('hex').slice(0, 16);
  const indexHash = createHash('sha256').update(indexTpl).digest('hex').slice(0, 16);

  const pages = planPages(payload, dailyPayload, metraFlat);
  if (pages.length === 0) {
    console.log('prerender-pages: nothing to render');
    return;
  }

  mkdirSync(CACHE, { recursive: true });

  const renders = [];
  const seenSlugs = new Set();
  for (const page of pages) {
    seenSlugs.add(page.slug);
    let tplHash;
    if (page.kind === 'station') tplHash = stationHash;
    else if (page.kind === 'calendar') tplHash = calendarHash;
    else if (page.kind === 'stats') tplHash = statsHash;
    else if (page.kind === 'compare') tplHash = compareHash;
    else if (page.kind === 'accessibility') tplHash = accessibilityHash;
    else if (page.kind === 'day') tplHash = dayHash;
    else if (page.kind === 'week') tplHash = weekHash;
    else if (page.kind === 'system') tplHash = systemHash;
    else if (page.kind === 'index') tplHash = indexHash;
    else if (page.kind === 'wrapped') tplHash = wrappedHash;
    else tplHash = lineHash;
    const sig = signatureFor(page, tplHash);

    mkdirSync(page.outDir, { recursive: true });
    writeFileSync(resolve(page.outDir, 'index.html'), buildHtmlStub(shell, page));

    const cacheDir = resolve(CACHE, page.slug);
    const cachedPng = resolve(cacheDir, 'og.png');
    const cachedSig = resolve(cacheDir, 'sig');
    const sigMatches =
      existsSync(cachedPng) && existsSync(cachedSig) && readFileSync(cachedSig, 'utf8') === sig;

    if (sigMatches) {
      copyFileSync(cachedPng, resolve(page.outDir, 'og.png'));
      continue;
    }

    let html;
    if (page.kind === 'station') html = fillStationTemplate(stationTpl, page);
    else if (page.kind === 'calendar') html = fillCalendarTemplate(calendarTpl, page);
    else if (page.kind === 'stats') html = fillStatsTemplate(statsTpl, page);
    else if (page.kind === 'compare') html = fillCompareTemplate(compareTpl);
    else if (page.kind === 'accessibility')
      html = fillAccessibilityTemplate(accessibilityTpl, page);
    else if (page.kind === 'day') html = fillDayTemplate(dayTpl, page);
    else if (page.kind === 'week') html = fillWeekTemplate(weekTpl, page);
    else if (page.kind === 'system') html = fillSystemTemplate(systemTpl, page);
    else if (page.kind === 'index') html = fillIndexTemplate(indexTpl, page);
    else if (page.kind === 'wrapped') html = wrappedTpl.replace('__STATS__', () => page.statsHtml);
    else html = fillLineTemplate(lineTpl, page);
    renders.push({ page, html, cacheDir, cachedPng, cachedSig, sig });
  }

  let rendered = 0;
  const cached = pages.length - renders.length;

  if (renders.length > 0) {
    const browser = await chromium.launch();
    const ctx = await browser.newContext({
      viewport: { width: 1200, height: 630 },
      deviceScaleFactor: 1,
    });
    const playwrightPages = await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, renders.length) }, () => ctx.newPage()),
    );
    let i = 0;
    await workerPool(renders, playwrightPages.length, async (item) => {
      const pw = playwrightPages[i++ % playwrightPages.length];
      const out = resolve(item.page.outDir, 'og.png');
      await renderPng(pw, item.html, out);
      mkdirSync(item.cacheDir, { recursive: true });
      copyFileSync(out, item.cachedPng);
      writeFileSync(item.cachedSig, item.sig);
      rendered++;
    });
    await browser.close();
  }

  // Sweep stale cache entries (e.g. a bus route or station that aged out of
  // the 90-day window since the last build).
  let pruned = 0;
  for (const entry of readdirSync(CACHE)) {
    if (!seenSlugs.has(entry)) {
      rmSync(resolve(CACHE, entry), { recursive: true, force: true });
      pruned++;
    }
  }

  console.log(
    `prerender-pages: ${rendered} rendered, ${cached} cache-hit, ${pruned} pruned (concurrency=${CONCURRENCY})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
