import { useId, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { Text } from './text';

interface SegmentedControlProps {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly {
    value: string;
    label: string;
    icon?: ReactNode;
    disabled?: boolean;
  }[];
  disabled?: boolean;
  variant?: 'default' | 'pill';
  /** Shows each option's label next to its icon. */
  showLabels?: boolean;
  className?: string;
}

export function SegmentedControl({
  label,
  value,
  onValueChange,
  options,
  disabled = false,
  variant = 'default',
  showLabels = false,
  className,
}: SegmentedControlProps) {
  const name = useId();
  const selectedIndex = options.findIndex((option) => option.value === value);
  return (
    <div
      role="radiogroup"
      aria-label={label}
      style={
        variant === 'pill'
          ? ({
              '--segment-count': options.length,
              '--segment-index': selectedIndex,
            } as CSSProperties)
          : undefined
      }
      data-selection-visible={selectedIndex >= 0}
      className={cn(
        'inline-flex shrink-0',
        variant === 'pill'
          ? 'data-[selection-visible=false]:before:hidden relative isolate grid h-11 auto-cols-fr grid-flow-col gap-1 rounded-full bg-muted p-1 before:pointer-events-none before:absolute before:inset-y-1 before:left-1 before:w-[calc((100%-var(--spacing)*(var(--segment-count)+1))/var(--segment-count))] before:rounded-full before:border before:border-input before:bg-background before:shadow-sm before:translate-x-[calc(var(--segment-index)*(100%+var(--spacing)))] before:transition-transform before:duration-normal before:ease-move motion-reduce:before:transition-none'
          : 'h-9 overflow-hidden rounded-md border border-input bg-segmented-track',
        className,
      )}
    >
      {options.map((option) => (
        <label
          key={option.value}
          title={option.label}
          // The radio itself is transparent, so in forced colours the label
          // draws the focus outline, inside the selected outline.
          className={cn(
            'relative flex forced-colors:has-[:focus-visible]:outline-2 forced-colors:has-[:focus-visible]:outline-solid forced-colors:has-[:focus-visible]:outline-[CanvasText] forced-colors:has-[:focus-visible]:-outline-offset-6',
            variant === 'default' && 'border-l border-input first:border-l-0',
          )}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            aria-label={option.label}
            checked={value === option.value}
            disabled={disabled || (option.disabled ?? false)}
            onChange={() => onValueChange(option.value)}
            className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          />
          {/* The default variant fills the selected option with the primary
              colour, and the pill variant outlines its thumb with the input
              boundary, so the selection meets 3:1 against the track in both
              themes. The others stay muted and only those respond to hover. */}
          <span
            className={cn(
              'inline-flex h-full min-w-16 cursor-pointer items-center justify-center gap-inline px-inset text-muted-foreground transition-colors duration-fast ease-move peer-not-checked:hover:text-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-ring peer-checked:forced-selected peer-disabled:pointer-events-none peer-disabled:opacity-50',
              variant === 'pill'
                ? 'rounded-full peer-not-checked:hover:bg-accent peer-checked:bg-transparent peer-checked:text-foreground'
                : 'peer-not-checked:hover:bg-segmented-hover peer-checked:bg-segmented-selected peer-checked:text-segmented-selected-foreground',
            )}
          >
            {option.icon ? (
              <span aria-hidden className="flex [&_svg]:size-4">
                {option.icon}
              </span>
            ) : null}
            {!option.icon || showLabels ? (
              <Text as="span" size="sm" weight="medium" variant="inherit">
                {option.label}
              </Text>
            ) : null}
          </span>
        </label>
      ))}
    </div>
  );
}
