import * as React from 'react';
import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

type FocusModality = 'keyboard' | 'pointer';

const MODIFIER_KEYS = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Fn',
  'Meta',
  'Shift',
]);

let lastFocusModality: FocusModality = 'keyboard';

function markPointerModality() {
  lastFocusModality = 'pointer';
}

function markKeyboardModality(event: KeyboardEvent) {
  if (MODIFIER_KEYS.has(event.key)) return;
  lastFocusModality = 'keyboard';
}

// Listening from module load records the pointer press that opens a surface
// whose input auto-focuses on mount.
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', markPointerModality, true);
  window.addEventListener('mousedown', markPointerModality, true);
  window.addEventListener('keydown', markKeyboardModality, true);
}

interface PointerFocusHandlers<T extends HTMLElement> {
  onPointerDown?: React.PointerEventHandler<T> | undefined;
  onMouseDown?: React.MouseEventHandler<T> | undefined;
  onFocus?: React.FocusEventHandler<T> | undefined;
  onBlur?: React.FocusEventHandler<T> | undefined;
}

/**
 * Tracks whether a text control received focus via pointer input so browsers'
 * always-on `:focus-visible` heuristic for text fields does not paint a
 * keyboard focus ring while entering text after a mouse click or
 * pointer-triggered auto-focus. Keyboard focus still paints the ring.
 */
export function usePointerFocus<T extends HTMLElement>({
  onPointerDown,
  onMouseDown,
  onFocus,
  onBlur,
}: PointerFocusHandlers<T>) {
  const [pointerFocus, setPointerFocus] = React.useState(false);

  // A press on an already-focused control fires no focus event.
  return {
    'data-pointer-focus': pointerFocus ? '' : undefined,
    onPointerDown: (event: React.PointerEvent<T>) => {
      setPointerFocus(true);
      onPointerDown?.(event);
    },
    onMouseDown: (event: React.MouseEvent<T>) => {
      setPointerFocus(true);
      onMouseDown?.(event);
    },
    onFocus: (event: React.FocusEvent<T>) => {
      setPointerFocus(lastFocusModality === 'pointer');
      onFocus?.(event);
    },
    onBlur: (event: React.FocusEvent<T>) => {
      setPointerFocus(false);
      onBlur?.(event);
    },
  };
}

/**
 * Suppresses the false-positive `:focus-visible` ring browsers paint when an
 * overlay unmounts after a pointer selection and programmatically restores DOM
 * focus onto its trigger. Focus stays on the trigger for WAI-ARIA continuity
 * and scoped shortcuts; the marker clears on the next non-modifier keydown or
 * when focus moves to another element.
 */
export function suppressPointerAutoFocusRing(): void {
  if (typeof document === 'undefined') return;
  const previousActive = document.activeElement;
  // React dispatches `onFocus` from the root's bubbling `focusin`, so this
  // capture listener on the document marks the element first.
  const markRestoredFocus = (event: FocusEvent) => {
    const active = event.target;
    if (
      !(active instanceof HTMLElement) ||
      active === document.body ||
      active === previousActive
    ) {
      return;
    }
    active.dataset.pointerCloseFocus = '';
    const clear = () => {
      delete active.dataset.pointerCloseFocus;
      active.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKeyDown, true);
    };
    // The window losing focus (a screenshot, an app switch) blurs the active
    // element without moving focus, so the ring stays hidden on return.
    const onBlur = () => {
      if (document.activeElement !== active) clear();
    };
    // A modifier held alone (the start of a system shortcut) is not keyboard
    // navigation.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!MODIFIER_KEYS.has(event.key)) clear();
    };
    active.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKeyDown, true);
  };
  // Radix restores focus synchronously after `onCloseAutoFocus`, so every
  // element focused before the microtask runs is marked; each marker clears on
  // that element's focus leaving.
  document.addEventListener('focusin', markRestoredFocus, true);
  // Outside dismissal can finish without moving focus.
  queueMicrotask(() =>
    document.removeEventListener('focusin', markRestoredFocus, true),
  );
}

const SELECTABLE_ITEM_SELECTOR =
  '[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

interface PointerCloseFocusHandlers<
  TEscape extends Event,
  TPointerOutside extends Event,
  TCloseAutoFocus extends Event,
> {
  onPointerDownCapture?: React.PointerEventHandler | undefined;
  onPointerUpCapture?: React.PointerEventHandler | undefined;
  onClickCapture?: React.MouseEventHandler | undefined;
  onKeyDownCapture?: React.KeyboardEventHandler | undefined;
  onEscapeKeyDown?: ((event: TEscape) => void) | undefined;
  onPointerDownOutside?: ((event: TPointerOutside) => void) | undefined;
  onCloseAutoFocus?: ((event: TCloseAutoFocus) => void) | undefined;
}

/**
 * Wraps an overlay content's handlers so that closing by pointer hides the
 * focus ring on the trigger Radix refocuses. Spread the result onto the Radix
 * content after the caller's remaining props. The caller's own handlers run
 * first, except `onCloseAutoFocus`, which runs after the suppression is armed
 * so focus it moves elsewhere is covered too.
 */
export function usePointerCloseFocus<
  TEscape extends Event,
  TPointerOutside extends Event,
  TCloseAutoFocus extends Event,
>(
  handlers: PointerCloseFocusHandlers<
    TEscape,
    TPointerOutside,
    TCloseAutoFocus
  >,
) {
  const {
    onPointerDownCapture,
    onPointerUpCapture,
    onClickCapture,
    onKeyDownCapture,
    onEscapeKeyDown,
    onPointerDownOutside,
    onCloseAutoFocus,
  } = handlers;
  const closedByPointerRef = React.useRef(false);

  return {
    onPointerDownCapture: (event: React.PointerEvent) => {
      closedByPointerRef.current = true;
      onPointerDownCapture?.(event);
    },
    onPointerUpCapture: (event: React.PointerEvent) => {
      // Releasing a drag over an item selects it without a click.
      if (
        event.target instanceof Element &&
        event.target.closest(SELECTABLE_ITEM_SELECTOR)
      ) {
        closedByPointerRef.current = true;
      }
      onPointerUpCapture?.(event);
    },
    onClickCapture: (event: React.MouseEvent) => {
      if (event.detail > 0) closedByPointerRef.current = true;
      onClickCapture?.(event);
    },
    onKeyDownCapture: (event: React.KeyboardEvent) => {
      closedByPointerRef.current = false;
      onKeyDownCapture?.(event);
    },
    onEscapeKeyDown: (event: TEscape) => {
      closedByPointerRef.current = false;
      onEscapeKeyDown?.(event);
    },
    onPointerDownOutside: (event: TPointerOutside) => {
      onPointerDownOutside?.(event);
      closedByPointerRef.current = !event.defaultPrevented;
    },
    onCloseAutoFocus: (event: TCloseAutoFocus) => {
      const closedByPointer = closedByPointerRef.current;
      closedByPointerRef.current = false;
      if (closedByPointer) {
        suppressPointerAutoFocusRing();
      }
      onCloseAutoFocus?.(event);
    },
  };
}
