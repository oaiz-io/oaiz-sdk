import {
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {
  Check,
  Crosshair,
  ImageOff,
  Move,
  Pentagon,
  RotateCw,
  Square,
  Trash2,
  X,
} from 'lucide-react';

import {
  effectiveImageMarkKinds,
  effectiveMaxImageMarks,
  hasImagePolygonArea,
  MAX_POLYGON_VERTICES,
  MIN_POLYGON_VERTICES,
  textFor,
  type FormImageMark,
  type FormImageMarkKind,
  type FormImageMarkPoint,
  type FormItem,
} from '../lib/form-logic';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { SegmentedControl } from './ui/segmented-control';
import { Skeleton } from './ui/skeleton';
import { Text } from './ui/text';

const SVG_SCALE = 1000;
const COORD_PRECISION = 10_000;
const KEYBOARD_STEP = 0.02;
const KEYBOARD_FINE_STEP = 0.005;
/** Half of the 44 px touch target around a mark's number and a shape's first corner. */
const HANDLE_RADIUS_PX = 22;
/** A pointer that travels less than this is a tap, not a drag. */
const TAP_SLOP_PX = 4;
const MAX_IMAGE_HEIGHT = '36rem';

export interface FormImageMarkFieldMessages {
  toolSwitcherLabel: string;
  point: string;
  rect: string;
  polygon: string;
  finishShape: string;
  cancelShape: string;
  move: string;
  remove: string;
  marksCount: (count: number, max: number) => string;
  maxMarksReached: (max: number) => string;
  imageLoading: string;
  imageUnavailable: string;
  retryImage: string;
  marksListLabel: string;
  surfaceLabel: (label: string) => string;
  instructions: (kind: FormImageMarkKind) => string;
  movingInstructions: (index: number) => string;
  moveInstructions: string;
  keyboardInstructions: string;
  pointSummary: (xPct: number, yPct: number) => string;
  rectSummary: (
    xPct: number,
    yPct: number,
    wPct: number,
    hPct: number,
  ) => string;
  polygonSummary: (vertices: number, xPct: number, yPct: number) => string;
  moveMarkLabel: (index: number, kind: string) => string;
  removeMarkLabel: (index: number, kind: string) => string;
  placedAnnouncement: (index: number, kind: string, summary: string) => string;
  rectStartAnnouncement: (xPct: number, yPct: number) => string;
  polygonVertexAnnouncement: (count: number, xPct: number, yPct: number) => string;
  polygonTooSmallAnnouncement: string;
  rectTooSmallAnnouncement: string;
  draftCancelledAnnouncement: string;
  moveModeAnnouncement: (index: number, kind: string) => string;
  movedAnnouncement: (index: number, summary: string) => string;
  moveDoneAnnouncement: (index: number) => string;
  removedAnnouncement: (index: number) => string;
  cursorAnnouncement: (xPct: number, yPct: number) => string;
}

export const DEFAULT_FORM_IMAGE_MARK_MESSAGES: FormImageMarkFieldMessages = {
  toolSwitcherLabel: 'Mark shape',
  point: 'Point',
  rect: 'Rectangle',
  polygon: 'Free shape',
  finishShape: 'Finish shape',
  cancelShape: 'Cancel',
  move: 'Move',
  remove: 'Remove',
  marksCount: (count, max) => `${count} of ${max} ${max === 1 ? 'mark' : 'marks'}`,
  maxMarksReached: (max) =>
    max === 1
      ? 'The mark is placed. Move or remove it to change it.'
      : `All ${max} marks are placed. Remove one to add another.`,
  imageLoading: 'Loading image…',
  imageUnavailable: 'Image not available.',
  retryImage: 'Retry',
  marksListLabel: 'Placed marks',
  surfaceLabel: (label) => (label ? `${label} — marking canvas` : 'Image marking canvas'),
  instructions: (kind) => {
    switch (kind) {
      case 'point':
        return 'Click or tap the image to place a point.';
      case 'rect':
        return 'Drag across the image to draw a rectangle.';
      case 'polygon':
        return 'Click or tap each corner, then the first corner again to finish.';
    }
  },
  movingInstructions: (index) => `Drag mark ${index}, or tap its new place.`,
  moveInstructions: 'Drag a number to move its mark.',
  keyboardInstructions:
    'With a keyboard, use the arrow keys (Shift for small steps) and Enter.',
  pointSummary: (xPct, yPct) => `${xPct}%, ${yPct}%`,
  rectSummary: (xPct, yPct, wPct, hPct) =>
    `${xPct}%, ${yPct}% · ${wPct}% × ${hPct}%`,
  polygonSummary: (vertices, xPct, yPct) =>
    `${vertices} corners · ${xPct}%, ${yPct}%`,
  moveMarkLabel: (index, kind) => `Move mark ${index} (${kind})`,
  removeMarkLabel: (index, kind) => `Remove mark ${index} (${kind})`,
  placedAnnouncement: (index, kind, summary) =>
    `Placed mark ${index}, ${kind}, at ${summary}.`,
  rectStartAnnouncement: (xPct, yPct) =>
    `Rectangle corner set at ${xPct}%, ${yPct}%. Move with arrow keys and press Enter to finish.`,
  polygonVertexAnnouncement: (count, xPct, yPct) =>
    `Added corner ${count} at ${xPct}%, ${yPct}%. Press Shift+Enter or Finish shape when ready.`,
  polygonTooSmallAnnouncement:
    'Add at least 3 corners that are not in a straight line to finish the shape.',
  rectTooSmallAnnouncement:
    'Move away from the starting corner so the rectangle has width and height.',
  draftCancelledAnnouncement: 'Cancelled draft mark.',
  moveModeAnnouncement: (index, kind) =>
    `Moving mark ${index} (${kind}). Use arrow keys to move, Enter or Escape to finish.`,
  movedAnnouncement: (index, summary) => `Mark ${index} moved to ${summary}.`,
  moveDoneAnnouncement: (index) => `Finished moving mark ${index}.`,
  removedAnnouncement: (index) => `Removed mark ${index}.`,
  cursorAnnouncement: (xPct, yPct) => `Cursor at ${xPct}%, ${yPct}%.`,
};

export const SWEDISH_FORM_IMAGE_MARK_MESSAGES: FormImageMarkFieldMessages = {
  toolSwitcherLabel: 'Markeringstyp',
  point: 'Punkt',
  rect: 'Rektangel',
  polygon: 'Fri form',
  finishShape: 'Slutför form',
  cancelShape: 'Avbryt',
  move: 'Flytta',
  remove: 'Ta bort',
  marksCount: (count, max) =>
    `${count} av ${max} ${max === 1 ? 'markering' : 'markeringar'}`,
  maxMarksReached: (max) =>
    max === 1
      ? 'Markeringen är placerad. Flytta eller ta bort den.'
      : `Alla ${max} är placerade. Ta bort en för att lägga till en ny.`,
  imageLoading: 'Bilden laddas…',
  imageUnavailable: 'Bilden är inte tillgänglig.',
  retryImage: 'Försök igen',
  marksListLabel: 'Placerade markeringar',
  surfaceLabel: (label) =>
    label ? `${label} — markeringsyta` : 'Markeringsyta för bild',
  instructions: (kind) => {
    switch (kind) {
      case 'point':
        return 'Tryck på bilden för att placera en punkt.';
      case 'rect':
        return 'Dra över bilden för att rita en rektangel.';
      case 'polygon':
        return 'Tryck på varje hörn och till sist på det första igen.';
    }
  },
  movingInstructions: (index) =>
    `Dra markering ${index} eller tryck på den nya platsen.`,
  moveInstructions: 'Dra i en siffra för att flytta markeringen.',
  keyboardInstructions:
    'Med tangentbord: använd piltangenterna (Shift för små steg) och Enter.',
  pointSummary: (xPct, yPct) => `${xPct.toLocaleString('sv')} %, ${yPct.toLocaleString('sv')} %`,
  rectSummary: (xPct, yPct, wPct, hPct) =>
    `${xPct.toLocaleString('sv')} %, ${yPct.toLocaleString('sv')} % · ${wPct.toLocaleString('sv')} % × ${hPct.toLocaleString('sv')} %`,
  polygonSummary: (vertices, xPct, yPct) =>
    `${vertices} hörn · ${xPct.toLocaleString('sv')} %, ${yPct.toLocaleString('sv')} %`,
  moveMarkLabel: (index, kind) => `Flytta markering ${index} (${kind})`,
  removeMarkLabel: (index, kind) => `Ta bort markering ${index} (${kind})`,
  placedAnnouncement: (index, kind, summary) =>
    `Placerade markering ${index}, ${kind}, vid ${summary}.`,
  rectStartAnnouncement: (xPct, yPct) =>
    `Rektangelns startpunkt satt vid ${xPct.toLocaleString('sv')} %, ${yPct.toLocaleString('sv')} %. Flytta med piltangenterna och tryck Enter för att slutföra.`,
  polygonVertexAnnouncement: (count, xPct, yPct) =>
    `Lade till hörn ${count} vid ${xPct.toLocaleString('sv')} %, ${yPct.toLocaleString('sv')} %. Tryck Shift+Enter eller Slutför form när du är klar.`,
  polygonTooSmallAnnouncement:
    'Lägg till minst 3 hörn som inte ligger på en rät linje för att slutföra formen.',
  rectTooSmallAnnouncement:
    'Flytta bort från startpunkten så att rektangeln får bredd och höjd.',
  draftCancelledAnnouncement: 'Avbröt påbörjad markering.',
  moveModeAnnouncement: (index, kind) =>
    `Flyttar markering ${index} (${kind}). Använd piltangenterna för att flytta, Enter eller Escape för att avsluta.`,
  movedAnnouncement: (index, summary) =>
    `Markering ${index} flyttad till ${summary}.`,
  moveDoneAnnouncement: (index) => `Avslutade flytt av markering ${index}.`,
  removedAnnouncement: (index) => `Tog bort markering ${index}.`,
  cursorAnnouncement: (xPct, yPct) => `Markör vid ${xPct.toLocaleString('sv')} %, ${yPct.toLocaleString('sv')} %.`,
};

export interface FormImageMarkFieldProps {
  id?: string;
  item: FormItem;
  value: readonly FormImageMark[];
  onChange?: (marks: FormImageMark[]) => void;
  onBlur?: () => void;
  imageUrl?: string;
  imageLoadFailed?: boolean;
  onRetryImage?: () => void;
  language: string;
  defaultLanguage: string;
  readOnly?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  labelledBy?: string;
  messages?: Partial<FormImageMarkFieldMessages>;
  chromeLang?: string;
  chromeDir?: 'ltr' | 'rtl';
  className?: string;
}

function defaultImageMarkMessagesFor(
  language: string,
  defaultLanguage: string,
): FormImageMarkFieldMessages {
  const base = language.toLowerCase().split('-')[0];
  if (base === 'sv') return SWEDISH_FORM_IMAGE_MARK_MESSAGES;
  if (base === 'en') return DEFAULT_FORM_IMAGE_MARK_MESSAGES;
  const fallbackBase = defaultLanguage.toLowerCase().split('-')[0];
  if (fallbackBase === 'sv') return SWEDISH_FORM_IMAGE_MARK_MESSAGES;
  return DEFAULT_FORM_IMAGE_MARK_MESSAGES;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function roundCoord(n: number): number {
  const rounded = Math.round(clamp01(n) * COORD_PRECISION) / COORD_PRECISION;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function toPercent(n: number): number {
  return Math.round(clamp01(n) * 1000) / 10;
}

function buildRectFromCorners(
  a: FormImageMarkPoint,
  b: FormImageMarkPoint,
): Extract<FormImageMark, { kind: 'rect' }> | null {
  const minX = roundCoord(Math.min(a.x, b.x));
  const minY = roundCoord(Math.min(a.y, b.y));
  const maxX = roundCoord(Math.max(a.x, b.x));
  const maxY = roundCoord(Math.max(a.y, b.y));
  let width = Math.round((maxX - minX) * COORD_PRECISION) / COORD_PRECISION;
  let height = Math.round((maxY - minY) * COORD_PRECISION) / COORD_PRECISION;
  if (minX + width > 1) {
    width = Math.floor((1 - minX) * COORD_PRECISION) / COORD_PRECISION;
  }
  if (minY + height > 1) {
    height = Math.floor((1 - minY) * COORD_PRECISION) / COORD_PRECISION;
  }
  if (width <= 0 || height <= 0) return null;
  return { kind: 'rect', x: minX, y: minY, width, height };
}

function translateMark(
  mark: FormImageMark,
  dx: number,
  dy: number,
): FormImageMark {
  if (mark.kind === 'point') {
    return {
      kind: 'point',
      x: roundCoord(mark.x + dx),
      y: roundCoord(mark.y + dy),
    };
  }
  if (mark.kind === 'rect') {
    const maxOriginX = Math.max(0, 1 - mark.width);
    const maxOriginY = Math.max(0, 1 - mark.height);
    let x = roundCoord(Math.min(maxOriginX, Math.max(0, mark.x + dx)));
    let y = roundCoord(Math.min(maxOriginY, Math.max(0, mark.y + dy)));
    if (x + mark.width > 1) {
      x = Math.max(0, Math.floor((1 - mark.width) * COORD_PRECISION) / COORD_PRECISION);
    }
    if (y + mark.height > 1) {
      y = Math.max(0, Math.floor((1 - mark.height) * COORD_PRECISION) / COORD_PRECISION);
    }
    return {
      kind: 'rect',
      x,
      y,
      width: mark.width,
      height: mark.height,
    };
  }
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const pt of mark.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  const clampedDx = Math.min(1 - maxX, Math.max(-minX, dx));
  const clampedDy = Math.min(1 - maxY, Math.max(-minY, dy));
  return {
    kind: 'polygon',
    points: mark.points.map((pt) => ({
      x: roundCoord(pt.x + clampedDx),
      y: roundCoord(pt.y + clampedDy),
    })),
  };
}

function markAnchor(mark: FormImageMark): FormImageMarkPoint {
  if (mark.kind === 'point') return { x: mark.x, y: mark.y };
  if (mark.kind === 'rect') return { x: mark.x, y: mark.y };
  if (mark.points.length === 0) return { x: 0.5, y: 0.5 };
  let sumX = 0;
  let sumY = 0;
  for (const pt of mark.points) {
    sumX += pt.x;
    sumY += pt.y;
  }
  return {
    x: sumX / mark.points.length,
    y: sumY / mark.points.length,
  };
}

function kindLabelFor(
  kind: FormImageMarkKind,
  messages: FormImageMarkFieldMessages,
): string {
  switch (kind) {
    case 'point':
      return messages.point;
    case 'rect':
      return messages.rect;
    case 'polygon':
      return messages.polygon;
  }
}

function markSummaryFor(
  mark: FormImageMark,
  messages: FormImageMarkFieldMessages,
): string {
  if (mark.kind === 'point') {
    return messages.pointSummary(toPercent(mark.x), toPercent(mark.y));
  }
  if (mark.kind === 'rect') {
    return messages.rectSummary(
      toPercent(mark.x),
      toPercent(mark.y),
      toPercent(mark.width),
      toPercent(mark.height),
    );
  }
  const center = markAnchor(mark);
  return messages.polygonSummary(
    mark.points.length,
    toPercent(center.x),
    toPercent(center.y),
  );
}

/** The outline corners of an area mark; a point has none. */
function markCorners(mark: FormImageMark): readonly FormImageMarkPoint[] {
  if (mark.kind === 'point') return [];
  if (mark.kind === 'polygon') return mark.points;
  return [
    { x: mark.x, y: mark.y },
    { x: mark.x + mark.width, y: mark.y },
    { x: mark.x + mark.width, y: mark.y + mark.height },
    { x: mark.x, y: mark.y + mark.height },
  ];
}

/** Where a mark's number sits: on the point, or on the first corner of an area. */
function markHandle(mark: FormImageMark): FormImageMarkPoint {
  return mark.kind === 'point' ? mark : (markCorners(mark)[0] ?? markAnchor(mark));
}

interface SurfacePoint extends FormImageMarkPoint {
  /** Rendered image size in CSS pixels when the pointer event fired. */
  surface: { width: number; height: number };
}

function pixelDistance(from: SurfacePoint, to: FormImageMarkPoint): number {
  return Math.hypot(
    (from.x - to.x) * from.surface.width,
    (from.y - to.y) * from.surface.height,
  );
}

function hitTestHandle(marks: readonly FormImageMark[], pt: SurfacePoint): number {
  // Search topmost (most recently placed) first.
  for (let idx = marks.length - 1; idx >= 0; idx--) {
    if (pixelDistance(pt, markHandle(marks[idx]!)) <= HANDLE_RADIUS_PX) return idx;
  }
  return -1;
}

type PointerGesture =
  | { kind: 'place'; pointerId: number }
  | {
      kind: 'draw-rect';
      pointerId: number;
      start: FormImageMarkPoint;
    }
  | {
      kind: 'move-mark';
      pointerId: number;
      index: number;
      startPointer: FormImageMarkPoint;
      originMark: FormImageMark;
      /** The gesture began on the mark's number, not elsewhere on the image. */
      onHandle: boolean;
      wasMoving: boolean;
    };

const PERCENT_CENTERED = 'absolute -translate-x-1/2 -translate-y-1/2';

function percentPosition(pt: FormImageMarkPoint) {
  return { left: `${pt.x * 100}%`, top: `${pt.y * 100}%` };
}

/** The number that names a mark on the image and in the list. */
function MarkNumber({
  index,
  active,
  moving = false,
  onImage = false,
}: {
  index: number;
  active: boolean;
  moving?: boolean;
  /** Adds the light edge that separates the number from the picture. */
  onImage?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-6 shrink-0 items-center justify-center rounded-full border-2 text-xs font-semibold tabular-nums',
        active
          ? 'border-info-solid bg-info-solid-foreground text-info-solid'
          : 'border-info-solid bg-info-solid text-info-solid-foreground',
        onImage && !active && 'border-info-solid-foreground',
        moving && 'outline-2 outline-offset-2 outline-info-solid outline-dashed',
      )}
    >
      {index + 1}
    </span>
  );
}

/**
 * An outline stretched over the image. Strokes keep their pixel width on every
 * image size, with a light edge so they show on dark and light pictures.
 */
function ShapeOutline({
  points,
  open = false,
  dashed = false,
}: {
  points: readonly FormImageMarkPoint[];
  open?: boolean;
  dashed?: boolean;
}) {
  const Shape = open ? 'polyline' : 'polygon';
  const attr = points
    .map((pt) => `${pt.x * SVG_SCALE},${pt.y * SVG_SCALE}`)
    .join(' ');
  return (
    <g strokeLinejoin="round">
      <Shape
        points={attr}
        className="fill-none stroke-info-solid-foreground"
        strokeWidth={5}
        vectorEffect="non-scaling-stroke"
      />
      <Shape
        points={attr}
        className={cn('stroke-info-solid', open ? 'fill-none' : 'fill-info-solid/20')}
        strokeWidth={2}
        strokeDasharray={dashed ? '6 4' : undefined}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
}

function KeyboardCursor({ at }: { at: FormImageMarkPoint }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      style={percentPosition(at)}
      className={cn(PERCENT_CENTERED, 'pointer-events-none size-6')}
    >
      <path
        d="M12 2v20M2 12h20"
        className="stroke-info-solid-foreground"
        strokeWidth={5}
        strokeLinecap="round"
      />
      <path
        d="M12 2v20M2 12h20"
        className="stroke-info-solid"
        strokeWidth={2}
        strokeLinecap="round"
      />
    </svg>
  );
}

const KIND_ICONS: Record<FormImageMarkKind, ReactNode> = {
  point: <Crosshair />,
  rect: <Square />,
  polygon: <Pentagon />,
};

/**
 * Pure, transport-free image marking field supporting interactive pointer and
 * keyboard-only placement, movement, and removal of normalized [0, 1] marks as
 * well as read-only display for receipts and answer review.
 */
export function FormImageMarkField(props: FormImageMarkFieldProps) {
  const config = props.item.imageMarks;
  const interactive = !props.readOnly && !props.disabled;
  const key = [
    props.item.key,
    config?.assetId,
    config?.allowedKinds?.join('-'),
    interactive,
  ].join(':');
  return <ImageMarkCanvas key={key} {...props} />;
}

function ImageMarkCanvas({
  id,
  item,
  value,
  onChange,
  onBlur,
  imageUrl,
  imageLoadFailed = false,
  onRetryImage,
  language,
  defaultLanguage,
  readOnly = false,
  disabled = false,
  invalid = false,
  describedBy,
  labelledBy,
  messages: messageOverrides,
  chromeLang,
  chromeDir,
  className,
}: FormImageMarkFieldProps) {
  const generatedId = useId();
  const baseId = id ?? generatedId;
  const instructionsId = `${baseId}-instructions`;
  const hintId = `${baseId}-hint`;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const removeButtonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const gestureRef = useRef<PointerGesture | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    index: number;
    mark: FormImageMark;
  } | null>(null);

  const allowedKinds = useMemo(
    () => effectiveImageMarkKinds(item.imageMarks),
    [item.imageMarks],
  );
  const maxMarks = effectiveMaxImageMarks(item.imageMarks);
  const baseMessages = useMemo(
    () => defaultImageMarkMessagesFor(language, defaultLanguage),
    [language, defaultLanguage],
  );
  const messages = useMemo<FormImageMarkFieldMessages>(
    () => ({ ...baseMessages, ...messageOverrides }),
    [baseMessages, messageOverrides],
  );

  const [selectedKind, setSelectedKind] = useState<FormImageMarkKind>(
    () => allowedKinds[0] ?? 'point',
  );
  const activeKind: FormImageMarkKind = allowedKinds.includes(selectedKind)
    ? selectedKind
    : (allowedKinds[0] ?? 'point');

  const [cursor, setCursor] = useState<FormImageMarkPoint>({ x: 0.5, y: 0.5 });
  const [surfaceFocused, setSurfaceFocused] = useState(false);
  const [cursorVisible, setCursorVisible] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [movingIndex, setMovingIndex] = useState<number | null>(null);
  const [draftRectStart, setDraftRectStart] =
    useState<FormImageMarkPoint | null>(null);
  const [draftRectEnd, setDraftRectEnd] = useState<FormImageMarkPoint | null>(
    null,
  );
  const [draftPolygon, setDraftPolygon] = useState<FormImageMarkPoint[]>([]);
  const [announcement, setAnnouncement] = useState('');
  const [failedUrl, setFailedUrl] = useState<string>();
  const showImage = Boolean(imageUrl && !imageLoadFailed && imageUrl !== failedUrl);
  const imageLoading = Boolean(
    item.imageMarks?.assetId && !imageUrl && !imageLoadFailed,
  );
  const canRetryImage = Boolean(
    onRetryImage &&
      (imageLoadFailed || (imageUrl !== undefined && failedUrl === imageUrl)),
  );

  const marks = value;
  const interactive = !readOnly && !disabled;
  const atCap = marks.length >= maxMarks;

  const validSelectedIndex =
    selectedIndex !== null && selectedIndex < marks.length
      ? selectedIndex
      : null;
  const validMovingIndex =
    interactive && movingIndex !== null && movingIndex < marks.length
      ? movingIndex
      : null;

  const itemLabel = textFor(item.label, language, defaultLanguage);
  const imageAlt =
    textFor(item.imageMarks?.alt, language, defaultLanguage) || itemLabel;

  const { width: imageWidth = 0, height: imageHeight = 0 } =
    item.imageMarks ?? {};
  const hasImageSize = imageWidth > 0 && imageHeight > 0;
  const frameStyle = hasImageSize
    ? { maxWidth: `calc(${MAX_IMAGE_HEIGHT} * ${imageWidth} / ${imageHeight})` }
    : undefined;
  const placeholderStyle = {
    ...frameStyle,
    aspectRatio: hasImageSize ? `${imageWidth} / ${imageHeight}` : '4 / 3',
  };

  const surfaceDescribedBy = [
    describedBy,
    interactive ? `${instructionsId} ${hintId}` : undefined,
  ]
    .filter(Boolean)
    .join(' ');

  function emitMarks(next: FormImageMark[]) {
    onChange?.(next);
  }

  function clearDrafts() {
    setDraftRectStart(null);
    setDraftRectEnd(null);
    setDraftPolygon([]);
    gestureRef.current = null;
    setDragPreview(null);
  }

  function selectTool(kind: FormImageMarkKind) {
    setSelectedKind(kind);
    setMovingIndex(null);
    clearDrafts();
  }

  function commitMark(mark: FormImageMark) {
    if (!interactive || marks.length >= maxMarks) {
      setAnnouncement(messages.maxMarksReached(maxMarks));
      return;
    }
    const next = [...marks, mark];
    const index = next.length;
    emitMarks(next);
    setSelectedIndex(index - 1);
    setMovingIndex(null);
    setAnnouncement(
      messages.placedAnnouncement(
        index,
        kindLabelFor(mark.kind, messages),
        markSummaryFor(mark, messages),
      ),
    );
  }

  function finishDraftPolygon() {
    if (!hasImagePolygonArea(draftPolygon)) {
      setAnnouncement(messages.polygonTooSmallAnnouncement);
      return;
    }
    setDraftPolygon([]);
    commitMark({ kind: 'polygon', points: draftPolygon });
    surfaceRef.current?.focus();
  }

  function cancelDrafts() {
    if (draftRectStart !== null || draftPolygon.length > 0) {
      clearDrafts();
      setAnnouncement(messages.draftCancelledAnnouncement);
      surfaceRef.current?.focus();
    }
  }

  function startMoveMark(index: number) {
    if (!interactive || index < 0 || index >= marks.length) return;
    const mark = marks[index]!;
    clearDrafts();
    setSelectedIndex(index);
    setMovingIndex(index);
    setCursor(markAnchor(mark));
    setAnnouncement(
      messages.moveModeAnnouncement(
        index + 1,
        kindLabelFor(mark.kind, messages),
      ),
    );
    surfaceRef.current?.focus();
  }

  function finishMoveMark(index: number) {
    setMovingIndex(null);
    setAnnouncement(messages.moveDoneAnnouncement(index + 1));
  }

  function removeMark(index: number, focusFallback = true) {
    if (!interactive || index < 0 || index >= marks.length) return;
    const next = marks.filter((_, idx) => idx !== index);
    emitMarks(next);
    setAnnouncement(messages.removedAnnouncement(index + 1));

    if (validMovingIndex === index) {
      setMovingIndex(null);
    } else if (validMovingIndex !== null && validMovingIndex > index) {
      setMovingIndex(validMovingIndex - 1);
    }
    if (validSelectedIndex === index) {
      setSelectedIndex(null);
    } else if (validSelectedIndex !== null && validSelectedIndex > index) {
      setSelectedIndex(validSelectedIndex - 1);
    }

    if (focusFallback) {
      queueMicrotask(() => {
        if (next.length === 0) {
          surfaceRef.current?.focus();
        } else {
          const targetIdx = Math.min(index, next.length - 1);
          removeButtonRefs.current[targetIdx]?.focus();
        }
      });
    }
  }

  function pointerToNormalized(
    event: PointerEvent<HTMLDivElement>,
  ): SurfacePoint | null {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: roundCoord((event.clientX - rect.left) / rect.width),
      y: roundCoord((event.clientY - rect.top) / rect.height),
      surface: { width: rect.width, height: rect.height },
    };
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!interactive || event.button !== 0 || !imageUrl || gestureRef.current) {
      return;
    }
    const pt = pointerToNormalized(event);
    if (!pt) return;

    surfaceRef.current?.focus();
    setCursorVisible(false);
    setCursor(pt);

    const hitIdx = draftPolygon.length ? -1 : hitTestHandle(marks, pt);
    const targetIdx = hitIdx >= 0 ? hitIdx : validMovingIndex;
    if (targetIdx !== null) {
      clearDrafts();
      setSelectedIndex(targetIdx);
      setMovingIndex(targetIdx);
      gestureRef.current = {
        kind: 'move-mark',
        pointerId: event.pointerId,
        index: targetIdx,
        startPointer: pt,
        originMark: marks[targetIdx]!,
        onHandle: hitIdx >= 0,
        wasMoving: validMovingIndex === targetIdx,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }

    if (atCap) {
      setAnnouncement(messages.maxMarksReached(maxMarks));
      return;
    }

    if (activeKind === 'rect') {
      setDraftRectStart(pt);
      setDraftRectEnd(pt);
      gestureRef.current = {
        kind: 'draw-rect',
        pointerId: event.pointerId,
        start: pt,
      };
    } else {
      gestureRef.current = { kind: 'place', pointerId: event.pointerId };
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId || !interactive) {
      return;
    }
    const pt = pointerToNormalized(event);
    if (!pt) return;
    setCursor(pt);

    if (gesture.kind === 'draw-rect') {
      setDraftRectEnd(pt);
      return;
    }

    if (gesture.kind === 'move-mark') {
      if (!dragPreview && pixelDistance(pt, gesture.startPointer) < TAP_SLOP_PX) {
        return;
      }
      const dx = pt.x - gesture.startPointer.x;
      const dy = pt.y - gesture.startPointer.y;
      const moved = translateMark(gesture.originMark, dx, dy);
      setDragPreview({ index: gesture.index, mark: moved });
    }
  }

  function handlePointerEnd(event: PointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (gesture.kind === 'draw-rect') {
      setDraftRectStart(null);
      setDraftRectEnd(null);
    }
    setDragPreview(null);
    const pt = pointerToNormalized(event);
    if (!interactive || event.type !== 'pointerup' || !pt) {
      setMovingIndex(null);
      return;
    }

    setCursor(pt);
    if (gesture.kind === 'draw-rect') {
      const rect = buildRectFromCorners(gesture.start, pt);
      if (
        rect &&
        rect.width * pt.surface.width >= TAP_SLOP_PX &&
        rect.height * pt.surface.height >= TAP_SLOP_PX
      ) {
        commitMark(rect);
      } else {
        setAnnouncement(messages.rectTooSmallAnnouncement);
      }
      return;
    }

    if (gesture.kind === 'move-mark') {
      const tapped = pixelDistance(pt, gesture.startPointer) < TAP_SLOP_PX;
      if (tapped && gesture.onHandle) {
        if (gesture.wasMoving) finishMoveMark(gesture.index);
        else startMoveMark(gesture.index);
        return;
      }
      // A tap elsewhere puts the mark's number there; a drag moves it as far.
      const from = tapped ? markHandle(gesture.originMark) : gesture.startPointer;
      const moved = translateMark(
        gesture.originMark,
        pt.x - from.x,
        pt.y - from.y,
      );
      setMovingIndex(null);
      emitMarks(marks.map((m, idx) => (idx === gesture.index ? moved : m)));
      setAnnouncement(
        messages.movedAnnouncement(
          gesture.index + 1,
          markSummaryFor(moved, messages),
        ),
      );
      return;
    }

    if (activeKind === 'point') {
      commitMark({ kind: 'point', x: pt.x, y: pt.y });
    } else if (activeKind === 'polygon') {
      const first = draftPolygon[0];
      if (
        first &&
        draftPolygon.length >= MIN_POLYGON_VERTICES &&
        pixelDistance(pt, first) <= HANDLE_RADIUS_PX
      ) {
        finishDraftPolygon();
        return;
      }
      addPolygonVertex(pt);
    }
  }

  function addPolygonVertex(pt: FormImageMarkPoint) {
    if (draftPolygon.length >= MAX_POLYGON_VERTICES) {
      finishDraftPolygon();
      return;
    }
    const vertex = { x: roundCoord(pt.x), y: roundCoord(pt.y) };
    const nextVertices = [...draftPolygon, vertex];
    setDraftPolygon(nextVertices);
    setAnnouncement(
      messages.polygonVertexAnnouncement(
        nextVertices.length,
        toPercent(vertex.x),
        toPercent(vertex.y),
      ),
    );
  }

  function handleSurfaceKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!interactive) return;
    setCursorVisible(true);

    const step = event.shiftKey ? KEYBOARD_FINE_STEP : KEYBOARD_STEP;
    let dx = 0;
    let dy = 0;
    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;

    if (dx !== 0 || dy !== 0) {
      event.preventDefault();
      if (validMovingIndex !== null) {
        const current = marks[validMovingIndex]!;
        const moved = translateMark(current, dx, dy);
        const next = marks.map((m, idx) =>
          idx === validMovingIndex ? moved : m,
        );
        emitMarks(next);
        setCursor(markAnchor(moved));
        setAnnouncement(
          messages.movedAnnouncement(
            validMovingIndex + 1,
            markSummaryFor(moved, messages),
          ),
        );
        return;
      }

      const nextCursor: FormImageMarkPoint = {
        x: roundCoord(cursor.x + dx),
        y: roundCoord(cursor.y + dy),
      };
      setCursor(nextCursor);
      if (draftRectStart !== null) {
        setDraftRectEnd(nextCursor);
      }
      setAnnouncement(
        messages.cursorAnnouncement(
          toPercent(nextCursor.x),
          toPercent(nextCursor.y),
        ),
      );
      return;
    }

    if (event.key === 'Escape') {
      if (validMovingIndex !== null) {
        event.preventDefault();
        finishMoveMark(validMovingIndex);
        return;
      }
      if (draftRectStart !== null || draftPolygon.length > 0) {
        event.preventDefault();
        cancelDrafts();
      }
      return;
    }

    if (event.key === 'Backspace' || event.key === 'Delete') {
      if (draftPolygon.length > 0) {
        event.preventDefault();
        setDraftPolygon((prev) => prev.slice(0, -1));
        return;
      }
      if (validMovingIndex !== null) {
        event.preventDefault();
        removeMark(validMovingIndex, false);
        return;
      }
      if (validSelectedIndex !== null) {
        event.preventDefault();
        removeMark(validSelectedIndex, false);
        return;
      }
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();

      if (validMovingIndex !== null) {
        finishMoveMark(validMovingIndex);
        return;
      }

      if (activeKind === 'polygon' && event.key === 'Enter' && event.shiftKey) {
        finishDraftPolygon();
        return;
      }

      if (atCap) {
        setAnnouncement(messages.maxMarksReached(maxMarks));
        return;
      }

      if (activeKind === 'point') {
        commitMark({ kind: 'point', x: cursor.x, y: cursor.y });
        return;
      }

      if (activeKind === 'rect') {
        if (draftRectStart === null) {
          setDraftRectStart(cursor);
          setDraftRectEnd(cursor);
          setAnnouncement(
            messages.rectStartAnnouncement(
              toPercent(cursor.x),
              toPercent(cursor.y),
            ),
          );
        } else {
          const rect = buildRectFromCorners(draftRectStart, cursor);
          setDraftRectStart(null);
          setDraftRectEnd(null);
          if (rect) {
            commitMark(rect);
          } else {
            setAnnouncement(messages.rectTooSmallAnnouncement);
          }
        }
        return;
      }

      if (activeKind === 'polygon') {
        addPolygonVertex(cursor);
      }
    }
  }

  const instructions =
    validMovingIndex !== null
      ? messages.movingInstructions(validMovingIndex + 1)
      : atCap
        ? messages.maxMarksReached(maxMarks)
        : messages.instructions(activeKind);

  const previewRect =
    draftRectStart !== null && draftRectEnd !== null
      ? buildRectFromCorners(draftRectStart, draftRectEnd)
      : null;

  const canFinishPolygon = hasImagePolygonArea(draftPolygon);

  const hasDraft = draftRectStart !== null || draftPolygon.length > 0;

  const shownMarks = marks.map((mark, idx) =>
    dragPreview?.index === idx ? dragPreview.mark : mark,
  );
  const isActiveMark = (idx: number) =>
    validMovingIndex === idx || (surfaceFocused && validSelectedIndex === idx);
  // Dragging draws or moves here, so the page must not scroll instead.
  const dragsOnSurface =
    validMovingIndex !== null || (activeKind === 'rect' && !atCap);

  const surfaceMedia = showImage ? (
    <>
      <img
        src={imageUrl}
        alt={imageAlt}
        draggable={false}
        onError={() => {
          clearDrafts();
          setMovingIndex(null);
          setFailedUrl(imageUrl);
        }}
        width={item.imageMarks?.width || undefined}
        height={item.imageMarks?.height || undefined}
        className="pointer-events-none block h-auto w-full rounded-md"
      />

      <svg
        aria-hidden="true"
        viewBox={`0 0 ${SVG_SCALE} ${SVG_SCALE}`}
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      >
        {shownMarks.map((mark, idx) =>
          mark.kind === 'point' ? null : (
            <ShapeOutline
              key={`shape-${idx}`}
              points={markCorners(mark)}
              dashed={validMovingIndex === idx}
            />
          ),
        )}
        {previewRect && <ShapeOutline points={markCorners(previewRect)} dashed />}
        {draftPolygon.length > 0 && (
          <ShapeOutline points={draftPolygon} open dashed />
        )}
      </svg>

      {shownMarks.map((mark, idx) => (
        <span
          key={`number-${idx}`}
          style={percentPosition(markHandle(mark))}
          className={cn(
            PERCENT_CENTERED,
            'flex size-11 items-center justify-center',
            interactive ? 'cursor-move touch-none' : 'pointer-events-none',
          )}
        >
          <MarkNumber
            onImage
            index={idx}
            active={isActiveMark(idx)}
            moving={validMovingIndex === idx}
          />
        </span>
      ))}

      {draftPolygon.map((pt, idx) => (
        <span
          key={`draft-corner-${idx}`}
          aria-hidden="true"
          style={percentPosition(pt)}
          className={cn(
            PERCENT_CENTERED,
            'pointer-events-none rounded-full border-2 border-info-solid-foreground bg-info-solid',
            idx === 0 ? 'size-4' : 'size-3',
          )}
        />
      ))}

      {interactive &&
        surfaceFocused &&
        cursorVisible &&
        validMovingIndex === null && <KeyboardCursor at={cursor} />}
    </>
  ) : null;

  return (
    <div className={cn('flex min-w-0 flex-col gap-inline', className)}>
      {interactive && allowedKinds.length > 1 && (
        <div lang={chromeLang} dir={chromeDir}>
          <SegmentedControl
            label={messages.toolSwitcherLabel}
            value={validMovingIndex === null ? activeKind : ''}
            onValueChange={(next) => {
              const kind = allowedKinds.find((allowed) => allowed === next);
              if (kind) selectTool(kind);
            }}
            options={allowedKinds.map((kind) => ({
              value: kind,
              label: kindLabelFor(kind, messages),
              icon: KIND_ICONS[kind],
            }))}
            showLabels
            disabled={!showImage}
            className="min-h-11"
          />
        </div>
      )}

      {interactive && showImage && (
        <Text
          id={instructionsId}
          size="xs"
          variant="muted"
          lang={chromeLang}
          dir={chromeDir}
        >
          {instructions}
        </Text>
      )}

      {showImage ? (
        interactive ? (
          <div
            ref={surfaceRef}
            role="application"
            tabIndex={0}
            aria-label={messages.surfaceLabel(itemLabel)}
            aria-labelledby={!itemLabel ? labelledBy : undefined}
            aria-describedby={surfaceDescribedBy || undefined}
            aria-invalid={invalid || undefined}
            onFocus={() => {
              setSurfaceFocused(true);
              setCursorVisible(true);
            }}
            onBlur={() => {
              setSurfaceFocused(false);
              onBlur?.();
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            onLostPointerCapture={handlePointerEnd}
            onKeyDown={handleSurfaceKeyDown}
            data-testid="image-marks-surface"
            style={frameStyle}
            className={cn(
              'relative w-full rounded-md bg-muted select-none outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              dragsOnSurface ? 'touch-none' : 'touch-manipulation',
              validMovingIndex !== null ? 'cursor-move' : 'cursor-crosshair',
              invalid && 'ring-2 ring-destructive',
            )}
          >
            {surfaceMedia}
          </div>
        ) : (
          <div
            data-testid="image-marks-surface"
            style={frameStyle}
            className={cn(
              'relative w-full rounded-md bg-muted select-none',
              invalid && 'ring-2 ring-destructive',
            )}
          >
            {surfaceMedia}
          </div>
        )
      ) : imageLoading ? (
        <div role="status" lang={chromeLang} dir={chromeDir}>
          <span className="sr-only">{messages.imageLoading}</span>
          <Skeleton className="w-full" style={placeholderStyle} />
        </div>
      ) : (
        <div
          style={placeholderStyle}
          lang={chromeLang}
          dir={chromeDir}
          className={cn(
            'flex max-h-64 w-full flex-col items-center justify-center gap-inline rounded-md bg-muted p-inset text-center text-muted-foreground',
            invalid && 'ring-2 ring-destructive',
          )}
        >
          <ImageOff aria-hidden="true" className="size-6" />
          <Text size="sm" variant="muted">
            {messages.imageUnavailable}
          </Text>
          {canRetryImage && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11"
              onClick={() => {
                setFailedUrl(undefined);
                onRetryImage?.();
              }}
              data-testid="image-marks-retry-btn"
            >
              <RotateCw aria-hidden="true" className="size-4" />
              {messages.retryImage}
            </Button>
          )}
        </div>
      )}

      {interactive && hasDraft && (
        <div
          lang={chromeLang}
          dir={chromeDir}
          className="flex flex-wrap items-center gap-inline"
          data-testid="image-marks-draft-actions"
        >
          {draftPolygon.length > 0 && (
            <Button
              type="button"
              size="sm"
              disabled={!canFinishPolygon}
              onClick={finishDraftPolygon}
              className="min-h-11"
            >
              <Check aria-hidden="true" className="size-4" />
              {messages.finishShape}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={cancelDrafts}
            className="min-h-11"
          >
            <X aria-hidden="true" className="size-4" />
            {messages.cancelShape}
          </Button>
        </div>
      )}

      {interactive && (
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          lang={chromeLang}
          dir={chromeDir}
          className="sr-only"
        >
          {announcement}
        </span>
      )}

      {!readOnly && (
        <div lang={chromeLang} dir={chromeDir}>
          <Text
            size="xs"
            weight="medium"
            className="tabular-nums"
            data-testid="image-marks-count"
          >
            {messages.marksCount(marks.length, maxMarks)}
          </Text>
          {interactive && showImage && (
            <Text id={hintId} size="xs" variant="muted">
              {marks.length > 0 && `${messages.moveInstructions} `}
              {messages.keyboardInstructions}
            </Text>
          )}
        </div>
      )}

      {marks.length > 0 && (
        <ul
          aria-label={messages.marksListLabel}
          lang={chromeLang}
          dir={chromeDir}
          className="flex flex-col divide-y divide-border"
        >
          {marks.map((mark, idx) => {
            const kindLabel = kindLabelFor(mark.kind, messages);
            const summary = markSummaryFor(mark, messages);
            const isMoving = validMovingIndex === idx;
            return (
              <li
                key={`row-${idx}`}
                className="flex items-center justify-between gap-inline py-2"
              >
                <div className="flex min-w-0 items-center gap-inline">
                  <MarkNumber index={idx} active={isActiveMark(idx)} />
                  <div className="flex min-w-0 flex-col mobile:flex-row mobile:items-baseline mobile:gap-inline">
                    <Text as="span" size="sm" weight="medium">
                      {kindLabel}
                    </Text>
                    <Text as="span" size="sm" variant="muted" className="tabular-nums">
                      {summary}
                    </Text>
                  </div>
                </div>

                {interactive && (
                  <div className="flex shrink-0 items-center gap-inline">
                    <Button
                      type="button"
                      variant={isMoving ? 'default' : 'outline'}
                      size="sm"
                      aria-pressed={isMoving}
                      aria-label={messages.moveMarkLabel(idx + 1, kindLabel)}
                      disabled={!showImage}
                      onClick={() =>
                        isMoving ? finishMoveMark(idx) : startMoveMark(idx)
                      }
                      className="min-h-11 min-w-11"
                    >
                      <Move aria-hidden="true" className="size-4" />
                      <span className="hidden mobile:inline">{messages.move}</span>
                    </Button>
                    <Button
                      ref={(el) => {
                        removeButtonRefs.current[idx] = el;
                      }}
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={messages.removeMarkLabel(idx + 1, kindLabel)}
                      onClick={() => removeMark(idx)}
                      className="min-h-11 min-w-11"
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                      <span className="hidden mobile:inline">{messages.remove}</span>
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
