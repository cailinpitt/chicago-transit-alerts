// Year-in-review data for /2026-wrapped → public/data/wrapped-<year>.json.
//
//   node scripts/fetch-data.js && node scripts/generate-wrapped.js
//   node scripts/generate-wrapped.js --data <dir> --positions <file> --out <file> --year 2026
//
// Reads alerts.json + accessibility.json from public/data, plus the optional
// position-archive stats written by chicago-transit-insights
// (scripts/wrapped/positions-stats.js → scripts/wrapped/positions-<year>.json).
// Bunching comes from two files the insights repo writes into scripts/wrapped/:
// bunching-posts-<year>.json (what the bots posted) and
// bunching-positions-<year>.json (a census of the position archive).
// Thread wording lives in scripts/wrapped/thread-text.json.
// Re-runnable: every number in the output is computed here from those inputs.
//
// Exclusions are the rules in the block below; each one is counted and reported
// in coverage.notes and on stderr.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUS_ROUTE_NAMES } from '../src/lib/busRoutes.js';
import { normalizeTrainLine, TRAIN_LINE_ORDER, TRAIN_LINES } from '../src/lib/ctaLines.js';
import { METRA_LINE_ORDER, METRA_LINES, normalizeMetraLine } from '../src/lib/metraLines.js';
import { fillTemplate } from '../src/lib/wrapped.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TZ = 'America/Chicago';
const THREAD_TEXT = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'wrapped', 'thread-text.json'),
    'utf8',
  ),
);

// The posted totals start May 23, but the biggest list covers every post. These
// earlier ones were checked by hand: the bot's follow-up videos show the buses
// spreading out again, so they weren't parked.
const EARLIER_BIGGEST = {
  bus: [
    {
      date: '2026-05-07',
      ts: 1778162464253,
      route: '66',
      vehicles: 12,
      within: '0.28 mi',
      near: 'Grand & Union',
      url: 'https://bsky.app/profile/ctabusinsights.chicagotransitalerts.app/post/3mlbev2lu2f2a',
    },
    {
      date: '2026-05-18',
      ts: 1779078065226,
      route: '146',
      vehicles: 10,
      within: '808 ft',
      near: 'Soldier Field & Field Museum',
      url: 'https://bsky.app/profile/ctabusinsights.chicagotransitalerts.app/post/3mm3zm3q2hc2s',
    },
  ],
};
const FIRST_BUNCH_POST = '2026-04-17';

// ---------------------------------------------------------------------------
// Exclusion rules
// ---------------------------------------------------------------------------

// R1. Producer bug: a Metra prediction matched to the previous day's timetable
// reads as ~1,440 minutes late. Nothing real in the archive is near 12 hours.
export const MAX_METRA_DELAY_MIN = 720;
// R2. Metra delay threshold the bot records at.
export const MIN_METRA_DELAY_MIN = 15;
// R3. Producer bug: on DST-change days the bot's scheduled times are off by an
// hour (≈60 min phantom delays / "not seen" trains on every line), so its Metra
// detections for those service days are dropped. Computed per year below.
// R4. "Scheduled train not seen running" (inferred cancellation) detections are
// never counted: many of those trains were later reported running late.
// R5. CTA notices whose headline only announces that service is back to normal.
const RESTORATION_RE = /(restored|resuming normal (routing|service))/i;
// R6. Accessibility notices that aren't an elevator outage.
const NOT_AN_OUTAGE_RE = /(back in service|reopens|opens\b|schedules? in effect)/i;
// R7. Days inside a gap between two sightings of the same elevator alert that
// still count as the same outage (the CTA feed drops and re-lists alerts).
const ELEVATOR_MERGE_MS = 24 * 3600_000;

// ---------------------------------------------------------------------------
// Time + small helpers
// ---------------------------------------------------------------------------

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export const chicagoDate = (ts) => dayFmt.format(new Date(ts));
const timeFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  hour: 'numeric',
  minute: '2-digit',
});
const clock = (ts) => timeFmt.format(new Date(ts));
const hourFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  hour: 'numeric',
  hourCycle: 'h23',
});

export function dstDates(year) {
  const offset = (ms) => (Number(hourFmt.format(new Date(ms))) - 18 + 24) % 24;
  const out = [];
  for (let t = Date.UTC(year, 0, 1, 18); t < Date.UTC(year + 1, 0, 1); t += 86400_000) {
    if (offset(t) !== offset(t - 86400_000)) out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const shortDay = (date) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8))}`;
const fmt = (n) => n.toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const top = (map, n = map.size) =>
  [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
const monthly = (dates) => {
  const m = new Map();
  for (const d of dates) bump(m, d.slice(0, 7));
  return [...m].sort().map(([month, count]) => ({ month, count }));
};
const nextDay = (date) =>
  new Date(Date.parse(`${date}T12:00:00Z`) + 86400_000).toISOString().slice(0, 10);

const trainName = (key) => `${TRAIN_LINES[key]?.label ?? key} Line`;
const metraName = (key) => METRA_LINES[key]?.label ?? key;
const busName = (route) =>
  BUS_ROUTE_NAMES[route] ? `#${route} ${BUS_ROUTE_NAMES[route]}` : `#${route}`;

// ---------------------------------------------------------------------------
// Cause wording → category. Only what the agency itself wrote.
// ---------------------------------------------------------------------------

const CTA_CAUSES = [
  ['Raised bridge', /raised bridge|bridge lift/i],
  ['Person on the tracks', /unauthorized person|person on the tracks|trespass/i],
  [
    'Sick rider or medical emergency',
    /sick (customer|rider|passenger)|medical (emergency|assistance)/i,
  ],
  ['Police activity', /police/i],
  ['Fire or fire department', /\bfire\b|smoke/i],
  ['Signals, switches or track', /signal|switch(ing)? problem|track (condition|problem|switch)/i],
  ['Door, mechanical or stalled train', /mechanical|door problem|stalled|equipment/i],
  ['Street blockage', /blockage|collision|crash|water main/i],
];

const METRA_CAUSES = [
  ['Positive train control', /positive train control|\bPTC\b/i],
  ['Person or vehicle struck', /struck|hit by|collision/i],
  ['Mechanical problem', /mechanical|locomotive|equipment|door/i],
  ['Signals, switches or track', /signal|switch|track (condition|problem|defect)|broken rail/i],
  ['Police activity or trespasser', /police|trespass|pedestrian|vandal/i],
  ['Freight or Amtrak traffic', /freight|amtrak|train traffic|interference/i],
  ['Weather', /weather|storm|snow|\bice\b|heat|flood|lightning|tree/i],
  ['Crew availability', /crew/i],
  [
    'Medical emergency',
    /medical (emergency|assistance)|ill passenger|sick (customer|rider|passenger)/i,
  ],
];

// A cause name mid-sentence.
const lowerCause = (cause) => cause.toLowerCase().replace('amtrak', 'Amtrak');

export const classify = (text, table) => table.find(([, re]) => re.test(text))?.[0] ?? null;

const alertsOf = (inc) =>
  inc.official_alerts?.length
    ? inc.official_alerts
    : inc.official_alert
      ? [inc.official_alert]
      : [];
const alertText = (inc) =>
  alertsOf(inc)
    .flatMap((a) => [
      a.headline,
      a.description,
      ...(a.versions ?? []).flatMap((v) => [v.headline, v.description ?? v.short_description]),
    ])
    .filter(Boolean)
    .join(' ');

/** 'planned' | 'unplanned' for an official CTA alert. */
export function ctaAlertKind(inc) {
  const text = alertText(inc);
  const incidentCause = classify(text, CTA_CAUSES);
  if (inc.mode === 'bus') {
    if (incidentCause) return 'unplanned';
    return /reroute|routing change|temporary stop|special event|shuttle/i.test(text)
      ? 'planned'
      : 'unplanned';
  }
  const planned =
    /will operate on the same track|shuttle buses|bus substitution|rerouted to elevated|planned|construction|weekend work|work on building|track maintenance/i.test(
      text,
    );
  return planned && (!incidentCause || /planned .{0,20}work/i.test(text)) ? 'planned' : 'unplanned';
}

// ---------------------------------------------------------------------------
// Metra: one record per scheduled train per day
// ---------------------------------------------------------------------------

export function metraRuns(incidents, year, excluded) {
  const dst = new Set(dstDates(year));
  const runs = new Map();
  const seen = new Set();
  const run = (line, train, date) => {
    const key = `${line}|${train}|${date}`;
    let r = runs.get(key);
    if (!r) {
      r = { line, train, date, lateMin: 0, annulled: false, text: '', ids: [], official: false };
      runs.set(key, r);
    }
    return r;
  };

  for (const inc of incidents) {
    if (inc.agency !== 'metra') continue;
    const line = normalizeMetraLine(inc.routes[0]);
    for (const det of inc.detections ?? []) {
      const train = det.evidence?.train_number;
      const dep = det.lifecycle.onset_ts;
      const date = chicagoDate(dep ?? det.lifecycle.first_seen_ts);
      if (!date.startsWith(`${year}-`)) continue;
      const min = Number(/~(\d+) min late/.exec(det.description ?? '')?.[1]);
      // Checked before the repeat check: a day-shifted row carries the previous
      // day's departure time and would otherwise mask that day's real record.
      if (det.source === 'delay' && min >= MAX_METRA_DELAY_MIN) {
        excluded.dayShift += 1;
        continue;
      }
      const dup = `${line}|${train}|${dep}|${det.source}`;
      if (seen.has(dup)) {
        excluded.duplicate += 1;
        continue;
      }
      seen.add(dup);
      if (dst.has(date)) {
        excluded.dst += 1;
        continue;
      }
      if (det.source === 'cancellation-inferred') {
        excluded.inferred += 1;
        continue;
      }
      if (!train || !line) continue;
      if (det.source === 'cancellation') {
        const r = run(line, train, date);
        r.annulled = true;
        r.depTs ??= dep;
        r.ids.push(inc.id);
        continue;
      }
      if (!(min >= MIN_METRA_DELAY_MIN)) continue;
      const r = run(line, train, date);
      r.lateMin = Math.max(r.lateMin, min);
      r.depTs ??= dep;
      r.dest ??= det.scope?.to_station ?? null;
      r.ids.push(inc.id);
    }

    const train = inc.status?.train_number;
    if (!inc.official_alert || !line || inc.status?.type === 'planned-delay') continue;
    if (!train) continue;
    const date = chicagoDate(inc.status.scheduled_departure_ts ?? inc.lifecycle.first_seen_ts);
    if (!date.startsWith(`${year}-`)) continue;
    const annulled = inc.status.type === 'cancellation';
    // A delay notice alone has no minute figure we apply a threshold to; it only
    // contributes its stated cause to a run the bot also recorded.
    const r = annulled ? run(line, train, date) : runs.get(`${line}|${train}|${date}`);
    if (!r) continue;
    if (annulled) r.annulled = true;
    r.official = true;
    r.text += ` ${alertText(inc)}`;
    r.ids.push(inc.id);
  }

  // Official delay text can appear before the bot's row in the feed order.
  for (const inc of incidents) {
    if (inc.agency !== 'metra' || !inc.official_alert || !inc.status?.train_number) continue;
    const line = normalizeMetraLine(inc.routes[0]);
    const date = chicagoDate(inc.status.scheduled_departure_ts ?? inc.lifecycle.first_seen_ts);
    const r = runs.get(`${line}|${inc.status.train_number}|${date}`);
    if (r && !r.official) {
      r.official = true;
      r.text += ` ${alertText(inc)}`;
    }
  }
  return [...runs.values()];
}

// ---------------------------------------------------------------------------
// Elevators: merge re-listed alerts, name stations from the alert headline
// ---------------------------------------------------------------------------

const LINE_WORDS = /\b(Red|Blue|Brown|Green|Orange|Pink|Purple|Yellow)\b/g;
const LINE_PHRASE =
  /\(([^()]*?) Lines?\)|((?:Red|Blue|Brown|Green|Orange|Pink|Purple|Yellow)) Line/g;

function elevatorLines(text) {
  const found = new Set();
  for (const m of text.matchAll(LINE_PHRASE)) {
    for (const w of (m[1] ?? m[2]).match(LINE_WORDS) ?? []) found.add(w.toLowerCase());
  }
  return found;
}

/**
 * CTA elevator outages, grouped by station. Station names repeat across lines
 * (there are several "Western"s), so two alerts are the same station only when
 * the name matches and their line mentions overlap.
 */
export function ctaElevatorOutages(outages, now) {
  const units = new Map();
  for (const o of outages) {
    if (o.agency !== 'cta') continue;
    const headline = o.headline ?? '';
    if (NOT_AN_OUTAGE_RE.test(headline) || !/elevator/i.test(headline)) continue;
    // The published station field is often a different station named in the
    // description (a destination, usually), so read the name off the headline.
    const name = /Elevators? (?:at )+(.+?)(?:\s*\(|\s+is\b|\s*Temporarily|\s+Out[- ]of|$)/i
      .exec(headline)?.[1]
      ?.replace(/-\s+/g, '-')
      .trim();
    if (!name) continue;
    const lines = elevatorLines(`${headline} ${o.description ?? ''}`);
    const unit = (o.description ?? headline).toLowerCase().replace(/\W+/g, ' ').trim();
    const start = o.lifecycle.first_seen_ts;
    const end = o.lifecycle.restored_ts ?? now;
    if (!units.has(unit)) units.set(unit, []);
    units.get(unit).push({ name, lines, start, end, active: o.lifecycle.active });
  }
  const merged = [];
  for (const spans of units.values()) {
    spans.sort((a, b) => a.start - b.start);
    let cur = null;
    for (const s of spans) {
      if (cur && s.start - cur.end <= ELEVATOR_MERGE_MS) {
        cur.end = Math.max(cur.end, s.end);
        cur.active = cur.active || s.active;
      } else {
        cur = { ...s };
        merged.push(cur);
      }
    }
  }
  const stations = [];
  for (const o of merged) {
    const matches = stations.filter(
      (s) => s.name === o.name && [...o.lines].some((l) => s.lines.has(l)),
    );
    const station = matches.shift() ?? { name: o.name, lines: new Set(), outages: [] };
    if (!station.outages.length) stations.push(station);
    for (const l of o.lines) station.lines.add(l);
    station.outages.push(o);
    for (const other of matches) {
      for (const l of other.lines) station.lines.add(l);
      station.outages.push(...other.outages);
      stations.splice(stations.indexOf(other), 1);
    }
  }
  for (const s of stations) {
    const lines = TRAIN_LINE_ORDER.filter((l) => s.lines.has(l)).map((l) => TRAIN_LINES[l].label);
    s.label = lines.length ? `${s.name} (${lines.join('/')})` : s.name;
    s.downMs = s.outages.reduce((sum, o) => sum + (o.end - o.start), 0);
    for (const o of s.outages) o.station = s.label;
  }
  return stations.sort((a, b) => b.downMs - a.downMs || a.label.localeCompare(b.label));
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

// The published accessibility feed only keeps 180 days, so a run after mid-December
// would lose the start of the year. Merge in the saved copy; live records win.
export function mergeAccessibility(live, saved) {
  if (!saved) return live;
  const byId = new Map([...saved.outages, ...live.outages].map((o) => [o.id, o]));
  return {
    ...live,
    data_start_ts: Math.min(live.data_start_ts ?? Infinity, saved.data_start_ts ?? Infinity),
    outages: [...byId.values()],
  };
}

export function buildWrapped({
  alerts,
  accessibility,
  positions = null,
  bunchPosts = null,
  bunchCensus = null,
  year = 2026,
}) {
  const now = alerts.generated_at ?? Date.now();
  const inYear = (ts) => chicagoDate(ts).startsWith(`${year}-`);
  const incidents = alerts.incidents.filter(
    (i) => i.lifecycle?.first_seen_ts && inYear(i.lifecycle.first_seen_ts),
  );
  const excluded = { dayShift: 0, dst: 0, inferred: 0, duplicate: 0, restoration: 0 };
  const dayOf = (i) => chicagoDate(i.lifecycle.first_seen_ts);

  const from = chicagoDate(alerts.data_start_ts);
  const to = chicagoDate(now) < `${year}-12-31` ? chicagoDate(now) : `${year}-12-31`;

  // ---- CTA ----
  const cta = [];
  for (const inc of incidents) {
    if (inc.agency !== 'cta') continue;
    if (inc.official_alert && RESTORATION_RE.test(inc.official_alert.headline ?? '')) {
      excluded.restoration += 1;
      continue;
    }
    const routes = inc.routes.map((r) => (inc.mode === 'train' ? normalizeTrainLine(r) : r));
    const official = Boolean(inc.official_alert);
    cta.push({
      id: inc.id,
      mode: inc.mode,
      routes,
      date: dayOf(inc),
      ts: inc.lifecycle.first_seen_ts,
      official,
      kind: official ? ctaAlertKind(inc) : 'detected',
      cause: official ? classify(alertText(inc), CTA_CAUSES) : null,
      hours: (inc.lifecycle.duration_ms ?? 0) / 3600_000,
      // Quoted from the alert, minus semicolons (site copy doesn't use them).
      headline: inc.official_alert?.headline?.replaceAll(';', ',') ?? null,
    });
  }
  const unplanned = cta.filter((c) => c.kind === 'unplanned');
  const planned = cta.filter((c) => c.kind === 'planned');
  const detected = cta.filter((c) => c.kind === 'detected');
  const trainUnplanned = unplanned.filter((c) => c.mode === 'train');
  const busUnplanned = unplanned.filter((c) => c.mode === 'bus');

  // ---- Metra ----
  const runs = metraRuns(alerts.incidents, year, excluded);
  const lateRuns = runs.filter((r) => !r.annulled && r.lateMin >= MIN_METRA_DELAY_MIN);
  const annulled = runs.filter((r) => r.annulled);
  const botMetraStart = lateRuns.map((r) => r.date).sort()[0] ?? null;

  // Share of observed Metra trips that were flagged late, over the days that
  // have a complete position archive.
  const posDays = new Set(positions?.metra?.days ?? []);
  for (const d of dstDates(year)) posDays.delete(d);
  const observed = new Map();
  for (const [route, byDay] of Object.entries(positions?.metra?.tripsByLineDay ?? {})) {
    for (const [date, n] of Object.entries(byDay)) {
      if (posDays.has(date)) bump(observed, normalizeMetraLine(route), n);
    }
  }
  const lateInWindow = new Map();
  for (const r of lateRuns) if (posDays.has(r.date)) bump(lateInWindow, r.line);
  const lateShare = [...observed]
    .filter(([, n]) => n >= 200)
    .map(([line, n]) => ({ line, late: lateInWindow.get(line) ?? 0, trips: n }))
    .map((x) => ({ ...x, pct: Math.round((x.late / x.trips) * 1000) / 10 }))
    .sort((a, b) => b.pct - a.pct);

  const byTrain = new Map();
  for (const r of lateRuns) bump(byTrain, `${r.line}|${r.train}`);
  const [topTrain] = top(byTrain, 1);
  const topOfficial = lateRuns.filter(
    (r) => `${r.line}|${r.train}` === topTrain?.[0] && r.official,
  ).length;
  const trainInfo = (key) => {
    const [line, train] = key.split('|');
    const mine = lateRuns.filter((r) => r.line === line && r.train === train && r.depTs);
    const usual = new Map();
    for (const r of mine) bump(usual, `${clock(r.depTs)}|${r.dest ?? ''}`);
    const [dep, dest] = (top(usual, 1)[0]?.[0] ?? '|').split('|');
    return { line, train, dep, dest };
  };
  const trainLabel = (key) => {
    const t = trainInfo(key);
    return `${metraName(t.line)} #${t.train}${t.dep ? ` (${t.dep}${t.dest ? ` to ${t.dest}` : ''})` : ''}`;
  };

  // ---- Elevators ----
  const stations = ctaElevatorOutages(accessibility?.outages ?? [], now);
  const outages = stations.flatMap((s) => s.outages);
  const accStart = accessibility?.data_start_ts ? chicagoDate(accessibility.data_start_ts) : null;
  const days1 = (ms) => Math.round(ms / 86400_000);

  // ---- Stories ----
  // One section per mode, so each mode's thread can link to it (/2026-wrapped#bus).
  // Nothing here adds or ranks across modes.
  const sections = [];
  const section = (id, group, title, intro, stories) => {
    const kept = stories.filter(Boolean);
    if (kept.length) sections.push({ id, group, title, intro, stories: kept });
  };
  const bars = (items) => ({ type: 'bars', items });
  const span = (a, b = to) => `${shortDay(a)} – ${shortDay(b)}`;
  const recorded = span(from);
  const sinceText = botMetraStart ? shortDay(botMetraStart) : shortDay(from);
  const metraSpan = span(botMetraStart ?? from);
  const accSpan = span(accStart ?? from);
  const posSince = positions ? span(positions.from, positions.to) : '';

  const trainByLine = new Map();
  for (const c of trainUnplanned) for (const r of c.routes) bump(trainByLine, r);
  const busByRoute = new Map();
  for (const c of busUnplanned) for (const r of c.routes) bump(busByRoute, r);

  // Causes
  const ctaCauses = new Map();
  for (const c of trainUnplanned) if (c.cause) bump(ctaCauses, c.cause);
  const ctaStated = [...ctaCauses.values()].reduce((a, b) => a + b, 0);
  const busCauses = new Map();
  for (const c of busUnplanned) if (c.cause) bump(busCauses, c.cause);
  const busStated = [...busCauses.values()].reduce((a, b) => a + b, 0);
  const metraCauses = new Map();
  let metraStated = 0;
  const metraOfficial = runs.filter((r) => r.official && (r.annulled || r.lateMin));
  for (const r of metraOfficial) {
    const cause = classify(r.text, METRA_CAUSES);
    if (cause) {
      bump(metraCauses, cause);
      metraStated += 1;
    }
  }
  const bridges = trainUnplanned.filter((c) => c.cause === 'Raised bridge');
  const bridgeDays = [...new Set(bridges.map((c) => c.date))].sort();

  // Worst Metra days, with the most common stated cause that day.
  const dayRuns = new Map();
  for (const r of [...lateRuns, ...annulled]) bump(dayRuns, r.date);
  const roughest = top(dayRuns, 6).map(([date, n]) => {
    const causes = new Map();
    const lines = new Map();
    for (const r of runs) {
      if (r.date !== date || !(r.annulled || r.lateMin)) continue;
      bump(lines, r.line);
      const cause = classify(r.text, METRA_CAUSES);
      if (cause) bump(causes, cause);
    }
    const lead = top(causes, 2)
      .map(([c, k]) => `${lowerCause(c)} (${k})`)
      .join(' and ');
    const [line, lineCount] = top(lines, 1)[0];
    return {
      date,
      label: `${n} trains late or cancelled`,
      detail: `${metraName(line)} had ${lineCount}.${lead ? ` Metra blamed ${lead}.` : ''}`,
      href: `/day/${date}`,
    };
  });

  const longestPlanned = (mode, id, headline, blurb) => {
    const list = planned
      .filter((c) => c.mode === mode && c.hours >= 1)
      .sort((a, b) => b.hours - a.hours)
      .slice(0, 5);
    if (!list.length) return null;
    return {
      id,
      headline,
      blurb,
      period: recorded,
      chart: {
        type: 'timeline',
        items: list.map((c) => ({
          date: c.date,
          label: `${mode === 'bus' ? c.routes.map((r) => `#${r}`).join(', ') : c.routes.map(trainName).join(', ')}: ${c.headline}`,
          detail: `${plural(Math.round(c.hours / 24), 'day')} in the feed`,
          href: `/event/${c.id}`,
        })),
      },
    };
  };

  const calendarDays = [];
  if (botMetraStart) {
    const dst = new Set(dstDates(year));
    for (let d = botMetraStart; d <= to; d = nextDay(d)) {
      // The last day is still in progress.
      if (d !== to && !dst.has(d)) calendarDays.push({ date: d, value: dayRuns.get(d) ?? 0 });
    }
  }
  const alertHours = Array(24).fill(0);
  for (const c of trainUnplanned) alertHours[Number(hourFmt.format(new Date(c.ts)))] += 1;
  const peakHours = alertHours.flatMap((n, h) => (n === Math.max(...alertHours) ? [h] : []));
  const hourLabel = (h) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
  const duration = (min) =>
    min < 60 ? `${min} min` : `${Math.floor(min / 60)} hr ${min % 60} min`;

  const longestOut = [...outages].sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, 6);

  // Position-derived service stats
  const bus = positions?.bus;
  const train = positions?.train;
  const mphItems = (list, colorOf, hrefOf, nameOf) =>
    bars(
      list.map((r) => ({
        label: nameOf(r),
        value: r.mph,
        display: `${r.mph} mph`,
        color: colorOf?.(r),
        href: hrefOf(r),
      })),
    );
  const busItems = (list) =>
    mphItems(
      list,
      null,
      (r) => `/route/${r.route}`,
      (r) => busName(r.route),
    );
  const lineKey = (r) => normalizeTrainLine(r.route);
  const trunk = train?.lines.filter((l) => l.route !== 'y') ?? [];
  const thanksgiving = bus?.holidays.find((h) => h.name === 'Thanksgiving');
  const slowHour = bus ? bus.byHour.indexOf(Math.min(...bus.byHour)) : 0;
  const slowest = bus?.routes[0];
  const fastest = bus?.routes.at(-1);
  const speedNote = 'Includes stops and traffic, weekdays 6am–8pm, from CTA Bus Tracker.';
  const filterNote = 'Only alerts that passed our significance filter are counted.';
  const flagged = (mode) => detected.filter((c) => c.mode === mode).length;
  const plannedCount = (mode) => planned.filter((c) => c.mode === mode).length;
  const totalsBlurb = (mode) =>
    `Planned work and reroutes (${plural(plannedCount(mode), 'alert')}) are counted separately. The bot also flagged ${plural(flagged(mode), 'possible problem')} with no CTA alert.`;

  // ---- Bunching ----
  const hourList = (hours) => hours.map(hourLabel).join(' and ');
  const routeName = (mode, route) =>
    mode === 'bus' ? busName(route) : trainName(normalizeTrainLine(route));
  function bunchStories(mode) {
    // Posted 'L' bunches are left out: the bot counted some old train positions
    // as current, so only the position census is used for trains.
    const posts = mode === 'bus' ? bunchPosts?.bus : null;
    const census = bunchCensus?.[mode];
    const many = mode === 'bus' ? 'buses' : 'trains';
    const word = mode === 'bus' ? 'bus' : '‘L’';
    const href = (route) =>
      mode === 'bus' ? `/route/${route}` : `/line/${normalizeTrainLine(route)}`;
    const postedSpan = posts?.to ? span(posts.from, posts.to) : '';
    const censusSpan = census ? span(census.days[0], census.days.at(-1)) : '';
    const censusPeriod = census ? `${censusSpan} (${census.days.length} days)` : '';
    const stories = [];
    const vars = {};
    const block = 'Bunching';
    const minutes = bunchCensus?.minTogetherMinutes[mode];
    // The minimum length applies to the position census only, never to posts.
    const lasted = `${minutes}+ minutes`;
    const rule = (what, distance, path) =>
      `A bunch here is 2+ ${what} within ${distance} on the same ${path}, heading the same way, for at least ${minutes} minutes.`;
    if (posts?.bunches) {
      stories.push({
        id: `${mode}-bunch-total`,
        block,
        headline: `${mode === 'bus' ? 'Bus' : '‘L’'} bunches we posted`,
        blurb: census
          ? `Posts are single snapshots, with no minimum length. Counting only bunches that lasted ${lasted}, position reports from ${censusSpan} show ${fmt(census.bunches)}.`
          : 'Posts are single snapshots, with no minimum length.',
        period: postedSpan,
        stat: { value: fmt(posts.bunches), label: `separate ${word} bunches posted` },
        caveat: `Each bunch counts once. Posts about the same ${many} within an hour are one bunch.`,
      });
      vars[`${mode}-bunch-total`] = census && {
        posted: fmt(posts.bunches),
        postedSpan,
        census: fmt(census.bunches),
        censusSpan,
        minutes: String(minutes),
      };
      // Every bunch of the top sizes, never an arbitrary pick among ties.
      const earlier = posts.earlier ?? [];
      const biggest = [...earlier, ...posts.biggest].sort(
        (a, b) => b.vehicles - a.vehicles || a.ts - b.ts,
      );
      const biggestSpan = earlier.length ? span(FIRST_BUNCH_POST, posts.to) : postedSpan;
      const sizes = [...new Set(biggest.map((b) => b.vehicles))];
      let shown = biggest.filter((b) => b.vehicles === sizes[0]);
      for (const size of sizes.slice(1)) {
        const more = biggest.filter((b) => b.vehicles >= size);
        if (more.length > 6) break;
        shown = more;
      }
      const first = shown[0];
      stories.push({
        id: `${mode}-bunch-biggest`,
        block,
        headline: `The biggest ${word} bunches we posted`,
        blurb: `Most ${many} seen together in one post.`,
        period: biggestSpan,
        chart: {
          type: 'timeline',
          items: shown.map((b) => ({
            date: b.date,
            label: `${b.vehicles} ${many} on ${mode === 'train' ? 'the ' : ''}${routeName(mode, b.route)}`,
            detail: `${clock(b.ts)} near ${b.near}, ${b.within} end to end`,
            href: b.url,
          })),
        },
      });
      vars[`${mode}-bunch-biggest`] = {
        count: String(first.vehicles),
        route: routeName(mode, first.route),
        near: first.near,
        // Spelled out for the post. Cards keep the short month.
        date: new Date(`${first.date}T12:00:00Z`).toLocaleDateString('en-US', {
          month: 'long',
          day: 'numeric',
          timeZone: 'UTC',
        }),
      };
    }
    if (census?.bunches) {
      const unit = mode === 'bus' ? 'bus-hours' : 'train-hours';
      const rated = census.routes.filter((r) => r.per100Hours != null);
      // Rates that print the same are a tie, and both get named.
      const highest = Math.max(...rated.map((r) => r.per100Hours));
      const busiest = rated.filter((r) => r.per100Hours === highest);
      const busiestNames = busiest.map((r) => routeName(mode, r.route));
      const highestText =
        busiest.length > 1
          ? mode === 'train'
            ? `the ${busiestNames.join(' and the ')} were highest`
            : `${busiestNames.join(' and ')} were highest`
          : `${mode === 'train' ? 'the ' : ''}${busiestNames[0]} was highest`;
      const shown = mode === 'bus' ? census.routes.slice(0, 6) : census.routes;
      const [lead, second] = census.routes;
      // A near tie at the top can swap with a small change of rules, so name both.
      const tied = second && second.bunches >= lead.bunches * 0.95;
      const leaders =
        mode === 'bus'
          ? [lead, ...(tied ? [second] : [])].map((r) => busName(r.route)).join(' and ')
          : `The ${
              tied
                ? `${TRAIN_LINES[normalizeTrainLine(lead.route)].label} and ${routeName(mode, second.route)}s`
                : routeName(mode, lead.route)
            }`;
      stories.push({
        id: `${mode}-bunch-routes`,
        block,
        headline: `${leaders} bunched the most`,
        blurb: `Busier ${mode === 'bus' ? 'routes' : 'lines'} get more chances to bunch. For the amount of service, ${highestText} at ${highest} per 100 ${unit}.`,
        period: censusPeriod,
        chart: bars(
          shown.map((r) => ({
            label: routeName(mode, r.route),
            value: r.bunches,
            display:
              r.per100Hours == null
                ? fmt(r.bunches)
                : `${fmt(r.bunches)} • ${r.per100Hours} per 100 hrs`,
            ...(mode === 'train' && { color: TRAIN_LINES[normalizeTrainLine(r.route)].color }),
            href: href(r.route),
          })),
        ),
        caveat: `Only bunches that lasted ${lasted}, from position reports. “Per 100 hrs” means per 100 ${unit} of service.`,
      });
      vars[`${mode}-bunch-routes`] = {
        censusSpan,
        minutes: String(minutes),
        top: census.routes
          .slice(0, 3)
          .map((r) => `${routeName(mode, r.route)} ${fmt(r.bunches)}`)
          .join(', '),
        // The same three, one per line.
        topList: census.routes
          .slice(0, 3)
          .map((r) => `- ${routeName(mode, r.route)}: ${fmt(r.bunches)}`)
          .join('\n'),
      };
      const most = Math.max(...census.byHour);
      const peak = census.byHour.indexOf(most);
      // A morning and evening rush this close can swap, so name both.
      const peaks = census.byHour
        .map((n, hour) => ({ n, hour }))
        .filter((h) => h.n >= most * 0.95)
        .sort((a, b) => b.n - a.n)
        .slice(0, 2)
        .sort((a, b) => a.hour - b.hour);
      const peakHours =
        peaks.length > 1
          ? `${peaks.map((h) => hourLabel(h.hour)).join(' and ')} hours`
          : `${hourLabel(peak)} hour`;
      stories.push({
        id: `${mode}-bunch-hours`,
        block,
        headline: `${mode === 'bus' ? 'Buses' : '‘L’ trains'} bunched most in the ${peakHours}`,
        blurb: 'Bunches by the hour they started.',
        period: censusPeriod,
        chart: { type: 'hours', values: census.byHour, unit: 'bunches' },
        caveat:
          mode === 'bus' ? rule('buses', '800 ft', 'route') : rule('trains', '2,000 ft', 'line'),
      });
      vars[`${mode}-bunch-hours`] = {
        peakHours,
        peakTimes: peaks.map((h) => hourLabel(h.hour)).join(' and '),
        peakCount: peaks.map((h) => fmt(h.n)).join(' and '),
        censusSpan,
        minutes: String(minutes),
      };
      if (census.longest.length) {
        stories.push({
          id: `${mode}-bunch-longest`,
          block,
          headline: `The longest two ${many} stayed bunched`,
          blurb: `The same two ${many}, never apart for more than 5 minutes.`,
          period: censusPeriod,
          chart: {
            type: 'timeline',
            items: census.longest.slice(0, 5).map((r) => ({
              date: chicagoDate(r.ts),
              label: `${routeName(mode, r.route)}: ${duration(r.minutes)}`,
              detail: `${mode === 'bus' ? 'Buses' : 'Runs'} ${r.numbers.map((n) => `#${n}`).join(' and ')}, from ${clock(r.ts)}${r.near ? ` near ${r.near}` : ''}`,
              href: `/day/${chicagoDate(r.ts)}`,
            })),
          },
        });
      }
    }
    return { stories, vars };
  }
  const bunching = { train: bunchStories('train'), bus: bunchStories('bus') };

  section('train', 'CTA', '‘L’ trains', 'Bunching, alerts, speeds and elevators.', [
    ...bunching.train.stories,
    trainUnplanned.length && {
      id: 'cta-train-total',
      headline: 'Unplanned CTA alerts on the ‘L’',
      blurb: totalsBlurb('train'),
      period: recorded,
      stat: { value: fmt(trainUnplanned.length), label: 'unplanned ‘L’ alerts in this archive' },
      caveat: filterNote,
    },
    trainByLine.size && {
      id: 'cta-train-alerts-by-line',
      headline: `The ${trainName(top(trainByLine, 1)[0][0])} had the most unplanned alerts`,
      blurb:
        'An alert covering several lines counts for each. Red and Blue also run the most trains.',
      period: recorded,
      chart: bars(
        top(trainByLine).map(([line, n]) => ({
          label: trainName(line),
          value: n,
          color: TRAIN_LINES[line]?.color,
          href: `/line/${line}`,
        })),
      ),
    },
    ctaStated && {
      id: 'cta-causes',
      headline: `${top(ctaCauses, 1)[0][0]} was CTA’s top reason for ‘L’ trouble`,
      blurb: `${fmt(ctaStated)} of ${fmt(trainUnplanned.length)} unplanned alerts named a cause we could sort.`,
      period: recorded,
      chart: bars(top(ctaCauses).map(([label, value]) => ({ label, value }))),
      caveat: 'Sorted by the wording of each CTA alert, one cause each.',
    },
    bridges.length && {
      id: 'bridge-lifts',
      headline: "Raised river bridges showed up in 'L' delay alerts",
      blurb: `CTA alerts that blamed a raised river bridge, over ${bridgeDays.length} days.`,
      period: recorded,
      stat: { value: String(bridges.length), label: "'L' alerts that blamed a raised bridge" },
      chart: {
        type: 'timeline',
        items: bridgeDays.map((date) => {
          const n = bridges.filter((b) => b.date === date).length;
          return { date, label: plural(n, 'bridge alert'), href: `/day/${date}` };
        }),
      },
    },
    trainUnplanned.length && {
      id: 'cta-alert-hours',
      headline: `Unplanned ‘L’ alerts peaked in the ${hourList(peakHours)} hour${peakHours.length > 1 ? 's' : ''}`,
      blurb: 'The hour each alert first showed up.',
      period: recorded,
      chart: { type: 'hours', values: alertHours, unit: 'alerts' },
    },
    train && {
      id: 'train-speeds',
      headline: `The ${trainName(lineKey(trunk.at(-1)))} moved fastest, the ${trainName(lineKey(trunk[0]))} slowest`,
      blurb: 'Weekdays 6am–8pm with station stops. The short Yellow Line shuttle is left out.',
      period: posSince,
      chart: mphItems(
        [...trunk].reverse(),
        (r) => TRAIN_LINES[lineKey(r)]?.color,
        (r) => `/line/${lineKey(r)}`,
        (r) => trainName(lineKey(r)),
      ),
      caveat: 'Measured in straight lines between positions, so curves read a bit short.',
    },
    longestPlanned(
      'train',
      'train-planned-longest',
      'The longest planned ‘L’ changes',
      'Scheduled work like bus substitutions, not disruptions.',
    ),
    stations.length && {
      id: 'elevator-stations',
      headline: `${stations[0].label} had the most elevator downtime`,
      blurb: `Days with an elevator alert up, all elevators added together. ${fmt(outages.length)} CTA outages in all.`,
      period: accSpan,
      chart: bars(
        stations.slice(0, 8).map((s) => ({
          label: s.label,
          value: days1(s.downMs),
          display: `${plural(days1(s.downMs), 'day')} · ${plural(s.outages.length, 'outage')}`,
        })),
      ),
      caveat: 'CTA only, timed from when we saw each alert.',
    },
    longestOut.length && {
      id: 'elevator-longest',
      headline: `The longest elevator outage ran ${days1(longestOut[0].end - longestOut[0].start)} days`,
      blurb: 'CTA only. An alert that drops and comes back within a day counts once.',
      period: accSpan,
      chart: {
        type: 'timeline',
        items: longestOut.map((o) => ({
          date: chicagoDate(o.start),
          label: o.station,
          detail: `${days1(o.end - o.start)} days${o.active ? ', still listed' : ''}`,
          href: '/accessibility',
        })),
      },
    },
  ]);

  section('bus', 'CTA', 'Buses', 'Bunching, speeds and alerts.', [
    ...bunching.bus.stories,
    bus && {
      id: 'bus-slowest',
      headline: `${busName(slowest.route)} was the slowest bus route`,
      blurb: `All routes averaged ${bus.systemMph} mph.`,
      period: posSince,
      chart: busItems(bus.routes.slice(0, 8)),
      caveat: speedNote,
    },
    bus && {
      id: 'bus-fastest',
      headline:
        fastest.mph >= 2 * slowest.mph
          ? 'The fastest bus route moved over twice as fast as the slowest'
          : 'The fastest bus routes',
      blurb: `${busName(fastest.route)} averaged ${fastest.mph} mph, ${busName(slowest.route)} ${slowest.mph} mph. ${bus.routes.length} routes ranked.`,
      period: posSince,
      chart: busItems(bus.routes.slice(-8).reverse()),
      caveat: speedNote,
    },
    bus && {
      id: 'bus-speed-by-hour',
      headline: `Weekday buses were slowest in the ${hourLabel(slowHour)} hour`,
      blurb: 'Average bus speed by hour, with stops and traffic.',
      period: posSince,
      chart: { type: 'hours', values: bus.byHour, unit: 'mph' },
      caveat: 'All routes, weekdays, no holidays.',
    },
    bus && {
      id: 'bus-week-heatmap',
      headline: 'When the bus crawls',
      blurb: 'Minutes for the average bus to go one mile. Darker is slower.',
      period: posSince,
      chart: {
        type: 'heatmap',
        rows: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        values: bus.heatmap.map((row) =>
          row.map((mph) => (mph ? Math.round((60 / mph) * 10) / 10 : 0)),
        ),
      },
      caveat: 'All routes, no holidays.',
    },
    thanksgiving && {
      id: 'thanksgiving',
      headline: 'Buses moved faster on Thanksgiving',
      blurb: `${thanksgiving.mph} mph vs ${thanksgiving.typicalMph} mph on a usual Thursday, with about ${fmt(thanksgiving.peakBuses)} buses out at peak instead of ${fmt(thanksgiving.typicalPeakBuses)}.`,
      period: posSince,
      stat: {
        value: `+${thanksgiving.pctFaster}%`,
        label: 'Thanksgiving bus speed vs. a usual Thursday',
      },
      link: { href: `/day/${thanksgiving.date}`, label: 'Thanksgiving in the archive' },
    },
    bus && {
      id: 'buses-on-road',
      headline: `About ${fmt(Math.max(...bus.onRoadWorkday))} buses are out at the weekday peak`,
      blurb: 'Typical number of buses out each weekday hour.',
      period: posSince,
      chart: { type: 'hours', values: bus.onRoadWorkday, unit: 'buses' },
    },
    busUnplanned.length && {
      id: 'cta-bus-total',
      headline: 'Unplanned CTA alerts for buses',
      blurb: totalsBlurb('bus'),
      period: recorded,
      stat: { value: fmt(busUnplanned.length), label: 'unplanned bus alerts in this archive' },
      caveat: filterNote,
    },
    busStated && {
      id: 'bus-causes',
      headline: `${top(busCauses, 1)[0][0]} was the most common reason CTA gave for unplanned bus alerts`,
      blurb: `${fmt(busStated)} of ${fmt(busUnplanned.length)} unplanned bus alerts named a cause we could sort, mostly detours.`,
      period: recorded,
      chart: bars(top(busCauses).map(([label, value]) => ({ label, value }))),
      caveat: `One cause per alert. ${filterNote}`,
    },
    busByRoute.size && {
      id: 'cta-bus-alerts-by-route',
      headline: `${busName(top(busByRoute, 1)[0][0])} had the most unplanned bus alerts`,
      blurb: 'Surprise reroutes and disruptions, like blocked streets or police and fire activity.',
      period: recorded,
      chart: bars(
        top(busByRoute, 8).map(([route, n]) => ({
          label: busName(route),
          value: n,
          href: `/route/${route}`,
        })),
      ),
      caveat: 'An alert covering several routes counts for each.',
    },
    longestPlanned(
      'bus',
      'planned-longest',
      'The longest planned bus reroutes',
      'Scheduled reroutes, not disruptions.',
    ),
  ]);

  section('metra', 'Metra', 'Metra', `Counted per scheduled train per day since ${sinceText}.`, [
    lateRuns.length && {
      id: 'metra-late-total',
      headline: 'How often Metra trains ran 15 or more minutes late',
      blurb: `Counted once per train per day. Another ${plural(annulled.length, 'run')} ${annulled.length === 1 ? 'was' : 'were'} cancelled or cut short.`,
      period: metraSpan,
      stat: { value: fmt(lateRuns.length), label: 'late Metra train runs' },
      caveat: 'Our estimate from Metra’s live predictions, not an official on-time figure.',
    },
    lateShare.length >= 5 && {
      id: 'metra-late-share',
      headline: `${metraName(lateShare[0].line)} had the highest share of late trains: ${lateShare[0].pct}%`,
      blurb: `Share of runs 15+ minutes late. ${metraName(lateShare.at(-1).line)} was lowest at ${lateShare.at(-1).pct}%.`,
      period: posSince,
      chart: bars(
        lateShare.map((x) => ({
          label: metraName(x.line),
          value: x.pct,
          display: `${x.pct}% (${fmt(x.late)} of ${fmt(x.trips)})`,
          color: METRA_LINES[x.line]?.color,
          href: `/metra/line/${x.line}`,
        })),
      ),
      caveat: 'Only trains that showed up in the position data are counted.',
    },
    topTrain && {
      id: 'metra-repeat-late',
      headline: `${trainLabel(topTrain[0])} ran late on ${topTrain[1]} days`,
      blurb: `Trains most often 15+ minutes late. Metra posted an alert about the top one on ${topOfficial} of those days.`,
      period: metraSpan,
      chart: bars(
        top(byTrain, 8).map(([key, n]) => ({
          label: trainLabel(key),
          value: n,
          display: plural(n, 'day'),
          color: METRA_LINES[key.split('|')[0]]?.color,
          href: `/metra/line/${key.split('|')[0]}`,
        })),
      ),
      caveat: 'Days late, not a share of days it ran. Times are the usual departure.',
    },
    metraStated && {
      id: 'metra-causes',
      headline: `${top(metraCauses, 1)[0][0]} led Metra's stated causes`,
      blurb: `${fmt(metraStated)} late or cancelled runs had a Metra alert naming a cause.`,
      period: metraSpan,
      chart: bars(
        top(metraCauses, 7).map(([label, value]) => ({
          label,
          value,
          display: plural(value, 'train run'),
        })),
      ),
      caveat: 'Only runs with a Metra alert. One incident can hit many trains.',
    },
    roughest.length && {
      id: 'metra-roughest-days',
      headline: `${shortDay(roughest[0].date)} was Metra's roughest recorded day`,
      blurb: 'Days with the most train runs cancelled or 15+ minutes late.',
      period: metraSpan,
      chart: { type: 'timeline', items: roughest },
      caveat: 'Daylight saving change days are left out, our delay math had a bug on them.',
    },
    calendarDays.length && {
      id: 'metra-calendar',
      headline: 'Every day of late and cancelled Metra trains',
      blurb: 'Train runs cancelled or 15+ minutes late, per day.',
      period: metraSpan,
      chart: { type: 'calendar', days: calendarDays },
      caveat: 'Daylight saving change days show as no data.',
    },
  ]);

  // ---- Per line / route ----
  const lines = [];
  const fact = (label, value) => ({ label, value: String(value) });
  const ctaLine = (key, mode) => {
    const mine = cta.filter((c) => c.mode === mode && c.routes.includes(key));
    const speed =
      mode === 'train'
        ? train?.lines.find((l) => normalizeTrainLine(l.route) === key)
        : bus?.routes.find((r) => r.route === key);
    if (!mine.length && !speed) return;
    const causes = new Map();
    for (const c of mine) if (c.kind === 'unplanned' && c.cause) bump(causes, c.cause);
    const facts = [
      fact('Unplanned CTA alerts', fmt(mine.filter((c) => c.kind === 'unplanned').length)),
      fact('Planned-change alerts', fmt(mine.filter((c) => c.kind === 'planned').length)),
      fact('Bot-flagged (inferred)', fmt(mine.filter((c) => c.kind === 'detected').length)),
    ];
    if (speed) facts.push(fact('Weekday daytime speed', `${speed.mph} mph`));
    if (causes.size) facts.push(fact('Most common stated cause', top(causes, 1)[0][0]));
    const census = bunchCensus?.[mode];
    const bunched = census?.routes.find((r) =>
      mode === 'train' ? normalizeTrainLine(r.route) === key : r.route === key,
    );
    if (bunched) {
      const since = `since ${shortDay(census.days[0])}`;
      facts.push(
        fact(
          `Bunches of ${bunchCensus.minTogetherMinutes[mode]}+ minutes ${since}`,
          fmt(bunched.bunches),
        ),
      );
    }
    lines.push({
      key,
      name: mode === 'train' ? trainName(key) : busName(key),
      mode,
      group: 'CTA',
      ...(mode === 'train' && { color: TRAIN_LINES[key].color }),
      facts,
      monthly: monthly(mine.filter((c) => c.kind !== 'planned').map((c) => c.date)),
      href: `/${mode === 'train' ? 'line' : 'route'}/${key}`,
    });
  };
  for (const key of TRAIN_LINE_ORDER) ctaLine(key, 'train');
  for (const key of METRA_LINE_ORDER) {
    const mine = runs.filter((r) => r.line === key && (r.annulled || r.lateMin));
    if (!mine.length) continue;
    const share = lateShare.find((x) => x.line === key);
    const worst = top(new Map([...byTrain].filter(([k]) => k.startsWith(`${key}|`))), 1)[0];
    const causes = new Map();
    for (const r of mine) {
      const cause = classify(r.text, METRA_CAUSES);
      if (cause) bump(causes, cause);
    }
    const facts = [
      fact('Train runs 15+ min late', fmt(mine.filter((r) => !r.annulled).length)),
      fact('Cancelled or cut short', fmt(mine.filter((r) => r.annulled).length)),
    ];
    if (share) facts.push(fact(`Share late since ${shortDay(positions.from)}`, `${share.pct}%`));
    if (worst) {
      facts.push(fact('Most often late', `#${worst[0].split('|')[1]}, ${plural(worst[1], 'day')}`));
    }
    if (causes.size) facts.push(fact('Most common stated cause', top(causes, 1)[0][0]));
    lines.push({
      key,
      name: metraName(key),
      mode: 'commuter_rail',
      group: 'Metra',
      color: METRA_LINES[key].color,
      facts,
      monthly: monthly(mine.map((r) => r.date)),
      href: `/metra/line/${key}`,
    });
  }
  const busKeys = new Set(cta.filter((c) => c.mode === 'bus').flatMap((c) => c.routes));
  for (const r of bus?.routes ?? []) busKeys.add(r.route);
  for (const key of [...busKeys].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    ctaLine(key, 'bus');
  }

  // ---- Share posts ----
  // One thread per mode, posted by that mode's bot, in this order. The wording is
  // in scripts/wrapped/thread-text.json, only the numbers are worked out here.
  const stories = new Map(sections.flatMap((s) => s.stories).map((s) => [s.id, s]));
  const share = [];
  const add = (mode, id, vars, alt, extra) => {
    const template = THREAD_TEXT[mode]?.[id];
    if (!template) throw new Error(`thread-text.json has no ${mode}.${id}`);
    share.push({ mode, story_id: id, vars, text: fillTemplate(template, vars), alt, ...extra });
  };
  const post = (mode, id, vars, alt) => {
    if (stories.has(id)) add(mode, id, vars(), alt());
  };
  // The opening post of each thread has its own title card, not a story.
  const intro = (mode, name, start = from) => {
    if (!sections.some((s) => s.id === mode)) return;
    add(
      mode,
      'intro',
      {},
      `${name}, ${year} Wrapped, covering ${shortDay(start)} to ${shortDay(to)}. An unofficial archive at chicagotransitalerts.app.`,
      { from: start },
    );
  };
  const barAlt = (id, lead, n = 5) =>
    `${lead}. ${stories
      .get(id)
      .chart.items.slice(0, n)
      .map((i) => `${i.label}: ${i.display ?? fmt(i.value)}`)
      .join(', ')}.`;
  const timelineAlt = (id, lead) =>
    `${lead}. ${stories
      .get(id)
      .chart.items.slice(0, 3)
      .map((i) => `${shortDay(i.date)}: ${i.label}`)
      .join(', ')}.`;
  const causeList = (map, n = 3) =>
    top(map, n)
      .map(([c, k]) => `${lowerCause(c)} (${k})`)
      .join(', ');
  const bunchPostsFor = (mode) => {
    const { vars } = bunching[mode];
    const total = vars[`${mode}-bunch-total`];
    if (total) {
      post(
        mode,
        `${mode}-bunch-total`,
        () => total,
        () =>
          `${total.posted} separate bunches posted from ${total.postedSpan}, and ${total.census} that lasted ${total.minutes}+ minutes in position data from ${total.censusSpan}.`,
      );
    }
    post(
      mode,
      `${mode}-bunch-biggest`,
      () => vars[`${mode}-bunch-biggest`],
      () => timelineAlt(`${mode}-bunch-biggest`, 'The biggest bunches posted'),
    );
    post(
      mode,
      `${mode}-bunch-routes`,
      () => vars[`${mode}-bunch-routes`],
      () =>
        barAlt(
          `${mode}-bunch-routes`,
          `Bar chart of the most bunched ${mode === 'bus' ? 'routes' : 'lines'}`,
          8,
        ),
    );
    const hours = vars[`${mode}-bunch-hours`];
    post(
      mode,
      `${mode}-bunch-hours`,
      () => hours,
      () =>
        `Column chart of bunches by hour of day, highest in the ${hours.peakHours} with ${hours.peakCount}.`,
    );
  };

  // CTA 'L'
  intro('train', 'CTA ‘L’ trains');
  bunchPostsFor('train');
  post(
    'train',
    'train-speeds',
    () => ({
      fastLine: trainName(lineKey(trunk.at(-1))),
      fastMph: String(trunk.at(-1).mph),
      slowLine: trainName(lineKey(trunk[0])),
      slowMph: String(trunk[0].mph),
    }),
    () => barAlt('train-speeds', 'Bar chart of average speed by ‘L’ line', 8),
  );
  post(
    'train',
    'cta-causes',
    () => ({ causes: causeList(ctaCauses) }),
    () => barAlt('cta-causes', 'Bar chart of causes named in CTA ‘L’ alerts', 8),
  );
  post(
    'train',
    'elevator-stations',
    () => ({
      station: stations[0].label,
      days: String(days1(stations[0].downMs)),
      since: shortDay(accStart ?? from),
    }),
    () => barAlt('elevator-stations', 'Bar chart of stations with the most elevator downtime'),
  );

  // CTA bus
  intro('bus', 'CTA buses');
  bunchPostsFor('bus');
  post(
    'bus',
    'bus-slowest',
    () => ({ route: busName(slowest.route), mph: String(slowest.mph) }),
    () => barAlt('bus-slowest', 'Bar chart of the slowest bus routes'),
  );
  post(
    'bus',
    'thanksgiving',
    () => ({ mph: String(thanksgiving.mph), faster: String(thanksgiving.pctFaster) }),
    () =>
      `Thanksgiving bus speed ${thanksgiving.mph} mph, ${thanksgiving.typicalMph} mph on a usual Thursday.`,
  );
  post(
    'bus',
    'bus-causes',
    () => ({ causes: causeList(busCauses) }),
    () => barAlt('bus-causes', 'Bar chart of causes named in unplanned CTA bus alerts', 8),
  );

  // Metra
  // Metra lateness starts later than the rest of the archive.
  intro('metra', 'Metra', botMetraStart ?? from);
  post(
    'metra',
    'metra-late-total',
    () => ({ since: sinceText, late: fmt(lateRuns.length), cancelled: fmt(annulled.length) }),
    () =>
      `${fmt(lateRuns.length)} late Metra train runs and ${fmt(annulled.length)} cancelled or cut short since ${sinceText}.`,
  );
  post(
    'metra',
    'metra-late-share',
    () => ({
      span: posSince,
      highPct: String(lateShare[0].pct),
      highLine: metraName(lateShare[0].line),
      lowPct: String(lateShare.at(-1).pct),
      lowLine: metraName(lateShare.at(-1).line),
    }),
    () => barAlt('metra-late-share', 'Bar chart of the share of late runs by Metra line', 11),
  );
  post(
    'metra',
    'metra-repeat-late',
    () => ({ train: trainLabel(topTrain[0]), days: String(topTrain[1]), since: sinceText }),
    () => barAlt('metra-repeat-late', 'Bar chart of Metra trains most often late'),
  );
  post(
    'metra',
    'metra-causes',
    () => ({ causes: causeList(metraCauses) }),
    () => barAlt('metra-causes', 'Bar chart of causes Metra stated, by train runs affected', 7),
  );
  post(
    'metra',
    'metra-roughest-days',
    () => ({ date: shortDay(roughest[0].date), count: fmt(dayRuns.get(roughest[0].date)) }),
    () => timelineAlt('metra-roughest-days', 'Timeline of Metra’s roughest days'),
  );

  const notes = [
    'This is an unofficial archive, not affiliated with CTA or Metra. Bot detections are our best guess from public feeds.',
    `Coverage starts ${shortDay(from)}. Metra lateness starts ${sinceText}${accStart ? `, elevator alerts ${shortDay(accStart)}` : ''}${positions ? `, vehicle positions ${shortDay(positions.from)}` : ''}. ${to < `${year}-12-31` ? `The year isn't over, data runs through ${shortDay(to)}.` : ''}`.trim(),
    'Month to month changes can come from changes to the bot, not the service.',
    `Left out: ${plural(excluded.dayShift, 'Metra delay record')} of 12+ hours (a date bug), ${plural(excluded.dst, 'Metra record')} from daylight saving change days (a time bug), and ${plural(excluded.duplicate, 'repeated record')}.`,
    `Also left out: ${plural(excluded.inferred, '"scheduled train not seen" record')}, too unreliable to count as cancellations, and ${plural(excluded.restoration, 'CTA "service restored" notice')}.`,
  ];
  if (bunchCensus) {
    notes.push(
      `Bunching from position data covers buses on ${bunchCensus.bus.days.length} days and trains on ${bunchCensus.train.days.length}. There, buses have to stay together for at least ${bunchCensus.minTogetherMinutes.bus} minutes to count and trains for ${bunchCensus.minTogetherMinutes.train}, and a bunch that splits and re-forms within ${bunchCensus.reformMinutes} minutes counts once. Time apart doesn't count toward the minimum, and only current positions count.${bunchCensus.train.untimedDays?.length ? ` ‘L’ counts start ${shortDay(bunchCensus.train.days[0])}, because earlier train positions have no timestamp to check.` : ''} Posted bus bunches are single snapshots with no minimum.`,
    );
  }
  if (positions?.excluded.length) {
    const byFeed = new Map();
    for (const e of positions.excluded) bump(byFeed, e.feed);
    notes.push(
      `Position stats skip days with an hour or more of missing polls (${top(byFeed)
        .map(([f, n]) => `${f}: ${n}`)
        .join(', ')}).`,
    );
  }

  return {
    data: {
      schema_version: 1,
      city: 'chicago',
      year,
      generated_at: now,
      coverage: { from, to, notes },
      sections,
      lines,
      share,
    },
    excluded,
  };
}

function main() {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > -1 ? process.argv[i + 1] : fallback;
  };
  const year = Number(arg('year', 2026));
  const root = resolve(__dirname, '..');
  const dir = resolve(arg('data', resolve(root, 'public/data')));
  const read = (file) => JSON.parse(readFileSync(resolve(dir, file), 'utf8'));
  const positionsFile = resolve(
    arg('positions', resolve(__dirname, 'wrapped', `positions-${year}.json`)),
  );
  const positions = existsSync(positionsFile)
    ? JSON.parse(readFileSync(positionsFile, 'utf8'))
    : null;
  if (!positions) console.warn(`No ${positionsFile}; the service section will be omitted.`);

  const optional = (name, fallback) => {
    const file = resolve(arg(name, resolve(__dirname, 'wrapped', fallback)));
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
    console.warn(`No ${file}; leaving its stories out.`);
    return null;
  };
  const bunchPosts = optional('bunching-posts', `bunching-posts-${year}.json`);
  for (const [mode, earlier] of Object.entries(EARLIER_BIGGEST)) {
    if (bunchPosts?.[mode]) bunchPosts[mode].earlier = earlier;
  }
  const { data, excluded } = buildWrapped({
    bunchPosts,
    bunchCensus: optional('bunching-positions', `bunching-positions-${year}.json`),
    alerts: read('alerts.json'),
    accessibility: mergeAccessibility(
      read('accessibility.json'),
      existsSync(resolve(__dirname, 'wrapped', `accessibility-snapshot-${year}.json`))
        ? JSON.parse(
            readFileSync(
              resolve(__dirname, 'wrapped', `accessibility-snapshot-${year}.json`),
              'utf8',
            ),
          )
        : null,
    ),
    positions,
    year,
  });
  const out = resolve(arg('out', resolve(root, `public/data/wrapped-${year}.json`)));
  writeFileSync(out, `${JSON.stringify(data)}\n`);
  console.log(
    `wrote ${out}: ${data.sections.reduce((n, s) => n + s.stories.length, 0)} stories, ${data.lines.length} lines, ${data.share.length} share posts`,
  );
  console.log('excluded', excluded);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
