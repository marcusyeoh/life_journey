import React from 'react';
import { Card } from '../tremor/Card';
import { CategoryBar } from '../tremor/CategoryBar';
import {
  buildDurationBreakdown,
  computeNumericStats,
  formatNum,
  type DrilldownTarget,
  type MeetRecord,
  type NumericStats,
} from '../../lib/analytics';

export interface KpiGridProps {
  meets: MeetRecord[];
  onDrilldown: (target: DrilldownTarget) => void;
  selectedDrilldown: DrilldownTarget | null;
}

function IqrRangeBar({ stats, unitPrefix = 'RM ' }: { stats: NumericStats; unitPrefix?: string }) {
  if (
    stats.min === null ||
    stats.max === null ||
    stats.p25 === null ||
    stats.p75 === null ||
    stats.median === null
  ) {
    return (
      <div className="mt-3 h-2 w-full rounded-full bg-gray-100 dark:bg-gray-800" aria-hidden="true" />
    );
  }

  const span = stats.max - stats.min;
  const p25Pct = span > 0 ? ((stats.p25 - stats.min) / span) * 100 : 25;
  const p75Pct = span > 0 ? ((stats.p75 - stats.min) / span) * 100 : 75;
  const medPct = span > 0 ? ((stats.median - stats.min) / span) * 100 : 50;
  const widthPct = Math.max(4, p75Pct - p25Pct);

  return (
    <div className="mt-3">
      <div
        className="relative h-2 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800"
        title={`Min ${unitPrefix}${formatNum(stats.min, 2)} · P25 ${unitPrefix}${formatNum(stats.p25, 2)} · Median ${unitPrefix}${formatNum(stats.median, 2)} · P75 ${unitPrefix}${formatNum(stats.p75, 2)} · Max ${unitPrefix}${formatNum(stats.max, 2)}`}
      >
        <div
          className="absolute inset-y-0 rounded-full bg-blue-500/30 dark:bg-blue-400/35"
          style={{
            left: `${Math.max(0, Math.min(96, p25Pct)).toFixed(1)}%`,
            width: `${Math.min(100 - p25Pct, widthPct).toFixed(1)}%`,
          }}
        />
        <div
          className="absolute inset-y-0 w-1 -translate-x-1/2 rounded-full bg-blue-600 dark:bg-blue-400"
          style={{ left: `${Math.max(2, Math.min(98, medPct)).toFixed(1)}%` }}
        />
      </div>
      <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums text-gray-500 dark:text-gray-400">
        <span>Min {formatNum(stats.min, 0)}</span>
        <span>
          P25–P75: {formatNum(stats.p25, 2)}–{formatNum(stats.p75, 2)}
        </span>
        <span>Max {formatNum(stats.max, 0)}</span>
      </div>
    </div>
  );
}

export const KpiGrid: React.FC<KpiGridProps> = ({
  meets,
  onDrilldown,
  selectedDrilldown,
}) => {
  const total = meets.length;
  const klCount = meets.filter((m) => m.region === 'KL City').length;
  const selCount = meets.filter((m) => m.region === 'Selangor / Klang Valley').length;
  const peakKnown = meets.filter((m) => m.peak_window === 'Peak' || m.peak_window === 'Off-Peak').length;
  const peakCount = meets.filter((m) => m.peak_window === 'Peak').length;
  const duprCount = meets.filter(
    (m) => Boolean(m.dupr && m.dupr.trim()) || m.skill_bucket !== 'Open / All Levels / Unspecified'
  ).length;

  const feeStats = computeNumericStats(
    total,
    meets.map((m) => m.fee_myr)
  );
  const rateStats = computeNumericStats(
    total,
    meets.map((m) => m.rate_per_hour_myr)
  );
  const effRateStats = computeNumericStats(
    total,
    meets.map((m) => m.effective_rate_per_hour_myr)
  );
  const playRatioStats = computeNumericStats(
    total,
    meets.map((m) => m.play_time_ratio)
  );
  const durStats = computeNumericStats(
    total,
    meets.map((m) => m.hours)
  );
  const durationRows = buildDurationBreakdown(meets);
  const modalDuration = durationRows.reduce<(typeof durationRows)[number] | null>(
    (best, row) => (!best || row.count > best.count ? row : best),
    null
  );

  const pricedPct = total > 0 ? Math.round((feeStats.priced_count / total) * 100) : 0;
  const peakPct = peakKnown > 0 ? `${Math.round((peakCount / peakKnown) * 100)}%` : 'N/A';
  const duprPct = total > 0 ? `${Math.round((duprCount / total) * 100)}%` : 'N/A';

  return (
    <section aria-label="Key market pricing and supply metrics" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {/* 1. Median Fee / Session */}
      <Card>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
            Median Fee / Session
          </span>
          <span className="font-mono text-xs tabular-nums text-gray-500 dark:text-gray-400">
            {feeStats.mean !== null ? `Mean RM ${formatNum(feeStats.mean, 2)}` : 'No data'}
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-1.5">
          <span className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-gray-900 dark:text-gray-50">
            {feeStats.median !== null ? `RM ${formatNum(feeStats.median, 2)}` : '—'}
          </span>
          {feeStats.median !== null && (
            <span className="text-xs font-medium text-gray-500 dark:text-gray-400">/sess</span>
          )}
        </div>
        <IqrRangeBar stats={feeStats} />
      </Card>

      {/* 2. Median Rate / Hour */}
      <Card>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
            Median Rate / Hour
          </span>
          <span className="font-mono text-xs tabular-nums text-gray-500 dark:text-gray-400">
            {rateStats.mean !== null ? `Mean RM ${formatNum(rateStats.mean, 2)}/hr` : 'No data'}
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-1.5">
          <span className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-gray-900 dark:text-gray-50">
            {rateStats.median !== null ? `RM ${formatNum(rateStats.median, 2)}/hr` : '—'}
          </span>
        </div>
        <IqrRangeBar stats={rateStats} />
        {effRateStats.median !== null && (
          <div className="mt-2.5 flex items-center justify-between gap-1.5 border-t border-gray-100 pt-2 text-[11px] dark:border-gray-800/80">
            <span className="truncate text-gray-500 dark:text-gray-400">
              Play-Hr{' '}
              {playRatioStats.median !== null && (
                <span className="font-mono text-gray-400 dark:text-gray-500">
                  ({Math.round(playRatioStats.median * 100)}% · {effRateStats.priced_count})
                </span>
              )}
            </span>
            <span className="shrink-0 whitespace-nowrap font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              RM {formatNum(effRateStats.median, 2)}/play
            </span>
          </div>
        )}
      </Card>

      {/* 3. Active Meets + KL City vs Selangor CategoryBar */}
      <Card>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
            Active Meets
          </span>
          <span className="font-mono text-xs tabular-nums text-gray-500 dark:text-gray-400">
            {feeStats.priced_count.toLocaleString()} priced ({pricedPct}%)
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <span className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-gray-900 dark:text-gray-50">
            {total.toLocaleString()}
          </span>
          <span className="text-xs text-gray-500 dark:text-gray-400">public meets</span>
        </div>
        <div className="mt-3">
          <CategoryBar
            segments={[
              {
                key: 'KL City',
                label: 'KL',
                value: klCount,
                count: klCount,
                color: 'blue',
              },
              {
                key: 'Selangor / Klang Valley',
                label: 'Selangor',
                value: selCount,
                count: selCount,
                color: 'emerald',
              },
            ]}
            selectedKey={
              selectedDrilldown?.type === 'region' ? selectedDrilldown.value : null
            }
            onSegmentClick={(seg) =>
              onDrilldown({
                type: 'region',
                value: seg.key,
                label: `Region: ${seg.key}`,
              })
            }
          />
        </div>
      </Card>

      {/* 4. Typical Duration & Peak Share */}
      <Card>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
            Typical Duration &amp; Peak
          </span>
          <span className="font-mono text-xs tabular-nums text-gray-500 dark:text-gray-400">
            {durStats.p25 !== null && durStats.p75 !== null
              ? `IQR ${formatNum(durStats.p25, 1)}–${formatNum(durStats.p75, 1)}h`
              : '—'}
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-1.5">
          <span className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-gray-900 dark:text-gray-50">
            {durStats.median !== null ? `${formatNum(durStats.median, 1)} hrs` : '—'}
          </span>
          <span className="text-xs text-gray-500 dark:text-gray-400">median</span>
        </div>
        <div className="mt-3 space-y-1.5 text-xs text-gray-600 dark:text-gray-400">
          <div className="flex items-center justify-between gap-2">
            <span>Most popular:</span>
            <span className="font-mono font-medium tabular-nums text-gray-900 dark:text-gray-100">
              {modalDuration && modalDuration.count > 0
                ? `${modalDuration.key} (${Math.round(modalDuration.share)}%)`
                : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>Peak (&gt;6pm / Wkend)</span>
            <span className="font-mono font-medium tabular-nums text-gray-900 dark:text-gray-100">
              {peakPct}{' '}
              <span className="font-normal text-gray-500 dark:text-gray-400">
                ({peakCount}/{peakKnown})
              </span>
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>DUPR / skill-tagged</span>
            <span className="font-mono font-medium tabular-nums text-gray-900 dark:text-gray-100">
              {duprPct}{' '}
              <span className="font-normal text-gray-500 dark:text-gray-400">
                ({duprCount})
              </span>
            </span>
          </div>
        </div>
      </Card>
    </section>
  );
};
