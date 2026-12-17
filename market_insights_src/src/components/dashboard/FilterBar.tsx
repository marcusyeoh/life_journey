import React from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { Badge } from '../tremor/Badge';
import { Button } from '../tremor/Button';
import { Card } from '../tremor/Card';
import { Switch } from '../tremor/Switch';
import {
  DENSITY_BANDS,
  DURATION_BANDS,
  FORMAT_ORDER,
  SKILL_ORDER,
  type DensityFilter,
  type DurationFilter,
  type FilterState,
  type RegionFilter,
  type WindowMode,
} from '../../lib/analytics';
import { cx, focusInput, focusRing } from '../../lib/utils';

export interface FilterBarProps {
  filters: FilterState;
  filteredCount: number;
  totalCount: number;
  hasActiveDrilldown: boolean;
  onWindowChange: (win: WindowMode) => void;
  onRegionChange: (region: RegionFilter) => void;
  onExcludeCoachingChange: (exclude: boolean) => void;
  onFormatChange: (format: string) => void;
  onSkillChange: (skill: string) => void;
  onDurationChange: (duration: DurationFilter) => void;
  onDensityChange: (density: DensityFilter) => void;
  onReset: () => void;
}

const WINDOW_OPTIONS: Array<{ value: WindowMode; label: string }> = [
  { value: 'primary', label: 'Primary 4-Day' },
  { value: 'benchmark', label: 'Benchmark' },
  { value: 'all', label: 'All Collected' },
];

const REGION_OPTIONS: Array<{ value: RegionFilter; label: string }> = [
  { value: 'all', label: 'All Greater KL' },
  { value: 'KL City', label: 'KL City' },
  { value: 'Selangor / Klang Valley', label: 'Selangor' },
];

export const FilterBar: React.FC<FilterBarProps> = ({
  filters,
  filteredCount,
  totalCount,
  hasActiveDrilldown,
  onWindowChange,
  onRegionChange,
  onExcludeCoachingChange,
  onFormatChange,
  onSkillChange,
  onDurationChange,
  onDensityChange,
  onReset,
}) => {
  const isModified =
    filters.window !== 'primary' ||
    filters.region !== 'all' ||
    !filters.excludeCoaching ||
    filters.format !== 'all' ||
    filters.skill !== 'all' ||
    filters.duration !== 'all' ||
    filters.density !== 'all' ||
    filters.search.trim() !== '' ||
    hasActiveDrilldown;

  return (
    <Card noPadding className="p-4 sm:p-4">
      <div className="flex flex-col gap-3.5">
        {/* Top row: Segmented controls + active count + reset */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {/* Window segmented control */}
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                Date Window
              </span>
              <div
                className="inline-flex rounded-md border border-gray-200 bg-gray-100/80 p-0.5 dark:border-gray-800 dark:bg-gray-950"
                role="group"
                aria-label="Date window filter"
              >
                {WINDOW_OPTIONS.map((opt) => {
                  const active = filters.window === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onWindowChange(opt.value)}
                      className={cx(
                        'rounded px-2.5 py-1 text-xs font-medium transition-all',
                        active
                          ? 'bg-white text-gray-900 shadow-xs dark:bg-gray-800 dark:text-gray-50'
                          : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200',
                        focusRing
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Region segmented control */}
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                Geography
              </span>
              <div
                className="inline-flex rounded-md border border-gray-200 bg-gray-100/80 p-0.5 dark:border-gray-800 dark:bg-gray-950"
                role="group"
                aria-label="Region filter"
              >
                {REGION_OPTIONS.map((opt) => {
                  const active = filters.region === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onRegionChange(opt.value)}
                      className={cx(
                        'rounded px-2.5 py-1 text-xs font-medium transition-all',
                        active
                          ? 'bg-white text-gray-900 shadow-xs dark:bg-gray-800 dark:text-gray-50'
                          : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200',
                        focusRing
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 self-end sm:self-center">
            <Badge variant="blue" className="font-mono tabular-nums">
              <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
              <span>
                {filteredCount.toLocaleString()} {filteredCount === 1 ? 'meet' : 'meets'}
              </span>
              {totalCount > 0 && filteredCount !== totalCount && (
                <span className="text-blue-600/75 dark:text-blue-300/75">
                  / {totalCount.toLocaleString()}
                </span>
              )}
            </Badge>

            <Button
              variant="secondary"
              size="xs"
              onClick={onReset}
              disabled={!isModified}
              aria-label="Reset all filters"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>Reset Filters</span>
            </Button>
          </div>
        </div>

        {/* Bottom row: Format select, Skill/DUPR select, Coaching switch */}
        <div className="flex flex-wrap items-center gap-3 border-t border-gray-100 pt-3 dark:border-gray-800/80">
          <label htmlFor="filter-format" className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
            <span className="font-medium text-gray-700 dark:text-gray-300">Format</span>
            <select
              id="filter-format"
              name="format"
              aria-label="Filter by session format"
              value={filters.format}
              onChange={(e) => onFormatChange(e.target.value)}
              className={cx(
                'rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-800 shadow-xs transition-colors',
                'dark:border-gray-800 dark:bg-gray-950 dark:text-gray-200',
                focusInput
              )}
            >
              <option value="all">All Formats</option>
              {FORMAT_ORDER.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt}
                </option>
              ))}
            </select>
          </label>

          <label htmlFor="filter-skill" className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
            <span className="font-medium text-gray-700 dark:text-gray-300">Skill / DUPR</span>
            <select
              id="filter-skill"
              name="skill"
              aria-label="Filter by DUPR or skill tier"
              value={filters.skill}
              onChange={(e) => onSkillChange(e.target.value)}
              className={cx(
                'rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-800 shadow-xs transition-colors',
                'dark:border-gray-800 dark:bg-gray-950 dark:text-gray-200',
                focusInput
              )}
            >
              <option value="all">All Skill Tiers</option>
              {SKILL_ORDER.map((tier) => (
                <option key={tier} value={tier}>
                  {tier}
                </option>
              ))}
            </select>
          </label>

          <label htmlFor="filter-duration" className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
            <span className="font-medium text-gray-700 dark:text-gray-300">Duration</span>
            <select
              id="filter-duration"
              name="duration"
              aria-label="Filter by session duration"
              value={filters.duration}
              onChange={(e) => onDurationChange(e.target.value as DurationFilter)}
              className={cx(
                'rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-800 shadow-xs transition-colors',
                'dark:border-gray-800 dark:bg-gray-950 dark:text-gray-200',
                focusInput
              )}
            >
              <option value="all">All Durations</option>
              {DURATION_BANDS.map((band) => (
                <option key={band.key} value={band.key}>
                  {band.label}
                </option>
              ))}
            </select>
          </label>

          <label htmlFor="filter-density" className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
            <span className="font-medium text-gray-700 dark:text-gray-300">Pax / Court</span>
            <select
              id="filter-density"
              name="density"
              aria-label="Filter by pax per court density"
              value={filters.density}
              onChange={(e) => onDensityChange(e.target.value as DensityFilter)}
              className={cx(
                'rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-800 shadow-xs transition-colors',
                'dark:border-gray-800 dark:bg-gray-950 dark:text-gray-200',
                focusInput
              )}
            >
              <option value="all">All Densities</option>
              {DENSITY_BANDS.map((band) => (
                <option key={band.key} value={band.key}>
                  {band.label}
                </option>
              ))}
              <option value="unspecified">Unspecified</option>
            </select>
          </label>

          <div className="flex items-center gap-2.5 sm:ml-auto">
            <Switch
              id="exclude-coaching-switch"
              name="excludeCoaching"
              checked={filters.excludeCoaching}
              onCheckedChange={onExcludeCoachingChange}
              aria-label="Exclude Coaching and Drilling"
            />
            <label
              htmlFor="exclude-coaching-switch"
              className="cursor-pointer select-none text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              Exclude Coaching &amp; Drilling
            </label>
          </div>
        </div>
      </div>
    </Card>
  );
};
