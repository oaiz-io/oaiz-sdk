import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  Group,
  Panel,
  Separator,
  type PanelImperativeHandle,
} from 'react-resizable-panels';

import {
  useUiLabels,
  type ResizableHandleLabels,
} from '../../lib/ui-labels-context';
import { cn } from '../../lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './dropdown-menu';

/**
 * The separator's pointer area in CSS px for mouse and touch, the WCAG 2.5.8
 * minimum. The separator's `::after` strip has the same width, so a click
 * anywhere a drag starts lands on the separator.
 */
const HIT_TARGET_PX = 24;

const ResizablePanelGroup = ({
  className,
  resizeTargetMinimumSize = { coarse: HIT_TARGET_PX, fine: HIT_TARGET_PX },
  ...props
}: React.ComponentProps<typeof Group>) => (
  <Group
    className={cn('relative flex h-full w-full', className)}
    resizeTargetMinimumSize={resizeTargetMinimumSize}
    {...props}
  />
);

const ResizablePanel = Panel;

/** A press that travels further than this is a drag, not a click. */
const CLICK_SLOP_PX = 3;

interface OpenMenu {
  separator: HTMLElement;
  x: number;
  y: number;
  /** The separator runs top to bottom, so it moves left and right. */
  vertical: boolean;
}

/**
 * The divider between two panels. Besides dragging and the arrow keys, a click
 * on it that does not move opens a menu whose items step the divider the same
 * distance as an arrow key, so a single pointer can resize without dragging.
 * The menu's labels come from `UiLabelsProvider` unless `labels` is passed.
 */
const ResizableHandle = ({
  withHandle,
  labels: labelsProp,
  className,
  disabled,
  onPointerDown,
  onClick,
  ...props
}: React.ComponentProps<typeof Separator> & {
  withHandle?: boolean;
  labels?: ResizableHandleLabels;
}) => {
  const contextLabels = useUiLabels().resizable;
  const labels = labelsProp ?? contextLabels;
  const press = React.useRef<{ x: number; y: number } | null>(null);
  const [menu, setMenu] = React.useState<OpenMenu | null>(null);
  const [open, setOpen] = React.useState(false);

  // Steps through the separator's own arrow-key handling, so the step size
  // and the panel constraints are the library's.
  const step = (key: string) =>
    menu?.separator.dispatchEvent(
      new KeyboardEvent('keydown', { key, cancelable: true }),
    );

  const items = menu?.vertical
    ? [
        { key: 'ArrowLeft', label: labels.moveLeft },
        { key: 'ArrowRight', label: labels.moveRight },
      ]
    : [
        { key: 'ArrowUp', label: labels.moveUp },
        { key: 'ArrowDown', label: labels.moveDown },
      ];

  return (
    <>
      <Separator
        className={cn(
          'group relative z-10 flex w-px items-center justify-center bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring after:absolute after:inset-y-0 after:left-1/2 after:w-6 after:-translate-x-1/2 aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:after:left-0 aria-[orientation=horizontal]:after:top-1/2 aria-[orientation=horizontal]:after:h-6 aria-[orientation=horizontal]:after:w-full aria-[orientation=horizontal]:after:-translate-y-1/2 aria-[orientation=horizontal]:after:translate-x-0 [&[aria-orientation=horizontal]>div]:rotate-90',
          className,
        )}
        disabled={disabled}
        onPointerDown={(event) => {
          onPointerDown?.(event);
          press.current = { x: event.clientX, y: event.clientY };
        }}
        onClick={(event) => {
          onClick?.(event);
          const start = press.current;
          press.current = null;
          // A double click resets the size instead.
          if (disabled || event.defaultPrevented || event.detail !== 1) return;
          if (
            !start ||
            Math.hypot(event.clientX - start.x, event.clientY - start.y) >
              CLICK_SLOP_PX
          )
            return;
          const separator = event.currentTarget;
          setMenu({
            separator,
            x: event.clientX,
            y: event.clientY,
            vertical:
              separator.getAttribute('aria-orientation') !== 'horizontal',
          });
          setOpen(true);
        }}
        {...props}
      >
        {withHandle && (
          <div className="pointer-events-none absolute left-1/2 z-10 flex h-10 w-4 -translate-x-[45%] flex-col items-center justify-center gap-0.5 rounded-full border border-border/40 bg-muted/60 [clip-path:inset(0_0_0_50%)] transition-colors group-hover:bg-muted group-hover:border-border/60">
            <span className="h-1 w-1 translate-x-0.5 rounded-full bg-muted-foreground/70" />
            <span className="h-1 w-1 translate-x-0.5 rounded-full bg-muted-foreground/70" />
            <span className="h-1 w-1 translate-x-0.5 rounded-full bg-muted-foreground/70" />
          </div>
        )}
      </Separator>
      {menu && (
        <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
          {/* A zero-size anchor at the click, so the menu opens there. */}
          {createPortal(
            <DropdownMenuTrigger asChild>
              <span
                aria-hidden
                tabIndex={-1}
                className="pointer-events-none fixed size-0"
                style={{ left: menu.x, top: menu.y }}
              />
            </DropdownMenuTrigger>,
            document.body,
          )}
          <DropdownMenuContent
            // The anchor has no text, so the menu is named by its label.
            aria-labelledby={undefined}
            aria-label={labels.menu}
            align="start"
            // Clear of the separator's hit area, so pressing an item cannot
            // start a drag.
            side={menu.vertical ? 'right' : 'bottom'}
            sideOffset={12}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              menu.separator.focus();
            }}
          >
            {items.map((item) => (
              <DropdownMenuItem
                key={item.key}
                // The menu stays open so each press steps once more.
                onSelect={(event) => {
                  event.preventDefault();
                  step(item.key);
                }}
              >
                {item.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
};

export {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
  type PanelImperativeHandle,
  type ResizableHandleLabels,
};
