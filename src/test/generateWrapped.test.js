// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildWrapped,
  ctaAlertKind,
  ctaElevatorOutages,
  dstDates,
  metraRuns,
} from '../../scripts/generate-wrapped.js';
import { altText, buildCardHtml, buildIntroHtml } from '../../scripts/wrapped/render-cards.js';
import { fillTemplate } from '../lib/wrapped.js';

const at = (iso) => Date.parse(iso);
const counters = () => ({ dayShift: 0, dst: 0, inferred: 0, duplicate: 0, restoration: 0 });

const delay = (id, train, dep, min, source = 'delay') => ({
  id,
  agency: 'metra',
  mode: 'commuter_rail',
  routes: ['bnsf'],
  lifecycle: { first_seen_ts: at(dep) + 3600_000 },
  official_alert: null,
  detections: [
    {
      source,
      description: `~${min} min late — the train`,
      evidence: { train_number: train },
      lifecycle: { onset_ts: at(dep), first_seen_ts: at(dep) + 3600_000 },
      scope: {},
    },
  ],
});

const elevator = (headline, description, from, to) => ({
  agency: 'cta',
  headline,
  description,
  lifecycle: { first_seen_ts: at(from), restored_ts: at(to), active: false },
});

describe('generate-wrapped exclusions', () => {
  it('drops day-shifted, DST-day, inferred and repeated Metra records', () => {
    const excluded = counters();
    const runs = metraRuns(
      [
        delay('a', '1', '2026-07-01T08:00:00-05:00', 20),
        delay('b', '1', '2026-07-01T08:00:00-05:00', 20),
        delay('c', '2', '2026-09-26T19:33:00-05:00', 1440),
        delay('d', '3', '2026-11-01T13:00:00-06:00', 62),
        delay('e', '4', '2026-07-01T09:00:00-05:00', 0, 'cancellation-inferred'),
      ],
      2026,
      excluded,
    );
    expect(runs.map((r) => [r.train, r.lateMin])).toEqual([['1', 20]]);
    expect(excluded).toMatchObject({ duplicate: 1, dayShift: 1, dst: 1, inferred: 1 });
  });

  it('does not let a day-shifted row hide that day’s real record', () => {
    const excluded = counters();
    const dep = '2026-09-26T13:00:00-05:00';
    const runs = metraRuns(
      [delay('shifted', '7', dep, 1440), delay('real', '7', dep, 25)],
      2026,
      excluded,
    );
    expect(runs.map((r) => r.lateMin)).toEqual([25]);
    expect(excluded).toMatchObject({ duplicate: 0, dayShift: 1 });
  });

  it('knows the Chicago daylight saving change days', () => {
    expect(dstDates(2026)).toEqual(['2026-03-08', '2026-11-01']);
  });
});

describe('ctaAlertKind', () => {
  const alert = (mode, headline, description) => ({
    mode,
    official_alert: { headline, description },
  });

  it('keeps planned work apart, even at a station with "Medical" in its name', () => {
    const planned = alert(
      'train',
      'Bus Substitution Between Illinois Medical District and UIC-Halsted',
      'Shuttle buses will replace Blue Line rail service.',
    );
    expect(ctaAlertKind(planned)).toBe('planned');
  });

  it('treats an incident-driven bus reroute as unplanned', () => {
    const blocked = alert('bus', 'Temporary Reroute', 'Rerouted due to a street blockage.');
    expect(ctaAlertKind(blocked)).toBe('unplanned');
  });
});

describe('ctaElevatorOutages', () => {
  it('names the station from the headline and merges a re-listed alert', () => {
    const description = 'The Kimball-bound platform elevator at Damen (Brown Line) is out.';
    const stations = ctaElevatorOutages(
      [
        elevator(
          'Elevator at Damen Temporarily Out-of-Service',
          description,
          '2026-07-01T08:00:00Z',
          '2026-07-02T08:00:00Z',
        ),
        elevator(
          'Elevator at Damen Temporarily Out-of-Service',
          description,
          '2026-07-02T09:00:00Z',
          '2026-07-03T08:00:00Z',
        ),
        elevator(
          'Elevator at Damen Back in Service',
          '',
          '2026-07-03T08:00:00Z',
          '2026-07-04T08:00:00Z',
        ),
      ],
      at('2026-08-01T00:00:00Z'),
    );
    expect(stations.map((s) => [s.label, s.outages.length, s.downMs])).toEqual([
      ['Damen (Brown)', 1, 48 * 3600_000],
    ]);
  });
});

describe('buildWrapped', () => {
  it('produces the contract shape without positions data', () => {
    const { data } = buildWrapped({
      alerts: {
        data_start_ts: at('2026-04-26T12:00:00Z'),
        generated_at: at('2026-12-18T12:00:00Z'),
        incidents: [delay('a', '1', '2026-07-01T08:00:00-05:00', 20)],
      },
      accessibility: { outages: [] },
    });
    expect(data).toMatchObject({ schema_version: 1, city: 'chicago', year: 2026 });
    expect(data.coverage.from).toBe('2026-04-26');
    expect(data.sections.map((s) => s.id)).not.toContain('service');
    expect(data.lines.map((l) => l.key)).toEqual(['bnsf']);
    for (const post of data.share) expect(post.text.length).toBeLessThanOrEqual(270);
  });
});

// A figure is shown large once: as the stat, or in the headline, never both.
const figures = (text) => (text.match(/\d[\d,]*(\.\d+)?/g) ?? []).map((n) => n.replaceAll(',', ''));

describe('the published chicago data', () => {
  const data = JSON.parse(readFileSync('public/data/wrapped-2026.json', 'utf8'));
  const stories = data.sections.flatMap((s) => s.stories);

  it('never repeats a stat value in its headline', () => {
    const repeats = stories.filter((story) =>
      figures(story.stat?.value ?? '').some((n) => figures(story.headline).includes(n)),
    );
    expect(repeats.map((s) => s.id)).toEqual([]);
  });

  it('has an intro plus 5 to 8 posts per mode, from that mode’s own section', () => {
    expect([...new Set(data.share.map((s) => s.mode))].sort()).toEqual(['bus', 'metra', 'train']);
    for (const mode of ['bus', 'metra', 'train']) {
      const [first, ...thread] = data.share.filter((s) => s.mode === mode);
      expect(first.story_id).toBe('intro');
      expect(thread.length).toBeGreaterThanOrEqual(5);
      expect(thread.length).toBeLessThanOrEqual(8);
      const own = data.sections.find((s) => s.id === mode).stories.map((s) => s.id);
      for (const post of thread) {
        expect(own).toContain(post.story_id);
        expect(post.text.length).toBeLessThanOrEqual(270);
      }
    }
  });

  it('leads the bus and train threads with the bunching posts', () => {
    for (const mode of ['bus', 'train']) {
      const ids = data.share.filter((s) => s.mode === mode).map((s) => s.story_id);
      const parts = mode === 'bus' ? ['total', 'biggest', 'routes', 'hours'] : ['routes', 'hours'];
      expect(ids.slice(1, parts.length + 1)).toEqual(parts.map((p) => `${mode}-bunch-${p}`));
    }
    expect(data.share.filter((s) => s.mode === 'metra' && s.story_id.includes('bunch'))).toEqual(
      [],
    );
  });

  it('writes every thread number from the data, never by hand', () => {
    const wording = JSON.parse(readFileSync('scripts/wrapped/thread-text.json', 'utf8'));
    for (const mode of ['bus', 'train', 'metra']) {
      for (const [id, template] of Object.entries(wording[mode])) {
        // The year and Metra's 15 minute threshold are the only fixed figures.
        const fixed = template.replace(/\{\w+\}/g, '').replace(/2026|15\+/g, '');
        expect(fixed, `${mode}.${id}`).not.toMatch(/\d/);
        expect(template, `${mode}.${id}`).not.toMatch(/https?:|chicagotransitalerts/);
      }
    }
    for (const post of data.share) {
      expect(post.text).toBe(fillTemplate(wording[post.mode][post.story_id], post.vars));
    }
  });

  it('has no semicolons in the page data, thread posts or cards', () => {
    const wording = readFileSync('scripts/wrapped/thread-text.json', 'utf8');
    expect(wording).not.toContain(';');
    expect(JSON.stringify(data)).not.toContain(';');
    const visibleText = (html) =>
      html
        .replace(/<style>[\s\S]*?<\/style>/g, '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&(amp|lt|gt|quot);/g, ' ');
    const byId = new Map(stories.map((s) => [s.id, s]));
    for (const share of data.share) {
      const intro = share.story_id === 'intro';
      const html = intro
        ? buildIntroHtml(data, share.mode, share.from)
        : buildCardHtml(byId.get(share.story_id), data, share.mode);
      expect(visibleText(html), share.story_id).not.toContain(';');
      const alt = intro ? share.alt : altText(share, byId.get(share.story_id));
      expect(alt, share.story_id).not.toContain(';');
    }
  });
});

describe('bunching stories', () => {
  const posted = (route, vehicles, date) => ({
    route,
    vehicles,
    date,
    ts: at(`${date}T17:00:00-05:00`),
    near: 'Somewhere',
    within: '500 ft',
    url: `https://bsky.app/${route}-${date}`,
  });
  const census = {
    days: ['2026-09-28', '2026-09-29'],
    bunches: 90,
    routes: [
      { route: 'blue', bunches: 46, per100Hours: 4 },
      { route: 'red', bunches: 44, per100Hours: 5 },
    ],
    byHour: Array.from({ length: 24 }, (_, h) => (h === 17 ? 9 : 1)),
    longest: [],
  };
  const { data } = buildWrapped({
    alerts: { data_start_ts: at('2026-04-26T12:00:00Z'), incidents: [] },
    accessibility: { outages: [] },
    bunchPosts: {
      // Given for trains too, to show the generator ignores it.
      train: {
        from: '2026-05-23',
        to: '2026-12-18',
        bunches: 7,
        biggest: [posted('Blue', 5, '2026-07-01')],
      },
      bus: {
        from: '2026-05-23',
        to: '2026-12-18',
        bunches: 12,
        biggest: [
          posted('66', 5, '2026-07-01'),
          posted('8', 4, '2026-08-01'),
          ...Array.from({ length: 9 }, (_, i) => posted('9', 3, `2026-09-0${i + 1}`)),
        ],
      },
    },
    bunchCensus: {
      reformMinutes: 10,
      minTogetherMinutes: { bus: 10, train: 5 },
      train: census,
      bus: census,
    },
  });
  const stories = data.sections.find((s) => s.id === 'train').stories;
  const busStories = data.sections.find((s) => s.id === 'bus').stories;
  const story = (id) => [...stories, ...busStories].find((s) => s.id === id);

  it('names both hours when the two peaks are nearly level', () => {
    // The fixture has one clear peak at 5pm.
    expect(story('train-bunch-hours').headline).toBe('‘L’ trains bunched most in the 5pm hour');
    const byHour = census.byHour.map((n, h) => (h === 8 ? 9 : n));
    const { data: tied } = buildWrapped({
      alerts: { data_start_ts: at('2026-04-26T12:00:00Z'), incidents: [] },
      accessibility: { outages: [] },
      bunchCensus: {
        reformMinutes: 10,
        minTogetherMinutes: { bus: 10, train: 5 },
        train: { ...census, byHour },
        bus: { ...census, bunches: 0 },
      },
    });
    const hours = tied.sections
      .find((s) => s.id === 'train')
      .stories.find((s) => s.id === 'train-bunch-hours');
    expect(hours.headline).toBe('‘L’ trains bunched most in the 8am and 5pm hours');
  });

  it('names every line that shares the highest rate', () => {
    expect(story('train-bunch-routes').blurb).toContain('Red Line was highest at 5 per 100');
    const { data: level } = buildWrapped({
      alerts: { data_start_ts: at('2026-04-26T12:00:00Z'), incidents: [] },
      accessibility: { outages: [] },
      bunchCensus: {
        reformMinutes: 10,
        minTogetherMinutes: { bus: 10, train: 5 },
        train: { ...census, routes: census.routes.map((r) => ({ ...r, per100Hours: 2 })) },
        bus: { ...census, bunches: 0 },
      },
    });
    const routes = level.sections
      .find((s) => s.id === 'train')
      .stories.find((s) => s.id === 'train-bunch-routes');
    expect(routes.blurb).toContain('the Blue Line and the Red Line were highest at 2 per 100');
  });

  it('states each mode’s own minimum', () => {
    const note = data.coverage.notes.find((n) => n.startsWith('Bunching from position data'));
    expect(note).toContain('at least 10 minutes to count and trains for 5,');
  });

  it('keeps every bunch of the sizes it shows rather than picking among ties', () => {
    expect(story('bus-bunch-biggest').chart.items.map((i) => i.label.split(' on ')[0])).toEqual([
      '5 buses',
      '4 buses',
    ]);
  });

  it('leaves posted ‘L’ bunches out', () => {
    expect(story('train-bunch-total')).toBeUndefined();
    expect(story('train-bunch-biggest')).toBeUndefined();
    expect(stories.map((s) => s.id)).toEqual(['train-bunch-routes', 'train-bunch-hours']);
  });

  it('labels posted and counted totals apart, and names a near tie', () => {
    expect(story('bus-bunch-total').stat.value).toBe('12');
    expect(story('bus-bunch-total').blurb).toContain('show 90');
    // The minimum length is stated for the census and disclaimed for posts.
    expect(story('bus-bunch-total').blurb).toContain('no minimum length');
    expect(story('bus-bunch-total').blurb).toContain('lasted 10+ minutes');
    expect(story('train-bunch-hours').caveat).toContain('for at least 5 minutes');
    expect(story('train-bunch-routes').headline).toBe('The Blue and Red Lines bunched the most');
    expect(stories.every((s) => s.block === 'Bunching')).toBe(true);
  });
});
