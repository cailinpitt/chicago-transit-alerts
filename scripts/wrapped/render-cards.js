// Render one square share image per `share` entry in wrapped-2026.json, plus a
// manifest (post text + alt text) for the thread poster in the insights repo.
// Each mode is its own thread, so each gets a folder: <out>/<mode>/.
//
//   npm run wrapped:cards
//   node scripts/wrapped/render-cards.js --data path/to.json --out some/dir
//
// Output goes to tmp/wrapped-cards/<mode>/ (gitignored). Nothing is uploaded.

import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import {
  buildMonthGrids,
  fillTemplate,
  formatCount,
  formatDay,
  formatHour,
  formatMonth,
  heatColor,
  hoursNote,
  intensity,
  isRanking,
  scaleFloor,
} from '../../src/lib/wrapped.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const SITE = {
  name: 'Chicago Transit Alerts',
  host: 'chicagotransitalerts.app',
  disclaimer: 'Unofficial · Not affiliated with CTA or Metra',
};

// The mode each thread is about, named on every card.
export const MODE_NAMES = {
  train: 'CTA ’L’ trains',
  bus: 'CTA buses',
  metra: 'Metra',
};

const SIZE = 1200;
const MAX_BARS = 6;
// A one-bar-per-line comparison is only honest whole: a headline may name the
// last line as readily as the first.
const barLimit = (items) =>
  new Set(items.map((i) => i.color).filter(Boolean)).size === items.length
    ? items.length
    : MAX_BARS;
const MAX_TIMELINE = 3;
// Bluesky rejects images over 1 MB.
const MAX_BYTES = 1_000_000;

const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const cellColor = (value, max) => {
  const c = intensity(value, max);
  return c.startsWith('var(') ? '#e9eef5' : c;
};

function legend(max, min = 0) {
  const swatches = [0, 0.25, 0.5, 0.75, 1]
    .map((r) => `<i style="background:${cellColor(r * max, max)}"></i>`)
    .join('');
  return `<div class="legend"><span>${formatCount(min)}</span>${swatches}<span>${formatCount(max)}</span></div>`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Every item as a column, labelling the ends and the extremes.
function columns(items) {
  const values = items.map((i) => i.value);
  const max = Math.max(...values, 0);
  const called = new Set([values.indexOf(max), values.indexOf(Math.min(...values))]);
  const bars = items
    .map(
      (i) =>
        `<div style="height:${max > 0 ? (i.value / max) * 100 : 0}%;background:${esc(i.color ?? '#2563eb')}"></div>`,
    )
    .join('');
  const notes = [...called]
    .map((i) => `${esc(items[i].label)}: <b>${esc(items[i].display ?? formatCount(values[i]))}</b>`)
    .join(' • ');
  return `<p class="notes">${notes}</p><div class="hours">${bars}</div><div class="ends"><span>${esc(items[0].label)}</span><span>${esc(items.at(-1).label)}</span></div>`;
}

const CHARTS = {
  bars({ items }) {
    // A long list that isn't a ranking is a series (speed by hour, say): cutting
    // it to the first few could drop the very point the headline makes.
    if (items.length > 8 && !isRanking(items)) return columns(items);
    const shown = items.slice(0, barLimit(items));
    const max = Math.max(...items.map((i) => i.value), 0);
    const rows = shown
      .map(
        (i) => `<div class="bar">
  <div class="bar-head"><span>${esc(i.label)}</span><b>${esc(i.display ?? formatCount(i.value))}</b></div>
  <div class="track"><div style="width:${max > 0 ? Math.max((i.value / max) * 100, 1) : 0}%;background:${esc(i.color ?? '#2563eb')}"></div></div>
</div>`,
      )
      .join('');
    const more = items.length - shown.length;
    const list = rows + (more > 0 ? '<p class="more">More on the site</p>' : '');
    // A full set of lines gets tighter rows so the type stays readable.
    return shown.length > 8 ? `<div class="dense">${list}</div>` : list;
  },

  // One column per week: stays large on a phone however many months it spans.
  calendar({ days }) {
    const max = Math.max(...days.map((d) => d.value), 0);
    const cells = buildMonthGrids(days).flatMap((m) => m.cells.filter((c) => !c.pad));
    const first = new Date(`${days[0].date}T00:00:00Z`);
    const start = first.getTime() - first.getUTCDay() * DAY_MS;
    const last = Date.parse(`${days.at(-1).date}T00:00:00Z`);
    const weeks = Math.floor((last - start) / DAY_MS / 7) + 1;
    let marks = '';
    let squares = '';
    for (const cell of cells) {
      const time = Date.parse(`${cell.date}T00:00:00Z`);
      if (time < start || time > last) continue;
      const offset = Math.round((time - start) / DAY_MS);
      const column = Math.floor(offset / 7) + 1;
      if (cell.date.endsWith('-01') && column < weeks - 1) {
        marks += `<span style="grid-row:1;grid-column:${column} / span 3">${formatMonth(cell.date.slice(0, 7))}</span>`;
      }
      const style = `grid-row:${(offset % 7) + 2};grid-column:${column}`;
      squares +=
        cell.value == null
          ? `<i class="none" style="${style}"></i>`
          : `<i style="${style};background:${cellColor(cell.value, max)}"></i>`;
    }
    return `<div class="weeks" style="grid-template-columns:repeat(${weeks},minmax(0,1fr))">${marks}${squares}</div>${legend(max)}`;
  },

  hours({ values, unit }) {
    const max = Math.max(...values, 0);
    const note = esc(hoursNote(values, unit));
    const bars = values
      .map((v) => `<div style="height:${max > 0 ? (v / max) * 100 : 0}%"></div>`)
      .join('');
    const axis = [0, 6, 12, 18].map((h) => `<span>${formatHour(h)}</span>`).join('');
    return `<p class="notes">${note}</p><div class="hours">${bars}</div><div class="axis">${axis}</div>`;
  },

  heatmap({ rows, values }) {
    const max = Math.max(...values.flat(), 0);
    const floor = scaleFloor(values.flat());
    const head = Array.from(
      { length: 24 },
      (_, h) => `<span>${h % 6 === 0 ? formatHour(h) : ''}</span>`,
    ).join('');
    const body = rows
      .map(
        (row, r) =>
          `<b>${esc(row)}</b>${values[r].map((v) => `<i style="background:${heatColor(v, floor, max)}"></i>`).join('')}`,
      )
      .join('');
    return `<div class="heat"><b></b>${head}${body}</div>${legend(max, floor)}`;
  },

  timeline({ items }) {
    // Bare date-and-count entries all fit as chips; three of them say nothing.
    if (items.length > MAX_TIMELINE && items.every((i) => !i.detail)) {
      const chips = items
        .map((i) => `<li><span>${formatDay(i.date)}</span><b>${esc(i.label)}</b></li>`)
        .join('');
      return `<ul class="chips">${chips}</ul>`;
    }
    const rows = items
      .slice(0, MAX_TIMELINE)
      .map(
        (i) =>
          `<li><span>${formatDay(i.date)}</span><b>${esc(i.label)}</b>${i.detail ? `<em>${esc(i.detail)}</em>` : ''}</li>`,
      )
      .join('');
    const more = items.length > MAX_TIMELINE ? '<p class="more">More on the site</p>' : '';
    return `<ul class="timeline">${rows}</ul>${more}`;
  },
};

// The first post of each thread: what this is, when, and where to read it.
export function buildIntroHtml({ year, coverage }, mode, from = coverage.from) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { width: ${SIZE}px; height: ${SIZE}px; overflow: hidden; background: #0f172a; color: #f8fafc;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; }
.card { width: 100%; height: 100%; padding: 96px 80px 72px; display: flex; flex-direction: column; }
.mode { font-size: 72px; font-weight: 800; color: #93c5fd; }
h1 { font-size: 184px; line-height: 1; letter-spacing: -.04em; margin-top: 56px; }
.dates { font-size: 64px; font-weight: 700; margin-top: 72px; }
footer { margin-top: auto; border-top: 2px solid #334155; padding-top: 36px; }
footer b { display: block; font-size: 46px; }
footer span { display: block; font-size: 32px; color: #94a3b8; margin-top: 12px; }
</style></head><body><div class="card">
<p class="mode">${esc(MODE_NAMES[mode])}</p>
<h1>${year}<br>Wrapped</h1>
<p class="dates">${esc(`${formatDay(from)} – ${formatDay(coverage.to)}, ${year}`)}</p>
<footer><b>${SITE.host}/2026-wrapped</b><span>${esc(SITE.disclaimer)}</span></footer>
</div></body></html>`;
}

export function buildCardHtml(story, { year, coverage }, mode) {
  // "Sep 28 – Dec 17, 2026 (73 days)"
  const [dates, days] = (
    story.period ?? `${formatDay(coverage.from)} – ${formatDay(coverage.to)}`
  ).split(' (');
  const period = `${dates}, ${year}${days ? ` (${days}` : ''}`;
  const chart = story.chart ? CHARTS[story.chart.type]?.(story.chart) : null;
  // When the headline figure is just the first bar again, give the room to the bars.
  const repeatsChart = story.chart?.items?.[0]?.label === story.stat?.label && !!story.stat;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { width: ${SIZE}px; height: ${SIZE}px; overflow: hidden; background: #f8fafc; color: #0f172a;
  font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; }
.card { width: 100%; height: 100%; padding: 64px 72px 48px; display: flex; flex-direction: column; }
.eyebrow { font-size: 34px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; color: #334155; }
.period { align-self: flex-start; font-size: 34px; font-weight: 800; color: #1e3a8a; background: #dbeafe;
  border-radius: 12px; padding: 6px 18px; margin-top: 12px; }
h1 { font-size: 58px; line-height: 1.12; letter-spacing: -.02em; margin-top: 18px; }
.stat { margin-top: 26px; }
.stat b { display: block; font-size: 128px; line-height: 1; letter-spacing: -.035em; font-weight: 800; }
.stat span { display: block; font-size: 34px; line-height: 1.3; color: #475569; margin-top: 8px; }
.blurb { font-size: 40px; line-height: 1.45; color: #334155; margin-top: 36px; }
.context { font-size: 32px; line-height: 1.4; color: #334155; margin-top: 22px; }
.body { flex: 1; min-height: 0; margin-top: 30px; }
.caveat { font-size: 26px; line-height: 1.35; color: #64748b; margin-top: 20px; }
footer { margin-top: 24px; padding-top: 22px; border-top: 2px solid #e2e8f0; }
footer b { display: block; font-size: 32px; white-space: nowrap; }
footer span { display: block; font-size: 24px; color: #64748b; margin-top: 6px; }
.bar { margin-bottom: 18px; }
.bar-head { display: flex; justify-content: space-between; gap: 24px; font-size: 32px; line-height: 1.25; }
.track { height: 18px; border-radius: 9px; background: #e9eef5; margin-top: 8px; overflow: hidden; }
.track div { height: 100%; border-radius: 9px; }
.dense .bar { margin-bottom: 8px; }
.dense .bar-head { font-size: 30px; }
.dense .track { height: 12px; margin-top: 4px; }
.more { font-size: 28px; color: #64748b; margin-bottom: 12px; }
.weeks { display: grid; gap: 4px; }
.weeks span { font-size: 26px; color: #64748b; margin-bottom: 4px; white-space: nowrap; }
.weeks i { aspect-ratio: 1; border-radius: 5px; }
.weeks i.none { border: 2px dashed #cbd5e1; }
.notes { font-size: 32px; margin-bottom: 18px; }
.ends { display: flex; justify-content: space-between; font-size: 28px; color: #64748b; margin-top: 8px; }
.legend { display: flex; align-items: center; gap: 8px; margin-top: 22px; font-size: 28px; color: #475569; }
.legend i { width: 30px; height: 30px; border-radius: 5px; }
.hours { display: flex; align-items: flex-end; gap: 6px; height: 340px; border-bottom: 2px solid #cbd5e1; }
.hours div { flex: 1; background: #2563eb; border-radius: 6px 6px 0 0; }
.axis { display: grid; grid-template-columns: repeat(4, 1fr); font-size: 28px; color: #64748b; margin-top: 8px; }
.heat { display: grid; grid-template-columns: auto repeat(24, minmax(0, 1fr)); gap: 4px; }
.heat span { font-size: 26px; color: #64748b; white-space: nowrap; }
.heat b { font-size: 28px; color: #64748b; padding-right: 12px; text-align: right; align-self: center; font-weight: 600; }
.heat i { aspect-ratio: 1; border-radius: 4px; }
.chips { list-style: none; display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px 24px; }
.chips li { border-left: 4px solid #cbd5e1; padding-left: 14px; }
.chips span { display: block; font-size: 26px; color: #64748b; }
.chips b { display: block; font-size: 30px; }
.timeline { list-style: none; border-left: 4px solid #cbd5e1; }
.timeline li { padding-left: 26px; margin-bottom: 22px; }
.timeline span { display: block; font-size: 26px; color: #64748b; }
.timeline b { display: block; font-size: 34px; line-height: 1.25; }
.timeline em { font-size: 28px; line-height: 1.3; color: #475569; font-style: normal; display: -webkit-box;
  -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
</style></head><body><div class="card">
<p class="eyebrow">${esc(MODE_NAMES[mode])} · ${year} Wrapped</p>
<p class="period">${esc(period)}</p>
<h1>${esc(story.headline)}</h1>
${story.stat && !repeatsChart ? `<div class="stat"><b>${esc(story.stat.value)}</b><span>${esc(story.stat.label)}</span></div>` : ''}
${chart ? `<p class="context">${esc(story.blurb)}</p>` : ''}
<div class="body">${chart ? `<div class="chart">${chart}</div>` : `<p class="blurb">${esc(story.blurb)}</p>`}</div>
${story.caveat ? `<p class="caveat">${esc(story.caveat)}</p>` : ''}
<footer><b>${SITE.host}/2026-wrapped#${mode}</b><span>${esc(SITE.disclaimer)}</span></footer>
</div></body></html>`;
}

// The image's text equivalent. An `alt` that already quotes figures stands on
// its own; a bare description gets the headline and the plotted numbers.
export function altText(share, story) {
  if (/\d/.test(share.alt)) return share.alt;
  const chart = story.chart;
  let data = '';
  if (chart?.type === 'bars') {
    const items =
      chart.items.length > 8 && !isRanking(chart.items)
        ? chart.items
        : chart.items.slice(0, barLimit(chart.items));
    data = items.map((i) => `${i.label}: ${i.display ?? formatCount(i.value)}`).join(', ');
  } else if (chart?.type === 'timeline') {
    data = chart.items
      .slice(0, chart.items.every((i) => !i.detail) ? chart.items.length : MAX_TIMELINE)
      .map((i) => `${formatDay(i.date)}: ${i.label}`)
      .join(', ');
  } else if (chart?.type === 'hours') {
    data = hoursNote(chart.values, chart.unit);
  }
  const stat = story.stat ? `${story.stat.value}: ${story.stat.label}` : '';
  return [share.alt, story.headline, stat, data, story.caveat]
    .filter(Boolean)
    .map((part) => part.replace(/[.\s]*$/, '.'))
    .join(' ');
}

// Size the chart (or blurb) to the room left for it: grow a small one so it
// reads on a phone, shrink a tall one, and give up the context line before
// shrinking far. Also steps down a long stat value.
function fit() {
  const stat = document.querySelector('.stat b');
  if (stat) {
    let size = 128;
    while ((stat.scrollWidth > stat.clientWidth || stat.offsetHeight > size * 1.2) && size > 56) {
      size -= 4;
      stat.style.fontSize = `${size}px`;
    }
  }
  const body = document.querySelector('.body');
  const inner = body.firstElementChild;
  const fits = () => inner.getBoundingClientRect().height <= body.clientHeight;
  const size = (zoom) => {
    inner.style.zoom = zoom;
    return fits();
  };
  const largestZoom = () => {
    let zoom = 1.35;
    while (zoom > 0.5 && !size(zoom)) zoom -= 0.02;
    return zoom;
  };
  let zoom = largestZoom();
  const context = document.querySelector('.context');
  if (context && zoom < 0.9) {
    context.remove();
    zoom = largestZoom();
  }
  const footer = document.querySelector('footer').getBoundingClientRect();
  return { zoom, clipped: !fits() || footer.bottom > window.innerHeight };
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      data: { type: 'string', default: resolve(ROOT, 'public/data/wrapped-2026.json') },
      out: { type: 'string', default: resolve(ROOT, 'tmp/wrapped-cards') },
    },
  });
  const wrapped = JSON.parse(readFileSync(args.data, 'utf8'));
  // Read here, not only by the generator, so a wording edit only needs a re-render.
  const wording = JSON.parse(
    readFileSync(resolve(ROOT, 'scripts/wrapped/thread-text.json'), 'utf8'),
  );
  const stories = new Map(wrapped.sections.flatMap((s) => s.stories).map((s) => [s.id, s]));
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true });
  // Replace earlier cards. Each folder's posted.json is left alone so a
  // half-posted thread stays resumable.
  const clear = (dir) => {
    for (const file of readdirSync(dir)) {
      if (/^\d\d-.*\.jpg$/.test(file) || file === 'manifest.json') rmSync(resolve(dir, file));
    }
  };
  clear(out);
  const modes = [...new Set(wrapped.share.map((s) => s.mode))];
  for (const mode of modes) {
    if (!MODE_NAMES[mode]) throw new Error(`unknown share mode "${mode}"`);
    mkdirSync(resolve(out, mode), { recursive: true });
    clear(resolve(out, mode));
  }

  // Same override scripts use elsewhere when Playwright's own download is missing.
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  const threads = new Map(modes.map((mode) => [mode, []]));
  try {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
    for (const share of wrapped.share) {
      const intro = share.story_id === 'intro';
      const story = intro ? { id: 'intro' } : stories.get(share.story_id);
      if (!story) throw new Error(`share: no story "${share.story_id}"`);
      const template = wording[share.mode]?.[share.story_id];
      if (!template) throw new Error(`thread-text.json has no ${share.mode}.${share.story_id}`);
      const text = fillTemplate(template, share.vars);
      const html = intro
        ? buildIntroHtml(wrapped, share.mode, share.from)
        : buildCardHtml(story, wrapped, share.mode);
      await page.setContent(html, { waitUntil: 'load' });
      const { zoom, clipped } = intro ? { zoom: 1, clipped: false } : await page.evaluate(fit);
      if (clipped) throw new Error(`${story.id}: content does not fit the card`);
      if (zoom < 0.8)
        console.warn(`${story.id}: chart shrunk to ${Math.round(zoom * 100)}%, check it`);
      const cards = threads.get(share.mode);
      const file = `${String(cards.length + 1).padStart(2, '0')}-${story.id}.jpg`;
      const path = resolve(out, share.mode, file);
      await page.screenshot({ path, type: 'jpeg', quality: 90 });
      if (statSync(path).size > MAX_BYTES) throw new Error(`${file} is over ${MAX_BYTES} bytes`);
      const alt = intro ? share.alt : altText(share, story);
      cards.push({ file, story_id: story.id, text, alt });
      console.log(`rendered ${share.mode}/${file}`);
    }
  } finally {
    await browser.close();
  }

  for (const [mode, cards] of threads) {
    const manifest = {
      city: wrapped.city,
      year: wrapped.year,
      mode,
      quote_text: wording[mode].quote,
      generated_at: wrapped.generated_at,
      page_url: `https://${SITE.host}/2026-wrapped#${mode}`,
      cards,
    };
    const file = resolve(out, mode, 'manifest.json');
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`${mode}: ${cards.length} cards, ${file}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
