import React from 'react';
import { Card } from '../tremor/Card';
import { Badge } from '../tremor/Badge';
import { BarChart } from '../tremor/BarChart';
import {
  buildDensityBreakdown,
  formatNum,
  type DrilldownTarget,
  type MeetRecord,
} from '../../lib/analytics';
import { cx, focusRing } from '../../lib/utils';

export interface DensityChartCardProps {
  meets: MeetRecord[];
  selectedDrilldown: DrilldownTarget | null;
  onDrilldown: (target: DrilldownTarget) => void;
}

function effRateColorClass(key: string): string {
  if (key === '<=5' || key === '6') return 'text-emerald-700 dark:text-emerald-400';
  if (key === '7') return 'text-blue-700 dark:text-blue-400';
  return 'text-amber-700 dark:text-amber-400';
}

export const DensityChartCard: React.FC<DensityChartCardProps> = ({
  meets,
  selectedDrilldown,
  onDrilldown,
}) => {
  const { rows, taggedCount, untaggedCount } = React.useMemo(
    () => buildDensityBreakdown(meets),
    [meets]
  );

  let topKey: string | null = null;
  let topCount = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].count > topCount) {
      topCount = rows[i].count;
      topKey = rows[i].key;
    }
  }

  const chartData = rows.map((r) => ({
    key: r.key,
    density: r.label,
    Meets: r.count,
    share: r.share,
    medianNominalRate: r.medianNominalRate,
    medianEffectiveRate: r.medianEffectiveRate,
    medianEffectiveHours: r.medianEffectiveHours,
  }));

  return (
    <Card>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-50">
            Court Density (Pax / Court) &amp; Effective Play Cost
          </h2>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            Doubles play-time normalized cost (4 / pax × hrs) · Click any bar or row to inspect meets
          </p>
        </div>

        <Badge variant="emerald" className="self-start font-mono tabular-nums">
          {taggedCount.toLocaleString()} / {meets.length.toLocaleString()} tagged
        </Badge>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-center">
        {/* Left: Tremor BarChart */}
        <div className="lg:col-span-5">
          <BarChart
            data={chartData}
            index="density"
            keyField="key"
            categories={['Meets']}
            colors={['emerald']}
            highlightMax
            selectedKey={
              selectedDrilldown?.type === 'density_band' ? selectedDrilldown.value : null
            }
            valueFormatter={(v) => `${v} meets`}
            tooltipFormatter={({ value, row }) => {
              const nomStr =
                typeof row.medianNominalRate === 'number'
                  ? `Nom RM ${formatNum(row.medianNominalRate, 2)}/hr`
                  : 'N/A';
              const effStr =
                typeof row.medianEffectiveRate === 'number'
                  ? `True RM ${formatNum(row.medianEffectiveRate, 2)}/play-hr`
                  : 'N/A';
              return `${value} (${row.share}%) · ${nomStr} → ${effStr}`;
            }}
            onBarClick={(row) =>
              onDrilldown({
                type: 'density_band',
                value: String(row.key),
                label: `Density: ${row.density}`,
              })
            }
            ariaLabel="Court density pax per court distribution bar chart"
          />
        </div>

        {/* Right: Clickable comparison table */}
        <div className="lg:col-span-7">
          {taggedCount === 0 ? (
            <div className="flex h-48 items-center justify-center rounded-md border border-dashed border-gray-200 bg-gray-50/50 text-xs text-gray-500 dark:border-gray-800 dark:bg-gray-900/40 dark:text-gray-400">
              No court density data in current filter slice
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50/90 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:bg-gray-950/60 dark:text-gray-400">
                  <tr>
                    <th className="px-3 py-2">Density</th>
                    <th className="px-3 py-2 text-right">Meets &amp; Share</th>
                    <th className="px-3 py-2 text-right">Nominal RM/hr</th>
                    <th className="px-3 py-2 text-right">True RM/play-hr</th>
                    <th className="px-3 py-2 text-right">Med Play</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
                  {rows.map((r) => {
                    const isPopular = Boolean(topKey && r.key === topKey && r.count > 0);
                    const isSelected = Boolean(
                      selectedDrilldown?.type === 'density_band' &&
                        selectedDrilldown.value === r.key
                    );
                    const isEmpty = r.count === 0;

                    return (
                      <tr
                        key={r.key}
                        onClick={() => {
                          if (isEmpty) return;
                          onDrilldown({
                            type: 'density_band',
                            value: r.key,
                            label: `Density: ${r.label}`,
                          });
                        }}
                        onKeyDown={(e) => {
                          if (isEmpty) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onDrilldown({
                              type: 'density_band',
                              value: r.key,
                              label: `Density: ${r.label}`,
                            });
                          }
                        }}
                        tabIndex={isEmpty ? undefined : 0}
                        role={isEmpty ? undefined : 'button'}
                        aria-pressed={isEmpty ? undefined : isSelected}
                        aria-label={
                          isEmpty
                            ? undefined
                            : `Inspect ${r.count} meets at ${r.label} density`
                        }
                        className={cx(
                          'transition-colors',
                          !isEmpty &&
                            'cursor-pointer hover:bg-blue-50/50 dark:hover:bg-blue-950/30',
                          isSelected && 'bg-blue-50/70 dark:bg-blue-950/40',
                          isEmpty && 'opacity-55',
                          !isEmpty && focusRing
                        )}
                      >
                        <td className="whitespace-nowrap px-3 py-2 font-medium text-gray-900 dark:text-gray-100">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono tabular-nums">{r.label}</span>
                            {isPopular && (
                              <Badge variant="emerald" className="px-1.5 py-0 text-[10px]">
                                #1
                              </Badge>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] font-normal text-gray-500 dark:text-gray-400">
                            {r.playNote}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-gray-700 dark:text-gray-300">
                          {r.count.toLocaleString()}{' '}
                          <span className="text-gray-400 dark:text-gray-500">
                            ({formatNum(r.share, 0)}%)
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-gray-700 dark:text-gray-300">
                          {r.medianNominalRate !== null
                            ? `RM ${formatNum(r.medianNominalRate, 2)}`
                            : '—'}
                        </td>
                        <td
                          className={cx(
                            'whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums',
                            r.medianEffectiveRate !== null
                              ? effRateColorClass(r.key)
                              : 'text-gray-400 dark:text-gray-500'
                          )}
                        >
                          {r.medianEffectiveRate !== null
                            ? `RM ${formatNum(r.medianEffectiveRate, 2)}`
                            : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-gray-700 dark:text-gray-300">
                          {r.medianEffectiveHours !== null
                            ? `${formatNum(r.medianEffectiveHours, 2)}h`
                            : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-2.5 text-[11px] text-gray-500 dark:border-gray-800/80 dark:text-gray-400">
        <span>
          True RM/play-hr applies to game formats (Social, King Court, DUPR-Rated); Drilling &amp; Coaching still show pax/ct.
        </span>
        {untaggedCount > 0 && (
          <button
            type="button"
            onClick={() =>
              onDrilldown({
                type: 'density_band',
                value: 'unspecified',
                label: 'Density: Unspecified',
              })
            }
            className={cx(
              'font-mono font-medium text-blue-700 underline-offset-2 hover:underline dark:text-blue-400',
              focusRing
            )}
          >
            Inspect {untaggedCount.toLocaleString()} unspecified
          </button>
        )}
      </div>
    </Card>
  );
};
