import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, Search } from 'lucide-react';
import { Badge, type BadgeVariant } from '../tremor/Badge';
import { Button } from '../tremor/Button';
import { Card } from '../tremor/Card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  TableRoot,
} from '../tremor/Table';
import {
  SKILL_SHORT,
  formatMyr,
  formatNum,
  formatPaxPerCourt,
  type MeetRecord,
  type SortKey,
} from '../../lib/analytics';
import { cx, focusInput, focusRing } from '../../lib/utils';

export interface SessionDirectoryProps {
  meets: MeetRecord[];
  search: string;
  sortKey: SortKey;
  onSearchChange: (value: string) => void;
  onSortChange: (key: SortKey) => void;
}

const PAGE_SIZE = 30;

const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: 'date_asc', label: 'Date & Time (Soonest)' },
  { value: 'date_desc', label: 'Date & Time (Latest)' },
  { value: 'fee_asc', label: 'Session Fee (Low → High)' },
  { value: 'fee_desc', label: 'Session Fee (High → Low)' },
  { value: 'rate_asc', label: 'Hourly Rate (Low → High)' },
  { value: 'rate_desc', label: 'Hourly Rate (High → Low)' },
  { value: 'eff_rate_asc', label: 'True Play Rate (Low → High)' },
  { value: 'eff_rate_desc', label: 'True Play Rate (High → Low)' },
  { value: 'duration_asc', label: 'Duration (Shortest)' },
  { value: 'duration_desc', label: 'Duration (Longest)' },
  { value: 'skill_asc', label: 'Skill Tier (Open → Adv.)' },
  { value: 'skill_desc', label: 'Skill Tier (Adv. → Open)' },
];

export function formatBadgeVariant(format: string): BadgeVariant {
  if (format === 'King Court') return 'amber';
  if (format === 'DUPR-Rated') return 'indigo';
  if (format === 'Drilling') return 'emerald';
  if (format === 'Coaching') return 'neutral';
  return 'blue';
}

export function skillBadgeVariant(skillBucket: string): BadgeVariant {
  if (skillBucket === 'Advanced (3.5+)') return 'amber';
  if (skillBucket === 'Intermediate (3.0–3.49)') return 'indigo';
  if (skillBucket === 'Low Intermediate (2.5–2.99)') return 'blue';
  if (skillBucket === 'Beginner (<2.5)') return 'emerald';
  return 'neutral';
}

export function densityBadgeVariant(pax: number | null | undefined): BadgeVariant {
  if (pax === null || pax === undefined || !Number.isFinite(pax)) return 'neutral';
  if (pax <= 6.4) return 'emerald';
  if (pax <= 7.4) return 'blue';
  if (pax <= 8.4) return 'amber';
  return 'error';
}

function formatShortDate(dateStr: string): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || '—';
  const d = new Date(dateStr + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return dateStr;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export const SessionDirectory: React.FC<SessionDirectoryProps> = ({
  meets,
  search,
  sortKey,
  onSearchChange,
  onSortChange,
}) => {
  const [page, setPage] = React.useState(0);
  const [visibleLimit, setVisibleLimit] = React.useState(PAGE_SIZE);

  React.useEffect(() => {
    setPage(0);
    setVisibleLimit(PAGE_SIZE);
  }, [meets, sortKey, search]);

  const total = meets.length;
  const startIdx = page * PAGE_SIZE;
  const endIdx = Math.min(total, startIdx + visibleLimit);
  const pageRows = meets.slice(startIdx, endIdx);
  const hasPrev = page > 0;
  const hasMore = endIdx < total;
  const canShowMore = hasMore && visibleLimit < total - startIdx;

  const toggleHeaderSort = (ascKey: SortKey, descKey: SortKey) => {
    onSortChange(sortKey === ascKey ? descKey : ascKey);
  };

  const renderSortIcon = (ascKey: SortKey, descKey: SortKey) => {
    if (sortKey === ascKey) return <ArrowUp className="h-3 w-3 text-blue-600 dark:text-blue-400" />;
    if (sortKey === descKey) return <ArrowDown className="h-3 w-3 text-blue-600 dark:text-blue-400" />;
    return <ArrowUpDown className="h-3 w-3 text-gray-400" />;
  };

  return (
    <section aria-label="Session directory">
      <Card noPadding>
        <div className="flex flex-col gap-3 border-b border-gray-200 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-5 dark:border-gray-800">
          <div>
            <h2 className="text-base font-semibold text-gray-900 dark:text-gray-50">
              Session Directory
            </h2>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              {total === 0
                ? 'No sessions match current filters'
                : `Showing ${startIdx + 1}–${endIdx} of ${total.toLocaleString()} public sessions`}
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400"
                aria-hidden="true"
              />
              <input
                id="directory-search"
                name="directorySearch"
                type="search"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search title, venue, club, DUPR…"
                aria-label="Search sessions in directory"
                className={cx(
                  'w-full rounded-md border border-gray-200 bg-white py-1.5 pl-8 pr-3 text-xs text-gray-900 placeholder:text-gray-400 sm:w-64',
                  'dark:border-gray-800 dark:bg-gray-950 dark:text-gray-100 dark:placeholder:text-gray-500',
                  focusInput
                )}
              />
            </div>

            <select
              id="directory-sort"
              name="directorySort"
              aria-label="Sort sessions"
              value={sortKey}
              onChange={(e) => onSortChange(e.target.value as SortKey)}
              className={cx(
                'rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-800',
                'dark:border-gray-800 dark:bg-gray-950 dark:text-gray-200',
                focusInput
              )}
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <TableRoot>
          <Table>
            <TableHead>
              <TableRow className="hover:bg-transparent dark:hover:bg-transparent">
                <TableHeaderCell>
                  <button
                    type="button"
                    onClick={() => toggleHeaderSort('date_asc', 'date_desc')}
                    className={cx('inline-flex items-center gap-1 font-semibold uppercase tracking-wide', focusRing)}
                  >
                    <span>Date &amp; Time</span>
                    {renderSortIcon('date_asc', 'date_desc')}
                  </button>
                </TableHeaderCell>
                <TableHeaderCell>Session &amp; Club</TableHeaderCell>
                <TableHeaderCell>Venue &amp; Area</TableHeaderCell>
                <TableHeaderCell>
                  <button
                    type="button"
                    onClick={() => toggleHeaderSort('skill_asc', 'skill_desc')}
                    className={cx('inline-flex items-center gap-1 font-semibold uppercase tracking-wide', focusRing)}
                  >
                    <span>Format &amp; Skill</span>
                    {renderSortIcon('skill_asc', 'skill_desc')}
                  </button>
                </TableHeaderCell>
                <TableHeaderCell className="text-right">
                  <button
                    type="button"
                    onClick={() => toggleHeaderSort('duration_asc', 'duration_desc')}
                    className={cx('inline-flex items-center justify-end gap-1 font-semibold uppercase tracking-wide', focusRing)}
                  >
                    <span>Hrs</span>
                    {renderSortIcon('duration_asc', 'duration_desc')}
                  </button>
                </TableHeaderCell>
                <TableHeaderCell className="text-right">
                  <button
                    type="button"
                    onClick={() => toggleHeaderSort('fee_asc', 'fee_desc')}
                    className={cx('inline-flex items-center justify-end gap-1 font-semibold uppercase tracking-wide', focusRing)}
                  >
                    <span>Fee</span>
                    {renderSortIcon('fee_asc', 'fee_desc')}
                  </button>
                </TableHeaderCell>
                <TableHeaderCell className="text-right">
                  <button
                    type="button"
                    onClick={() => toggleHeaderSort('rate_asc', 'rate_desc')}
                    className={cx('inline-flex items-center justify-end gap-1 font-semibold uppercase tracking-wide', focusRing)}
                  >
                    <span>RM / hr</span>
                    {renderSortIcon('rate_asc', 'rate_desc')}
                  </button>
                </TableHeaderCell>
                <TableHeaderCell className="text-right">Reclub</TableHeaderCell>
              </TableRow>
            </TableHead>

            <TableBody>
              {pageRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="py-10 text-center text-xs text-gray-500 dark:text-gray-400">
                    No meets match your active search and filter criteria.
                  </TableCell>
                </TableRow>
              ) : (
                pageRows.map((m) => (
                  <TableRow key={m.code}>
                    <TableCell className="whitespace-nowrap">
                      <div className="font-medium text-gray-900 dark:text-gray-100">
                        {formatShortDate(m.date)}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 font-mono text-xs tabular-nums text-gray-500 dark:text-gray-400">
                        <span>{m.time || '—'}</span>
                        {m.peak_window === 'Peak' && (
                          <Badge variant="amber" className="px-1.5 py-0 text-[10px]">
                            Peak
                          </Badge>
                        )}
                      </div>
                    </TableCell>

                    <TableCell className="max-w-xs">
                      <div className="line-clamp-2 font-medium text-gray-900 dark:text-gray-100">
                        {m.title}
                      </div>
                      <div className="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">
                        {m.club || 'Public Club'}
                      </div>
                    </TableCell>

                    <TableCell className="max-w-[200px]">
                      <div className="truncate font-medium text-gray-800 dark:text-gray-200">
                        {m.venue || 'Unspecified'}
                      </div>
                      <div className="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">
                        {m.sub_area || m.region}
                      </div>
                    </TableCell>

                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant={formatBadgeVariant(m.primary_format)}>
                          {m.primary_format}
                        </Badge>
                        <Badge variant={skillBadgeVariant(m.skill_bucket)}>
                          {m.dupr ? `DUPR ${m.dupr}` : SKILL_SHORT[m.skill_bucket] || m.skill_bucket}
                        </Badge>
                      </div>
                    </TableCell>

                    <TableCell className="whitespace-nowrap text-right font-mono tabular-nums text-gray-700 dark:text-gray-300">
                      <div>{m.hours !== null ? `${formatNum(m.hours, 1)}h` : '—'}</div>
                      {m.pax_per_court !== null && m.pax_per_court !== undefined && (
                        <div
                          className="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400"
                          title={[
                            m.max_players ? `${m.max_players} max pax` : null,
                            m.court_count ? `${m.court_count} courts` : null,
                            m.effective_play_hours ? `~${formatNum(m.effective_play_hours, 2)}h play` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        >
                          {formatPaxPerCourt(m.pax_per_court)}
                        </div>
                      )}
                    </TableCell>

                    <TableCell className="whitespace-nowrap text-right font-mono font-medium tabular-nums text-gray-900 dark:text-gray-100">
                      {formatMyr(m.fee_myr)}
                    </TableCell>

                    <TableCell className="whitespace-nowrap text-right font-mono font-medium tabular-nums text-blue-700 dark:text-blue-400">
                      <div>
                        {m.rate_per_hour_myr !== null
                          ? `RM ${formatNum(m.rate_per_hour_myr, 2)}`
                          : '—'}
                      </div>
                      {m.effective_rate_per_hour_myr !== null &&
                        m.effective_rate_per_hour_myr !== undefined && (
                          <div className="mt-0.5 text-[11px] font-normal text-emerald-700 dark:text-emerald-400">
                            RM {formatNum(m.effective_rate_per_hour_myr, 2)}/play
                          </div>
                        )}
                    </TableCell>

                    <TableCell className="whitespace-nowrap text-right">
                      <a
                        href={`https://reclub.co/m/${encodeURIComponent(m.code)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={cx(
                          'inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 transition-colors hover:border-blue-300 hover:text-blue-700',
                          'dark:border-gray-800 dark:bg-gray-950 dark:text-gray-300 dark:hover:border-blue-700 dark:hover:text-blue-400',
                          focusRing
                        )}
                      >
                        <span>Open</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableRoot>

        {total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 px-4 py-3.5 sm:px-6 dark:border-gray-800">
            <span className="font-mono text-xs tabular-nums text-gray-500 dark:text-gray-400">
              {startIdx + 1}–{endIdx} of {total.toLocaleString()} meets
            </span>

            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="xs"
                disabled={!hasPrev}
                onClick={() => {
                  setPage((p) => Math.max(0, p - 1));
                  setVisibleLimit(PAGE_SIZE);
                }}
              >
                Prev
              </Button>

              {canShowMore && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => setVisibleLimit((v) => v + PAGE_SIZE)}
                >
                  Show +30 More
                </Button>
              )}

              <Button
                variant="secondary"
                size="xs"
                disabled={!hasMore}
                onClick={() => {
                  setPage((p) => p + 1);
                  setVisibleLimit(PAGE_SIZE);
                }}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>
    </section>
  );
};
