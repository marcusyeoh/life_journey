import React from 'react';
import { Card } from '../tremor/Card';
import { Badge } from '../tremor/Badge';
import { BarChart } from '../tremor/BarChart';
import {
  buildDurationBreakdown,
  formatNum,
  type DrilldownTarget,
  type MeetRecord,
} from '../../lib/analytics';
import { cx, focusRing } from '../../lib/utils';

export interface DurationChartCardProps {
  meets: MeetRecord[];
  selectedDrilldown: DrilldownTarget | null;
  onDrilldown: (target: DrilldownTarget) => void;
}

export const DurationChartCard: React.FC<DurationChartCardProps> = ({
  meets,
  selectedDrilldown,
  onDrilldown,
}) => {
  const rows = React.useMemo(() => buildDurationBreakdown(meets), [meets]);
  const totalWithHours = rows.reduce((acc, r) => acc + r.count, 0);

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
    length: r.label,
    Meets: r.count,
    share: r.share,
    medianFee: r.medianFee,
    medianRate: r.medianRate,
  }));

  return (
    <Card>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-50">
            Session Duration (Game Length) Supply &amp; Pricing
          </h2>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            Popularity and median pricing across session lengths · Click any bar or row to inspect meets
          </p>
        </div>

        <Badge variant="indigo" className="self-start font-mono tabular-nums">
          {totalWithHours.toLocaleString()} timed
        </Badge>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-center">
        {/* Left/top: Tremor BarChart */}
        <div className="lg:col-span-6">
          <BarChart
            data={chartData}
            index="length"
            keyField="key"
            categories={['Meets']}
            colors={['indigo']}
            highlightMax
            selectedKey={
              selectedDrilldown?.type === 'duration_band' ? selectedDrilldown.value : null
            }
            valueFormatter={(v) => `${v} meets`}
            tooltipFormatter={({ value, row }) => {
              const feeStr =
                typeof row.medianFee === 'number'
                  ? `RM ${formatNum(row.medianFee, 2)}/sess`
                  : 'N/A';
              const rateStr =
                typeof row.medianRate === 'number'
                  ? `RM ${formatNum(row.medianRate, 2)}/hr`
                  : 'N/A';
              return `${value} (${row.share}%) · ${feeStr} · ${rateStr}`;
            }}
            onBarClick={(row) =>
              onDrilldown({
                type: 'duration_band',
                value: String(row.key),
                label: `Duration: ${row.length}`,
              })
            }
            ariaLabel="Session duration game length distribution bar chart"
          />
        </div>

        {/* Right/bottom: Compact clickable 6-row summary table */}
        <div className="lg:col-span-6">
          {totalWithHours === 0 ? (
            <div className="flex h-48 items-center justify-center rounded-md border border-dashed border-gray-200 bg-gray-50/50 text-xs text-gray-500 dark:border-gray-800 dark:bg-gray-900/40 dark:text-gray-400">
              No duration data in current filter slice
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50/90 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:bg-gray-950/60 dark:text-gray-400">
                  <tr>
                    <th className="px-3 py-2">Length</th>
                    <th className="px-3 py-2 text-right">Meets &amp; Share</th>
                    <th className="px-3 py-2 text-right">Median Fee</th>
                    <th className="px-3 py-2 text-right">Median RM/hr</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
                  {rows.map((r) => {
                    const isPopular = Boolean(topKey && r.key === topKey && r.count > 0);
                    const isSelected = Boolean(
                      selectedDrilldown?.type === 'duration_band' &&
                        selectedDrilldown.value === r.key
                    );
                    const isEmpty = r.count === 0;

                    return (
                      <tr
                        key={r.key}
                        onClick={() => {
                          if (isEmpty) return;
                          onDrilldown({
                            type: 'duration_band',
                            value: r.key,
                            label: `Duration: ${r.label}`,
                          });
                        }}
                        onKeyDown={(e) => {
                          if (isEmpty) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onDrilldown({
                              type: 'duration_band',
                              value: r.key,
                              label: `Duration: ${r.label}`,
                            });
                          }
                        }}
                        tabIndex={isEmpty ? undefined : 0}
                        role={isEmpty ? undefined : 'button'}
                        aria-pressed={isEmpty ? undefined : isSelected}
                        aria-label={
                          isEmpty
                            ? undefined
                            : `Inspect ${r.count} meets with ${r.label} duration`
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
                              <Badge variant="indigo" className="px-1.5 py-0 text-[10px]">
                                #1
                              </Badge>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-gray-800 dark:text-gray-200">
                          <span>{r.count.toLocaleString()}</span>{' '}
                          <span className="text-gray-500 dark:text-gray-400">
                            ({Math.round(r.share)}%)
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-gray-700 dark:text-gray-300">
                          {r.medianFee !== null ? `RM ${formatNum(r.medianFee, 2)}` : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-medium tabular-nums text-blue-700 dark:text-blue-400">
                          {r.medianRate !== null ? `RM ${formatNum(r.medianRate, 2)}` : '—'}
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
    </Card>
  );
};
