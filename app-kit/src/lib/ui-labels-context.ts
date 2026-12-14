import * as React from 'react';

/** Names for the menu a click on a `ResizableHandle` opens. */
export interface ResizableHandleLabels {
  /** Names the menu, such as "Resize". */
  menu: string;
  moveLeft: string;
  moveRight: string;
  moveUp: string;
  moveDown: string;
}

/** Built-in text of the primitives that render their own controls. */
export interface UiLabels {
  /** Close button of `DialogContent` and `SheetContent`. */
  close: string;
  /** Default dismiss label for `ToastClose`. */
  dismiss: string;
  /** Default loading status label for `OrbSpinner` and `OaizFlowerSpinner`. */
  loading: string;
  /** Idle text of `LoadMoreButton`. */
  loadMore: string;
  /** Text of `LoadMoreButton` while it loads. */
  loadingMore: string;
  /** Default label for `Breadcrumb` `<nav>` landmarks. */
  breadcrumb: string;
  /** Screen-reader label for collapsed `BreadcrumbEllipsis` items. */
  more: string;
  /** Empty-list word used by `AvatarGroup`, e.g. `"Assignees: none"`. */
  none: string;
  /** Required indicator text for `FormField` and `RadioGroup`. */
  required: string;
  /** Default heading for `ErrorSummary`. */
  errorSummaryTitle: string;
  /** Resize menu of `ResizableHandle`. */
  resizable: ResizableHandleLabels;
}

export const UiLabelsContext = React.createContext<UiLabels>({
  close: 'Close',
  dismiss: 'Dismiss',
  loading: 'Loading',
  loadMore: 'Load More',
  loadingMore: 'Loading more...',
  breadcrumb: 'Breadcrumb',
  more: 'More',
  none: 'none',
  required: 'required',
  errorSummaryTitle: 'Check the following fields',
  resizable: {
    menu: 'Resize',
    moveLeft: 'Move left',
    moveRight: 'Move right',
    moveUp: 'Move up',
    moveDown: 'Move down',
  },
});

export function useUiLabels(): UiLabels {
  return React.useContext(UiLabelsContext);
}
