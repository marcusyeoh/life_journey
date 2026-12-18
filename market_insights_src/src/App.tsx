import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from './components/tremor/Button';
import { Card } from './components/tremor/Card';
import { ChartsSection } from './components/dashboard/ChartsSection';
import { DrilldownDrawer } from './components/dashboard/DrilldownDrawer';
import { FilterBar } from './components/dashboard/FilterBar';
import { Header, type ThemeMode } from './components/dashboard/Header';
import { KpiGrid } from './components/dashboard/KpiGrid';
import { GeoMapSection } from './components/dashboard/GeoMapSection';
import { SessionDirectory } from './components/dashboard/SessionDirectory';
import { SignalsGrid } from './components/dashboard/SignalsGrid';
import {
  filterByDrilldown,
  filterMeets,
  sortMeets,
  type DrilldownTarget,
  type FilterState,
  type MarketInsightsDataset,
  type RegionFilter,
  type SortKey,
  type WindowMode,
} from './lib/analytics';

const DATA_URL = '/market_insights_data.json';
const THEME_STORAGE_KEY = 'mi_theme_v3';

const DEFAULT_FILTERS: FilterState = {
  window: 'primary',
  region: 'all',
  excludeCoaching: true,
  format: 'all',
  skill: 'all',
  duration: 'all',
  density: 'all',
  search: '',
};

function getInitialTheme(): ThemeMode {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export default function App() {
  const [dataset, setDataset] = React.useState<MarketInsightsDataset | null>(null);
  const [loading, setLoading] = React.useState<boolean>(true);
  const [error, setError] = React.useState<string | null>(null);
  const [theme, setTheme] = React.useState<ThemeMode>(getInitialTheme);
  const [filters, setFilters] = React.useState<FilterState>(DEFAULT_FILTERS);
  const [sortKey, setSortKey] = React.useState<SortKey>('date_asc');
  const [drilldown, setDrilldown] = React.useState<DrilldownTarget | null>(null);

  React.useEffect(() => {
    const isDark = theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors in restricted contexts
    }
  }, [theme]);

  const loadDataset = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(DATA_URL, { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading market insights data`);
      }
      const json = (await res.json()) as MarketInsightsDataset;
      if (!json || !Array.isArray(json.meets)) {
        throw new Error('Invalid dataset format received from server');
      }
      setDataset(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load market insights dataset');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadDataset();
  }, [loadDataset]);

  const allMeets = dataset?.meets ?? [];

  const filteredMeets = React.useMemo(
    () => filterMeets(allMeets, filters),
    [allMeets, filters]
  );

  const sortedMeets = React.useMemo(
    () => sortMeets(filteredMeets, sortKey),
    [filteredMeets, sortKey]
  );

  const drilldownMeets = React.useMemo(
    () => (drilldown ? filterByDrilldown(filteredMeets, drilldown) : []),
    [filteredMeets, drilldown]
  );

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const handleResetFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setSortKey('date_asc');
    setDrilldown(null);
  };

  const handleWindowChange = (windowMode: WindowMode) => {
    setFilters((prev) => ({ ...prev, window: windowMode }));
    setDrilldown(null);
  };

  const handleRegionChange = (region: RegionFilter) => {
    setFilters((prev) => ({ ...prev, region }));
  };

  const handleDrilldown = (target: DrilldownTarget) => {
    setDrilldown(target);
  };

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 dark:bg-gray-950 dark:text-gray-50">
      <Header
        meta={dataset?.meta ?? null}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />

      <main className="mx-auto max-w-7xl space-y-4 px-4 py-4 sm:space-y-6 sm:px-6 sm:py-6 lg:px-8">
        {loading && !dataset ? (
          <div className="space-y-5" aria-busy="true" aria-label="Loading market insights">
            <div className="h-24 animate-pulse rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900" />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="h-36 animate-pulse rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900"
                />
              ))}
            </div>
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div className="h-72 animate-pulse rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900" />
              <div className="h-72 animate-pulse rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900" />
            </div>
          </div>
        ) : error ? (
          <Card>
            <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
              <div className="flex items-start gap-3">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" />
                <div>
                  <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-50">
                    Unable to load KL Pickleball Market Insights
                  </h2>
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">{error}</p>
                </div>
              </div>
              <Button variant="primary" size="sm" onClick={() => void loadDataset()}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </Button>
            </div>
          </Card>
        ) : (
          <>
            <FilterBar
              filters={filters}
              filteredCount={filteredMeets.length}
              totalCount={allMeets.length}
              hasActiveDrilldown={Boolean(drilldown)}
              onWindowChange={handleWindowChange}
              onRegionChange={handleRegionChange}
              onExcludeCoachingChange={(excludeCoaching) =>
                setFilters((prev) => ({ ...prev, excludeCoaching }))
              }
              onFormatChange={(format) =>
                setFilters((prev) => ({
                  ...prev,
                  format,
                  excludeCoaching:
                    format === 'Drilling' || format === 'Coaching' ? false : prev.excludeCoaching,
                }))
              }
              onSkillChange={(skill) => setFilters((prev) => ({ ...prev, skill }))}
              onDurationChange={(duration) => setFilters((prev) => ({ ...prev, duration }))}
              onDensityChange={(density) => setFilters((prev) => ({ ...prev, density }))}
              onReset={handleResetFilters}
            />

            <KpiGrid
              meets={filteredMeets}
              selectedDrilldown={drilldown}
              onDrilldown={handleDrilldown}
            />

            <SignalsGrid meets={filteredMeets} />

            <GeoMapSection
              meets={filteredMeets}
              theme={theme}
              onDrilldown={handleDrilldown}
            />

            <ChartsSection
              meets={filteredMeets}
              windowMode={filters.window}
              selectedDrilldown={drilldown}
              onDrilldown={handleDrilldown}
            />

            <SessionDirectory
              meets={sortedMeets}
              search={filters.search}
              sortKey={sortKey}
              onSearchChange={(search) => setFilters((prev) => ({ ...prev, search }))}
              onSortChange={setSortKey}
            />

            <footer className="rounded-lg border border-gray-200 bg-white px-4 py-3.5 text-xs text-gray-500 shadow-xs sm:px-6 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p>
                  {dataset?.meta?.coverage_note ||
                    'Public Reclub web SSR & club activity listings for Greater KL / Klang Valley.'}
                </p>
                <div className="flex shrink-0 items-center gap-3 font-mono tabular-nums text-[11px] text-gray-500 dark:text-gray-400">
                  <span>Schema v{dataset?.meta?.schema_version || '1.0.0'}</span>
                  <span>·</span>
                  <span>{dataset?.meta?.counts?.total_meets?.toLocaleString() ?? allMeets.length} total records</span>
                </div>
              </div>
            </footer>
          </>
        )}
      </main>

      <DrilldownDrawer
        open={Boolean(drilldown)}
        drilldown={drilldown}
        meets={drilldownMeets}
        onClose={() => setDrilldown(null)}
      />
    </div>
  );
}
