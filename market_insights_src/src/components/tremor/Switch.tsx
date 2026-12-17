import React from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cx, focusRing } from '../../lib/utils';

export interface SwitchProps
  extends React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root> {
  size?: 'default' | 'small';
}

export const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitive.Root>,
  SwitchProps
>(({ className, size = 'default', ...props }, ref) => {
  const isSmall = size === 'small';
  return (
    <SwitchPrimitive.Root
      ref={ref}
      className={cx(
        'group relative inline-flex shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-150 ease-in-out',
        'bg-gray-200 dark:bg-gray-800',
        'data-[state=checked]:bg-blue-600 dark:data-[state=checked]:bg-blue-500',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
        focusRing,
        isSmall ? 'h-4 w-7' : 'h-5 w-9',
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cx(
          'pointer-events-none block rounded-full bg-white shadow-sm ring-1 ring-gray-900/5 transition-transform duration-150 ease-in-out',
          isSmall
            ? 'h-3 w-3 data-[state=checked]:translate-x-3 data-[state=unchecked]:translate-x-0'
            : 'h-4 w-4 data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0'
        )}
      />
    </SwitchPrimitive.Root>
  );
});

Switch.displayName = 'Switch';
