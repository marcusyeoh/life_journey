import React from 'react';
import { Moon, Sun } from 'lucide-react';
import { Button } from '../tremor/Button';
import type { MarketInsightsMeta } from '../../lib/analytics';

export type ThemeMode = 'light' | 'dark';

export interface HeaderProps {
  meta: MarketInsightsMeta | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  meta,
  theme,
  onToggleTheme,
}) => {
  const windowLabel = meta?.primary_window?.label || 'Thu Dec 17 – Sun Dec 20, 2026';
  const updatedMyt = meta?.generated_at_myt || 'Syncing…';

  return (
    <header className="sticky top-0 z-30 border-b border-gray-200 bg-white/95 backdrop-blur-sm dark:border-gray-800 dark:bg-gray-950/95">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2.5 px-4 py-2 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-2.5">
          <a
            href="/"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-gray-200 bg-gray-950 p-0.5 shadow-xs transition-opacity hover:opacity-90 dark:border-gray-800"
            aria-label="Life Journey Home"
          >
            <img
              src="/logo_transparent.png"
              alt="Life Journey Pickleball"
              className="h-full w-full object-contain"
            />
          </a>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight text-gray-900 dark:text-gray-50 sm:text-base">
              KL Pickleball Market Insights
            </h1>
            <p className="truncate text-[11px] leading-tight text-gray-500 dark:text-gray-400">
              <span>{windowLabel}</span>
              <span className="mx-1.5 text-gray-300 dark:text-gray-700">·</span>
              <span className="font-mono tabular-nums">{updatedMyt}</span>
            </p>
          </div>
        </div>

        <Button
          variant="secondary"
          size="xs"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Switch to daylight theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to daylight theme' : 'Switch to dark theme'}
          className="h-8 shrink-0 px-2.5"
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
    </header>
  );
};
