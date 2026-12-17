import React from 'react';
import { cx } from '../../lib/utils';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  noPadding?: boolean;
}

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, noPadding = false, ...props }, ref) => {
    return (
      <div
        ref={ref}
        className={cx(
          'relative w-full rounded-lg border text-left shadow-sm transition-colors',
          'bg-white border-gray-200 text-gray-900',
          'dark:bg-gray-900 dark:border-gray-800 dark:text-gray-50',
          !noPadding && 'p-5 sm:p-6',
          className
        )}
        {...props}
      />
    );
  }
);

Card.displayName = 'Card';
