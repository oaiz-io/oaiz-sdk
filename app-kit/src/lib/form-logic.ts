/**
 * Structural form-definition types, text lookup, repeat-group helpers and
 * answer validation matching Core's `forms/domain/definition` contract.
 * Imports nothing from `@oaiz/sdk` so kit items compile against any released SDK.
 */

export const FORM_SCHEMA_VERSION = 1;

/** Most significant digits of a decimal; a JavaScript number holds each such decimal exactly. */
export const MAX_DECIMAL_SIGNIFICANT_DIGITS = 15;
/** Most fractional digits of a decimal. */
export const MAX_DECIMAL_SCALE = 10;
/** Largest integer magnitude a form holds, the largest exact JavaScript integer. */
export const MAX_FORM_INTEGER = Number.MAX_SAFE_INTEGER;
/** Most rendered controls and group instances one definition may need, as Core checks at save. */
export const MAX_FIELD_INSTANCES = 20_000;
/** Most items (questions and groups) one definition holds, as Core checks at save. */
export const MAX_FORM_FIELDS = 500;
/** Most pages one definition holds, as Core checks at save. */
export const MAX_FORM_PAGES = 50;
/** Most options one choice question holds, as Core checks at save. */
export const MAX_OPTIONS_PER_ITEM = 200;
/** Most characters of one text entry (label, help, title), as Core checks at save. */
export const MAX_FORM_TEXT_LENGTH = 4_000;
/** Most bytes of one option value, as Core checks at save. */
export const MAX_OPTION_VALUE_BYTES = 128;
export const MAX_DECIMAL_EXPONENT = 38;
const MAX_DECIMAL_LITERAL_BYTES = 128;
const INTEGER_LITERAL_PATTERN = /^-?\d+$/;

export type FormText = Record<string, string>;

export type FormItemType =
  | 'text'
  | 'integer'
  | 'decimal'
  | 'date'
  | 'time'
  | 'datetime'
  | 'boolean'
  | 'choice'
  | 'choices'
  | 'scale'
  | 'group';

export type FormDataType =
  | 'text'
  | 'integer'
  | 'decimal'
  | 'date'
  | 'time'
  | 'datetime'
  | 'choice'
  | 'boolean';

export interface FormItemOption {
  value: string;
  label: FormText;
}

export interface FormItemScale {
  min: number;
  max: number;
  step?: number;
  minLabel?: FormText;
  maxLabel?: FormText;
}

export interface FormRepeatGroup {
  min: number;
  max: number;
}

export interface FormItem {
  key: string;
  type: FormItemType;
  label: FormText;
  help?: FormText;
  required?: boolean;
  multiline?: boolean;
  options?: FormItemOption[];
  default?: unknown;
  min?: unknown;
  max?: unknown;
  scale?: FormItemScale;
  repeat?: FormRepeatGroup;
  items?: FormItem[];
}

export interface FormPage {
  key: string;
  title?: FormText;
  items: FormItem[];
}

export interface FormDefinition {
  schema: number;
  defaultLanguage: string;
  languages: string[];
  pages: FormPage[];
}

export type FormRepeatInstance = Record<string, unknown>;
export type FormValues = Record<string, unknown>;

/**
 * Read the own entry of `record` at a field key. A field key such as
 * `constructor` never reads through to `Object.prototype`.
 */
export function ownEntry<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  return record !== undefined &&
    Object.prototype.hasOwnProperty.call(record, key)
    ? record[key]
    : undefined;
}

/** Set `key` as an own entry of `record`, `__proto__` included. */
export function setOwnEntry<T>(
  record: Record<string, T>,
  key: string,
  value: NoInfer<T>,
): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export type FormValidationCode =
  | 'required'
  | 'invalid_type'
  | 'min_length'
  | 'max_length'
  | 'min_value'
  | 'max_value'
  | 'invalid_integer'
  | 'invalid_decimal'
  | 'decimal_precision'
  | 'decimal_scale'
  | 'decimal_exponent'
  | 'invalid_date'
  | 'invalid_time'
  | 'invalid_datetime'
  | 'invalid_option'
  | 'duplicate_option'
  | 'min_selections'
  | 'max_selections'
  | 'scale_range'
  | 'scale_step'
  | 'min_instances'
  | 'max_instances'
  | 'invalid_instance';

export interface FormValidationError {
  code: FormValidationCode;
  limit?: string | number;
  limitMax?: number;
  instanceErrors?: Record<number, Record<string, FormValidationError>>;
}

export interface FormValidationMessages {
  required: string;
  invalidType: string;
  minLength: (min: number) => string;
  maxLength: (max: number) => string;
  minValue: (min: string | number) => string;
  maxValue: (max: string | number) => string;
  invalidInteger: string;
  invalidDecimal: string;
  decimalPrecision: string;
  decimalScale: string;
  decimalExponent: string;
  invalidDate: string;
  invalidTime: string;
  invalidDateTime: string;
  invalidOption: string;
  duplicateOption: string;
  minSelections: (min: number) => string;
  maxSelections: (max: number) => string;
  scaleRange: (min: number, max: number) => string;
  scaleStep: (step: number) => string;
  minInstances: (min: number) => string;
  maxInstances: (max: number) => string;
  invalidInstance: string;
}

export const DEFAULT_FORM_VALIDATION_MESSAGES: FormValidationMessages = {
  required: 'This field is required.',
  invalidType: 'Enter a valid value.',
  minLength: (min) => `Enter at least ${min} characters.`,
  maxLength: (max) => `Enter at most ${max} characters.`,
  minValue: (min) => `Enter a value of at least ${min}.`,
  maxValue: (max) => `Enter a value of at most ${max}.`,
  invalidInteger: 'Enter a whole number without a decimal point or exponent.',
  invalidDecimal: 'Enter a valid decimal number.',
  decimalPrecision: `Enter at most ${MAX_DECIMAL_SIGNIFICANT_DIGITS} significant digits.`,
  decimalScale: `Enter at most ${MAX_DECIMAL_SCALE} decimal places.`,
  decimalExponent: `Use an exponent between -${MAX_DECIMAL_EXPONENT} and ${MAX_DECIMAL_EXPONENT}.`,
  invalidDate: 'Enter a valid date (YYYY-MM-DD).',
  invalidTime: 'Enter a valid time (HH:MM).',
  invalidDateTime: 'Enter a valid date and time.',
  invalidOption: 'Choose one of the listed options.',
  duplicateOption: 'Each option can only be selected once.',
  minSelections: (min) => `Select at least ${min} options.`,
  maxSelections: (max) => `Select at most ${max} options.`,
  scaleRange: (min, max) => `Choose a value between ${min} and ${max}.`,
  scaleStep: (step) => `Choose a value in steps of ${step}.`,
  minInstances: (min) =>
    min === 1 ? 'Add at least 1 entry.' : `Add at least ${min} entries.`,
  maxInstances: (max) =>
    max === 1 ? 'Add at most 1 entry.' : `Add at most ${max} entries.`,
  invalidInstance: 'Check the entries in this group.',
};

/** Resolve localized text from a language map, falling back to the form's default language. */
export function textFor(
  text: FormText | undefined,
  language: string | undefined,
  defaultLanguage: string,
): string {
  if (!text) return '';
  if (language) {
    const preferred = text[language];
    if (typeof preferred === 'string' && preferred.length > 0) {
      return preferred;
    }
  }
  const fallback = text[defaultLanguage];
  return typeof fallback === 'string' ? fallback : '';
}

/** Return the stored answer data type for a leaf item type, or undefined for groups. */
export function dataTypeFor(type: FormItemType): FormDataType | undefined {
  switch (type) {
    case 'text':
      return 'text';
    case 'integer':
    case 'scale':
      return 'integer';
    case 'decimal':
      return 'decimal';
    case 'date':
      return 'date';
    case 'time':
      return 'time';
    case 'datetime':
      return 'datetime';
    case 'boolean':
      return 'boolean';
    case 'choice':
    case 'choices':
      return 'choice';
    case 'group':
      return undefined;
  }
}

/** Effective step of a scale item, defaulting to 1 when omitted. */
export function effectiveScaleStep(scale: FormItemScale): number {
  return scale.step ?? 1;
}

/** Minimum required instance count for a repeat group, honouring both `repeat.min` and `required`. */
export function effectiveRepeatMin(item: FormItem): number {
  if (item.type !== 'group' || !item.repeat) return 0;
  const base = Math.max(0, item.repeat.min);
  return item.required && base < 1 ? 1 : base;
}

/** Whether another instance can be added to a repeat group. */
export function canAddInstance(item: FormItem, count: number): boolean {
  if (item.type !== 'group' || !item.repeat) return false;
  return count < item.repeat.max;
}

/** Whether an instance can be removed from a repeat group without going below its minimum. */
export function canRemoveInstance(item: FormItem, count: number): boolean {
  if (item.type !== 'group' || !item.repeat) return false;
  return count > effectiveRepeatMin(item);
}

/** Flatten non-repeat groups into leaf items (and repeat groups as single answer-bearing items). */
export function collectLeafItems(items: readonly FormItem[]): FormItem[] {
  const result: FormItem[] = [];
  for (const item of items) {
    if (item.type === 'group' && !item.repeat) {
      result.push(...collectLeafItems(item.items ?? []));
      continue;
    }
    result.push(item);
  }
  return result;
}

function cloneDefaultValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => cloneDefaultValue(entry));
  }
  if (value !== null && typeof value === 'object') {
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      copy[k] = cloneDefaultValue(v);
    }
    return copy;
  }
  return value;
}

function initialValue(item: FormItem): unknown {
  if (
    item.type === 'text' &&
    item.multiline &&
    typeof item.default === 'string'
  ) {
    return item.default.replace(/\r\n?/g, '\n');
  }
  return cloneDefaultValue(item.default);
}

/** Build a fresh repeat-group instance populated with any declared child default values. */
export function emptyInstance(item: FormItem): FormRepeatInstance {
  const instance: FormRepeatInstance = {};
  const leaves = collectLeafItems(item.items ?? []);
  for (const leaf of leaves) {
    if (leaf.default !== undefined && leaf.default !== null) {
      setOwnEntry(instance, leaf.key, initialValue(leaf));
    }
  }
  return instance;
}

/**
 * Build initial values from declared item defaults and repeat-group minimum
 * counts. A definition over MAX_FIELD_INSTANCES gets none, so an unsaved draft
 * allocates no instances before the renderer refuses it.
 */
export function initialValuesForDefinition(
  definition: FormDefinition,
): FormValues {
  const values: FormValues = {};
  if (definitionFieldInstances(definition) > MAX_FIELD_INSTANCES) {
    return values;
  }
  for (const page of definition.pages) {
    for (const item of collectLeafItems(page.items)) {
      if (item.type === 'group' && item.repeat) {
        const minCount = effectiveRepeatMin(item);
        if (minCount > 0) {
          setOwnEntry(
            values,
            item.key,
            Array.from({ length: minCount }, () => emptyInstance(item)),
          );
        }
        continue;
      }
      if (item.default !== undefined && item.default !== null) {
        setOwnEntry(values, item.key, initialValue(item));
      }
    }
  }
  return values;
}

/** Return the keys of required items on one page. */
export function pageRequiredKeys(page: FormPage): string[] {
  const keys: string[] = [];
  for (const item of collectLeafItems(page.items)) {
    if (item.type === 'group' && item.repeat) {
      if (effectiveRepeatMin(item) > 0) {
        keys.push(item.key);
      }
      continue;
    }
    if (item.required) {
      keys.push(item.key);
    }
  }
  return keys;
}

/** Return the keys of every required item across all pages in the definition. */
export function requiredKeys(definition: FormDefinition): string[] {
  const keys: string[] = [];
  for (const page of definition.pages) {
    keys.push(...pageRequiredKeys(page));
  }
  return keys;
}

interface ParsedDecimal {
  mantissa: bigint;
  scale: number;
}

const DECIMAL_LITERAL_PATTERN =
  /^(-)?(\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

/** Parse an exact decimal from a finite number or decimal string, applying Core's digit and scale bounds. */
export function parseExactDecimal(raw: unknown): ParsedDecimal | null {
  const result = decimalResult(raw);
  return typeof result === 'string' ? null : result;
}

function decimalResult(
  raw: unknown,
): ParsedDecimal | 'decimal_precision' | 'decimal_scale' | 'decimal_exponent' | null {
  let literal: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    literal = Object.is(raw, -0) ? '0' : String(raw);
  } else if (typeof raw === 'string') {
    literal = raw;
  } else {
    return null;
  }

  if (literal.length === 0 || literal.length > MAX_DECIMAL_LITERAL_BYTES) {
    return null;
  }

  const match = DECIMAL_LITERAL_PATTERN.exec(literal);
  if (!match || (!match[2] && !match[3])) return null;

  const negative = match[1] === '-';
  const intPart = match[2]!;
  const fracPart = match[3] ?? '';
  const expPart = match[4];

  let expVal = 0;
  if (expPart !== undefined) {
    const parsedExp = Number(expPart);
    if (
      !Number.isSafeInteger(parsedExp) ||
      Math.abs(parsedExp) > MAX_DECIMAL_EXPONENT
    ) {
      return 'decimal_exponent';
    }
    expVal = parsedExp;
  }

  const combined = intPart + fracPart;
  const trimmedLead = combined.replace(/^0+/, '');
  const trimmed = trimmedLead.replace(/0+$/, '');

  if (trimmed.length > MAX_DECIMAL_SIGNIFICANT_DIGITS) {
    return 'decimal_precision';
  }
  if (trimmed.length === 0) {
    return { mantissa: 0n, scale: 0 };
  }

  const trailingZeros = trimmedLead.length - trimmed.length;
  const scale = fracPart.length - trailingZeros - expVal;
  if (scale > MAX_DECIMAL_SCALE) {
    return 'decimal_scale';
  }
  if (trimmed.length - 1 - scale > MAX_DECIMAL_EXPONENT) {
    return 'decimal_exponent';
  }

  const sign = negative ? -1n : 1n;
  const digits = BigInt(trimmed);
  if (scale < 0) {
    return {
      mantissa: sign * digits * 10n ** BigInt(-scale),
      scale: 0,
    };
  }
  return { mantissa: sign * digits, scale };
}

/**
 * Whether a typed number literal holds exactly in a form: an integer within
 * ±MAX_FORM_INTEGER, or a decimal within the digit and scale caps.
 */
export function numberLiteralHoldsExactly(
  literal: string,
  kind: 'integer' | 'decimal',
): boolean {
  const trimmed = literal.trim();
  if (kind === 'integer') {
    if (!INTEGER_LITERAL_PATTERN.test(trimmed)) return false;
    const value = BigInt(trimmed);
    const limit = BigInt(MAX_FORM_INTEGER);
    return value <= limit && value >= -limit;
  }
  return parseExactDecimal(trimmed) !== null;
}

function countOrZero(value: number): number {
  return Number.isNaN(value) ? 0 : value;
}

/**
 * Each option renders a radio or checkbox. A draft can have min above max,
 * so the larger repeat bound determines the number of copies.
 */
export function definitionFieldInstances(definition: FormDefinition): number {
  const count = (items: readonly FormItem[], multiplier: number): number => {
    let total = 0;
    for (const item of items) {
      if (item.type !== 'group') {
        const controls = item.type === 'choice' || item.type === 'choices'
          ? Math.max(1, item.options?.length ?? 0)
          : 1;
        total += multiplier * controls;
        continue;
      }
      const instances = item.repeat
        ? Math.max(countOrZero(item.repeat.min), countOrZero(item.repeat.max), 1)
        : multiplier;
      total += instances + count(item.items ?? [], instances);
    }
    return total;
  };
  return definition.pages.reduce(
    (total, page) => total + count(page.items, 1),
    0,
  );
}

function compareExactDecimals(a: ParsedDecimal, b: ParsedDecimal): -1 | 0 | 1 {
  const maxScale = Math.max(a.scale, b.scale);
  const aVal = a.mantissa * 10n ** BigInt(maxScale - a.scale);
  const bVal = b.mantissa * 10n ** BigInt(maxScale - b.scale);
  if (aVal < bVal) return -1;
  if (aVal > bVal) return 1;
  return 0;
}

function parseStrictInteger(raw: unknown): number | null {
  if (typeof raw !== 'number') return null;
  if (!Number.isFinite(raw) || !Number.isSafeInteger(raw)) return null;
  return raw;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/** Check whether a value is a valid calendar date in YYYY-MM-DD format. */
export function isValidDateString(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const match = DATE_PATTERN.exec(raw);
  if (!match) return false;
  return isValidCalendarDate(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  );
}

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Check whether a value is a valid 24-hour clock time in HH:MM format. */
export function isValidTimeString(raw: unknown): raw is string {
  return typeof raw === 'string' && TIME_PATTERN.test(raw);
}

const DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

// Reserve a day at either end for the viewer's time zone.
const MIN_DATETIME_MS = Date.parse('0001-01-02T00:00:00Z');
const END_DATETIME_MS = Date.parse('9999-12-31T00:00:00Z');

/** Parse a strict RFC 3339 timestamp to exact epoch nanoseconds, or null when invalid. */
export function parseDateTimeNanos(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const match = DATETIME_PATTERN.exec(raw);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracStr = match[7] ?? '';
  const tzPart = match[8]!;

  if (!isValidCalendarDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  if (tzPart !== 'Z') {
    const sign = match[9] === '-' ? -1 : 1;
    const offHour = Number(match[10]);
    const offMin = Number(match[11]);
    if (offHour > 23 || offMin > 59) return null;
    offsetMinutes = sign * (offHour * 60 + offMin);
  }

  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(hour, minute, second, 0);
  const utcMs = instant.getTime() - offsetMinutes * 60_000;
  if (utcMs < MIN_DATETIME_MS || utcMs >= END_DATETIME_MS) return null;

  const fracNanos = BigInt(fracStr.padEnd(9, '0'));
  return BigInt(utcMs) * 1_000_000n + fracNanos;
}

type IncompleteInput = (
  item: FormItem,
  group?: FormItem,
  index?: number,
) => boolean;

export function validateRepeatGroup(
  item: FormItem,
  value: unknown,
  incomplete?: IncompleteInput,
  include?: (index: number, key: string) => boolean,
): FormValidationError | null {
  const repeat = item.repeat;
  if (!repeat) return null;

  const minRequired = effectiveRepeatMin(item);
  if (value === undefined || value === null) {
    if (minRequired > 0) {
      return { code: 'min_instances', limit: minRequired };
    }
    return null;
  }

  if (!Array.isArray(value)) {
    return { code: 'invalid_type' };
  }

  if (value.length < minRequired) {
    return { code: 'min_instances', limit: minRequired };
  }
  if (value.length > repeat.max) {
    return { code: 'max_instances', limit: repeat.max };
  }

  const leaves = collectLeafItems(item.items ?? []);
  const instanceErrors: Record<number, Record<string, FormValidationError>> = {};

  for (let index = 0; index < value.length; index++) {
    const record = value[index];
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      return { code: 'invalid_type' };
    }
    const map = record as Record<string, unknown>;
    const rowErrors: Record<string, FormValidationError> = {};
    for (const leaf of leaves) {
      if (include && !include(index, leaf.key)) continue;
      const leafError = validateItem(
        leaf,
        ownEntry(map, leaf.key),
        incomplete && ((child) => incomplete(child, item, index)),
      );
      if (leafError) {
        setOwnEntry(rowErrors, leaf.key, leafError);
      }
    }
    if (Object.keys(rowErrors).length > 0) {
      instanceErrors[index] = rowErrors;
    }
  }

  if (Object.keys(instanceErrors).length > 0) {
    return { code: 'invalid_instance', instanceErrors };
  }
  return null;
}

/** Validate one item value according to Core's `ParseAnswerValue` rules. */
export function validateItem(
  item: FormItem,
  value: unknown,
  incomplete?: IncompleteInput,
): FormValidationError | null {
  if (item.type === 'group') {
    if (!item.repeat) return null;
    return validateRepeatGroup(item, value, incomplete);
  }
  if (incomplete?.(item)) {
    switch (item.type) {
      case 'date':
      case 'time':
      case 'datetime':
      case 'integer':
      case 'decimal':
        return { code: `invalid_${item.type}` };
    }
  }

  if (value === undefined || value === null) {
    return item.required ? { code: 'required' } : null;
  }

  switch (item.type) {
    case 'text': {
      if (typeof value !== 'string') return { code: 'invalid_type' };
      if (!item.multiline && item.default === value && /[\r\n]/.test(value)) {
        return { code: 'invalid_type' };
      }
      if (item.required && value.trim() === '') return { code: 'required' };
      const length = [...value].length;
      if (item.min !== undefined && item.min !== null) {
        const minLen = parseStrictInteger(item.min);
        if (minLen !== null && length < minLen) {
          return { code: 'min_length', limit: minLen };
        }
      }
      if (item.max !== undefined && item.max !== null) {
        const bound = parseStrictInteger(item.max);
        if (bound !== null) {
          const limit = Math.min(bound, MAX_FORM_TEXT_LENGTH);
          if (length > limit) return { code: 'max_length', limit };
        }
      }
      return null;
    }

    case 'integer': {
      const num = parseStrictInteger(value);
      if (num === null) {
        if (typeof value === 'number' || (typeof value === 'string' && INTEGER_LITERAL_PATTERN.test(value))) {
          if (Number(value) > MAX_FORM_INTEGER) {
            return { code: 'max_value', limit: parseStrictInteger(item.max) ?? MAX_FORM_INTEGER };
          }
          if (Number(value) < -MAX_FORM_INTEGER) {
            return { code: 'min_value', limit: parseStrictInteger(item.min) ?? -MAX_FORM_INTEGER };
          }
        }
        return { code: 'invalid_integer' };
      }
      if (item.min !== undefined && item.min !== null) {
        const minVal = parseStrictInteger(item.min);
        if (minVal !== null && num < minVal) {
          return { code: 'min_value', limit: minVal };
        }
      }
      if (item.max !== undefined && item.max !== null) {
        const maxVal = parseStrictInteger(item.max);
        if (maxVal !== null && num > maxVal) {
          return { code: 'max_value', limit: maxVal };
        }
      }
      return null;
    }

    case 'decimal': {
      const parsed = decimalResult(value);
      if (typeof parsed === 'string') return { code: parsed };
      if (!parsed) return { code: 'invalid_decimal' };
      if (typeof item.min === 'number' || typeof item.min === 'string') {
        const minDec = parseExactDecimal(item.min);
        if (minDec && compareExactDecimals(parsed, minDec) < 0) {
          return { code: 'min_value', limit: item.min };
        }
      }
      if (typeof item.max === 'number' || typeof item.max === 'string') {
        const maxDec = parseExactDecimal(item.max);
        if (maxDec && compareExactDecimals(parsed, maxDec) > 0) {
          return { code: 'max_value', limit: item.max };
        }
      }
      return null;
    }

    case 'date': {
      if (!isValidDateString(value)) return { code: 'invalid_date' };
      if (item.min !== undefined && item.min !== null) {
        if (isValidDateString(item.min) && value < item.min) {
          return { code: 'min_value', limit: item.min };
        }
      }
      if (item.max !== undefined && item.max !== null) {
        if (isValidDateString(item.max) && value > item.max) {
          return { code: 'max_value', limit: item.max };
        }
      }
      return null;
    }

    case 'time': {
      if (!isValidTimeString(value)) return { code: 'invalid_time' };
      if (item.min !== undefined && item.min !== null) {
        if (isValidTimeString(item.min) && value < item.min) {
          return { code: 'min_value', limit: item.min };
        }
      }
      if (item.max !== undefined && item.max !== null) {
        if (isValidTimeString(item.max) && value > item.max) {
          return { code: 'max_value', limit: item.max };
        }
      }
      return null;
    }

    case 'datetime': {
      const nanos = parseDateTimeNanos(value);
      if (
        nanos === null ||
        (item.default === value && nanos % 60_000_000_000n !== 0n)
      ) {
        return { code: 'invalid_datetime' };
      }
      if (typeof item.min === 'string') {
        const minNanos = parseDateTimeNanos(item.min);
        if (minNanos !== null && nanos < minNanos) {
          return { code: 'min_value', limit: item.min };
        }
      }
      if (typeof item.max === 'string') {
        const maxNanos = parseDateTimeNanos(item.max);
        if (maxNanos !== null && nanos > maxNanos) {
          return { code: 'max_value', limit: item.max };
        }
      }
      return null;
    }

    case 'boolean': {
      return typeof value === 'boolean' ? null : { code: 'invalid_type' };
    }

    case 'choice': {
      if (typeof value !== 'string') return { code: 'invalid_type' };
      const allowed = new Set((item.options ?? []).map((opt) => opt.value));
      if (!allowed.has(value)) return { code: 'invalid_option' };
      return null;
    }

    case 'choices': {
      if (!Array.isArray(value)) return { code: 'invalid_type' };
      for (const elem of value) {
        if (typeof elem !== 'string') return { code: 'invalid_type' };
      }
      const list = value as string[];
      if (item.required && list.length === 0) return { code: 'required' };

      const allowed = new Set((item.options ?? []).map((opt) => opt.value));
      const seen = new Set<string>();
      for (const entry of list) {
        if (!allowed.has(entry)) return { code: 'invalid_option' };
        if (seen.has(entry)) return { code: 'duplicate_option' };
        seen.add(entry);
      }

      if (item.min !== undefined && item.min !== null) {
        const minCount = parseStrictInteger(item.min);
        if (minCount !== null && list.length < minCount) {
          return { code: 'min_selections', limit: minCount };
        }
      }
      if (item.max !== undefined && item.max !== null) {
        const maxCount = parseStrictInteger(item.max);
        if (maxCount !== null && list.length > maxCount) {
          return { code: 'max_selections', limit: maxCount };
        }
      }
      return null;
    }

    case 'scale': {
      const scale = item.scale;
      if (!scale) return { code: 'invalid_type' };
      const num = parseStrictInteger(value);
      if (num === null) return { code: 'invalid_integer' };
      if (num < scale.min || num > scale.max) {
        return { code: 'scale_range', limit: scale.min, limitMax: scale.max };
      }
      const step = effectiveScaleStep(scale);
      if (step <= 0) return { code: 'invalid_type' };
      // Exact integer arithmetic: num - min can exceed 2^53 - 1.
      if ((BigInt(num) - BigInt(scale.min)) % BigInt(step) !== 0n) {
        return { code: 'scale_step', limit: step };
      }
      return null;
    }
  }
}

/** Validate every answer-bearing item on a page against `values`. */
export function validatePage(
  page: FormPage,
  values: FormValues,
  incomplete?: IncompleteInput,
): Record<string, FormValidationError> {
  const errors: Record<string, FormValidationError> = {};
  for (const item of collectLeafItems(page.items)) {
    const error = validateItem(item, ownEntry(values, item.key), incomplete);
    if (error) {
      setOwnEntry(errors, item.key, error);
    }
  }
  return errors;
}

/** Format a structured validation error into localized user-facing text. */
export function formatValidationError(
  error: FormValidationError,
  overrides?: Partial<FormValidationMessages>,
): string {
  const m = overrides
    ? { ...DEFAULT_FORM_VALIDATION_MESSAGES, ...overrides }
    : DEFAULT_FORM_VALIDATION_MESSAGES;
  switch (error.code) {
    case 'required':
      return m.required;
    case 'invalid_type':
      return m.invalidType;
    case 'min_length':
      return m.minLength(Number(error.limit ?? 0));
    case 'max_length':
      return m.maxLength(Number(error.limit ?? 0));
    case 'min_value':
      return m.minValue(error.limit ?? '');
    case 'max_value':
      return m.maxValue(error.limit ?? '');
    case 'invalid_integer':
      return m.invalidInteger;
    case 'decimal_precision':
      return m.decimalPrecision;
    case 'decimal_scale':
      return m.decimalScale;
    case 'decimal_exponent':
      return m.decimalExponent;
    case 'invalid_decimal':
      return m.invalidDecimal;
    case 'invalid_date':
      return m.invalidDate;
    case 'invalid_time':
      return m.invalidTime;
    case 'invalid_datetime':
      return m.invalidDateTime;
    case 'invalid_option':
      return m.invalidOption;
    case 'duplicate_option':
      return m.duplicateOption;
    case 'min_selections':
      return m.minSelections(Number(error.limit ?? 0));
    case 'max_selections':
      return m.maxSelections(Number(error.limit ?? 0));
    case 'scale_range':
      return m.scaleRange(Number(error.limit ?? 0), Number(error.limitMax ?? 0));
    case 'scale_step':
      return m.scaleStep(Number(error.limit ?? 1));
    case 'min_instances':
      return m.minInstances(Number(error.limit ?? 1));
    case 'max_instances':
      return m.maxInstances(Number(error.limit ?? 0));
    case 'invalid_instance':
      return m.invalidInstance;
  }
}
