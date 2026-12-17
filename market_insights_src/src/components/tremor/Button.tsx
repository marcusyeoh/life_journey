import React from 'react';
import { Loader2 } from 'lucide-react';
import { cx, focusRing } from '../../lib/utils';

export type ButtonVariant = 'primary' | 'secondary' | 'light' | 'ghost' | 'destructive';
export type ButtonSize = 'xs' | 'sm' | 'md';

const variantClasses: Record<ButtonVariant, string> = {
  primary: [
    'border-transparent bg-blue-600 text-white shadow-sm',
    'hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600',
    'disabled:bg-blue-300 dark:disabled:bg-blue-900/50 dark:disabled:text-blue-300/50',
  ].join(' '),
  secondary: [
    'border-gray-300 bg-white text-gray-800 shadow-sm',
    'hover:bg-gray-50 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800/80',
    'disabled:text-gray-400 dark:disabled:text-gray-600',
  ].join(' '),
  light: [
    'border-transparent bg-gray-100 text-gray-900',
    'hover:bg-gray-200/80 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700',
    'disabled:text-gray-400 dark:disabled:text-gray-600',
  ].join(' '),
  ghost: [
    'border-transparent bg-transparent text-gray-700 shadow-none',
    'hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800',
    'disabled:text-gray-400 dark:disabled:text-gray-600',
  ].join(' '),
  destructive: [
    'border-transparent bg-red-600 text-white shadow-sm',
    'hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-500',
    'disabled:bg-red-300 dark:disabled:bg-red-900/50',
  ].join(' '),
};

const sizeClasses: Record<ButtonSize, string> = {
  xs: 'px-2 py-1 text-xs gap-1',
  sm: 'px-3 py-1.5 text-sm gap-1.5',
  md: 'px-3.5 py-2 text-sm gap-2',
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  loadingText?: string;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = 'secondary',
      size = 'sm',
      isLoading = false,
      loadingText,
      disabled,
      children,
      type = 'button',
      ...props
    },
    ref
  ) => {
    const isDisabled = Boolean(disabled || isLoading);
    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        className={cx(
          'relative inline-flex items-center justify-center whitespace-nowrap rounded-md border font-medium transition-colors',
          'disabled:pointer-events-none disabled:opacity-60',
          focusRing,
          variantClasses[variant],
          sizeClasses[size],
          className
        )}
        {...props}
      >
        {isLoading ? (
          <>
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
            <span>{loadingText ?? children}</span>
          </>
        ) : (
          children
        )}
      </button>
    );
  }
);

Button.displayName = 'Button';
