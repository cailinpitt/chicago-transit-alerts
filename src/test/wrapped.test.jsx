import { readFileSync } from 'node:fs';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WrappedBanner, { DISMISS_KEY } from '../components/WrappedBanner.jsx';
import WrappedPage from '../components/WrappedPage.jsx';
import { buildMonthGrids, fillMonths, fillTemplate, hoursNote, textOn } from '../lib/wrapped.js';

const DATA = {
  schema_version: 1,
  city: 'chicago',
  year: 2026,
  generated_at: 1,
  coverage: { from: '2026-04-26', to: '2026-12-18', notes: ['Coverage note.'] },
  sections: [
    {
      id: 'overview',
      title: 'Overview',
      stories: [
        {
          id: 'total',
          headline: 'A headline',
          blurb: 'A blurb.',
          stat: { value: '1,234', label: 'incidents' },
          chart: { type: 'bars', items: [{ label: 'Red Line', value: 3, href: '/line/red' }] },
          link: { href: '/stats', label: 'Stats' },
          caveat: 'A caveat.',
        },
        {
          id: 'cal',
          headline: 'Calendar story',
          blurb: 'b',
          chart: { type: 'calendar', days: [{ date: '2026-05-01', value: 2 }] },
        },
        {
          id: 'hours',
          headline: 'Hours story',
          blurb: 'b',
          chart: { type: 'hours', values: Array.from({ length: 24 }, (_, h) => h) },
        },
        {
          id: 'heat',
          headline: 'Heat story',
          blurb: 'b',
          chart: {
            type: 'heatmap',
            rows: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
            values: Array.from({ length: 7 }, () => Array(24).fill(1)),
          },
        },
        {
          id: 'when',
          headline: 'Timeline story',
          blurb: 'b',
          chart: {
            type: 'timeline',
            items: [{ date: '2026-06-02', label: 'An outage', href: '/day/2026-06-02' }],
          },
        },
      ],
    },
    { id: 'empty', title: 'Empty section', stories: [] },
  ],
  lines: [
    {
      key: 'red',
      name: 'Red Line',
      mode: 'train',
      color: '#C60C30',
      facts: [{ label: 'Incidents', value: '10' }],
      monthly: [{ month: '2026-05', count: 4 }],
      href: '/line/red',
    },
    {
      key: '66',
      name: '#66 Chicago',
      mode: 'bus',
      facts: [{ label: 'Incidents', value: '7' }],
      monthly: [],
      href: '/route/66',
    },
  ],
  share: [],
};

beforeEach(() => {
  window.history.replaceState(null, '', '/2026-wrapped');
  window.matchMedia ??= () => ({ matches: false });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => DATA })),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('WrappedPage', () => {
  it('renders stories, every chart type, and coverage notes', async () => {
    render(<WrappedPage />);
    expect(await screen.findByText('A headline')).toBeInTheDocument();
    expect(screen.getByText('1,234')).toBeInTheDocument();
    expect(screen.getByText('A caveat.')).toBeInTheDocument();
    expect(screen.getByText('Coverage note.')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Calendar heatmap/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Peak at 11pm with 23/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Hour-of-week heatmap/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'An outage' })).toHaveAttribute(
      'href',
      '/day/2026-06-02',
    );
    expect(screen.queryByText('Empty section')).not.toBeInTheDocument();
  });

  it('switches the explorer between lines and keeps the choice in the URL', async () => {
    render(<WrappedPage />);
    await screen.findByText('A headline');
    const explorer = document.getElementById('explorer');
    expect(within(explorer).getByRole('link', { name: /Full history/ })).toHaveAttribute(
      'href',
      '/line/red',
    );
    await userEvent.selectOptions(within(explorer).getByRole('combobox'), 'bus:66');
    expect(within(explorer).getByRole('link', { name: /Full history/ })).toHaveAttribute(
      'href',
      '/route/66',
    );
    expect(window.location.search).toBe('?line=bus%3A66');
  });

  it('gathers sections and lines under their agency', async () => {
    const story = (id) => ({ id, headline: `${id} headline`, blurb: 'b' });
    const line = (mode, key, group) => ({ key, name: key, mode, group, facts: [], monthly: [] });
    fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ...DATA,
        sections: [
          { id: 'train', group: 'CTA', title: '’L’ trains', stories: [story('l')] },
          { id: 'bus', group: 'CTA', title: 'Buses', stories: [story('b')] },
          { id: 'metra', group: 'Metra', title: 'Metra', stories: [story('m')] },
        ],
        lines: [line('train', 'red', 'CTA'), line('commuter_rail', 'bnsf', 'Metra')],
      }),
    });
    render(<WrappedPage />);
    await screen.findByText('l headline');
    for (const name of ['CTA', 'Metra']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: 'Buses' })).toHaveAttribute('href', '#bus');
    expect(document.getElementById('metra')).toHaveTextContent('m headline');
    expect(document.getElementById('explorer-cta')).toHaveTextContent('red');
    expect(document.getElementById('explorer-cta')).not.toHaveTextContent('bnsf');
    expect(document.getElementById('explorer-metra')).toHaveTextContent('bnsf');
  });

  it('shows the covered dates up front and no semicolons on the real data', async () => {
    const published = JSON.parse(readFileSync('public/data/wrapped-2026.json', 'utf8'));
    fetch.mockResolvedValue({ ok: true, json: async () => published });
    render(<WrappedPage />);
    await screen.findByText('Bus bunches we posted');
    expect(screen.getByText(/^Apr 26 – .*, 2026$/)).toBeInTheDocument();
    expect(screen.getByRole('main').textContent).not.toContain(';');
  });

  it('says so when the data cannot be loaded', async () => {
    fetch.mockResolvedValue({ ok: false, status: 404 });
    render(<WrappedPage />);
    expect(await screen.findByText(/couldn't be loaded/)).toBeInTheDocument();
  });
});

describe('wrapped helpers', () => {
  it('fills only the months between the first and last entry', () => {
    expect(
      fillMonths([
        { month: '2027-01', count: 2 },
        { month: '2026-11', count: 1 },
      ]),
    ).toEqual([
      { month: '2026-11', count: 1 },
      { month: '2026-12', count: 0 },
      { month: '2027-01', count: 2 },
    ]);
  });

  it('keeps a missing day distinct from a zero day', () => {
    const [may] = buildMonthGrids([{ date: '2026-05-01', value: 0 }]);
    const cells = may.cells.filter((c) => !c.pad);
    expect(cells).toHaveLength(31);
    expect(cells[0].value).toBe(0);
    expect(cells[1].value).toBeNull();
  });

  it('picks readable pill text', () => {
    expect(textOn('#F9E300')).toBe('#000');
    expect(textOn('#522398')).toBe('#fff');
  });
});

describe('WrappedBanner', () => {
  it('links to the page and stays closed once dismissed', async () => {
    const store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    });
    const { unmount } = render(<WrappedBanner />);
    expect(screen.getByRole('link', { name: /2026 Wrapped/ })).toHaveAttribute(
      'href',
      '/2026-wrapped',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss the 2026 Wrapped banner' }));
    expect(screen.queryByRole('link', { name: /2026 Wrapped/ })).not.toBeInTheDocument();
    expect(store.get(DISMISS_KEY)).toBe('true');
    unmount();
    render(<WrappedBanner />);
    expect(screen.queryByRole('link', { name: /2026 Wrapped/ })).not.toBeInTheDocument();
  });

  it('still closes when storage is blocked', async () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    render(<WrappedBanner />);
    await userEvent.click(screen.getByRole('button', { name: /Dismiss/ }));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('thread and chart wording', () => {
  it('writes the compact highest and lowest line', () => {
    const mph = Array.from({ length: 24 }, (_, h) => (h === 3 ? 14.1 : h === 16 ? 8.5 : 10));
    expect(hoursNote(mph, 'mph')).toBe('Highest: 3am, 14.1 • Lowest: 4pm, 8.5 mph');
    expect(hoursNote([5, 1], 'bunches')).toBe('Highest: 12am, 5 • Lowest: 1am, 1 bunch');
  });

  it('refuses a placeholder with no value', () => {
    expect(fillTemplate('{a} bunches', { a: '12' })).toBe('12 bunches');
    expect(() => fillTemplate('{b} bunches', { a: '12' })).toThrow(/no value for \{b\}/);
  });
});
