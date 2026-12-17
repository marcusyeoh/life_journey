import React from 'react';
import { Card } from '../tremor/Card';
import { Badge } from '../tremor/Badge';
import { BarChart } from '../tremor/BarChart';
import { BarList, type BarListColor } from '../tremor/BarList';
import { CategoryBar } from '../tremor/CategoryBar';
import { DayTimeHeatmap } from './DayTimeHeatmap';
import { DensityChartCard } from './DensityChartCard';
import { DurationChartCard } from './DurationChartCard';
import {
  FORMAT_ORDER,
  buildGeoTop,
  buildHourlyBands,
  buildSessionBands,
  buildSkillBreakdown,
  computeNumericStats,
  formatNum,
  type DrilldownTarget,
  type MeetRecord,
  type WindowMode,
} from '../../lib/analytics';
import { cx, focusRing } from '../../lib/utils';

export interface ChartsSectionProps {
  meets: MeetRecord[];
  windowMode: WindowMode;
  selectedDrilldown: DrilldownTarget | null;
  onDrilldown: (target: DrilldownTarget) => void;
}

const SKILL_COLORS: BarListColor[] = ['slate', 'emerald', 'blue', 'indigo', 'amber'];
const FORMAT_COLORS: BarListColor[] = ['blue', 'amber', 'indigo', 'emerald', 'slate'];

export const ChartsSection: React.FC<ChartsSectionProps> = ({
  meets,
  windowMode,
  selectedDrilldown,
  onDrilldown,
}) => {
  const [geoMode, setGeoMode] = React.useState<'sub_area' | 'venue'>('sub_area');

  const sessionBands = React.useMemo(() => buildSessionBands(meets), [meets]);
  const hourlyBands = React.useMemo(() => buildHourlyBands(meets), [meets]);
  const skillRows = React.useMemo(() => buildSkillBreakdown(meets), [meets]);
  const geoTopRows = React.useMemo(() => buildGeoTop(meets, geoMode, 8), [meets, geoMode]);

  const pricedSessionCount = sessionBands.reduce((acc, b) => acc + b.count, 0);
  const pricedHourlyCount = hourlyBands.reduce((acc, b) => acc + b.count, 0);

  const klMeets = React.useMemo(() => meets.filter((m) => m.region === 'KL City'), [meets]);
  const selMeets = React.useMemo(
    () => meets.filter((m) => m.region === 'Selangor / Klang Valley'),
    [meets]
  );
  const klRate = React.useMemo(
    () =>
      computeNumericStats(
        klMeets.length,
        klMeets.map((m) => m.rate_per_hour_myr)
      ),
    [klMeets]
  );
  const selRate = React.useMemo(
    () =>
      computeNumericStats(
        selMeets.length,
        selMeets.map((m) => m.rate_per_hour_myr)
      ),
    [selMeets]
  );

  const dayTypeRows = React.useMemo(() => {
    const total = meets.length || 1;
    return ['Weekday', 'Weekend'].map((dt, idx) => {
      const sub = meets.filter((m) => m.day_type === dt);
      const rate = computeNumericStats(
        sub.length,
        sub.map((m) => m.rate_per_hour_myr)
      );
      const pct = Math.round((sub.length / total) * 100);
      return {
        key: dt,
        name: dt,
        value: sub.length,
        valueLabel: `${sub.length} (${pct}%)`,
        secondaryLabel: rate.median !== null ? `RM ${formatNum(rate.median, 2)}/hr` : 'N/A',
        color: (idx === 0 ? 'slate' : 'blue') as BarListColor,
      };
    });
  }, [meets]);

  const formatRows = React.useMemo(() => {
    const total = meets.length || 1;
    return FORMAT_ORDER.map((fmt, idx) => {
      const sub = meets.filter((m) => m.primary_format === fmt);
      const rate = computeNumericStats(
        sub.length,
        sub.map((m) => m.rate_per_hour_myr)
      );
      const pct = Math.round((sub.length / total) * 100);
      return {
        key: fmt,
        name: fmt,
        value: sub.length,
        valueLabel: `${sub.length} (${pct}%)`,
        secondaryLabel: rate.median !== null ? `RM ${formatNum(rate.median, 2)}/hr` : 'N/A',
        color: FORMAT_COLORS[idx % FORMAT_COLORS.length],
      };
    });
  }, [meets]);

  const sessionChartData = sessionBands.map((b) => ({
    key: b.key,
    band: b.label,
    Meets: b.count,
    share: b.share,
  }));

  const hourlyChartData = hourlyBands.map((b) => ({
    key: b.key,
    band: b.label,
    Meets: b.count,
    share: b.share,
  }));

  const skillBarListData = skillRows.map((r, idx) => ({
    key: r.tier,
    name: r.shortLabel,
    fullName: r.tier,
    value: r.count,
    valueLabel: `${r.count} (${r.share}%)`,
    secondaryLabel:
      r.medianRate !== null
        ? `RM ${formatNum(r.medianFee, 0)} · RM ${formatNum(r.medianRate, 2)}/hr`
        : 'No price',
    color: SKILL_COLORS[idx % SKILL_COLORS.length],
  }));

  const geoBarListData = geoTopRows.map((g, idx) => ({
    key: g.name,
    name: g.name,
    value: g.count,
    valueLabel: `${g.count} ${g.count === 1 ? 'meet' : 'meets'}`,
    secondaryLabel:
      g.medianRate !== null ? `RM ${formatNum(g.medianRate, 2)}/hr` : 'No rate',
    color: (idx === 0 ? 'blue' : 'emerald') as BarListColor,
  }));

  return (
    <section aria-label="Market pricing and supply visualizations" className="space-y-5">
      {/* Row 1: Session & Hourly Price Band Distributions */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-gray-50">
                MYR / Session Price Bands
              </h2>
              <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                Modal session pricing distribution · Click any bar to drill down
              </p>
            </div>
            <Badge variant="neutral" className="font-mono tabular-nums">
              {pricedSessionCount.toLocaleString()} priced
            </Badge>
          </div>

          <BarChart
            data={sessionChartData}
            index="band"
            keyField="key"
            categories={['Meets']}
            colors={['blue']}
            highlightMax
            selectedKey={
              selectedDrilldown?.type === 'session_band' ? selectedDrilldown.value : null
            }
            valueFormatter={(v) => `${v} meets`}
            tooltipFormatter={({ value, row }) => `${value} meets (${row.share}%)`}
            onBarClick={(row) =>
              onDrilldown({
                type: 'session_band',
                value: String(row.key),
                label: `Session Fee: RM ${row.band}`,
              })
            }
            ariaLabel="MYR per session price bands bar chart"
          />
        </Card>

        <Card>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-gray-50">
                MYR / Hour Rate Distribution
              </h2>
              <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                Normalized hourly cost across court lengths · Click any bar to drill down
              </p>
            </div>
            <Badge variant="neutral" className="font-mono tabular-nums">
              {pricedHourlyCount.toLocaleString()} priced
            </Badge>
          </div>

          <BarChart
            data={hourlyChartData}
            index="band"
            keyField="key"
            categories={['Meets']}
            colors={['emerald']}
            highlightMax
            selectedKey={
              selectedDrilldown?.type === 'hourly_band' ? selectedDrilldown.value : null
            }
            valueFormatter={(v) => `${v} meets`}
            tooltipFormatter={({ value, row }) => `${value} meets (${row.share}%)`}
            onBarClick={(row) =>
              onDrilldown({
                type: 'hourly_band',
                value: String(row.key),
                label: `Hourly Rate: RM ${row.band}/hr`,
              })
            }
            ariaLabel="MYR per hour rate distribution bar chart"
          />
        </Card>
      </div>

      {/* Row 2: Session Duration (Game Length) Supply & Pricing */}
      <DurationChartCard
        meets={meets}
        selectedDrilldown={selectedDrilldown}
        onDrilldown={onDrilldown}
      />

      {/* Row 2b: Court Density (Pax / Court) & Effective Play Cost */}
      <DensityChartCard
        meets={meets}
        selectedDrilldown={selectedDrilldown}
        onDrilldown={onDrilldown}
      />

      {/* Row 3: Day × Time-of-Day Heatmap */}
      <DayTimeHeatmap
        meets={meets}
        windowMode={windowMode}
        selectedDrilldown={selectedDrilldown}
        onCellClick={onDrilldown}
      />

      {/* Row 3: Skill Tier Breakdown + Day-Type & Format Mix */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-gray-50">
                DUPR / Skill Tier Supply &amp; Median Pricing
              </h2>
              <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                Supply count, share, median fee, and hourly rate · Click a tier to inspect
              </p>
            </div>
            <Badge variant="indigo" className="font-mono tabular-nums">
              {meets.length.toLocaleString()} total
            </Badge>
          </div>

          <BarList
            data={skillBarListData}
            selectedKey={
              selectedDrilldown?.type === 'skill' ? selectedDrilldown.value : null
            }
            onRowClick={(item) =>
              onDrilldown({
                type: 'skill',
                value: String(item.key ?? item.name),
                label: `Skill: ${item.fullName}`,
              })
            }
          />
        </Card>

        <Card>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-gray-50">
                Day-Type &amp; Format Mix
              </h2>
              <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                Weekday vs weekend cadence and format pricing · Click any row to drill down
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                Day Type Split
              </div>
              <BarList
                data={dayTypeRows}
                selectedKey={
                  selectedDrilldown?.type === 'day_type' ? selectedDrilldown.value : null
                }
                onRowClick={(item) =>
                  onDrilldown({
                    type: 'day_type',
                    value: String(item.key ?? item.name),
                    label: `${item.name} Sessions`,
                  })
                }
              />
            </div>

            <div className="border-t border-gray-100 pt-3 dark:border-gray-800/80">
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                Session Format Mix
              </div>
              <BarList
                data={formatRows}
                selectedKey={
                  selectedDrilldown?.type === 'format' ? selectedDrilldown.value : null
                }
                onRowClick={(item) =>
                  onDrilldown({
                    type: 'format',
                    value: String(item.key ?? item.name),
                    label: `Format: ${item.name}`,
                  })
                }
              />
            </div>
          </div>
        </Card>
      </div>

      {/* Row 4: Geography & Venue Concentration */}
      <Card>
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-gray-900 dark:text-gray-50">
              Geography &amp; Venue Concentration
            </h2>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              Click KL City or Selangor segments, or any sub-area / venue row to open meets
            </p>
          </div>

          <div
            className="inline-flex self-start rounded-md border border-gray-200 bg-gray-100/80 p-0.5 dark:border-gray-800 dark:bg-gray-950"
            role="group"
            aria-label="Location concentration view mode"
          >
            <button
              type="button"
              aria-pressed={geoMode === 'sub_area'}
              onClick={() => setGeoMode('sub_area')}
              className={cx(
                'rounded px-2.5 py-1 text-xs font-medium transition-all',
                geoMode === 'sub_area'
                  ? 'bg-white text-gray-900 shadow-xs dark:bg-gray-800 dark:text-gray-50'
                  : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200',
                focusRing
              )}
            >
              Top Sub-Areas
            </button>
            <button
              type="button"
              aria-pressed={geoMode === 'venue'}
              onClick={() => setGeoMode('venue')}
              className={cx(
                'rounded px-2.5 py-1 text-xs font-medium transition-all',
                geoMode === 'venue'
                  ? 'bg-white text-gray-900 shadow-xs dark:bg-gray-800 dark:text-gray-50'
                  : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200',
                focusRing
              )}
            >
              Top Venues
            </button>
          </div>
        </div>

        <div className="mb-4 rounded-md border border-gray-100 bg-gray-50/70 p-3 dark:border-gray-800 dark:bg-gray-950/60">
          <CategoryBar
            segments={[
              {
                key: 'KL City',
                label: 'KL City',
                value: klMeets.length,
                count: klMeets.length,
                secondaryLabel:
                  klRate.median !== null ? `RM ${formatNum(klRate.median, 2)}/hr` : 'N/A',
                color: 'blue',
              },
              {
                key: 'Selangor / Klang Valley',
                label: 'Selangor / Klang Valley',
                value: selMeets.length,
                count: selMeets.length,
                secondaryLabel:
                  selRate.median !== null ? `RM ${formatNum(selRate.median, 2)}/hr` : 'N/A',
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

        <BarList
          data={geoBarListData}
          selectedKey={
            selectedDrilldown?.type === geoMode ? selectedDrilldown.value : null
          }
          onRowClick={(item) =>
            onDrilldown({
              type: geoMode,
              value: String(item.key ?? item.name),
              label: `${geoMode === 'venue' ? 'Venue' : 'Sub-Area'}: ${item.name}`,
            })
          }
        />
      </Card>
    </section>
  );
};
