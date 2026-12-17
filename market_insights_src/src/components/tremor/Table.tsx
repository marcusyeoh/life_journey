import React from 'react';
import { cx } from '../../lib/utils';

export const TableRoot = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, children, ...props }, ref) => (
  <div ref={ref} className={cx('w-full overflow-x-auto', className)} {...props}>
    {children}
  </div>
));
TableRoot.displayName = 'TableRoot';

export const Table = React.forwardRef<
  HTMLTableElement,
  React.TableHTMLAttributes<HTMLTableElement>
>(({ className, ...props }, ref) => (
  <table
    ref={ref}
    className={cx(
      'w-full caption-bottom border-b border-gray-200 text-left text-sm dark:border-gray-800',
      className
    )}
    {...props}
  />
));
Table.displayName = 'Table';

export const TableHead = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <thead
    ref={ref}
    className={cx('bg-gray-50/80 dark:bg-gray-900/80', className)}
    {...props}
  />
));
TableHead.displayName = 'TableHead';

export const TableHeaderCell = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <th
    ref={ref}
    className={cx(
      'border-b border-gray-200 px-3.5 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-gray-600',
      'dark:border-gray-800 dark:text-gray-400',
      className
    )}
    {...props}
  />
));
TableHeaderCell.displayName = 'TableHeaderCell';

export const TableBody = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tbody
    ref={ref}
    className={cx('divide-y divide-gray-200 dark:divide-gray-800', className)}
    {...props}
  />
));
TableBody.displayName = 'TableBody';

export const TableRow = React.forwardRef<
  HTMLTableRowElement,
  React.HTMLAttributes<HTMLTableRowElement>
>(({ className, ...props }, ref) => (
  <tr
    ref={ref}
    className={cx(
      'transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-800/40',
      className
    )}
    {...props}
  />
));
TableRow.displayName = 'TableRow';

export const TableCell = React.forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <td
    ref={ref}
    className={cx('px-3.5 py-3 align-top text-sm text-gray-700 dark:text-gray-300', className)}
    {...props}
  />
));
TableCell.displayName = 'TableCell';

export const TableFoot = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tfoot
    ref={ref}
    className={cx(
      'border-t border-gray-200 bg-gray-50/60 text-left font-medium text-gray-900 dark:border-gray-800 dark:bg-gray-900/60 dark:text-gray-50',
      className
    )}
    {...props}
  />
));
TableFoot.displayName = 'TableFoot';

export const TableFooterCell = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <th
    ref={ref}
    className={cx('px-3.5 py-2.5 text-xs font-medium text-gray-700 dark:text-gray-300', className)}
    {...props}
  />
));
TableFooterCell.displayName = 'TableFooterCell';
