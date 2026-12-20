import { useEffect, useRef, useState, type HTMLAttributes } from 'react';

import { cn } from '../lib/utils';

export type LogoSize = 'sm' | 'md' | 'lg';

export type LogoProps = {
  /** Accessible name announced for the organisation logo. */
  alt: string;
  /** Explicit light-theme logo URL overriding the brand kit CSS variable. */
  lightSrc?: string;
  /** Explicit dark-theme logo URL overriding the brand kit CSS variable. */
  darkSrc?: string;
  /** Text rendered when no explicit URL or brand kit CSS logo is configured; without it, nothing renders. */
  fallback?: string;
  /** Height step of the logo box. Defaults to `md` (28px). */
  size?: LogoSize;
  className?: string;
} & Omit<HTMLAttributes<HTMLSpanElement>, 'children'>;

const SIZE_CLASSES: Record<LogoSize, string> = {
  sm: 'h-6 min-w-6',
  md: 'h-7 min-w-7',
  lg: 'h-9 min-w-9',
};

const CSS_LOGO_WIDTH: Record<LogoSize, string> = {
  sm: 'w-24',
  md: 'w-28',
  lg: 'w-36',
};

/**
 * Displays the organisation brand logo. Uses explicit `lightSrc`/`darkSrc`
 * URLs when provided; otherwise reads `--brand-logo-light` / `--brand-logo-dark`
 * from the organisation brand kit stylesheet and switches on the `.dark` class.
 */
export function Logo({
  alt,
  lightSrc,
  darkSrc,
  fallback,
  size = 'md',
  className,
  ...props
}: LogoProps) {
  const spanRef = useRef<HTMLSpanElement>(null);
  const [hasCssImage, setHasCssImage] = useState(true);

  const hasExplicitSrc = Boolean(lightSrc || darkSrc);

  useEffect(() => {
    if (hasExplicitSrc) {
      return;
    }
    const element = spanRef.current;
    if (!element) {
      return;
    }
    const update = () => {
      const bg = window.getComputedStyle(element).backgroundImage;
      setHasCssImage(Boolean(bg && bg !== 'none'));
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    return () => observer.disconnect();
  }, [hasExplicitSrc]);

  if (hasExplicitSrc) {
    const light = lightSrc ?? darkSrc;
    const dark = darkSrc ?? lightSrc;
    const hasDistinctPair = Boolean(lightSrc && darkSrc && lightSrc !== darkSrc);

    return (
      <span
        className={cn('inline-flex shrink-0 items-center', SIZE_CLASSES[size], className)}
        {...props}
      >
        <img
          src={light}
          alt={alt}
          className={cn(
            'h-full w-auto max-w-full object-contain',
            hasDistinctPair && 'dark:hidden',
          )}
        />
        {hasDistinctPair && (
          <img
            src={dark}
            alt={alt}
            className="hidden h-full w-auto max-w-full object-contain dark:block"
          />
        )}
      </span>
    );
  }

  if (fallback && !hasCssImage) {
    return (
      <span
        ref={spanRef}
        className={cn(
          'inline-flex shrink-0 items-center font-heading text-sm font-semibold text-foreground',
          SIZE_CLASSES[size],
          className,
        )}
        {...props}
      >
        {fallback}
      </span>
    );
  }

  return (
    <span
      ref={spanRef}
      role="img"
      aria-label={alt}
      hidden={!hasCssImage}
      className={cn(
        'oaiz-brand-logo shrink-0',
        SIZE_CLASSES[size],
        CSS_LOGO_WIDTH[size],
        className,
      )}
      {...props}
    />
  );
}
