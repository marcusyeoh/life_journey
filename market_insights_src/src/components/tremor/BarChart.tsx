import React from 'react';
import {
  Bar,
  BarChart as RechartsBarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { cx } from '../../lib/utils';

export type BarChartColor = 'blue' | 'amber' | 'emerald' | 'indigo' | 'gray' | 'slate';

const COLOR_HEX: Record<BarChartColor, { fill: string; muted: string; ring: string }> = {
  blue: { fill: '#2563eb', muted: '#93c5fd', ring: '#1d4ed8' },
  amber: { fill: '#d97706', muted: '#fcd34d', ring: '#b45309' },
  emerald: { fill: '#059669', muted: '#6ee7b7', ring: '#047857' },
  indigo: { fill: '#4f46e5', muted: '#a5b4fc', ring: '#4338ca' },
  gray: { fill: '#4b5563', muted: '#d1d5db', ring: '#374151' },
  slate: { fill: '#475569', muted: '#cbd5e1', ring: '#334155' },
};

export interface BarChartTooltipEntry<T extends Record<string, unknown>> {
  category: string;
  value: number;
  row: T;
}

export interface BarChartProps<T extends Record<string, unknown>> {
  data: T[];
  index: keyof T & string;
  categories: string[];
  colors?: BarChartColor[];
  keyField?: keyof T & string;
  selectedKey?: string | null;
  highlightMax?: boolean;
  valueFormatter?: (value: number) => string;
  tooltipFormatter?: (entry: BarChartTooltipEntry<T>) => React.ReactNode;
  onBarClick?: (row: T, category: string) => void;
  showGridLines?: boolean;
  showXAxis?: boolean;
  showYAxis?: boolean;
  yAxisWidth?: number;
  className?: string;
  emptyText?: string;
  ariaLabel?: string;
}

interface CustomTooltipProps<T extends Record<string, unknown>> {
  active?: boolean;
  payload?: Array<{
    name?: string;
    value?: number;
    color?: string;
    dataKey?: string;
    payload?: T;
  }>;
  label?: string | number;
  valueFormatter: (value: number) => string;
  tooltipFormatter?: (entry: BarChartTooltipEntry<T>) => React.ReactNode;
}

function CustomTooltip<T extends Record<string, unknown>>({
  active,
  payload,
  label,
  valueFormatter,
  tooltipFormatter,
}: CustomTooltipProps<T>) {
  if (!active || !payload || payload.length === 0) return null;

  return (
    <div className="rounded-md border border-gray-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-gray-800 dark:bg-gray-900">
      <div className="mb-1.5 border-b border-gray-100 pb-1 font-medium text-gray-900 dark:border-gray-800 dark:text-gray-100">
        {String(label ?? '')}
      </div>
      <div className="space-y-1">
        {payload.map((item, idx) => {
          const val = typeof item.value === 'number' ? item.value : Number(item.value ?? 0);
          const category = String(item.dataKey ?? item.name ?? '');
          const row = (item.payload ?? {}) as T;
          return (
            <div key={category || idx} className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                <span
                  className="inline-block h-2 w-2 shrink-0 rounded-sm"
                  style={{ backgroundColor: item.color || '#2563eb' }}
                  aria-hidden="true"
                />
                <span>{category}</span>
              </div>
              <span className="font-mono font-medium tabular-nums text-gray-900 dark:text-gray-100">
                {tooltipFormatter
                  ? tooltipFormatter({ category, value: val, row })
                  : valueFormatter(val)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface CustomBarShapeProps<T extends Record<string, unknown>> {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  payload?: T;
  fill?: string;
  stroke?: string;
  isClickable: boolean;
  isSelected: boolean;
  labelText: string;
  onSelect: () => void;
}

function CustomBarShape<T extends Record<string, unknown>>({
  x = 0,
  y = 0,
  width = 0,
  height = 0,
  fill = '#2563eb',
  stroke,
  isClickable,
  isSelected,
  labelText,
  onSelect,
}: CustomBarShapeProps<T>) {
  if (width <= 0 || height <= 0) return null;
  const r = Math.min(4, width / 2, height);
  const path = [
    `M ${x},${y + height}`,
    `L ${x},${y + r}`,
    `Q ${x},${y} ${x + r},${y}`,
    `L ${x + width - r},${y}`,
    `Q ${x + width},${y} ${x + width},${y + r}`,
    `L ${x + width},${y + height}`,
    'Z',
  ].join(' ');

  return (
    <g
      className={cx(
        isClickable && 'cursor-pointer focus:outline-none',
        isClickable && 'transition-opacity hover:opacity-90'
      )}
      role={isClickable ? 'button' : undefined}
      tabIndex={isClickable ? 0 : undefined}
      aria-label={isClickable ? labelText : undefined}
      aria-pressed={isClickable && isSelected ? true : undefined}
      onClick={(e) => {
        if (!isClickable) return;
        e.stopPropagation();
        onSelect();
      }}
      onKeyDown={(e) => {
        if (!isClickable) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onSelect();
        }
      }}
    >
      <path
        d={path}
        fill={fill}
        stroke={isSelected ? stroke || '#1d4ed8' : 'none'}
        strokeWidth={isSelected ? 2 : 0}
      />
    </g>
  );
}

export function BarChart<T extends Record<string, unknown>>({
  data,
  index,
  categories,
  colors = ['blue'],
  keyField,
  selectedKey = null,
  highlightMax = false,
  valueFormatter = (v) => v.toLocaleString(),
  tooltipFormatter,
  onBarClick,
  showGridLines = true,
  showXAxis = true,
  showYAxis = true,
  yAxisWidth = 40,
  className,
  emptyText = 'No data available for current filters',
  ariaLabel = 'Bar chart',
}: BarChartProps<T>) {
  const totalNonZero = data.some((row) =>
    categories.some((cat) => {
      const val = Number(row[cat] ?? 0);
      return Number.isFinite(val) && val > 0;
    })
  );

  if (!data.length || !totalNonZero) {
    return (
      <div
        className={cx(
          'flex h-56 w-full items-center justify-center rounded-md border border-dashed border-gray-200 bg-gray-50/50 text-xs text-gray-500 dark:border-gray-800 dark:bg-gray-900/40 dark:text-gray-400',
          className
        )}
      >
        {emptyText}
      </div>
    );
  }

  const maxPerCategory: Record<string, number> = {};
  if (highlightMax) {
    categories.forEach((cat) => {
      let maxVal = 0;
      data.forEach((row) => {
        const v = Number(row[cat] ?? 0);
        if (Number.isFinite(v) && v > maxVal) maxVal = v;
      });
      maxPerCategory[cat] = maxVal;
    });
  }

  return (
    <div className={cx('h-60 w-full select-none', className)} role="region" aria-label={ariaLabel}>
      <ResponsiveContainer width="100%" height="100%">
        <RechartsBarChart data={data} margin={{ top: 8, right: 8, left: -6, bottom: 4 }}>
          {showGridLines && (
            <CartesianGrid
              strokeDasharray="3 3"
              vertical={false}
              className="stroke-gray-200 dark:stroke-gray-800"
            />
          )}
          {showXAxis && (
            <XAxis
              dataKey={index}
              axisLine={false}
              tickLine={false}
              tickMargin={8}
              className="text-xs fill-gray-500 dark:fill-gray-400"
              tick={{ fontSize: 12 }}
            />
          )}
          {showYAxis && (
            <YAxis
              width={yAxisWidth}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              tickFormatter={(v: number) => Number(v).toLocaleString()}
              className="text-xs fill-gray-500 dark:fill-gray-400"
              tick={{ fontSize: 11 }}
            />
          )}
          <Tooltip
            cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }}
            content={
              <CustomTooltip<T>
                valueFormatter={valueFormatter}
                tooltipFormatter={tooltipFormatter}
              />
            }
          />
          {categories.map((category, idx) => {
            const colorKey = colors[idx % colors.length] ?? 'blue';
            const palette = COLOR_HEX[colorKey] ?? COLOR_HEX.blue;
            return (
              <Bar
                key={category}
                dataKey={category}
                fill={palette.fill}
                maxBarSize={44}
                isAnimationActive={false}
                shape={(shapeProps: unknown) => {
                  const p = shapeProps as {
                    x?: number;
                    y?: number;
                    width?: number;
                    height?: number;
                    payload?: T;
                  };
                  const row = (p.payload ?? {}) as T;
                  const rowKey = String(row[keyField ?? index] ?? '');
                  const rowLabel = String(row[index] ?? rowKey);
                  const val = Number(row[category] ?? 0);
                  const isSelected = Boolean(selectedKey && rowKey === selectedKey);
                  const isPeak =
                    highlightMax && maxPerCategory[category] > 0 && val === maxPerCategory[category];
                  const barFill = highlightMax
                    ? isSelected || isPeak
                      ? palette.fill
                      : palette.muted
                    : palette.fill;

                  return (
                    <CustomBarShape<T>
                      x={p.x}
                      y={p.y}
                      width={p.width}
                      height={p.height}
                      payload={row}
                      fill={barFill}
                      stroke={palette.ring}
                      isClickable={Boolean(onBarClick)}
                      isSelected={isSelected}
                      labelText={`Inspect ${rowLabel}: ${valueFormatter(val)}`}
                      onSelect={() => {
                        if (onBarClick) onBarClick(row, category);
                      }}
                    />
                  );
                }}
              />
            );
          })}
        </RechartsBarChart>
      </ResponsiveContainer>
    </div>
  );
}
