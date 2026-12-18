import { useEffect, useMemo, useState } from 'react';
import { useDarkMode } from '../hooks/useDarkMode.js';
import { topLevelTrail } from '../lib/breadcrumbs.js';
import { formatDay, loadWrapped, WRAPPED_YEAR } from '../lib/wrapped.js';
import Breadcrumb from './Breadcrumb.jsx';
import Footer from './Footer.jsx';
import Header from './Header.jsx';
import Chart from './wrapped/Charts.jsx';
import LineExplorer from './wrapped/LineExplorer.jsx';

const MUTED = 'text-slate-500 dark:text-slate-400';

const slug = (text) => text.toLowerCase().replace(/\W+/g, '-');

function explorerTitle(name, lines) {
  const what = lines.some((l) => l.mode === 'bus') ? 'line or route' : 'line';
  return name ? `Your ${name} ${what}` : `Your ${what}`;
}

// Sections that name a `group` (an agency) are gathered under its heading, with
// that agency's lines in their own explorer. Without groups there is one list.
function groupSections(sections, lines) {
  const names = [...new Set([...sections, ...lines].map((x) => x.group ?? null))];
  return names.map((name) => ({
    name,
    sections: sections.filter((s) => (s.group ?? null) === name),
    lines: lines.filter((l) => (l.group ?? null) === name),
    explorerId: name ? `explorer-${slug(name)}` : 'explorer',
    explorerTitle: explorerTitle(
      name,
      lines.filter((l) => (l.group ?? null) === name),
    ),
  }));
}

const PILL =
  'px-2.5 py-1 rounded-full text-xs font-medium bg-slate-200/70 dark:bg-gh-subtle text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-gh-border';
const AGENCY =
  'text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100 border-b-2 border-slate-300 dark:border-gh-border pb-1';

// Neighbouring stories that share a `block` are framed together under its name.
function blocks(stories) {
  const out = [];
  for (const story of stories) {
    const name = story.block ?? '';
    if (out.at(-1)?.name !== name) out.push({ name, stories: [] });
    out.at(-1).stories.push(story);
  }
  return out;
}

function Section({ section }) {
  // An agency with a single section of the same name needs only one heading.
  const isAgency = section.title === section.group;
  const Heading = section.group && !isAgency ? 'h3' : 'h2';
  return (
    <section
      id={section.id}
      aria-labelledby={`${section.id}-title`}
      className="scroll-mt-4 space-y-3"
    >
      <div>
        <Heading
          id={`${section.id}-title`}
          className={isAgency ? AGENCY : 'text-lg font-bold text-slate-800 dark:text-slate-100'}
        >
          {section.title}
        </Heading>
        {section.intro && <p className={`text-sm mt-1 ${MUTED}`}>{section.intro}</p>}
      </div>
      {blocks(section.stories).map(({ name, stories }) =>
        name ? (
          <div
            key={name}
            className="space-y-3 rounded-xl border-2 border-blue-200 dark:border-blue-900 p-2 sm:p-3"
          >
            <p className="px-1 text-sm font-extrabold uppercase tracking-wider text-blue-700 dark:text-blue-300">
              {name}
            </p>
            {stories.map((story) => (
              <Story key={story.id} story={story} />
            ))}
          </div>
        ) : (
          stories.map((story) => <Story key={story.id} story={story} />)
        ),
      )}
    </section>
  );
}

function Story({ story }) {
  return (
    <article
      id={story.id}
      className="scroll-mt-4 bg-white dark:bg-gh-surface rounded-lg border border-slate-200 dark:border-gh-border p-4 sm:p-5"
    >
      {story.period && (
        <p className="mb-2 inline-block rounded-md bg-slate-100 dark:bg-gh-subtle px-2 py-0.5 text-xs font-bold text-slate-700 dark:text-slate-200">
          {story.period}
        </p>
      )}
      <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100 leading-snug">
        {story.headline}
      </h3>
      {story.stat && (
        <p className="mt-3">
          <span className="block text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 dark:text-slate-50">
            {story.stat.value}
          </span>
          <span className={`text-sm ${MUTED}`}>{story.stat.label}</span>
        </p>
      )}
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
        {story.blurb}
      </p>
      {story.chart && (
        <div className="mt-4">
          <Chart chart={story.chart} label={story.headline} />
        </div>
      )}
      {story.caveat && <p className={`mt-3 text-xs leading-relaxed ${MUTED}`}>{story.caveat}</p>}
      {story.link && (
        <a
          href={story.link.href}
          className="inline-block mt-3 text-sm text-blue-600 dark:text-blue-400 hover:underline"
        >
          {story.link.label} →
        </a>
      )}
    </article>
  );
}

export default function WrappedPage() {
  const [dark, toggleDark] = useDarkMode();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    loadWrapped().then(setData).catch(setError);
  }, []);

  useEffect(() => {
    document.title = `${WRAPPED_YEAR} Wrapped · Chicago Transit Alerts`;
    return () => {
      document.title = 'Chicago Transit Alerts';
    };
  }, []);

  // The content arrives after the browser has already tried (and failed) to
  // scroll to a #section link, so do it once the data is on the page.
  useEffect(() => {
    if (!data || !window.location.hash) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView?.();
  }, [data]);

  const groups = useMemo(
    () =>
      data
        ? groupSections(
            data.sections.filter((s) => s.stories.length > 0),
            data.lines ?? [],
          )
        : [],
    [data],
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-gh-canvas flex flex-col">
      <Header
        generatedAt={null}
        dark={dark}
        onToggleDark={toggleDark}
        onResetFilters={() => {
          window.location.href = '/';
        }}
        alerts={null}
        observations={null}
      />
      <main id="main" tabIndex={-1} className="max-w-3xl mx-auto px-4 py-6 space-y-8 w-full flex-1">
        <div>
          <Breadcrumb items={topLevelTrail(`${WRAPPED_YEAR} Wrapped`)} className="mb-3" />
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
            {WRAPPED_YEAR} Wrapped
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            The year on CTA and Metra, from an unofficial archive.
          </p>
          {data && (
            <div className="mt-3 rounded-lg border-2 border-blue-500 bg-blue-50 dark:bg-blue-950/40 px-4 py-3">
              <p className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-50">
                {formatDay(data.coverage.from)} – {formatDay(data.coverage.to)}, {data.year}
              </p>
              <p className="mt-0.5 text-sm text-slate-700 dark:text-slate-200">
                What this page covers. Some data starts later, so check the dates on each card.
              </p>
            </div>
          )}
          {data && data.coverage.notes.length > 0 && (
            <details className={`mt-2 text-xs ${MUTED}`}>
              <summary className="cursor-pointer select-none w-fit py-1">
                About these numbers
              </summary>
              <ul className="list-disc pl-4 space-y-1">
                {data.coverage.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </details>
          )}
          {data && (
            <nav aria-label="Sections" className="mt-3 space-y-1.5">
              {groups.map((group) => (
                <div key={group.name ?? 'all'} className="flex flex-wrap items-center gap-1.5">
                  {group.name && (
                    <span className="w-12 text-xs font-bold text-slate-700 dark:text-slate-200">
                      {group.name}
                    </span>
                  )}
                  {[
                    ...group.sections.map((s) => [s.id, s.title]),
                    ...(group.lines.length > 0 ? [[group.explorerId, group.explorerTitle]] : []),
                  ].map(([id, title]) => (
                    <a key={id} href={`#${id}`} className={PILL}>
                      {title}
                    </a>
                  ))}
                </div>
              ))}
            </nav>
          )}
        </div>

        {error && (
          <p className="text-red-600 text-sm">
            The {WRAPPED_YEAR} year in review couldn't be loaded.
          </p>
        )}
        {!error && !data && (
          <div className="h-48 bg-white dark:bg-gh-surface rounded-lg border border-slate-200 dark:border-gh-border animate-pulse" />
        )}

        {groups.map((group) => (
          <div key={group.name ?? 'all'} className="space-y-8">
            {group.name && group.sections[0]?.title !== group.name && (
              <h2 className={AGENCY}>{group.name}</h2>
            )}
            {group.sections.map((section) => (
              <Section key={section.id} section={section} />
            ))}
            {group.lines.length > 0 && (
              <LineExplorer lines={group.lines} id={group.explorerId} title={group.explorerTitle} />
            )}
          </div>
        ))}
      </main>
      <Footer />
    </div>
  );
}
