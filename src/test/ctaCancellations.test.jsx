import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import CtaCancellationStats from '../components/CtaCancellationStats.jsx';
import {
  computeCtaCancellationStats,
  formatRate,
  formatServiceDate,
  isLoopLine,
} from '../lib/ctaCancellations.js';

const NOW = Date.parse('2026-12-07T12:00:00-06:00');
const payload = {
  schema_version: 1,
  data_start_ts: Date.parse('2026-12-04T14:26:03-06:00'),
  days: [
    {
      date: '2026-12-04',
      coverage: 0.48,
      train: { blue: { cancelled: 11, scheduled: 404, by_hour: { 12: 3, 13: 8 } } },
      bus: { 95: { cancelled: 2, scheduled: 180, by_hour: { 7: 2 } } },
    },
    {
      date: '2026-12-05',
      coverage: 1,
      train: {
        blue: { cancelled: 4, scheduled: 300, by_hour: { 17: 4 } },
        red: { cancelled: 0, scheduled: 320 },
      },
      bus: {},
    },
    {
      date: '2026-12-06',
      coverage: 1,
      train: { blue: { cancelled: 0, scheduled: 290 } },
      bus: {},
    },
  ],
};

describe('computeCtaCancellationStats', () => {
  it('totals the window, rates against scheduled trips, finds the worst day', () => {
    const s = computeCtaCancellationStats(payload, { kind: 'train', route: 'blue', now: NOW });
    expect(s.windowDays).toBe(3);
    expect(s.cancelled).toBe(15);
    expect(s.scheduled).toBe(994);
    expect(s.rate).toBeCloseTo(15 / 994);
    expect(s.daysWithCancellations).toBe(2);
    expect(s.worst.date).toBe('2026-12-04');
    expect(s.partialDays).toBe(1);
    expect(s.trackingStartDate).toBe('2026-12-04');
    const parts = Object.fromEntries(s.byPartOfDay.map((p) => [p.key, p.count]));
    expect(parts).toMatchObject({ midday: 11, afternoon: 4, morning: 0 });
  });

  it('respects the window and returns null for untracked routes or no data', () => {
    const s = computeCtaCancellationStats(payload, {
      kind: 'train',
      route: 'blue',
      windowDays: 2,
      now: NOW,
    });
    expect(s.daily.map((d) => d.date)).toEqual(['2026-12-06']);
    expect(
      computeCtaCancellationStats(payload, { kind: 'bus', route: '999', now: NOW }),
    ).toBeNull();
    expect(computeCtaCancellationStats(null, { kind: 'bus', route: '95', now: NOW })).toBeNull();
    // A tracked route with zero cancellations still reports (0%).
    const red = computeCtaCancellationStats(payload, { kind: 'train', route: 'red', now: NOW });
    expect(red.cancelled).toBe(0);
    expect(red.rate).toBe(0);
    expect(red.worst).toBeNull();
  });
});

describe('in-progress day', () => {
  it('marks today as partial, so far, and keeps it out of the worst day', () => {
    const at = Date.parse('2026-12-06T15:00:00-06:00');
    const withToday = {
      ...payload,
      days: payload.days.map((d) =>
        d.date === '2026-12-06' ? { ...d, train: { blue: { cancelled: 30, scheduled: 290 } } } : d,
      ),
    };
    const s = computeCtaCancellationStats(withToday, { kind: 'train', route: 'blue', now: at });
    const today = s.daily.find((d) => d.date === '2026-12-06');
    expect(today.inProgress).toBe(true);
    expect(today.partial).toBe(true);
    expect(s.worst.date).toBe('2026-12-04');
    // Summary covers the two completed days only.
    expect(s.soFarToday).toBe(false);
    expect(s.windowDays).toBe(2);
    expect(s.cancelled).toBe(15);
    expect(s.scheduled).toBe(704);
    render(<CtaCancellationStats stats={s} />);
    expect(
      screen.getByLabelText(/Dec 6: 30 of 290 trips cancelled \(10%\) so far today/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Faded bars are today so far and days/)).toBeInTheDocument();
  });
});

describe('first day of tracking', () => {
  it('reports today so far when no service day has completed yet', () => {
    const first = { ...payload, days: [payload.days[0]] };
    const at = Date.parse('2026-12-04T15:08:00-06:00');
    const s = computeCtaCancellationStats(first, { kind: 'train', route: 'blue', now: at });
    expect(s.soFarToday).toBe(true);
    expect(s.cancelled).toBe(11);
    expect(s.worst).toBeNull();
    render(<CtaCancellationStats stats={s} />);
    expect(screen.getByText('Trips cancelled (today so far)')).toBeInTheDocument();
    expect(screen.getByText('trips cancelled by CTA so far today')).toBeInTheDocument();
    expect(screen.getByText('of today’s scheduled trips')).toBeInTheDocument();
    expect(screen.queryByText('days with cancellations')).toBeNull();
  });
});

describe('formatting', () => {
  it('formats rates and dates', () => {
    expect(formatRate(15 / 994)).toBe('1.5%');
    expect(formatRate(0.25)).toBe('25%');
    expect(formatRate(0)).toBe('0%');
    expect(formatRate(null)).toBe('—');
    expect(formatServiceDate('2026-12-04')).toBe('Dec 4');
    expect(isLoopLine('brown')).toBe(true);
    expect(isLoopLine('blue')).toBe(false);
  });
});

describe('CtaCancellationStats', () => {
  it('renders the stat cells, per-day bars with tooltips, and the coverage note', () => {
    const stats = computeCtaCancellationStats(payload, { kind: 'train', route: 'blue', now: NOW });
    render(<CtaCancellationStats stats={stats} />);
    expect(screen.getByText('Trips cancelled (3d)')).toBeInTheDocument();
    expect(screen.getByText('15')).toBeInTheDocument();
    expect(screen.getByText('1.5%')).toBeInTheDocument();
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
    expect(screen.getByText(/worst day \(Dec 4, 11 of 404\)/)).toBeInTheDocument();
    expect(
      screen.getByLabelText('Dec 4: 11 of 404 trips cancelled (2.7%), partly observed'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Tracking began Dec 4\./)).toBeInTheDocument();
    expect(screen.getByText(/Faded bars are days/)).toBeInTheDocument();
    expect(screen.queryByText(/Each leg of a round trip/)).toBeNull();
  });

  it('notes legs on loop lines and renders nothing without stats', () => {
    const stats = computeCtaCancellationStats(payload, { kind: 'train', route: 'blue', now: NOW });
    render(<CtaCancellationStats stats={stats} loopLine />);
    expect(screen.getByText(/Each leg of a round trip counts as a trip\./)).toBeInTheDocument();
    const { container } = render(<CtaCancellationStats stats={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
