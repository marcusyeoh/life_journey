import React from 'react';
import { cx, focusRing } from '../../lib/utils';

export type CategoryBarColor = 'blue' | 'emerald' | 'amber' | 'indigo' | 'gray' | 'slate';

const segmentBgClasses: Record<CategoryBarColor, string> = {
  blue: 'bg-blue-600 dark:bg-blue-500',
  emerald: 'bg-emerald-500 dark:bg-emerald-500',
  amber: 'bg-amber-500 dark:bg-amber-500',
  indigo: 'bg-indigo-500 dark:bg-indigo-500',
  gray: 'bg-gray-400 dark:bg-gray-500',
  slate: 'bg-slate-500 dark:bg-slate-400',
};

const dotBgClasses: Record<CategoryBarColor, string> = {
  blue: 'bg-blue-600 dark:bg-blue-500',
  emerald: 'bg-emerald-500 dark:bg-emerald-500',
  amber: 'bg-amber-500 dark:bg-amber-500',
  indigo: 'bg-indigo-500 dark:bg-indigo-500',
  gray: 'bg-gray-400 dark:bg-gray-500',
  slate: 'bg-slate-500 dark:bg-slate-400',
};

export interface CategoryBarSegment {
  key: string;
  label: string;
  value: number;
  count?: number;
  secondaryLabel?: string;
  color?: CategoryBarColor;
}

export interface CategoryBarProps {
  segments?: CategoryBarSegment[];
  values?: number[];
  labels?: string[];
  colors?: CategoryBarColor[];
  onSegmentClick?: (segment: CategoryBarSegment, index: number) => void;
  selectedKey?: string | null;
  showLabels?: boolean;
  className?: string;
}

export const CategoryBar: React.FC<CategoryBarProps> = ({
  segments,
  values = [],
  labels = [],
  colors = ['blue', 'emerald', 'amber', 'indigo', 'gray'],
  onSegmentClick,
  selectedKey = null,
  showLabels = true,
  className,
}) => {
  const normalizedSegments: CategoryBarSegment[] = React.useMemo(() => {
    if (segments && segments.length > 0) return segments;
    return values.map((val, idx) => ({
      key: labels[idx] ?? String(idx),
      label: labels[idx] ?? `Segment ${idx + 1}`,
      value: val,
      color: colors[idx % colors.length] ?? 'blue',
    }));
  }, [segments, values, labels, colors]);

  const total = normalizedSegments.reduce((acc, s) => acc + Math.max(0, s.value), 0);

  return (
    <div className={cx('w-full space-y-2.5', className)}>
      <div
        className="flex h-2.5 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800"
        role="group"
        aria-label="Category share breakdown"
      >
        {total === 0 ? (
          <div className="h-full w-full bg-gray-200 dark:bg-gray-800" />
        ) : (
          normalizedSegments.map((seg, idx) => {
            const pct = (Math.max(0, seg.value) / total) * 100;
            if (pct <= 0) return null;
            const segColor = seg.color ?? colors[idx % colors.length] ?? 'blue';
            const isSelected = Boolean(selectedKey && seg.key === selectedKey);
            const isClickable = Boolean(onSegmentClick);

            return isClickable ? (
              <button
                key={seg.key}
                type="button"
                aria-label={`${seg.label}: ${Math.round(pct)}%`}
                aria-pressed={isSelected}
                onClick={() => onSegmentClick?.(seg, idx)}
                style={{ width: `${pct.toFixed(2)}%` }}
                className={cx(
                  'h-full transition-opacity first:rounded-l-full last:rounded-r-full hover:opacity-90',
                  segmentBgClasses[segColor],
                  isSelected && 'ring-2 ring-inset ring-white dark:ring-gray-950',
                  idx > 0 && 'border-l border-white/80 dark:border-gray-950/80',
                  focusRing
                )}
              />
            ) : (
              <div
                key={seg.key}
                style={{ width: `${pct.toFixed(2)}%` }}
                className={cx(
                  'h-full first:rounded-l-full last:rounded-r-full',
                  segmentBgClasses[segColor],
                  idx > 0 && 'border-l border-white/80 dark:border-gray-950/80'
                )}
              />
            );
          })
        )}
      </div>

      {showLabels && normalizedSegments.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          {normalizedSegments.map((seg, idx) => {
            const pct = total > 0 ? Math.round((Math.max(0, seg.value) / total) * 100) : 0;
            const segColor = seg.color ?? colors[idx % colors.length] ?? 'blue';
            const isSelected = Boolean(selectedKey && seg.key === selectedKey);
            const content = (
              <>
                <span className="flex items-center gap-1.5">
                  <span
                    className={cx('h-2 w-2 shrink-0 rounded-sm', dotBgClasses[segColor])}
                    aria-hidden="true"
                  />
                  <span className="font-medium text-gray-700 dark:text-gray-300">{seg.label}</span>
                </span>
                <span className="font-mono tabular-nums text-gray-600 dark:text-gray-400">
                  {seg.count !== undefined ? `${seg.count} (${pct}%)` : `${pct}%`}
                  {seg.secondaryLabel ? ` · ${seg.secondaryLabel}` : ''}
                </span>
              </>
            );

            return onSegmentClick ? (
              <button
                key={seg.key}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSegmentClick(seg, idx)}
                className={cx(
                  'inline-flex items-center gap-2 rounded-md border px-2 py-1 transition-colors',
                  isSelected
                    ? 'border-blue-500 bg-blue-50/70 dark:border-blue-500 dark:bg-blue-950/40'
                    : 'border-gray-200 bg-gray-50/70 hover:bg-gray-100 dark:border-gray-800 dark:bg-gray-800/40 dark:hover:bg-gray-800',
                  focusRing
                )}
              >
                {content}
              </button>
            ) : (
              <div key={seg.key} className="inline-flex items-center gap-2">
                {content}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
