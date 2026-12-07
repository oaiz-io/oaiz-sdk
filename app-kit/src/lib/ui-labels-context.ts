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
  /** Idle text of `LoadMoreButton`. */
  loadMore: string;
  /** Text of `LoadMoreButton` while it loads. */
  loadingMore: string;
  /** Resize menu of `ResizableHandle`. */
  resizable: ResizableHandleLabels;
}

export const UiLabelsContext = React.createContext<UiLabels>({
  close: 'Close',
  loadMore: 'Load More',
  loadingMore: 'Loading more...',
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
