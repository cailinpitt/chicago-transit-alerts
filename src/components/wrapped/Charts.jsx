// The five chart shapes a wrapped story can carry. Plain HTML/CSS — every one
// has its numbers either printed on it or in a "Show as table" disclosure, so
// nothing depends on color or hover alone.

import { Fragment } from 'react';
import {
  buildMonthGrids,
  formatCount,
  formatDay,
  formatHour,
  formatMonth,
  heatColor,
  hoursNote,
  intensity,
  isRanking,
  scaleFloor,
} from '../../lib/wrapped.js';

const MUTED = 'text-slate-500 dark:text-slate-400';
const LINK = 'text-blue-600 dark:text-blue-400 hover:underline';

function DataTable({ caption, head, rows }) {
  return (
    <details className="mt-3 text-xs">
      <summary className={`cursor-pointer select-none w-fit py-1 ${MUTED}`}>Show as table</summary>
      <div className="max-h-64 overflow-auto mt-1">
        <table className="w-full text-left tabular-nums text-slate-600 dark:text-slate-300">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h} scope="col" className="py-1 pr-3 font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row[0]} className="border-t border-slate-100 dark:border-gh-border">
                <th scope="row" className="py-1 pr-3 font-normal">
                  {row[0]}
                </th>
                {row.slice(1).map((cell, i) => (
                  <td key={head[i + 1]} className="py-1 pr-3">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Bars({ items }) {
  const max = Math.max(...items.map((i) => i.value), 0);
  return (
    <ul className="space-y-2.5">
      {items.map((item) => (
        <li key={item.label}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            {item.href ? (
              <a href={item.href} className={`min-w-0 ${LINK}`}>
                {item.label}
              </a>
            ) : (
              <span className="min-w-0 text-slate-700 dark:text-slate-200">{item.label}</span>
            )}
            <span className="shrink-0 font-semibold tabular-nums text-slate-800 dark:text-slate-100">
              {item.display ?? formatCount(item.value)}
            </span>
          </div>
          <div
            aria-hidden="true"
            className="mt-1 h-2 rounded-full bg-slate-100 dark:bg-gh-subtle overflow-hidden"
          >
            <div
              className="h-full rounded-full bg-blue-600 dark:bg-blue-500 dark:ring-1 dark:ring-inset dark:ring-white/25"
              style={{
                width: `${max > 0 ? Math.max((item.value / max) * 100, 1) : 0}%`,
                ...(item.color && { backgroundColor: item.color }),
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Columns({ items, label }) {
  const max = Math.max(...items.map((i) => i.value), 0);
  const text = (item) => item.display ?? formatCount(item.value);
  const high = items.reduce((a, b) => (b.value > a.value ? b : a));
  const low = items.reduce((a, b) => (b.value < a.value ? b : a));
  return (
    <>
      <p className={`text-xs mb-2 ${MUTED}`}>
        Highest: {high.label}, {text(high)} • Lowest: {low.label}, {text(low)}
      </p>
      <div
        role="img"
        aria-label={`${label}. Highest ${text(high)} at ${high.label}, lowest ${text(low)} at ${low.label}.`}
        className="flex items-end gap-[2px] h-32 border-b border-slate-200 dark:border-gh-border"
      >
        {items.map((item) => (
          <div
            key={item.label}
            title={`${item.label}: ${text(item)}`}
            className="flex-1 rounded-t-[3px] bg-blue-600 dark:bg-blue-500"
            style={{
              height: `${max > 0 ? (item.value / max) * 100 : 0}%`,
              ...(item.color && { backgroundColor: item.color }),
            }}
          />
        ))}
      </div>
      <div aria-hidden="true" className={`flex justify-between text-[11px] mt-1 ${MUTED}`}>
        <span>{items[0].label}</span>
        <span>{items[items.length - 1].label}</span>
      </div>
      <DataTable
        caption={label}
        head={['Item', 'Value']}
        rows={items.map((item) => [item.label, text(item)])}
      />
    </>
  );
}

function Calendar({ days, label }) {
  const months = buildMonthGrids(days);
  const max = Math.max(...days.map((d) => d.value), 0);
  return (
    <>
      <div
        role="img"
        aria-label={`Calendar heatmap: ${label}. Daily values are in the table below.`}
        className="grid grid-cols-3 sm:grid-cols-4 gap-x-4 gap-y-3"
      >
        {months.map(({ month, cells }) => (
          <div key={month}>
            <p className={`text-xs font-semibold mb-1 ${MUTED}`}>{formatMonth(month)}</p>
            <div className="grid grid-cols-7 gap-[2px]">
              {cells.map((cell) => (
                <div
                  key={cell.key}
                  title={
                    cell.pad
                      ? undefined
                      : `${formatDay(cell.date)}: ${cell.value == null ? 'no data' : formatCount(cell.value)}`
                  }
                  className={`aspect-square rounded-[2px] ${
                    !cell.pad && cell.value == null
                      ? 'border border-dashed border-slate-200 dark:border-gh-border'
                      : ''
                  }`}
                  style={
                    cell.pad || cell.value == null
                      ? undefined
                      : { backgroundColor: intensity(cell.value, max) }
                  }
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      <Legend max={max} extra="Dashed = no data" />
      <DataTable
        caption={label}
        head={['Day', 'Value']}
        rows={days.map((d) => [formatDay(d.date), formatCount(d.value)])}
      />
    </>
  );
}

function Legend({ min = 0, max, extra }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 mt-3 text-xs ${MUTED}`}>
      <span>{formatCount(min)}</span>
      <span aria-hidden="true" className="flex gap-0.5">
        {[0, 0.25, 0.5, 0.75, 1].map((r) => (
          <span
            key={r}
            className="w-3 h-3 rounded-[2px]"
            style={{ backgroundColor: intensity(r * max, max) }}
          />
        ))}
      </span>
      <span>{formatCount(max)}</span>
      {extra && <span className="ml-2">{extra}</span>}
    </div>
  );
}

function Hours({ values, unit, label }) {
  const max = Math.max(...values, 0);
  const peak = values.indexOf(max);
  return (
    <>
      <p className={`text-xs mb-2 ${MUTED}`}>{hoursNote(values, unit)}</p>
      <div
        role="img"
        aria-label={`${label}, by hour of day. Peak at ${formatHour(peak)} with ${formatCount(max)}.`}
        className="flex items-end gap-[2px] h-32 border-b border-slate-200 dark:border-gh-border"
      >
        {values.map((v, h) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: 24 fixed hours, position is the key
            key={h}
            title={`${formatHour(h)}: ${formatCount(v)}`}
            className="flex-1 rounded-t-[3px] bg-blue-600 dark:bg-blue-500"
            style={{ height: `${max > 0 ? (v / max) * 100 : 0}%` }}
          />
        ))}
      </div>
      <div aria-hidden="true" className={`grid grid-cols-4 text-[11px] mt-1 ${MUTED}`}>
        {[0, 6, 12, 18].map((h) => (
          <span key={h}>{formatHour(h)}</span>
        ))}
      </div>
      <DataTable
        caption={label}
        head={['Hour', 'Value']}
        rows={values.map((v, h) => [formatHour(h), formatCount(v)])}
      />
    </>
  );
}

function Heatmap({ rows, values, label }) {
  const max = Math.max(...values.flat(), 0);
  const floor = scaleFloor(values.flat());
  return (
    <>
      <div
        role="img"
        aria-label={`Hour-of-week heatmap: ${label}. Values are in the table below.`}
        className="grid gap-[2px]"
        style={{ gridTemplateColumns: 'auto repeat(24, minmax(0, 1fr))' }}
      >
        <div />
        {Array.from({ length: 24 }, (_, h) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 24 fixed hours, position is the key
          <div key={h} className={`text-[10px] whitespace-nowrap ${MUTED}`}>
            {h % 6 === 0 ? formatHour(h) : ''}
          </div>
        ))}
        {rows.map((row, r) => (
          <Fragment key={row}>
            <div className={`pr-1.5 text-[11px] leading-none text-right self-center ${MUTED}`}>
              {row}
            </div>
            {values[r].map((v, h) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: 24 fixed hours, position is the key
                key={h}
                title={`${row} ${formatHour(h)}: ${formatCount(v)}`}
                className="aspect-square rounded-[2px]"
                style={{ backgroundColor: heatColor(v, floor, max) }}
              />
            ))}
          </Fragment>
        ))}
      </div>
      <Legend min={floor} max={max} />
      <DataTable
        caption={label}
        head={['Hour', ...rows]}
        rows={Array.from({ length: 24 }, (_, h) => [
          formatHour(h),
          ...values.map((row) => formatCount(row[h])),
        ])}
      />
    </>
  );
}

function Timeline({ items }) {
  return (
    <ol className="border-l-2 border-slate-200 dark:border-gh-border ml-1 space-y-3">
      {items.map((item) => (
        <li key={`${item.date}-${item.label}`} className="relative pl-4">
          <span
            aria-hidden="true"
            className="absolute -left-[5px] top-1.5 w-2 h-2 rounded-full bg-slate-400 dark:bg-slate-500"
          />
          <p className={`text-xs ${MUTED}`}>{formatDay(item.date)}</p>
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {item.href ? (
              <a href={item.href} className={LINK}>
                {item.label}
              </a>
            ) : (
              item.label
            )}
          </p>
          {item.detail && <p className={`text-xs ${MUTED}`}>{item.detail}</p>}
        </li>
      ))}
    </ol>
  );
}

export default function Chart({ chart, label }) {
  if (!chart) return null;
  if (chart.type === 'bars') {
    const series = chart.items.length > 8 && !isRanking(chart.items);
    return series ? <Columns items={chart.items} label={label} /> : <Bars items={chart.items} />;
  }
  if (chart.type === 'calendar') return <Calendar days={chart.days} label={label} />;
  if (chart.type === 'hours')
    return <Hours values={chart.values} unit={chart.unit} label={label} />;
  if (chart.type === 'heatmap')
    return <Heatmap rows={chart.rows} values={chart.values} label={label} />;
  if (chart.type === 'timeline') return <Timeline items={chart.items} />;
  return null;
}
