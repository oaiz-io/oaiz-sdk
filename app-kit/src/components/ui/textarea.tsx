/* eslint-disable react-refresh/only-export-components -- exports cva style variants alongside component primitives */
import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn, usePointerFocus } from '../../lib/utils';

const textareaVariants = cva(
  'flex min-h-[5rem] w-full rounded-md px-3 py-2 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 half:text-sm transition-colors duration-fast ease-move aria-invalid:border-destructive-text aria-invalid:focus-visible:ring-destructive-text data-[pointer-focus]:ring-0 data-[pointer-focus]:ring-offset-0',
  {
    variants: {
      variant: {
        default:
          'border border-input bg-background focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-1',
        filled:
          'border border-transparent bg-input-fill text-foreground hover:bg-input-fill-hover focus-visible:border-input focus-visible:bg-background focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:hover:bg-input-fill aria-invalid:border-destructive-text aria-invalid:focus-visible:border-destructive-text',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface TextareaProps
  extends
    React.ComponentProps<'textarea'>,
    VariantProps<typeof textareaVariants> {
  error?: boolean;
}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  (
    {
      className,
      variant,
      error,
      'aria-invalid': ariaInvalid,
      onPointerDown,
      onMouseDown,
      onFocus,
      onBlur,
      ...props
    },
    ref,
  ) => {
    const isInvalid =
      error === true || ariaInvalid === true || ariaInvalid === 'true';
    const pointerFocus = usePointerFocus({
      onPointerDown,
      onMouseDown,
      onFocus,
      onBlur,
    });

    return (
      <textarea
        aria-invalid={isInvalid ? true : ariaInvalid}
        className={cn(textareaVariants({ variant, className }))}
        ref={ref}
        {...props}
        {...pointerFocus}
      />
    );
  },
);
Textarea.displayName = 'Textarea';

export { Textarea, textareaVariants };
