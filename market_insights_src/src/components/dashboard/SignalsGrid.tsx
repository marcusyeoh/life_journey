import React from 'react';
import { Card } from '../tremor/Card';
import {
  buildHourlyBands,
  buildSessionBands,
  buildSkillBreakdown,
  computeNumericStats,
  formatNum,
  round2,
  type MeetRecord,
} from '../../lib/analytics';

export interface SignalsGridProps {
  meets: MeetRecord[];
}

interface SignalCardData {
  tag: string;
  dotClass: string;
  metric: string;
  desc: string;
}

export const SignalsGrid: React.FC<SignalsGridProps> = ({ meets }) => {
  if (meets.length === 0) {
    return (
      <section aria-label="Market pricing signals">
        <Card>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Adjust active filters to inspect live pricing and supply signals.
          </p>
        </Card>
      </section>
    );
  }

  // 1. Region Spread
  const klMeets = meets.filter((m) => m.region === 'KL City');
  const selMeets = meets.filter((m) => m.region === 'Selangor / Klang Valley');
  const klRate = computeNumericStats(
    klMeets.length,
    klMeets.map((m) => m.rate_per_hour_myr)
  );
  const selRate = computeNumericStats(
    selMeets.length,
    selMeets.map((m) => m.rate_per_hour_myr)
  );
  const klFee = computeNumericStats(
    klMeets.length,
    klMeets.map((m) => m.fee_myr)
  );
  const selFee = computeNumericStats(
    selMeets.length,
    selMeets.map((m) => m.fee_myr)
  );

  let geoMetric = 'Single Region';
  let geoDesc = 'Switch Geography to All Greater KL to compare KL City vs Selangor pricing.';
  if (klRate.median !== null && selRate.median !== null) {
    const diffHr = round2(klRate.median - selRate.median) ?? 0;
    const pctHr = selRate.median > 0 ? Math.round((diffHr / selRate.median) * 100) : 0;
    geoMetric = `${diffHr >= 0 ? '+' : ''}RM ${formatNum(diffHr, 2)}/hr`;
    geoDesc = `KL City median RM ${formatNum(klRate.median, 2)}/hr (RM ${formatNum(klFee.median, 0)}/sess) vs Selangor RM ${formatNum(selRate.median, 2)}/hr (RM ${formatNum(selFee.median, 0)}/sess), a ${diffHr >= 0 ? '+' : ''}${pctHr}% spread.`;
  } else if (klRate.median !== null) {
    geoMetric = `RM ${formatNum(klRate.median, 2)}/hr`;
    geoDesc = `KL City slice (${klMeets.length} meets), median session RM ${formatNum(klFee.median, 2)}.`;
  } else if (selRate.median !== null) {
    geoMetric = `RM ${formatNum(selRate.median, 2)}/hr`;
    geoDesc = `Selangor slice (${selMeets.length} meets), median session RM ${formatNum(selFee.median, 2)}.`;
  }

  // 2. Peak Delta
  const peakMeets = meets.filter((m) => m.peak_window === 'Peak');
  const offMeets = meets.filter((m) => m.peak_window === 'Off-Peak');
  const peakRate = computeNumericStats(
    peakMeets.length,
    peakMeets.map((m) => m.rate_per_hour_myr)
  );
  const offRate = computeNumericStats(
    offMeets.length,
    offMeets.map((m) => m.rate_per_hour_myr)
  );

  let peakMetric = 'N/A';
  let peakDesc = 'Insufficient peak vs off-peak records in current slice.';
  if (peakRate.median !== null && offRate.median !== null) {
    const pDiff = round2(peakRate.median - offRate.median) ?? 0;
    const pPct = offRate.median > 0 ? Math.round((pDiff / offRate.median) * 100) : 0;
    peakMetric = `${pDiff >= 0 ? '+' : ''}RM ${formatNum(pDiff, 2)}/hr`;
    peakDesc = `Peak (>6pm / weekend) median RM ${formatNum(peakRate.median, 2)}/hr (${peakMeets.length}) vs Off-Peak RM ${formatNum(offRate.median, 2)}/hr (${offMeets.length}), a ${pPct >= 0 ? '+' : ''}${pPct}% delta.`;
  } else if (peakRate.median !== null) {
    peakMetric = `RM ${formatNum(peakRate.median, 2)}/hr`;
    peakDesc = `${peakMeets.length} Peak meets in current slice.`;
  } else if (offRate.median !== null) {
    peakMetric = `RM ${formatNum(offRate.median, 2)}/hr`;
    peakDesc = `${offMeets.length} Off-Peak meets in current slice.`;
  }

  // 3. Modal Sweet Spot
  const sBands = buildSessionBands(meets);
  const hBands = buildHourlyBands(meets);
  const topSBand = sBands.slice().sort((a, b) => b.count - a.count)[0];
  const topHBand = hBands.slice().sort((a, b) => b.count - a.count)[0];
  const sweetMetric = topSBand && topSBand.count > 0 ? `RM ${topSBand.label}` : 'N/A';
  const sweetDesc =
    topSBand && topSBand.count > 0
      ? `${topSBand.share}% of priced sessions land in RM ${topSBand.label}/sess; modal hourly rate is RM ${topHBand?.label ?? '—'}/hr (${topHBand?.share ?? 0}%).`
      : 'No priced sessions in current filter.';

  // 4. DUPR Supply Gap
  const skillStats = buildSkillBreakdown(meets);
  const openRow = skillStats[0];
  const advRow = skillStats[4];
  const gradedCount = skillStats.slice(1).filter((r) => r.count > 0).length;
  const ratedPct = round2(100 - (openRow ? openRow.share : 100)) ?? 0;
  const gapMetric = `${openRow ? openRow.share : 0}% Open`;
  const gapDesc = `Only ${formatNum(ratedPct, 1)}% specify a DUPR tier. Advanced (3.5+) holds ${advRow ? advRow.count : 0} meets (${advRow ? advRow.share : 0}%)${
    gradedCount > 0 && advRow && advRow.medianRate !== null
      ? ` at RM ${formatNum(advRow.medianRate, 2)}/hr median.`
      : '.'
  }`;

  const cards: SignalCardData[] = [
    {
      tag: 'Region Spread',
      dotClass: 'bg-blue-600 dark:bg-blue-400',
      metric: geoMetric,
      desc: geoDesc,
    },
    {
      tag: 'Peak Delta',
      dotClass: 'bg-amber-500 dark:bg-amber-400',
      metric: peakMetric,
      desc: peakDesc,
    },
    {
      tag: 'Modal Sweet Spot',
      dotClass: 'bg-emerald-600 dark:bg-emerald-400',
      metric: sweetMetric,
      desc: sweetDesc,
    },
    {
      tag: 'DUPR Supply Gap',
      dotClass: 'bg-indigo-600 dark:bg-indigo-400',
      metric: gapMetric,
      desc: gapDesc,
    },
  ];

  return (
    <section aria-label="Live market opportunity signals" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((c) => (
        <Card key={c.tag} noPadding className="p-4 sm:p-5">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
            <span className={`h-2 w-2 rounded-sm ${c.dotClass}`} aria-hidden="true" />
            <span>{c.tag}</span>
          </div>
          <div className="mt-2 font-mono text-xl font-semibold tracking-tight tabular-nums text-gray-900 dark:text-gray-50">
            {c.metric}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-gray-600 dark:text-gray-400">
            {c.desc}
          </p>
        </Card>
      ))}
    </section>
  );
};
