import React from 'react';
import { Card } from '../tremor/Card';
import { Badge } from '../tremor/Badge';
import {
  buildDayTimeGrid,
  formatNum,
  type DayTimeCell,
  type DrilldownTarget,
  type MeetRecord,
  type WindowMode,
} from '../../lib/analytics';
import { cx, focusRing } from '../../lib/utils';

export interface DayTimeHeatmapProps {
  meets: MeetRecord[];
  windowMode: WindowMode;
  selectedDrilldown: DrilldownTarget | null;
  onCellClick: (target: DrilldownTarget) => void;
}

function getIntensityClasses(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) {
    return 'border-gray-100 bg-gray-50/70 text-gray-400 dark:border-gray-800/80 dark:bg-gray-900/40 dark:text-gray-600';
  }
  const ratio = count / maxCount;
  if (ratio >= 0.78) {
    return 'border-blue-300 bg-blue-600 text-white hover:bg-blue-700 dark:border-blue-500 dark:bg-blue-600 dark:text-white dark:hover:bg-blue-500';
  }
  if (ratio >= 0.52) {
    return 'border-blue-200 bg-blue-500/20 text-blue-950 hover:bg-blue-500/30 dark:border-blue-700/70 dark:bg-blue-500/30 dark:text-blue-50 dark:hover:bg-blue-500/40';
  }
  if (ratio >= 0.28) {
    return 'border-blue-200/80 bg-blue-100/80 text-blue-950 hover:bg-blue-200/70 dark:border-blue-800/70 dark:bg-blue-900/40 dark:text-blue-100 dark:hover:bg-blue-900/60';
  }
  return 'border-blue-100 bg-blue-50/80 text-blue-900 hover:bg-blue-100/80 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-200 dark:hover:bg-blue-950/70';
}

export const DayTimeHeatmap: React.FC<DayTimeHeatmapProps> = ({
  meets,
  windowMode,
  selectedDrilldown,
  onCellClick,
}) => {
  const grid = React.useMemo(() => buildDayTimeGrid(meets, windowMode), [meets, windowMode]);

  const handleSelectCell = (cell: DayTimeCell) => {
    if (cell.count <= 0) return;
    onCellClick({
      type: 'day_time',
      value: cell.cellKey,
      label: `${cell.rowLabel} · ${cell.bucketLabel}`,
    });
  };

  return (
    <Card>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-50">
            Day × Time-of-Day Supply &amp; Price Grid
          </h2>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            {windowMode === 'primary'
              ? 'Active 4-day calendar dates split by start window · Click any populated cell to drill down'
              : 'Weekday pattern across selected pool · Click any populated cell to drill down'}
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          <div className="hidden items-center gap-1 text-[11px] text-gray-500 dark:text-gray-400 sm:flex">
            <span>Low</span>
            <span className="h-2.5 w-3.5 rounded-xs border border-blue-100 bg-blue-50 dark:border-blue-900 dark:bg-blue-950/50" />
            <span className="h-2.5 w-3.5 rounded-xs border border-blue-200 bg-blue-100 dark:border-blue-800 dark:bg-blue-900/40" />
            <span className="h-2.5 w-3.5 rounded-xs border border-blue-300 bg-blue-500/25 dark:border-blue-700 dark:bg-blue-500/35" />
            <span className="h-2.5 w-3.5 rounded-xs bg-blue-600" />
            <span>High</span>
          </div>
          <Badge variant="neutral" className="font-mono tabular-nums">
            {grid.totalCount.toLocaleString()} slotted
          </Badge>
        </div>
      </div>

      {grid.totalCount === 0 ? (
        <div className="mt-4 flex h-36 items-center justify-center rounded-md border border-dashed border-gray-200 bg-gray-50/50 text-xs text-gray-500 dark:border-gray-800 dark:bg-gray-900/40 dark:text-gray-400">
          No dated sessions with start times match the active filters
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[540px] border-separate border-spacing-2 text-left">
            <thead>
              <tr>
                <th className="w-36 pb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                  {windowMode === 'primary' ? 'Date' : 'Day'}
                </th>
                {grid.columns.map((col) => (
                  <th
                    key={col.key}
                    className="pb-1 text-center text-xs font-medium text-gray-700 dark:text-gray-300"
                  >
                    <span>{col.shortLabel}</span>{' '}
                    <span className="font-mono text-[11px] font-normal text-gray-500 dark:text-gray-400">
                      ({col.rangeLabel})
                    </span>
                  </th>
                ))}
                <th className="w-20 pb-1 text-right text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {grid.rows.map((row) => (
                <tr key={row.rowKey}>
                  <td className="pr-2 align-middle">
                    <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                      {row.rowLabel}
                    </div>
                    {row.subLabel && (
                      <div className="font-mono text-[11px] text-gray-500 dark:text-gray-400">
                        {row.subLabel}
                      </div>
                    )}
                  </td>

                  {row.cells.map((cell) => {
                    const isPopulated = cell.count > 0;
                    const isSelected = Boolean(
                      selectedDrilldown?.type === 'day_time' &&
                        selectedDrilldown.value === cell.cellKey
                    );
                    const highDensity =
                      isPopulated && grid.maxCount > 0 && cell.count / grid.maxCount >= 0.78;
                    const tone = getIntensityClasses(cell.count, grid.maxCount);

                    return (
                      <td key={cell.cellKey} className="align-middle">
                        {isPopulated ? (
                          <button
                            type="button"
                            onClick={() => handleSelectCell(cell)}
                            aria-pressed={isSelected}
                            aria-label={`Inspect ${cell.count} meets on ${cell.rowLabel} ${cell.bucketLabel}`}
                            className={cx(
                              'flex w-full flex-col items-center justify-center rounded-md border px-3 py-2.5 text-center transition-all',
                              tone,
                              isSelected &&
                                'ring-2 ring-blue-600 ring-offset-2 ring-offset-white dark:ring-blue-400 dark:ring-offset-gray-900',
                              focusRing
                            )}
                          >
                            <span className="whitespace-nowrap font-mono text-sm font-semibold tabular-nums">
                              {cell.count} {cell.count === 1 ? 'meet' : 'meets'}
                            </span>
                            <span
                              className={cx(
                                'mt-0.5 whitespace-nowrap font-mono text-[11px] tabular-nums',
                                highDensity
                                  ? 'text-blue-100'
                                  : 'text-gray-600 dark:text-gray-300'
                              )}
                            >
                              {cell.medianRate !== null
                                ? `RM ${formatNum(cell.medianRate, 2)}/hr`
                                : 'No rate'}
                            </span>
                          </button>
                        ) : (
                          <div
                            className={cx(
                              'flex w-full flex-col items-center justify-center rounded-md border px-3 py-2.5 text-center',
                              tone
                            )}
                            aria-label={`0 meets on ${cell.rowLabel} ${cell.bucketLabel}`}
                          >
                            <span className="font-mono text-xs tabular-nums">0</span>
                            <span className="mt-0.5 font-mono text-[11px]">—</span>
                          </div>
                        )}
                      </td>
                    );
                  })}

                  <td className="pl-2 text-right align-middle font-mono text-xs font-medium tabular-nums text-gray-600 dark:text-gray-300">
                    {row.totalCount.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
};
