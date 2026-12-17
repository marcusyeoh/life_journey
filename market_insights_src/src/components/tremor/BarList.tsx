import { cx, focusRing } from '../../lib/utils';

export type BarListColor = 'blue' | 'amber' | 'emerald' | 'indigo' | 'gray' | 'slate';

const barFillClasses: Record<BarListColor, string> = {
  blue: 'bg-blue-500/15 dark:bg-blue-500/20',
  amber: 'bg-amber-500/15 dark:bg-amber-500/20',
  emerald: 'bg-emerald-500/15 dark:bg-emerald-500/20',
  indigo: 'bg-indigo-500/15 dark:bg-indigo-500/20',
  gray: 'bg-gray-200/70 dark:bg-gray-800/80',
  slate: 'bg-slate-200/70 dark:bg-slate-800/80',
};

const barAccentClasses: Record<BarListColor, string> = {
  blue: 'bg-blue-600 dark:bg-blue-500',
  amber: 'bg-amber-500 dark:bg-amber-400',
  emerald: 'bg-emerald-600 dark:bg-emerald-500',
  indigo: 'bg-indigo-600 dark:bg-indigo-500',
  gray: 'bg-gray-600 dark:bg-gray-400',
  slate: 'bg-slate-600 dark:bg-slate-400',
};

export interface BarListItem {
  key?: string;
  name: string;
  value: number;
  valueLabel?: string;
  secondaryLabel?: string;
  color?: BarListColor;
  [k: string]: unknown;
}

export interface BarListProps<T extends BarListItem = BarListItem> {
  data: T[];
  valueFormatter?: (value: number, item: T) => string;
  onRowClick?: (item: T) => void;
  selectedKey?: string | null;
  color?: BarListColor;
  showAnimation?: boolean;
  emptyText?: string;
  className?: string;
}

export function BarList<T extends BarListItem = BarListItem>({
  data,
  valueFormatter = (v) => v.toLocaleString(),
  onRowClick,
  selectedKey = null,
  color = 'blue',
  showAnimation = false,
  emptyText = 'No records in current slice',
  className,
}: BarListProps<T>) {
  if (!data || data.length === 0) {
    return (
      <div
        className={cx(
          'flex h-32 items-center justify-center rounded-md border border-dashed border-gray-200 text-xs text-gray-500 dark:border-gray-800 dark:text-gray-400',
          className
        )}
      >
        {emptyText}
      </div>
    );
  }

  const maxVal = Math.max(...data.map((d) => (Number.isFinite(d.value) ? d.value : 0)), 1);

  return (
    <div className={cx('space-y-1.5', className)} role="list">
      {data.map((item, idx) => {
        const itemKey = item.key ?? item.name;
        const pct = item.value > 0 ? Math.max(2, Math.min(100, (item.value / maxVal) * 100)) : 0;
        const rowColor = item.color ?? color;
        const isSelected = Boolean(selectedKey && itemKey === selectedKey);
        const formattedValue = item.valueLabel ?? valueFormatter(item.value, item);

        const rowBody = (
          <>
            <div
              className={cx(
                'absolute inset-y-0 left-0 rounded-md',
                barFillClasses[rowColor],
                showAnimation && 'transition-all duration-300'
              )}
              style={{ width: `${pct.toFixed(1)}%` }}
              aria-hidden="true"
            />
            {item.value > 0 && (
              <div
                className={cx('absolute inset-y-1.5 left-1 w-0.5 rounded-full', barAccentClasses[rowColor])}
                aria-hidden="true"
              />
            )}
            <div className="relative z-10 flex w-full items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="truncate font-medium text-gray-800 dark:text-gray-200">
                {item.name}
              </span>
              <span className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums text-gray-700 dark:text-gray-300">
                <span>{formattedValue}</span>
                {item.secondaryLabel && (
                  <span className="text-gray-500 dark:text-gray-400">
                    {item.secondaryLabel}
                  </span>
                )}
              </span>
            </div>
          </>
        );

        if (onRowClick) {
          return (
            <button
              key={itemKey || idx}
              type="button"
              role="listitem"
              aria-pressed={isSelected}
              onClick={() => onRowClick(item)}
              className={cx(
                'group relative flex w-full items-center overflow-hidden rounded-md border text-left transition-colors',
                isSelected
                  ? 'border-blue-500 bg-blue-50/40 ring-1 ring-blue-500/30 dark:border-blue-500 dark:bg-blue-950/30'
                  : 'border-transparent bg-gray-50/80 hover:border-gray-200 hover:bg-gray-100/80 dark:bg-gray-800/40 dark:hover:border-gray-700 dark:hover:bg-gray-800/70',
                focusRing
              )}
            >
              {rowBody}
            </button>
          );
        }

        return (
          <div
            key={itemKey || idx}
            role="listitem"
            className="relative flex w-full items-center overflow-hidden rounded-md bg-gray-50/80 dark:bg-gray-800/40"
          >
            {rowBody}
          </div>
        );
      })}
    </div>
  );
}
