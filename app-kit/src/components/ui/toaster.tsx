import * as React from 'react';
import { useToast } from './use-toast';
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from './toast';

function isTypingTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, select') !== null)
  );
}

const UNDO_KEYSHORTCUTS = 'Meta+Z Control+Z';

function ToastText({
  title,
  description,
  headerClassName,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  headerClassName?: string;
}) {
  return (
    <div className="grid min-w-0 flex-1 gap-1">
      {title && <ToastTitle className={headerClassName}>{title}</ToastTitle>}
      {description && (
        <ToastDescription className={!title ? headerClassName : undefined}>
          {description}
        </ToastDescription>
      )}
    </div>
  );
}

export interface ToasterLabels {
  /** Name of each toast's close button. */
  close: string;
  /** Announced with each toast, such as "Notification". */
  toast: string;
  /** Name of the toast region; `{hotkey}` is replaced with its shortcut (F8). */
  viewport: string;
}

/** Pass translated `labels`; without them the labels are English. */
export function Toaster({ labels }: { labels?: ToasterLabels } = {}) {
  const { toasts, dismiss } = useToast();
  const closeLabel = labels?.close;

  // Cmd+Z or Ctrl+Z undoes the newest open toast that offers Undo. Text
  // fields keep their own undo.
  const undoable = toasts.find((toast) => toast.open && toast.onUndo);
  React.useEffect(() => {
    const onUndo = undoable?.onUndo;
    if (!undoable || !onUndo) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.key.toLowerCase() !== 'z' ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        isTypingTarget(event.target)
      )
        return;
      event.preventDefault();
      dismiss(undoable.id);
      onUndo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dismiss, undoable]);

  return (
    <ToastProvider label={labels?.toast}>
      {toasts.map(function ({
        id,
        title,
        description,
        action,
        layout = 'inline',
        onUndo,
        testId,
        ...props
      }) {
        const keyshortcuts = onUndo ? UNDO_KEYSHORTCUTS : undefined;

        if (layout === 'stacked') {
          return (
            <Toast
              key={id}
              layout="stacked"
              data-testid={testId}
              aria-keyshortcuts={keyshortcuts}
              {...props}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-stack">
                <ToastText
                  title={title}
                  description={description}
                  headerClassName="pr-8"
                />
                {action ? (
                  <div
                    className="flex flex-wrap items-center justify-end gap-inline"
                    data-testid="toast-actions"
                  >
                    {action}
                  </div>
                ) : null}
              </div>
              <ToastClose aria-label={closeLabel} className="right-3 top-3" />
            </Toast>
          );
        }

        return (
          <Toast
            key={id}
            data-testid={testId}
            aria-keyshortcuts={keyshortcuts}
            {...props}
          >
            <ToastText title={title} description={description} />
            {action}
            <ToastClose aria-label={closeLabel} />
          </Toast>
        );
      })}
      <ToastViewport label={labels?.viewport} />
    </ToastProvider>
  );
}
