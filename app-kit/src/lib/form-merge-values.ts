import {
  definitionFieldInstances,
  MAX_FIELD_INSTANCES,
  emptyInstance,
  numberLiteralHoldsExactly,
  type FormRepeatInstance,
  ownEntry,
  parseFileValues,
  parseImageMarks,
  setOwnEntry,
  collectLeafItems,
  initialValuesForDefinition,
  type FormValues,
  type FormItem,
  type FormDefinition,
} from './form-logic';
import type { FormFileUpload } from '../hooks/form-files';

export type EditedFields = ReadonlyMap<
  string,
  ReadonlyMap<number, ReadonlySet<string>>
>;

function isRepeatAnswer(value: unknown): value is FormRepeatInstance[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => entry !== null && typeof entry === 'object')
  );
}

export function recordEdit(
  edited: EditedFields,
  key: string,
  previous: FormValues,
  next: FormValues,
): EditedFields {
  const before = ownEntry(previous, key);
  const after = ownEntry(next, key);
  const rows = edited.get(key);
  const changes = new Map(edited);
  const updatedRows = new Map<number, ReadonlySet<string>>();
  changes.set(key, updatedRows);
  if (!isRepeatAnswer(after) || !isRepeatAnswer(before)) return changes;
  // Removing an entry preserves the identity of each surviving row.
  const originals = new Map(before.entries());
  for (const [index, row] of after.entries()) {
    const source = before.length > after.length ? before.indexOf(row) : index;
    const original = originals.get(source);
    if (!original) continue;
    if (row === original) {
      const touched = rows?.get(source);
      if (touched) updatedRows.set(index, touched);
      continue;
    }
    const touched = new Set(rows?.get(source));
    for (const field of new Set([
      ...Object.keys(original),
      ...Object.keys(row),
    ])) {
      if (ownEntry(original, field) !== ownEntry(row, field))
        touched.add(field);
    }
    updatedRows.set(index, touched);
  }
  return changes;
}

/** Counts a repeat group with an upload as edited, so its rows are kept. */
export function withUploadRows(
  edited: EditedFields,
  uploads: readonly FormFileUpload[],
): EditedFields {
  const next = new Map(edited);
  for (const { row } of uploads) {
    if (row && !next.has(row.group)) next.set(row.group, new Map());
  }
  return next;
}

/** The files that `values` holds, also in the rows of a repeat group. */
export function answerFileIds(
  definition: FormDefinition,
  values: FormValues,
): ReadonlySet<string> {
  const ids = new Set<string>();
  const collect = (item: FormItem, record: Record<string, unknown>) => {
    if (item.type !== 'file') return;
    for (const file of parseFileValues(ownEntry(record, item.key)) ?? []) {
      ids.add(file.fileId);
    }
  };
  for (const page of definition.pages) {
    for (const item of collectLeafItems(page.items)) {
      collect(item, values);
      const rows = item.repeat ? ownEntry(values, item.key) : undefined;
      if (!isRepeatAnswer(rows)) continue;
      const fields = collectLeafItems(item.items ?? []);
      for (const row of rows) for (const field of fields) collect(field, row);
    }
  }
  return ids;
}

function compatibleField(previous: FormItem | undefined, item: FormItem) {
  return (
    previous?.type === item.type &&
    (item.type !== 'imageMarks' ||
      previous.imageMarks?.assetId === item.imageMarks?.assetId)
  );
}

/** A list answer without the options the question no longer has. */
function keptAnswer(item: FormItem, value: unknown): unknown {
  if (item.type !== 'choices' || !Array.isArray(value)) return value;
  return value.filter((answer) =>
    item.options?.some((option) => option.value === answer),
  );
}

function compatibleAnswer(item: FormItem, value: unknown) {
  if (item.type === 'imageMarks' && value !== undefined) {
    return parseImageMarks(value, item.imageMarks ?? {}).ok;
  }
  if (
    value === undefined ||
    (item.type !== 'choice' && item.type !== 'choices')
  )
    return true;
  const kept = keptAnswer(item, value);
  if (item.type === 'choices' && Array.isArray(value) && Array.isArray(kept)) {
    return value.length === 0 || kept.length > 0;
  }
  return item.options?.some((option) => option.value === value) ?? false;
}

export function compatibleEdits(
  previous: FormDefinition,
  definition: FormDefinition,
  edited: EditedFields,
  values: FormValues,
): EditedFields {
  if (!edited.size) return edited;
  const before = new Map(
    previous.pages.flatMap((page) =>
      collectLeafItems(page.items).map((item) => [item.key, item] as const),
    ),
  );
  const kept = new Map<string, ReadonlyMap<number, ReadonlySet<string>>>();
  for (const page of definition.pages) {
    for (const item of collectLeafItems(page.items)) {
      const rows = edited.get(item.key);
      const old = before.get(item.key);
      if (!rows || !old || !compatibleField(old, item)) continue;
      const value = ownEntry(values, item.key);
      if (!item.repeat) {
        if (compatibleAnswer(item, value)) kept.set(item.key, rows);
        continue;
      }
      const previousFields = new Map(
        collectLeafItems(old.items ?? []).map((field) => [field.key, field]),
      );
      if (!isRepeatAnswer(value)) continue;
      const compatible = new Map(
        collectLeafItems(item.items ?? [])
          .filter((field) =>
            compatibleField(previousFields.get(field.key), field),
          )
          .map((field) => [field.key, field] as const),
      );
      const retained = new Map<number, ReadonlySet<string>>();
      for (const [index, row] of value.entries()) {
        if (index >= item.repeat.max) break;
        const fields = rows.get(index);
        if (!fields) continue;
        retained.set(
          index,
          new Set(
            [...fields].filter((key) => {
              const field = compatible.get(key);
              return field && compatibleAnswer(field, ownEntry(row, key));
            }),
          ),
        );
      }
      kept.set(item.key, retained);
    }
  }
  return kept;
}

function keepAnswer(next: FormValues, current: FormValues, item: FormItem) {
  const answer = keptAnswer(item, ownEntry(current, item.key));
  if (answer !== undefined) setOwnEntry(next, item.key, answer);
  else Reflect.deleteProperty(next, item.key);
}

export function mergeInitialValues(
  current: FormValues,
  definition: FormDefinition,
  edited: EditedFields,
): FormValues {
  if (definitionFieldInstances(definition) > MAX_FIELD_INSTANCES) return {};
  const next = initialValuesForDefinition(definition);
  for (const page of definition.pages) {
    for (const item of collectLeafItems(page.items)) {
      const { key } = item;
      const touched = edited.get(key);
      if (!touched) continue;
      const value = ownEntry(current, key);
      if (item.repeat && isRepeatAnswer(value)) {
        const fields = collectLeafItems(item.items ?? []);
        const defaults = ownEntry(next, key);
        const rows = value.slice(0, item.repeat.max).map((row, index) => {
          const updated = emptyInstance(item);
          for (const field of fields) {
            if (touched.get(index)?.has(field.key))
              keepAnswer(updated, row, field);
          }
          return updated;
        });
        if (isRepeatAnswer(defaults))
          rows.push(...defaults.slice(rows.length, item.repeat.max));
        setOwnEntry(next, key, rows);
      } else {
        keepAnswer(next, current, item);
      }
    }
  }
  return next;
}

/** The renderer keeps a typed number that the field cannot hold as its text. */
function isUnheldNumberText(kind: 'integer' | 'decimal', value: unknown) {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    Number.isFinite(Number(value)) &&
    !numberLiteralHoldsExactly(value, kind)
  );
}

/** An unfinished number is NaN in the renderer and null in JSON: no answer yet. */
function isUnfinishedNumber(provided: FormValues, key: string): boolean {
  const value: unknown = ownEntry(provided, key);
  return value === null || Number.isNaN(value);
}

function providedAnswer(provided: FormValues, key: string): unknown {
  return isUnfinishedNumber(provided, key)
    ? undefined
    : ownEntry(provided, key);
}

function compatibleInitValue(item: FormItem, value: unknown): boolean {
  switch (item.type) {
    case 'text':
    case 'date':
    case 'time':
    case 'datetime':
      return typeof value === 'string';
    case 'integer':
    case 'decimal':
      return (
        (typeof value === 'number' && Number.isFinite(value)) ||
        isUnheldNumberText(item.type, value)
      );
    case 'scale':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'choice':
      return typeof value === 'string' && compatibleAnswer(item, value);
    case 'choices':
      return (
        Array.isArray(value) &&
        value.every((entry) => typeof entry === 'string') &&
        compatibleAnswer(item, value)
      );
    case 'imageMarks':
      return compatibleAnswer(item, value);
    case 'file':
      return parseFileValues(value) !== null;
    case 'calculated':
    case 'group':
    case 'part':
      return false;
  }
}

/**
 * Marks every field of `definition` (including stored repeat-group rows) as
 * edited so `applyInitValues` treats omitted fields as empty rather than
 * filling in question defaults.
 */
export function storedEditsForDefinition(
  definition: FormDefinition,
  provided?: FormValues,
): EditedFields {
  const edits = new Map<string, ReadonlyMap<number, ReadonlySet<string>>>();
  for (const page of definition.pages) {
    for (const item of collectLeafItems(page.items)) {
      if (!item.repeat) {
        edits.set(item.key, new Map());
        continue;
      }
      const incoming = provided ? ownEntry(provided, item.key) : undefined;
      const rowEdits = new Map<number, ReadonlySet<string>>();
      if (isRepeatAnswer(incoming)) {
        const childKeys = new Set(
          collectLeafItems(item.items ?? []).map((field) => field.key),
        );
        const count = Math.min(incoming.length, item.repeat.max);
        for (let index = 0; index < count; index += 1) {
          rowEdits.set(index, childKeys);
        }
      }
      edits.set(item.key, rowEdits);
    }
  }
  return edits;
}

/**
 * Seeds a form from `definition` defaults and keeps the answers in `provided`,
 * such as those of a draft or of an earlier version. Only keys that exist in
 * `definition` with compatible types are kept, and a list answer keeps the
 * options that still exist.
 * A field in `previousEdits` that `provided` lacks was cleared by the
 * respondent, so it stays empty instead of taking its default. So does an
 * unfinished number.
 */
export function applyInitValues(
  definition: FormDefinition,
  provided?: FormValues,
  previousEdits?: EditedFields,
  options?: { omitMissingRepeats?: boolean },
): { values: FormValues; edited: EditedFields } {
  if (definitionFieldInstances(definition) > MAX_FIELD_INSTANCES) {
    return { values: {}, edited: new Map() };
  }
  const base = initialValuesForDefinition(definition);
  if (!provided) {
    return { values: base, edited: new Map() };
  }
  const edited = new Map<string, ReadonlyMap<number, ReadonlySet<string>>>();
  for (const page of definition.pages) {
    for (const item of collectLeafItems(page.items)) {
      const incoming = providedAnswer(provided, item.key);
      const touchedRows = previousEdits?.get(item.key);
      if (incoming === undefined) {
        if (
          (touchedRows ?? isUnfinishedNumber(provided, item.key)) &&
          (!item.repeat || options?.omitMissingRepeats)
        ) {
          Reflect.deleteProperty(base, item.key);
          edited.set(item.key, new Map());
        }
        continue;
      }
      if (item.repeat && isRepeatAnswer(incoming)) {
        const fields = collectLeafItems(item.items ?? []);
        const rowEdits = new Map<number, ReadonlySet<string>>();
        const rows = incoming.slice(0, item.repeat.max).map((row, index) => {
          const updated = emptyInstance(item);
          const touched = new Set<string>();
          for (const field of fields) {
            const cell = providedAnswer(row, field.key);
            if (
              field.type === 'imageMarks' &&
              previousEdits &&
              !touchedRows?.get(index)?.has(field.key)
            )
              continue;
            if (cell !== undefined && compatibleInitValue(field, cell)) {
              setOwnEntry(updated, field.key, keptAnswer(field, cell));
              touched.add(field.key);
            } else if (
              cell === undefined &&
              (touchedRows?.get(index)?.has(field.key) ||
                isUnfinishedNumber(row, field.key))
            ) {
              Reflect.deleteProperty(updated, field.key);
              touched.add(field.key);
            }
          }
          rowEdits.set(index, touched);
          return updated;
        });
        if (!options?.omitMissingRepeats) {
          const defaults = ownEntry(base, item.key);
          if (isRepeatAnswer(defaults)) {
            rows.push(...defaults.slice(rows.length, item.repeat.max));
          }
        }
        setOwnEntry(base, item.key, rows);
        edited.set(item.key, rowEdits);
      } else if (
        !item.repeat &&
        (item.type !== 'imageMarks' || !previousEdits || touchedRows) &&
        compatibleInitValue(item, incoming)
      ) {
        setOwnEntry(base, item.key, keptAnswer(item, incoming));
        edited.set(item.key, new Map());
      }
    }
  }
  return { values: base, edited };
}
