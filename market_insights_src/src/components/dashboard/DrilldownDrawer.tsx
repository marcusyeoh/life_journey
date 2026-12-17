import React from 'react';
import { ExternalLink, Search } from 'lucide-react';
import { Badge } from '../tremor/Badge';
import { Button } from '../tremor/Button';
import {
  Drawer,
  DrawerBody,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '../tremor/Drawer';
import {
  SKILL_SHORT,
  computeNumericStats,
  formatMyr,
  formatNum,
  formatPaxPerCourt,
  sortMeets,
  type DrilldownTarget,
  type MeetRecord,
  type SortKey,
} from '../../lib/analytics';
import { densityBadgeVariant, formatBadgeVariant, skillBadgeVariant } from './SessionDirectory';
import { cx, focusInput, focusRing } from '../../lib/utils';

export interface DrilldownDrawerProps {
  open: boolean;
  drilldown: DrilldownTarget | null;
  meets: MeetRecord[];
  onClose: () => void;
}

const INITIAL_VISIBLE = 25;
const LOAD_STEP = 30;

export const DrilldownDrawer: React.FC<DrilldownDrawerProps> = ({
  open,
  drilldown,
  meets,
  onClose,
}) => {
  const [search, setSearch] = React.useState('');
  const [sortKey, setSortKey] = React.useState<SortKey>('date_asc');
  const [visibleCount, setVisibleCount] = React.useState(INITIAL_VISIBLE);

  // Preserve the active slice while the slide-out exit animation plays
  const cachedRef = React.useRef<{ drilldown: DrilldownTarget | null; meets: MeetRecord[] }>({
    drilldown,
    meets,
  });
  if (open && drilldown) {
    cachedRef.current = { drilldown, meets };
  }
  const activeDrilldown = open && drilldown ? drilldown : cachedRef.current.drilldown;
  const activeMeets = open && drilldown ? meets : cachedRef.current.meets;

  React.useEffect(() => {
    setSearch('');
    setSortKey('date_asc');
    setVisibleCount(INITIAL_VISIBLE);
  }, [drilldown?.type, drilldown?.value]);

  React.useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE);
  }, [search, sortKey]);

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? activeMeets.filter((m) =>
          [m.title, m.venue, m.club, m.sub_area, m.dupr, m.code]
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
      : activeMeets;
    return sortMeets(list, sortKey);
  }, [activeMeets, search, sortKey]);

  const visibleMeets = React.useMemo(
    () => filtered.slice(0, visibleCount),
    [filtered, visibleCount]
  );

  const feeStats = React.useMemo(
    () =>
      computeNumericStats(
        filtered.length,
        filtered.map((m) => m.fee_myr)
      ),
    [filtered]
  );
  const rateStats = React.useMemo(
    () =>
      computeNumericStats(
        filtered.length,
        filtered.map((m) => m.rate_per_hour_myr)
      ),
    [filtered]
  );
  const effRateStats = React.useMemo(
    () =>
      computeNumericStats(
        filtered.length,
        filtered.map((m) => m.effective_rate_per_hour_myr)
      ),
    [filtered]
  );

  const klCount = filtered.filter((m) => m.region === 'KL City').length;
  const selCount = filtered.filter((m) => m.region === 'Selangor / Klang Valley').length;

  return (
    <Drawer
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DrawerContent showCloseButton aria-describedby="drilldown-drawer-desc">
        <DrawerHeader className="pr-12">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <DrawerTitle className="truncate">
                {activeDrilldown?.label || 'Category Breakdown'}
              </DrawerTitle>
              <Badge variant="blue" className="font-mono tabular-nums">
                {filtered.length.toLocaleString()} {filtered.length === 1 ? 'meet' : 'meets'}
              </Badge>
            </div>
            <DrawerDescription id="drilldown-drawer-desc">
              Filtered drill-down slice · Click any Reclub link to open the original meet
            </DrawerDescription>
          </div>
        </DrawerHeader>

        <DrawerBody className="space-y-4">
          {/* 3-cell summary */}
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-md border border-gray-200 bg-gray-50/70 p-2.5 dark:border-gray-800 dark:bg-gray-900">
              <div className="text-[11px] font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                Median Fee
              </div>
              <div className="mt-1 whitespace-nowrap font-mono text-sm font-semibold tabular-nums text-gray-900 dark:text-gray-50">
                {feeStats.median !== null ? `RM ${formatNum(feeStats.median, 2)}` : '—'}
              </div>
            </div>

            <div className="rounded-md border border-gray-200 bg-gray-50/70 p-2.5 dark:border-gray-800 dark:bg-gray-900">
              <div className="text-[11px] font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                Median / hr
              </div>
              <div className="mt-1 whitespace-nowrap font-mono text-sm font-semibold tabular-nums text-blue-700 dark:text-blue-400">
                {rateStats.median !== null ? `RM ${formatNum(rateStats.median, 2)}/hr` : '—'}
              </div>
              {effRateStats.median !== null && (
                <div className="mt-0.5 whitespace-nowrap font-mono text-[11px] font-medium tabular-nums text-emerald-700 dark:text-emerald-400">
                  RM {formatNum(effRateStats.median, 2)}/play
                </div>
              )}
            </div>

            <div className="rounded-md border border-gray-200 bg-gray-50/70 p-2.5 dark:border-gray-800 dark:bg-gray-900">
              <div className="text-[11px] font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                KL / Sel
              </div>
              <div className="mt-1 whitespace-nowrap font-mono text-sm font-semibold tabular-nums text-gray-900 dark:text-gray-50">
                {klCount} / {selCount}
              </div>
            </div>
          </div>

          {/* Search & Sort */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400"
                aria-hidden="true"
              />
              <input
                id="drawer-search"
                name="drawerSearch"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter inside this slice…"
                aria-label="Search within drill-down meets"
                className={cx(
                  'w-full rounded-md border border-gray-200 bg-white py-1.5 pl-8 pr-3 text-base text-gray-900 placeholder:text-gray-400 sm:text-xs',
                  'dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500',
                  focusInput
                )}
              />
            </div>

            <select
              id="drawer-sort"
              name="drawerSort"
              aria-label="Sort drill-down meets"
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              className={cx(
                'rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-base font-medium text-gray-800 sm:text-xs',
                'dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200',
                focusInput
              )}
            >
              <option value="date_asc">Soonest</option>
              <option value="fee_asc">Fee: Low → High</option>
              <option value="fee_desc">Fee: High → Low</option>
              <option value="rate_asc">Rate: Low → High</option>
              <option value="rate_desc">Rate: High → Low</option>
              <option value="eff_rate_asc">Play Rate: Low → High</option>
              <option value="eff_rate_desc">Play Rate: High → Low</option>
            </select>
          </div>

          {/* Scrollable Meet List */}
          {filtered.length === 0 ? (
            <div className="flex h-36 items-center justify-center rounded-md border border-dashed border-gray-200 text-xs text-gray-500 dark:border-gray-800 dark:text-gray-400">
              No meets match this search inside the selected category.
            </div>
          ) : (
            <div className="space-y-2.5">
              {visibleMeets.map((m) => (
                <div
                  key={m.code}
                  className="rounded-lg border border-gray-200 bg-white p-3.5 transition-colors hover:border-gray-300 dark:border-gray-800 dark:bg-gray-900/70 dark:hover:border-gray-700"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                        {m.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-500 dark:text-gray-400">
                        <span className="font-mono tabular-nums text-gray-700 dark:text-gray-300">
                          {m.date} · {m.time}
                        </span>
                        <span>·</span>
                        <span>{m.venue}</span>
                        {m.sub_area && (
                          <>
                            <span>·</span>
                            <span>{m.sub_area}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div className="font-mono text-sm font-semibold tabular-nums text-gray-900 dark:text-gray-50">
                        {formatMyr(m.fee_myr)}
                      </div>
                      <div className="font-mono text-xs tabular-nums text-blue-700 dark:text-blue-400">
                        {m.rate_per_hour_myr !== null
                          ? `RM ${formatNum(m.rate_per_hour_myr, 2)}/hr`
                          : '—'}
                      </div>
                      {m.effective_rate_per_hour_myr !== null &&
                        m.effective_rate_per_hour_myr !== undefined && (
                          <div className="font-mono text-[11px] tabular-nums text-emerald-700 dark:text-emerald-400">
                            RM {formatNum(m.effective_rate_per_hour_myr, 2)}/play
                            {m.effective_play_hours !== null && m.effective_play_hours !== undefined
                              ? ` (${formatNum(m.effective_play_hours, 2)}h)`
                              : ''}
                          </div>
                        )}
                    </div>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={formatBadgeVariant(m.primary_format)}>
                        {m.primary_format}
                      </Badge>
                      <Badge variant={skillBadgeVariant(m.skill_bucket)}>
                        {m.dupr ? `DUPR ${m.dupr}` : SKILL_SHORT[m.skill_bucket] || m.skill_bucket}
                      </Badge>
                      {m.pax_per_court !== null && m.pax_per_court !== undefined && (
                        <Badge variant={densityBadgeVariant(m.pax_per_court)}>
                          {formatPaxPerCourt(m.pax_per_court)}
                        </Badge>
                      )}
                      {m.hours !== null && (
                        <span className="font-mono text-[11px] tabular-nums text-gray-500 dark:text-gray-400">
                          {formatNum(m.hours, 1)}h
                        </span>
                      )}
                    </div>

                    <a
                      href={`https://reclub.co/m/${encodeURIComponent(m.code)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cx(
                        'inline-flex items-center gap-1 rounded-md border border-gray-200 bg-gray-50 px-2 py-1 text-xs font-medium text-gray-700 transition-colors hover:border-blue-300 hover:bg-white hover:text-blue-700',
                        'dark:border-gray-800 dark:bg-gray-950 dark:text-gray-300 dark:hover:border-blue-700 dark:hover:text-blue-400',
                        focusRing
                      )}
                    >
                      <span>Open</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                </div>
              ))}

              {filtered.length > visibleCount && (
                <div className="pt-1 text-center">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setVisibleCount((prev) => prev + LOAD_STEP)}
                  >
                    Show more ({Math.min(LOAD_STEP, filtered.length - visibleCount)} of{' '}
                    {filtered.length - visibleCount} remaining)
                  </Button>
                </div>
              )}
            </div>
          )}
        </DrawerBody>

        <DrawerFooter className="justify-end">
          <DrawerClose asChild>
            <Button variant="primary" size="sm">
              Close
            </Button>
          </DrawerClose>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
};
