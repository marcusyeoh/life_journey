import React from 'react';
import { Calendar, Clock, Download, Moon, Sun } from 'lucide-react';
import { Badge } from '../tremor/Badge';
import { Button } from '../tremor/Button';
import type { MarketInsightsMeta } from '../../lib/analytics';

export type ThemeMode = 'light' | 'dark';

export interface HeaderProps {
  meta: MarketInsightsMeta | null;
  filteredCount: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onExportCsv: () => void;
  loading?: boolean;
}

export const Header: React.FC<HeaderProps> = ({
  meta,
  filteredCount,
  theme,
  onToggleTheme,
  onExportCsv,
  loading = false,
}) => {
  const windowLabel = meta?.primary_window?.label || 'Thu Dec 17 – Sun Dec 20, 2026';
  const updatedMyt = meta?.generated_at_myt || 'Syncing…';

  return (
    <header className="sticky top-0 z-30 border-b border-gray-200 bg-white/95 backdrop-blur-sm dark:border-gray-800 dark:bg-gray-950/95">
      <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-3.5 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
        <div className="flex items-center gap-3.5 min-w-0">
          <a
            href="/"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-950 p-1 shadow-xs transition-opacity hover:opacity-90 dark:border-gray-800"
            aria-label="Life Journey Home"
          >
            <img
              src="/logo_transparent.png"
              alt="Life Journey Pickleball"
              className="h-full w-full object-contain"
            />
          </a>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-lg font-semibold tracking-tight text-gray-900 dark:text-gray-50 sm:text-xl">
                KL Pickleball Market Insights
              </h1>
              <Badge variant="blue" className="hidden sm:inline-flex">
                <Calendar className="h-3 w-3" aria-hidden="true" />
                <span>{windowLabel}</span>
              </Badge>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
              <span>Greater KL &amp; Klang Valley · Public Reclub Pricing &amp; Supply</span>
              <span className="inline-flex items-center gap-1 font-mono tabular-nums text-gray-600 dark:text-gray-300">
                <Clock className="h-3 w-3 text-gray-400" aria-hidden="true" />
                <span>{updatedMyt}</span>
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          <Badge variant="blue" className="sm:hidden">
            <Calendar className="h-3 w-3" aria-hidden="true" />
            <span>{windowLabel}</span>
          </Badge>

          <Button
            variant="primary"
            size="sm"
            onClick={onExportCsv}
            disabled={loading || filteredCount === 0}
            aria-label={`Export ${filteredCount} filtered meets to CSV`}
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export CSV</span>
            {filteredCount > 0 && (
              <span className="ml-0.5 rounded bg-blue-700/60 px-1.5 py-0.5 font-mono text-[11px] tabular-nums dark:bg-blue-700/70">
                {filteredCount}
              </span>
            )}
          </Button>

          <Button
            variant="secondary"
            size="sm"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to daylight theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to daylight theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? (
              <>
                <Sun className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <span className="hidden sm:inline">Daylight</span>
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5 text-gray-600" aria-hidden="true" />
                <span className="hidden sm:inline">Dark</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </header>
  );
};
