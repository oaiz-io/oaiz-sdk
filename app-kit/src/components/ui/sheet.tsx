import * as React from 'react';
import * as SheetPrimitive from '@radix-ui/react-dialog';
import { cva, type VariantProps } from 'class-variance-authority';
import { X } from 'lucide-react';

import { cn, useDialogAutoFocus, usePointerCloseFocus } from '../../lib/utils';
import { Heading } from './heading';
import { Text } from './text';
import { useUiLabels } from '../../lib/ui-labels-context';

const Sheet = SheetPrimitive.Root;

const SheetTrigger = SheetPrimitive.Trigger;

const SheetClose = SheetPrimitive.Close;

const SheetPortal = SheetPrimitive.Portal;

const SheetOverlay = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Overlay
    className={cn(
      'fixed inset-0 z-50 bg-black/80 duration-normal ease-enter data-[state=closed]:ease-exit data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
      className,
    )}
    {...props}
    ref={ref}
  />
));
SheetOverlay.displayName = SheetPrimitive.Overlay.displayName;

const sheetVariants = cva(
  'fixed z-50 max-h-dvh overflow-y-auto gap-stack bg-background p-6 shadow-lg outline-none transition ease-enter data-[state=closed]:ease-exit data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:duration-slow data-[state=open]:duration-slower',
  {
    variants: {
      side: {
        top: 'inset-x-0 top-0 border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top',
        bottom:
          'inset-x-0 bottom-0 max-h-[90dvh] rounded-t-lg border-t px-stack pb-[max(1rem,var(--safe-area-bottom))] [&>[data-slot=sheet-header]]:pr-10 data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom',
        left: 'inset-y-0 left-0 h-full border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left',
        right:
          'inset-y-0 right-0 h-full border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right',
      },
      // Width of a left or right panel. `wide` fits reading content such as a
      // compact table; top and bottom panels always span the viewport.
      size: {
        default: '',
        wide: '',
      },
    },
    compoundVariants: [
      {
        side: ['left', 'right'],
        size: 'default',
        className: 'w-3/4 mobile:max-w-sm',
      },
      {
        side: ['left', 'right'],
        size: 'wide',
        className: 'w-full mobile:max-w-2xl',
      },
    ],
    defaultVariants: {
      side: 'right',
      size: 'default',
    },
  },
);

interface SheetContentProps
  extends
    React.ComponentPropsWithoutRef<typeof SheetPrimitive.Content>,
    VariantProps<typeof sheetVariants> {
  /** Name of the close button. Defaults to the `UiLabelsProvider` label. */
  closeLabel?: string;
  /** Show the decorative handle on a bottom sheet. */
  showHandle?: boolean;
}

const SheetContent = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Content>,
  SheetContentProps
>(
  (
    {
      side = 'right',
      size = 'default',
      className,
      children,
      closeLabel,
      showHandle = true,
      onPointerDownCapture,
      onPointerUpCapture,
      onClickCapture,
      onKeyDownCapture,
      onEscapeKeyDown,
      onPointerDownOutside,
      onOpenAutoFocus,
      onCloseAutoFocus,
      ...props
    },
    ref,
  ) => {
    const labels = useUiLabels();
    const autoFocus = useDialogAutoFocus(onOpenAutoFocus, onCloseAutoFocus);
    const pointerCloseFocus = usePointerCloseFocus({
      onPointerDownCapture,
      onPointerUpCapture,
      onClickCapture,
      onKeyDownCapture,
      onEscapeKeyDown,
      onPointerDownOutside,
      onCloseAutoFocus: autoFocus.onCloseAutoFocus,
    });
    return (
      <SheetPortal>
        <SheetOverlay />
        <SheetPrimitive.Content
          ref={ref}
          className={cn(sheetVariants({ side, size }), className)}
          onOpenAutoFocus={autoFocus.onOpenAutoFocus}
          {...pointerCloseFocus}
          {...props}
        >
          {side === 'bottom' && showHandle && (
            <span
              aria-hidden="true"
              data-slot="sheet-handle"
              className="absolute top-inline left-1/2 h-1 w-10 -translate-x-1/2 rounded-full bg-muted-foreground/30"
            />
          )}
          {children}
          <SheetPrimitive.Close
            className={cn(
              'absolute flex items-center justify-center rounded-sm opacity-70 outline-none ring-offset-background transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-muted',
              side === 'bottom'
                ? 'right-inline top-inset size-11'
                : 'right-stack top-stack h-6 w-6',
            )}
          >
            <X className="h-4 w-4" />
            <span className="sr-only">{closeLabel ?? labels.close}</span>
          </SheetPrimitive.Close>
        </SheetPrimitive.Content>
      </SheetPortal>
    );
  },
);
SheetContent.displayName = SheetPrimitive.Content.displayName;

const SheetHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="sheet-header"
    className={cn(
      'flex flex-col space-y-2 text-center mobile:text-left',
      className,
    )}
    {...props}
  />
);
SheetHeader.displayName = 'SheetHeader';

const SheetFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      'flex flex-col-reverse mobile:flex-row mobile:justify-end mobile:space-x-inline',
      className,
    )}
    {...props}
  />
);
SheetFooter.displayName = 'SheetFooter';

const SheetTitle = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Title> & {
    level?: 1 | 2 | 3 | 4 | 5 | 6;
  }
>(({ className, level = 3, ...props }, ref) => (
  <Heading
    asChild
    level={level}
    size="lg"
    weight="semibold"
    className={className}
  >
    <SheetPrimitive.Title ref={ref} {...props} />
  </Heading>
));
SheetTitle.displayName = SheetPrimitive.Title.displayName;

const SheetDescription = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Description>
>(({ className, ...props }, ref) => (
  <Text asChild size="sm" variant="muted" className={className}>
    <SheetPrimitive.Description ref={ref} {...props} />
  </Text>
));
SheetDescription.displayName = SheetPrimitive.Description.displayName;

export {
  Sheet,
  SheetPortal,
  SheetOverlay,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
