import * as React from 'react';
import { Slot, Slottable } from '@radix-ui/react-slot';

import { cn } from '../../lib/utils';
import { Badge } from './badge';
import { Text } from './text';

export interface BottomNavigationProps extends React.HTMLAttributes<HTMLElement> {
  'aria-label': string;
}

const BottomNavigation = React.forwardRef<HTMLElement, BottomNavigationProps>(
  ({ className, ...props }, ref) => (
    <nav
      ref={ref}
      className={cn(
        'flex min-h-[var(--mobile-nav-height)] w-full items-stretch border-t border-border bg-background',
        className,
      )}
      {...props}
    />
  ),
);
BottomNavigation.displayName = 'BottomNavigation';

export interface BottomNavigationItemProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  icon: React.ReactNode;
  label: React.ReactNode;
  /** Counts are capped at 99+. Custom badges own their formatting. */
  badge?: React.ReactNode;
  selected?: boolean;
  /** Compose an empty link as the interactive root; label supplies its content. */
  asChild?: boolean;
}

const BottomNavigationItem = React.forwardRef<
  HTMLButtonElement,
  BottomNavigationItemProps
>(
  (
    {
      className,
      icon,
      label,
      badge,
      selected = false,
      asChild = false,
      children,
      type = 'button',
      ...props
    },
    ref,
  ) => {
    const Comp = asChild ? Slot : 'button';
    const content = (
      <>
        <span className="flex items-start justify-center">
          <span
            aria-hidden="true"
            className={cn(
              'shrink-0 rounded-full px-3 py-1 transition-colors duration-fast ease-move group-hover/nav-item:bg-sidebar-selected group-active/nav-item:bg-sidebar-selected-pressed [&_svg]:size-5',
              selected && 'bg-sidebar-selected',
            )}
          >
            {icon}
          </span>
          {badge != null && (
            <span className="relative -mt-1 -ml-3 flex shrink-0 items-center tabular-nums empty:hidden">
              {typeof badge === 'number' ? (
                <Badge size="compact">{badge > 99 ? '99+' : badge}</Badge>
              ) : (
                badge
              )}
            </span>
          )}
        </span>
        <Text
          as="span"
          size="xs"
          weight={selected ? 'medium' : 'normal'}
          variant={selected ? 'default' : 'muted'}
          className="w-full min-w-0 whitespace-normal [overflow-wrap:anywhere]"
        >
          {label}
        </Text>
      </>
    );

    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : type}
        data-selected={selected ? 'true' : 'false'}
        className={cn(
          'group/nav-item flex min-h-[var(--touch-target-min)] min-w-[var(--touch-target-min)] flex-1 basis-0 cursor-pointer flex-col items-center justify-start gap-1 px-0 py-2 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[selected=true]:forced-selected',
          selected ? 'text-foreground' : 'text-muted-foreground',
          className,
        )}
        {...props}
      >
        {asChild ? (
          <Slottable child={children}>{() => content}</Slottable>
        ) : (
          content
        )}
      </Comp>
    );
  },
);
BottomNavigationItem.displayName = 'BottomNavigationItem';

export { BottomNavigation, BottomNavigationItem };
