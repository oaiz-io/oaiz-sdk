/**
 * Structural form-definition types, text lookup, repeat-group helpers,
 * expression-driven form resolution, draft checking and whole-form answer
 * validation matching Core's `forms/domain/definition` contract.
 * Imports nothing from `@oaiz/sdk` so kit items compile against any released SDK.
 */

import {
  boolValue,
  checkExpression,
  checkFormat,
  checkRegex,
  choicesValue,
  collectReferences,
  compareDecimals,
  decimalResult,
  countExpressionNodes,
  dateTimeValue,
  dateValue,
  decimalToSafeInteger,
  decimalValue,
  EMPTY_VALUE,
  evaluate,
  ExpressionBudget,
  ExpressionError,
  filesValue,
  formatDecimal,
  imageMarksValue,
  isValidDateString,
  isValidTimeString,
  matchRegexWithBudget,
  MAX_DECIMAL_EXPONENT,
  MAX_DECIMAL_SCALE,
  MAX_DECIMAL_SIGNIFICANT_DIGITS,
  MAX_EXPRESSION_WORK,
  MAX_FIELD_KEY_BYTES,
  MAX_MATCH_INPUT_RUNES,
  MAX_NODES_PER_DEFINITION,
  MAX_PATTERN_BYTES,
  MAX_SAFE_INTEGER,
  normalizeDecimal,
  orderDependencies,
  parseDateTimeNanos,
  parseDecimal,
  parseDecimalString,
  parseExpression,
  regexWork,
  roundDecimal,
  runeCount,
  textValue,
  timeValue,
  utf8ByteLength,
  type CheckSite,
  type EvalEnv,
  type EvalValue,
  type ExactDecimal,
  type Expr,
  type ExprDataType,
  type FieldInfo,
  type FieldTable,
  type FormTextFormat,
} from './form-expression';
import { formatFileSize } from './format';

export {
  isValidDateString,
  isValidTimeString,
  MAX_DECIMAL_EXPONENT,
  MAX_DECIMAL_SCALE,
  MAX_DECIMAL_SIGNIFICANT_DIGITS,
  parseDateTimeNanos,
  type FormTextFormat,
};

export const FORM_SCHEMA_VERSION = 1;

/** Largest integer magnitude a form holds, the largest exact JavaScript integer. */
export const MAX_FORM_INTEGER = MAX_SAFE_INTEGER;
/** Most rendered field and group instances one definition may need, as Core checks at save. */
export const MAX_FIELD_INSTANCES = 20_000;
/** Most items (questions and groups) one definition holds, as Core checks at save. */
export const MAX_FORM_FIELDS = 500;
/** Most pages one definition holds, as Core checks at save. */
export const MAX_FORM_PAGES = 50;
/** Most instances one repeat group allows, as Core checks at save. */
export const MAX_REPEAT_MAX = 200;
/** Most options one choice question holds, as Core checks at save. */
export const MAX_OPTIONS_PER_ITEM = 200;
/** Most characters of one text entry (label, help, title), as Core checks at save. */
export const MAX_FORM_TEXT_LENGTH = 4_000;
/** Most bytes of one option value, as Core checks at save. */
export const MAX_OPTION_VALUE_BYTES = 128;
/** Most receipt parts one definition holds, as Core checks at save. */
export const MAX_RECEIPT_PARTS = 20;
/** Most link context fields one definition declares, as Core checks at save. */
export const MAX_CONTEXT_FIELDS = 20;
/** Most characters of one context field value, as Core checks at save and on submit. */
export const MAX_CONTEXT_VALUE_LENGTH = 200;
/** Most languages one definition declares, as Core checks at save. */
export const MAX_FORM_LANGUAGES = 20;
/** Most problems returned by checkDefinition. */
export const MAX_DRAFT_PROBLEMS = 100;
/** Default maximum number of marks allowed on an imageMarks field. */
export const DEFAULT_MAX_IMAGE_MARKS = 20;
/** Upper bound on configurable maxMarks for an imageMarks field. */
export const MAX_IMAGE_MARKS = 100;
/** Minimum number of vertices in a polygon image mark. */
export const MIN_POLYGON_VERTICES = 3;
/** Maximum number of vertices in a polygon image mark. */
export const MAX_POLYGON_VERTICES = 50;
/** Maximum intrinsic pixel dimension on an imageMarks asset. */
export const MAX_IMAGE_ASSET_DIMENSION = 8_192;
/** Smallest configurable maxBytes for a file field. */
export const MIN_MAX_FILE_BYTES = 1_048_576;
/** Largest configurable maxBytes for a file field. */
export const MAX_FILE_BYTES = 25 * MIN_MAX_FILE_BYTES;
/** Largest size of one file when a file field sets no maxBytes. */
export const DEFAULT_MAX_FILE_BYTES = 10 * MIN_MAX_FILE_BYTES;
/** Upper bound on configurable maxCount for a file field. */
export const MAX_FILES_PER_FIELD = 10;
/** Most files a file field holds when it sets no maxCount. */
export const DEFAULT_MAX_FILES_PER_FIELD = 1;
/** Most files one answer holds, as Core checks on submit. */
export const MAX_ANSWER_FILES = 20;
/** Most bytes the files of one answer have together, as Core checks on submit. */
export const MAX_ANSWER_FILE_BYTES = 100 * MIN_MAX_FILE_BYTES;
const MIN_POLYGON_TWICE_AREA = 1e-12;
const CANONICAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTEGER_LITERAL_PATTERN = /^-?\d+$/;

function isValidNonNilUuid(id: string): boolean {
  return CANONICAL_UUID_PATTERN.test(id) && /[1-9a-f]/i.test(id);
}
const FORM_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const RESERVED_CONTEXT_FIELD_KEYS: ReadonlySet<string> = new Set([
  'lang',
  'embed',
  'theme',
  't',
]);

const CONTROL_CHAR_PATTERN = /\p{Cc}/u;

/** Whether a string contains any Unicode control character (including line breaks and NUL). */
export function hasControlCharacters(value: string): boolean {
  return CONTROL_CHAR_PATTERN.test(value);
}

/** Whether a context field key is reserved for OAIZ form link parameters. */
export function isReservedContextFieldKey(key: string): boolean {
  return RESERVED_CONTEXT_FIELD_KEYS.has(key);
}

function isValidFormKey(key: string): boolean {
  return (
    key.length > 0 &&
    utf8ByteLength(key) <= MAX_FIELD_KEY_BYTES &&
    FORM_KEY_PATTERN.test(key)
  );
}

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
  | 'imageMarks'
  | 'file'
  | 'group'
  | 'calculated'
  | 'part';

export interface FormPartRef {
  formId: string;
  version: number;
}

export type FormCalculatedDataType = 'integer' | 'decimal';

export interface FormRule {
  key: string;
  when?: unknown;
  validWhen: unknown;
  message?: FormText;
}

export type FormDataType =
  | 'text'
  | 'integer'
  | 'decimal'
  | 'date'
  | 'time'
  | 'datetime'
  | 'choice'
  | 'boolean'
  | 'imageMarks'
  | 'files';

export const FORM_FILE_KINDS = [
  'pdf',
  'image',
  'word',
  'excel',
  'powerpoint',
  'text',
] as const;

/** One group of file types that a file field can accept. */
export type FormFileKind = (typeof FORM_FILE_KINDS)[number];

/**
 * One file in an answer. Core writes everything except `fileId`; an entry
 * without `size` or `mediaType` is a file that is not available.
 */
export interface FormFileValue {
  fileId: string;
  name?: string;
  size?: number;
  mediaType?: string;
}

export type FormImageMarkKind = 'point' | 'rect' | 'polygon';

export interface FormImageMarksConfig {
  assetId?: string;
  alt?: FormText;
  width?: number;
  height?: number;
  allowedKinds?: FormImageMarkKind[];
  maxMarks?: number;
}

export interface FormImageMarkPoint {
  x: number;
  y: number;
}

export type FormImageMark =
  | { kind: 'point'; x: number; y: number }
  | { kind: 'rect'; x: number; y: number; width: number; height: number }
  | { kind: 'polygon'; points: FormImageMarkPoint[] };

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
  optionsFrom?: FormPartRef;
  part?: FormPartRef;
  default?: unknown;
  min?: unknown;
  max?: unknown;
  scale?: FormItemScale;
  imageMarks?: FormImageMarksConfig;
  accept?: FormFileKind[];
  maxBytes?: number;
  maxCount?: number;
  repeat?: FormRepeatGroup;
  items?: FormItem[];
  visibleWhen?: unknown;
  requiredWhen?: unknown;
  format?: FormTextFormat;
  pattern?: string;
  rules?: FormRule[];
  messages?: Record<string, FormText>;
  dataType?: FormCalculatedDataType;
  expression?: unknown;
  decimals?: number;
}

export interface FormPage {
  key: string;
  title?: FormText;
  visibleWhen?: unknown;
  items: FormItem[];
}

export interface FormReceiptPart {
  key: string;
  visibleWhen?: unknown;
  text: FormText;
}

export interface FormReceiptDefinition {
  title?: FormText;
  parts: FormReceiptPart[];
}

export interface FormContextField {
  key: string;
  value?: string;
}

export interface FormDefinition {
  schema: number;
  defaultLanguage: string;
  languages: string[];
  pages: FormPage[];
  options?: FormItemOption[];
  receipt?: FormReceiptDefinition;
  contextFields?: FormContextField[];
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

function deleteOwnEntry(record: Record<string, unknown>, key: string): void {
  if (Object.prototype.hasOwnProperty.call(record, key)) {
    delete record[key];
  }
}

/** Every code a field validation failure can carry. */
export const FORM_VALIDATION_CODES = [
  'required',
  'invalid_type',
  'min_length',
  'max_length',
  'min_value',
  'max_value',
  'invalid_integer',
  'invalid_decimal',
  'invalid_date',
  'invalid_time',
  'invalid_datetime',
  'invalid_option',
  'duplicate_option',
  'min_selections',
  'max_selections',
  'scale_range',
  'scale_step',
  'min_instances',
  'max_instances',
  'invalid_instance',
  'invalid_format',
  'pattern_mismatch',
  'rule_failed',
  'invalid_image_mark',
  'mark_out_of_bounds',
  'max_marks',
  'file_too_large',
  'file_type_not_allowed',
  'file_too_many',
  'file_missing',
  'file_upload_failed',
] as const;

export type FormValidationCode = (typeof FORM_VALIDATION_CODES)[number];

// The code selects the author's message. The reason refines the default hint.
type NumberReason =
  | 'min_value'
  | 'max_value'
  | Extract<ReturnType<typeof decimalResult>, string>;

export interface FormValidationError {
  code: FormValidationCode;
  numberReason?: NumberReason;
  limit?: string | number;
  limitMax?: number;
  ruleKey?: string;
  /** The files that are not available, for `file_missing`. */
  fileIds?: string[];
  instanceErrors?: Record<number, Record<string, FormValidationError>>;
}

export interface FormFieldError {
  key: string;
  instance?: number;
  code: FormValidationCode;
  numberReason?: NumberReason;
  limit?: string | number;
  limitMax?: number;
  ruleKey?: string;
  /** The files that are not available, for `file_missing`. */
  fileIds?: string[];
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
  invalidFormat: (format?: string) => string;
  patternMismatch: string;
  ruleFailed: string;
  invalidImageMark: string;
  markOutOfBounds: string;
  maxMarks: (max: number) => string;
  /** `max` is above MAX_FILE_BYTES when all files of the answer are too large together. */
  fileTooLarge: (max: number) => string;
  fileTypeNotAllowed: string;
  /** `max` is above MAX_FILES_PER_FIELD when the whole answer has too many files. */
  fileTooMany: (max: number) => string;
  fileMissing: string;
  fileUploadFailed: string;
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
  invalidFormat: (format) => {
    switch (format) {
      case 'email':
        return 'Enter a valid email address.';
      case 'phone':
        return 'Enter a valid phone number.';
      case 'postcode':
        return 'Enter a valid postcode.';
      case 'personnummer':
        return 'Enter a valid personal identity number.';
      default:
        return 'Enter a value in the required format.';
    }
  },
  patternMismatch: 'Enter a value that matches the required pattern.',
  ruleFailed: 'This answer is not valid.',
  invalidImageMark: 'One or more image marks are not valid.',
  markOutOfBounds: 'Keep every mark inside the image.',
  maxMarks: (max) =>
    max === 1 ? 'Place at most 1 mark.' : `Place at most ${max} marks.`,
  fileTooLarge: (max) => {
    const size = formatFileSize(max, { locale: 'en', limit: true });
    return max > MAX_FILE_BYTES
      ? `All files in the form can be at most ${size} together.`
      : `The file is larger than ${size}.`;
  },
  fileTypeNotAllowed: 'This type of file is not allowed here.',
  fileTooMany: (max) => {
    if (max > MAX_FILES_PER_FIELD) {
      return `The form can have at most ${max} files in total.`;
    }
    return max === 1
      ? 'Upload at most 1 file.'
      : `Upload at most ${max} files.`;
  },
  fileMissing: 'This file is no longer here. Remove it and upload it again.',
  fileUploadFailed: 'Wait until every file is uploaded, or remove it.',
};

export interface LocalizedTextEntry {
  text: string;
  language: string;
}

export interface ChooseFormLanguageOptions {
  link?: string | null;
  preferred?: readonly string[];
}

const BCP47_CANDIDATE_PATTERN = /^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/;
const RTL_SCRIPTS: ReadonlySet<string> = new Set([
  'Arab',
  'Hebr',
  'Thaa',
  'Syrc',
  'Nkoo',
  'Adlm',
  'Rohg',
]);

function parseLanguageTag(tag: string): Intl.Locale | undefined {
  if (!BCP47_CANDIDATE_PATTERN.test(tag)) return undefined;
  try {
    return new Intl.Locale(tag);
  } catch {
    return undefined;
  }
}

function matchDeclaredLanguage(
  languages: readonly string[],
  candidate: string | null | undefined,
): string | undefined {
  if (!candidate) return undefined;
  const lower = candidate.toLowerCase();
  const declared =
    languages.find((lang) => lang === candidate) ??
    languages.find((lang) => lang.toLowerCase() === lower);
  if (declared !== undefined) return declared;

  const wanted = parseLanguageTag(candidate);
  if (!wanted || wanted.language === 'und') return undefined;
  const wantedScript = wanted.maximize().script;
  return languages.find((lang) => {
    const tag = parseLanguageTag(lang);
    if (!tag || tag.language !== wanted.language) return false;
    const script = tag.maximize().script;
    return !wantedScript || !script || script === wantedScript;
  });
}

/**
 * Choose one of `definition.languages` for a respondent (F27): the `link` tag,
 * else the first matching `preferred` tag, else `definition.defaultLanguage`.
 * Each step tries an exact match, then a case-insensitive match against the
 * declared tags; a well-formed tag then matches a declared tag of the same
 * base language whose likely script does not differ. It always returns a
 * declared tag.
 */
export function chooseFormLanguage(
  definition: Pick<FormDefinition, 'languages' | 'defaultLanguage'>,
  options: ChooseFormLanguageOptions = {},
): string {
  const { languages, defaultLanguage } = definition;
  const fromLink = matchDeclaredLanguage(languages, options.link);
  if (fromLink !== undefined) return fromLink;
  if (options.preferred) {
    for (const tag of options.preferred) {
      const fromPreferred = matchDeclaredLanguage(languages, tag);
      if (fromPreferred !== undefined) return fromPreferred;
    }
  }
  return defaultLanguage;
}

/**
 * Resolve localized text and the language it came from, falling back to the
 * form's default language when the requested entry is missing or blank.
 */
export function textEntryFor(
  text: FormText | undefined,
  language: string | undefined,
  defaultLanguage: string,
): LocalizedTextEntry | undefined {
  if (!text) return undefined;
  if (language) {
    const preferred = ownEntry(text, language);
    if (typeof preferred === 'string' && hasNonWhitespace(preferred)) {
      return { text: preferred, language };
    }
  }
  if (defaultLanguage) {
    const fallback = ownEntry(text, defaultLanguage);
    if (typeof fallback === 'string' && hasNonWhitespace(fallback)) {
      return { text: fallback, language: defaultLanguage };
    }
  }
  return undefined;
}

/** Resolve localized text from a language map, falling back to the form's default language. */
export function textFor(
  text: FormText | undefined,
  language: string | undefined,
  defaultLanguage: string,
): string {
  return textEntryFor(text, language, defaultLanguage)?.text ?? '';
}

/** Writing direction for a BCP 47 language tag, defaulting to `ltr`. */
export function formTextDirection(language: string): 'ltr' | 'rtl' {
  if (!language) return 'ltr';
  try {
    const script = new Intl.Locale(language).maximize().script;
    return script !== undefined && RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr';
  } catch {
    return 'ltr';
  }
}

function intlLanguageName(tag: string, locale: string): string | undefined {
  try {
    const name = new Intl.DisplayNames([locale], { type: 'language' }).of(tag);
    if (!name || name.toLowerCase() === tag.toLowerCase()) return undefined;
    const [first = '', ...rest] = Array.from(name);
    return first.toLocaleUpperCase(locale) + rest.join('');
  } catch {
    return undefined;
  }
}

function hasDisplayNamesData(locale: string): boolean {
  try {
    return Intl.DisplayNames.supportedLocalesOf([locale]).length > 0;
  } catch {
    return false;
  }
}

/**
 * Name of the language tag `tag` in `locale`, with its first letter upper-cased
 * for that locale. Without `locale` it is the endonym, the name in the tag's
 * own language. Undefined when the runtime has no name: it rejects the tag or
 * locale, returns the tag itself, or has no data for `locale` (it would answer
 * in its default locale instead).
 */
export function formLanguageDisplayName(
  tag: string,
  locale: string = tag,
): string | undefined {
  if (!tag || !hasDisplayNamesData(locale)) return undefined;
  return intlLanguageName(tag, locale);
}

function hasNonWhitespace(text: string): boolean {
  // Match Core's Unicode whitespace definition.
  return /[^\p{White_Space}]/u.test(text);
}

/** Which respondent-visible text field a FormTextSlot locates. */
export type FormTextSlotKind =
  | 'label'
  | 'help'
  | 'option'
  | 'scaleMin'
  | 'scaleMax'
  | 'imageAlt'
  | 'pageTitle'
  | 'ruleMessage'
  | 'message'
  | 'receiptTitle'
  | 'receiptPart';

/**
 * One localized text slot in a form definition. `text` is the definition's own
 * `FormText` object so callers operating on a clone can mutate it in place.
 */
export interface FormTextSlot {
  kind: FormTextSlotKind;
  location: string;
  pageKey?: string;
  itemKey?: string;
  ruleKey?: string;
  optionValue?: string;
  messageCode?: string;
  partKey?: string;
  text: FormText;
}

/** One declared language whose entry is blank in an in-use FormTextSlot. */
export interface FormMissingTranslation {
  kind: FormTextSlotKind;
  location: string;
  language: string;
  pageKey?: string;
  itemKey?: string;
  ruleKey?: string;
  optionValue?: string;
  messageCode?: string;
  partKey?: string;
}

function hasAnyKey(text: FormText | undefined): text is FormText {
  return text !== undefined && Object.keys(text).length > 0;
}

/**
 * Walk `definition` in definition order and return every localized text slot,
 * holding the definition's own `FormText` objects. Mirrors Core's `TextSlots`.
 */
export function formTextSlots(definition: FormDefinition): FormTextSlot[] {
  const slots: FormTextSlot[] = [];

  const walkItems = (
    items: readonly FormItem[],
    pageKey: string,
    prefix: string,
  ): void => {
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx]!;
      if (item.type === 'part' || item.part !== undefined) {
        continue;
      }
      const itemLoc = `${prefix}.items[${idx}]`;
      if (item.label !== undefined) {
        slots.push({
          kind: 'label',
          location: `${itemLoc}.label`,
          pageKey,
          itemKey: item.key,
          text: item.label,
        });
      }
      if (hasAnyKey(item.help)) {
        slots.push({
          kind: 'help',
          location: `${itemLoc}.help`,
          pageKey,
          itemKey: item.key,
          text: item.help,
        });
      }
      if (item.optionsFrom === undefined) {
        const options = item.options ?? [];
        for (let optIdx = 0; optIdx < options.length; optIdx++) {
          const opt = options[optIdx]!;
          if (opt.label !== undefined) {
            slots.push({
              kind: 'option',
              location: `${itemLoc}.options[${optIdx}].label`,
              pageKey,
              itemKey: item.key,
              optionValue: opt.value,
              text: opt.label,
            });
          }
        }
      }
      if (item.scale) {
        if (hasAnyKey(item.scale.minLabel)) {
          slots.push({
            kind: 'scaleMin',
            location: `${itemLoc}.scale.minLabel`,
            pageKey,
            itemKey: item.key,
            text: item.scale.minLabel,
          });
        }
        if (hasAnyKey(item.scale.maxLabel)) {
          slots.push({
            kind: 'scaleMax',
            location: `${itemLoc}.scale.maxLabel`,
            pageKey,
            itemKey: item.key,
            text: item.scale.maxLabel,
          });
        }
      }
      if (item.imageMarks && hasAnyKey(item.imageMarks.alt)) {
        slots.push({
          kind: 'imageAlt',
          location: `${itemLoc}.imageMarks.alt`,
          pageKey,
          itemKey: item.key,
          text: item.imageMarks.alt,
        });
      }
      const rules = item.rules ?? [];
      for (let ruleIdx = 0; ruleIdx < rules.length; ruleIdx++) {
        const rule = rules[ruleIdx]!;
        if (hasAnyKey(rule.message)) {
          slots.push({
            kind: 'ruleMessage',
            location: `${itemLoc}.rules[${ruleIdx}].message`,
            pageKey,
            itemKey: item.key,
            ruleKey: rule.key,
            text: rule.message,
          });
        }
      }
      if (item.messages) {
        for (const code of FORM_VALIDATION_CODES) {
          const msg = ownEntry(item.messages, code);
          if (hasAnyKey(msg)) {
            slots.push({
              kind: 'message',
              location: `${itemLoc}.messages.${code}`,
              pageKey,
              itemKey: item.key,
              messageCode: code,
              text: msg,
            });
          }
        }
      }
      if (item.items && item.items.length > 0) {
        walkItems(item.items, pageKey, itemLoc);
      }
    }
  };

  for (let pageIdx = 0; pageIdx < definition.pages.length; pageIdx++) {
    const page = definition.pages[pageIdx]!;
    const pageLoc = `pages[${pageIdx}]`;
    if (hasAnyKey(page.title)) {
      slots.push({
        kind: 'pageTitle',
        location: `${pageLoc}.title`,
        pageKey: page.key,
        text: page.title,
      });
    }
    walkItems(page.items, page.key, pageLoc);
  }

  const topOptions = definition.options ?? [];
  for (let optIdx = 0; optIdx < topOptions.length; optIdx++) {
    const opt = topOptions[optIdx]!;
    if (opt.label !== undefined) {
      slots.push({
        kind: 'option',
        location: `options[${optIdx}].label`,
        optionValue: opt.value,
        text: opt.label,
      });
    }
  }

  if (definition.receipt) {
    if (hasAnyKey(definition.receipt.title)) {
      slots.push({
        kind: 'receiptTitle',
        location: 'receipt.title',
        text: definition.receipt.title,
      });
    }
    const parts = definition.receipt.parts ?? [];
    for (let partIdx = 0; partIdx < parts.length; partIdx++) {
      const part = parts[partIdx]!;
      if (part.text !== undefined) {
        slots.push({
          kind: 'receiptPart',
          location: `receipt.parts[${partIdx}].text`,
          partKey: part.key,
          text: part.text,
        });
      }
    }
  }

  return slots;
}

/**
 * Return every declared language with blank text in an in-use slot, in
 * definition slot order and then `definition.languages` order. Mirrors Core's
 * `MissingTranslations`.
 */
export function missingTranslations(
  definition: FormDefinition,
): FormMissingTranslation[] {
  if (definition.languages.length <= 1) return [];
  const missing: FormMissingTranslation[] = [];
  for (const slot of formTextSlots(definition)) {
    let inUse = false;
    for (const lang of definition.languages) {
      const value = ownEntry(slot.text, lang);
      if (typeof value === 'string' && hasNonWhitespace(value)) {
        inUse = true;
        break;
      }
    }
    if (!inUse) continue;
    for (const lang of definition.languages) {
      const value = ownEntry(slot.text, lang);
      if (typeof value !== 'string' || !hasNonWhitespace(value)) {
        const entry: FormMissingTranslation = {
          kind: slot.kind,
          location: slot.location,
          language: lang,
        };
        if (slot.pageKey !== undefined) entry.pageKey = slot.pageKey;
        if (slot.itemKey !== undefined) entry.itemKey = slot.itemKey;
        if (slot.ruleKey !== undefined) entry.ruleKey = slot.ruleKey;
        if (slot.optionValue !== undefined)
          entry.optionValue = slot.optionValue;
        if (slot.messageCode !== undefined)
          entry.messageCode = slot.messageCode;
        if (slot.partKey !== undefined) entry.partKey = slot.partKey;
        missing.push(entry);
      }
    }
  }
  return missing;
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
    case 'imageMarks':
      return 'imageMarks';
    case 'file':
      return 'files';
    case 'group':
    case 'calculated':
    case 'part':
      return undefined;
  }
}

const ALL_IMAGE_MARK_KINDS: readonly FormImageMarkKind[] = [
  'point',
  'rect',
  'polygon',
];

function isValidImageMarkKind(kind: unknown): kind is FormImageMarkKind {
  return kind === 'point' || kind === 'rect' || kind === 'polygon';
}

/** Configured allowed mark kinds, defaulting to all three shapes when omitted. */
export function effectiveImageMarkKinds(
  config?: FormImageMarksConfig,
): FormImageMarkKind[] {
  if (!config?.allowedKinds || config.allowedKinds.length === 0) {
    return [...ALL_IMAGE_MARK_KINDS];
  }
  return [...config.allowedKinds];
}

/** Configured maximum mark count, defaulting to DEFAULT_MAX_IMAGE_MARKS. */
export function effectiveMaxImageMarks(config?: FormImageMarksConfig): number {
  return config?.maxMarks ?? DEFAULT_MAX_IMAGE_MARKS;
}

interface FormFileFormat {
  name: string;
  mediaType: string;
  extensions: readonly string[];
}

/** The formats of each file kind. Core picks its content check by extension. */
const FILE_KIND_FORMATS: Readonly<
  Record<FormFileKind, readonly FormFileFormat[]>
> = {
  pdf: [{ name: 'PDF', mediaType: 'application/pdf', extensions: ['.pdf'] }],
  image: [
    { name: 'PNG', mediaType: 'image/png', extensions: ['.png'] },
    { name: 'JPEG', mediaType: 'image/jpeg', extensions: ['.jpg', '.jpeg'] },
    { name: 'WebP', mediaType: 'image/webp', extensions: ['.webp'] },
  ],
  word: [
    {
      name: 'DOCX',
      mediaType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      extensions: ['.docx'],
    },
  ],
  excel: [
    {
      name: 'XLSX',
      mediaType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      extensions: ['.xlsx'],
    },
  ],
  powerpoint: [
    {
      name: 'PPTX',
      mediaType:
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      extensions: ['.pptx'],
    },
  ],
  text: [
    { name: 'TXT', mediaType: 'text/plain', extensions: ['.txt'] },
    { name: 'CSV', mediaType: 'text/csv', extensions: ['.csv'] },
  ],
};

/** Extensions of a kind's files that Core does not take, such as older formats and macros. */
const REFUSED_KIND_EXTENSIONS: Readonly<
  Partial<Record<FormFileKind, readonly string[]>>
> = {
  image: ['.heic', '.heif', '.tif', '.tiff'],
  word: ['.doc', '.docm', '.dot', '.dotm'],
  excel: ['.xls', '.xlsm', '.xlsb', '.xltm'],
  powerpoint: ['.ppt', '.pptm', '.ppsm', '.potm'],
};

/** Media types that belong to a file kind. */
export function fileKindMediaTypes(kind: FormFileKind): readonly string[] {
  return FILE_KIND_FORMATS[kind].map((format) => format.mediaType);
}

/** File kinds the item accepts, defaulting to PDF and image when omitted. */
export function effectiveFileAccept(
  item: Pick<FormItem, 'accept'>,
): FormFileKind[] {
  if (!item.accept || item.accept.length === 0) return ['pdf', 'image'];
  return [...item.accept];
}

/** Largest size of one file, defaulting to DEFAULT_MAX_FILE_BYTES. */
export function effectiveMaxFileBytes(
  item: Pick<FormItem, 'maxBytes'>,
): number {
  return item.maxBytes ?? DEFAULT_MAX_FILE_BYTES;
}

/** Most files the field holds, defaulting to DEFAULT_MAX_FILES_PER_FIELD. */
export function effectiveMaxFileCount(
  item: Pick<FormItem, 'maxCount'>,
): number {
  return item.maxCount ?? DEFAULT_MAX_FILES_PER_FIELD;
}

function acceptedFileFormats(item: Pick<FormItem, 'accept'>): FormFileFormat[] {
  return effectiveFileAccept(item).flatMap((kind) => FILE_KIND_FORMATS[kind]);
}

function hasExtension(name: string, extensions: readonly string[]): boolean {
  const lower = name.toLowerCase();
  return extensions.some((extension) => lower.endsWith(extension));
}

/**
 * The native file picker's `accept` for a file field. It names exact types and
 * extensions, so a phone converts a photo to a format that Core takes.
 */
export function formFileAccept(item: Pick<FormItem, 'accept'>): string {
  return acceptedFileFormats(item)
    .flatMap((format) => [format.mediaType, ...format.extensions])
    .join(',');
}

/** Names of the exact formats a file field accepts, such as PDF and JPEG. */
export function formFileFormatNames(item: Pick<FormItem, 'accept'>): string[] {
  return acceptedFileFormats(item).map((format) => format.name);
}

/** The media type Core gives a file with this name, or undefined when the field refuses it. */
export function formFileMediaType(
  item: Pick<FormItem, 'accept'>,
  name: string,
): string | undefined {
  return acceptedFileFormats(item).find((format) =>
    hasExtension(name, format.extensions),
  )?.mediaType;
}

/**
 * Whether the file is of a kind that the field accepts, in any format. Such a
 * file was refused for its format, so the reason names the exact formats.
 */
export function isAcceptedFileKind(
  item: Pick<FormItem, 'accept'>,
  file: Pick<File, 'name' | 'type'>,
): boolean {
  return effectiveFileAccept(item).some(
    (kind) =>
      (kind === 'image' && file.type.toLowerCase().startsWith('image/')) ||
      hasExtension(file.name, REFUSED_KIND_EXTENSIONS[kind] ?? []) ||
      FILE_KIND_FORMATS[kind].some((format) =>
        hasExtension(file.name, format.extensions),
      ),
  );
}

/** Files that count toward the limits before a picked file is added. */
export interface FormFileCounts {
  /** Files of this field, or of this field in its repeat row. */
  field: number;
  /** Files of the whole answer. */
  answer: number;
  /** Bytes of the whole answer. */
  answerBytes: number;
}

/** Why a picked file is not uploaded. */
export type FormFileRefusal =
  | { code: 'file_empty' }
  | { code: 'file_details_not_removable' }
  | { code: 'file_daily_limit' }
  | { code: 'file_type_not_allowed' }
  | { code: 'file_too_large' | 'file_too_many'; limit: number };

/**
 * Check a picked file before its upload: size, then type, then count. Core
 * decides the type from the content.
 */
export function classifyFormFile(
  item: Pick<FormItem, 'accept' | 'maxBytes' | 'maxCount'>,
  file: Pick<File, 'name' | 'size'>,
  counts: FormFileCounts,
): FormFileRefusal | null {
  if (file.size === 0) return { code: 'file_empty' };
  const maxBytes = effectiveMaxFileBytes(item);
  if (file.size > maxBytes) return { code: 'file_too_large', limit: maxBytes };
  if (counts.answerBytes + file.size > MAX_ANSWER_FILE_BYTES) {
    return { code: 'file_too_large', limit: MAX_ANSWER_FILE_BYTES };
  }
  if (formFileMediaType(item, file.name) === undefined) {
    return { code: 'file_type_not_allowed' };
  }
  const maxCount = effectiveMaxFileCount(item);
  if (counts.field >= maxCount) return { code: 'file_too_many', limit: maxCount };
  if (counts.answer >= MAX_ANSWER_FILES) {
    return { code: 'file_too_many', limit: MAX_ANSWER_FILES };
  }
  return null;
}

/**
 * Read a file field's value, keeping only the four known keys and leaving out
 * a detail that has no usable value. Null when the value is not a list or an
 * entry has no file ID.
 */
export function parseFileValues(raw: unknown): FormFileValue[] | null {
  if (!Array.isArray(raw)) return null;
  const files: FormFileValue[] = [];
  for (const elem of raw) {
    if (elem === null || typeof elem !== 'object' || Array.isArray(elem)) {
      return null;
    }
    const entry = elem as Record<string, unknown>;
    const fileId = ownEntry(entry, 'fileId');
    if (typeof fileId !== 'string' || !CANONICAL_UUID_PATTERN.test(fileId)) {
      return null;
    }
    const file: FormFileValue = { fileId: fileId.toLowerCase() };
    const name = ownEntry(entry, 'name');
    if (typeof name === 'string') file.name = name;
    const size = parseStrictInteger(ownEntry(entry, 'size'));
    if (size !== null && size > 0) file.size = size;
    const mediaType = ownEntry(entry, 'mediaType');
    if (typeof mediaType === 'string' && mediaType !== '') {
      file.mediaType = mediaType;
    }
    files.push(file);
  }
  return files;
}

/** Whether Core has no usable upload for the entry. */
export function isMissingFile(file: FormFileValue): boolean {
  return file.size === undefined || file.mediaType === undefined;
}

/**
 * List, once each, the IDs of entries that are not available and of entries
 * whose ID is already in `seen`. Adds every ID to `seen`.
 */
function missingFileIds(
  files: readonly FormFileValue[],
  seen: Set<string>,
): string[] {
  const missing = new Set<string>();
  for (const file of files) {
    if (seen.has(file.fileId) || isMissingFile(file)) missing.add(file.fileId);
    seen.add(file.fileId);
  }
  return [...missing];
}

function validateFiles(
  item: FormItem,
  value: unknown,
): FormValidationError | null {
  const files = parseFileValues(value);
  if (!files) return { code: 'invalid_type' };
  const missing = missingFileIds(files, new Set());
  if (missing.length > 0) return { code: 'file_missing', fileIds: missing };

  const maxBytes = effectiveMaxFileBytes(item);
  const mediaTypes = new Set(
    effectiveFileAccept(item).flatMap((kind) => fileKindMediaTypes(kind)),
  );
  for (const file of files) {
    if (file.size! > maxBytes) return { code: 'file_too_large', limit: maxBytes };
    if (!mediaTypes.has(file.mediaType!)) {
      return { code: 'file_type_not_allowed' };
    }
  }
  const maxCount = effectiveMaxFileCount(item);
  if (files.length > maxCount) return { code: 'file_too_many', limit: maxCount };
  return null;
}

function parseFiniteImageCoord(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return Object.is(raw, -0) ? 0 : raw;
}

export function hasImagePolygonArea(points: readonly FormImageMarkPoint[]): boolean {
  if (points.length < MIN_POLYGON_VERTICES) return false;
  const p0 = points[0]!;
  let twiceArea = 0;
  for (let i = 1; i + 1 < points.length; i++) {
    const pi = points[i]!;
    const pj = points[i + 1]!;
    twiceArea +=
      (pi.x - p0.x) * (pj.y - p0.y) - (pj.x - p0.x) * (pi.y - p0.y);
  }
  return Math.abs(twiceArea) > MIN_POLYGON_TWICE_AREA;
}

export function parseImageMarks(
  raw: unknown,
  config?: FormImageMarksConfig,
):
  | { ok: true; marks: FormImageMark[] }
  | { ok: false; error: FormValidationError } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: { code: 'invalid_type' } };
  }
  const maxMarks = effectiveMaxImageMarks(config);
  if (raw.length > maxMarks) {
    return { ok: false, error: { code: 'max_marks', limit: maxMarks } };
  }
  const allowedKinds = new Set(effectiveImageMarkKinds(config));
  const canonical: FormImageMark[] = [];

  for (const elem of raw) {
    if (elem === null || typeof elem !== 'object' || Array.isArray(elem)) {
      return { ok: false, error: { code: 'invalid_image_mark' } };
    }
    const rec = elem as Record<string, unknown>;
    const keys = Object.keys(rec);
    const kind = ownEntry(rec, 'kind');
    if (!isValidImageMarkKind(kind) || !allowedKinds.has(kind)) {
      return { ok: false, error: { code: 'invalid_image_mark' } };
    }

    if (kind === 'point') {
      if (
        keys.length !== 3 ||
        !Object.prototype.hasOwnProperty.call(rec, 'x') ||
        !Object.prototype.hasOwnProperty.call(rec, 'y')
      ) {
        return { ok: false, error: { code: 'invalid_image_mark' } };
      }
      const x = parseFiniteImageCoord(rec.x);
      const y = parseFiniteImageCoord(rec.y);
      if (x === null || y === null) {
        return { ok: false, error: { code: 'invalid_image_mark' } };
      }
      if (x < 0 || x > 1 || y < 0 || y > 1) {
        return { ok: false, error: { code: 'mark_out_of_bounds' } };
      }
      canonical.push({ kind: 'point', x, y });
      continue;
    }

    if (kind === 'rect') {
      if (
        keys.length !== 5 ||
        !Object.prototype.hasOwnProperty.call(rec, 'x') ||
        !Object.prototype.hasOwnProperty.call(rec, 'y') ||
        !Object.prototype.hasOwnProperty.call(rec, 'width') ||
        !Object.prototype.hasOwnProperty.call(rec, 'height')
      ) {
        return { ok: false, error: { code: 'invalid_image_mark' } };
      }
      const x = parseFiniteImageCoord(rec.x);
      const y = parseFiniteImageCoord(rec.y);
      const width = parseFiniteImageCoord(rec.width);
      const height = parseFiniteImageCoord(rec.height);
      if (x === null || y === null || width === null || height === null) {
        return { ok: false, error: { code: 'invalid_image_mark' } };
      }
      if (x < 0 || x > 1 || y < 0 || y > 1) {
        return { ok: false, error: { code: 'mark_out_of_bounds' } };
      }
      if (width <= 0 || height <= 0) {
        return { ok: false, error: { code: 'invalid_image_mark' } };
      }
      if (width > 1 || height > 1 || x + width > 1 || y + height > 1) {
        return { ok: false, error: { code: 'mark_out_of_bounds' } };
      }
      canonical.push({ kind: 'rect', x, y, width, height });
      continue;
    }

    if (
      keys.length !== 2 ||
      !Object.prototype.hasOwnProperty.call(rec, 'points')
    ) {
      return { ok: false, error: { code: 'invalid_image_mark' } };
    }
    const rawPoints = rec.points;
    if (
      !Array.isArray(rawPoints) ||
      rawPoints.length < MIN_POLYGON_VERTICES ||
      rawPoints.length > MAX_POLYGON_VERTICES
    ) {
      return { ok: false, error: { code: 'invalid_image_mark' } };
    }
    const points: FormImageMarkPoint[] = [];
    for (const rawVertex of rawPoints) {
      if (
        rawVertex === null ||
        typeof rawVertex !== 'object' ||
        Array.isArray(rawVertex)
      ) {
        return { ok: false, error: { code: 'invalid_image_mark' } };
      }
      const vRec = rawVertex as Record<string, unknown>;
      if (
        Object.keys(vRec).length !== 2 ||
        !Object.prototype.hasOwnProperty.call(vRec, 'x') ||
        !Object.prototype.hasOwnProperty.call(vRec, 'y')
      ) {
        return { ok: false, error: { code: 'invalid_image_mark' } };
      }
      const vx = parseFiniteImageCoord(vRec.x);
      const vy = parseFiniteImageCoord(vRec.y);
      if (vx === null || vy === null) {
        return { ok: false, error: { code: 'invalid_image_mark' } };
      }
      if (vx < 0 || vx > 1 || vy < 0 || vy > 1) {
        return { ok: false, error: { code: 'mark_out_of_bounds' } };
      }
      points.push({ x: vx, y: vy });
    }

    if (!hasImagePolygonArea(points)) {
      return { ok: false, error: { code: 'invalid_image_mark' } };
    }
    canonical.push({ kind: 'polygon', points });
  }

  return { ok: true, marks: canonical };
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
      setOwnEntry(copy, k, cloneDefaultValue(v));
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

interface ParsedDecimal {
  mantissa: bigint;
  scale: number;
}

/** Parse an exact decimal from a finite number or decimal string, applying Core's digit and scale bounds. */
export function parseExactDecimal(raw: unknown): ParsedDecimal | null {
  const parsed = parseDecimal(raw);
  if (!parsed) return null;
  if (parsed.exp >= 0) {
    return {
      mantissa: parsed.coeff * 10n ** BigInt(parsed.exp),
      scale: 0,
    };
  }
  return { mantissa: parsed.coeff, scale: -parsed.exp };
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
  return parseDecimalString(trimmed) !== null;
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
        const controls =
          item.type === 'choice' || item.type === 'choices'
            ? Math.max(1, item.options?.length ?? 0)
            : 1;
        total += multiplier * controls;
        continue;
      }
      const instances = item.repeat
        ? Math.max(
            countOrZero(item.repeat.min),
            countOrZero(item.repeat.max),
            1,
          )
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

function parseStrictInteger(raw: unknown): number | null {
  if (typeof raw !== 'number') return null;
  if (!Number.isFinite(raw) || !Number.isSafeInteger(raw)) return null;
  return raw;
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

  const minRequired = Math.max(0, repeat.min);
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
  const instanceErrors: Record<
    number,
    Record<string, FormValidationError>
  > = {};

  for (let index = 0; index < value.length; index++) {
    const record = value[index];
    if (
      record === null ||
      typeof record !== 'object' ||
      Array.isArray(record)
    ) {
      return { code: 'invalid_instance' };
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

/**
 * Validate one item value for type, bounds, options, scale, and repeat-group
 * structure (matching Core's `ParseAnswerValue`). Requiredness is
 * visibility-dependent and is checked exclusively by `validateAnswers`.
 */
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
      case 'file':
        return { code: 'file_upload_failed' };
    }
  }
  if (item.type === 'calculated' || item.type === 'part') {
    return null;
  }

  if (value === undefined || value === null) {
    return null;
  }

  switch (item.type) {
    case 'text': {
      if (typeof value !== 'string' || value.includes('\0')) {
        return { code: 'invalid_type' };
      }
      if (!item.multiline && item.default === value && /[\r\n]/.test(value)) {
        return { code: 'invalid_type' };
      }
      if (item.required && !hasNonWhitespace(value)) return { code: 'required' };
      const length = runeCount(value);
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
      if (length > MAX_FORM_TEXT_LENGTH)
        return { code: 'max_length', limit: MAX_FORM_TEXT_LENGTH };
      return null;
    }

    case 'integer': {
      const num = parseStrictInteger(value);
      if (num === null) {
        if (
          typeof value === 'number' ||
          (typeof value === 'string' && INTEGER_LITERAL_PATTERN.test(value))
        ) {
          if (Number(value) > MAX_FORM_INTEGER) {
            return {
              code: 'invalid_integer',
              numberReason: 'max_value',
              limit: parseStrictInteger(item.max) ?? MAX_FORM_INTEGER,
            };
          }
          if (Number(value) < -MAX_FORM_INTEGER) {
            return {
              code: 'invalid_integer',
              numberReason: 'min_value',
              limit: parseStrictInteger(item.min) ?? -MAX_FORM_INTEGER,
            };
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
      if (typeof parsed === 'string') {
        return { code: 'invalid_decimal', numberReason: parsed };
      }
      if (!parsed) return { code: 'invalid_decimal' };
      if (typeof item.min === 'number' || typeof item.min === 'string') {
        const minDec = parseDecimal(item.min);
        if (minDec && compareDecimals(parsed, minDec) < 0) {
          return { code: 'min_value', limit: item.min };
        }
      }
      if (typeof item.max === 'number' || typeof item.max === 'string') {
        const maxDec = parseDecimal(item.max);
        if (maxDec && compareDecimals(parsed, maxDec) > 0) {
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
      if (item.required && !list.length) return { code: 'required' };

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

    case 'imageMarks': {
      if (Array.isArray(value) && value.length === 0) {
        return item.required ? { code: 'required' } : null;
      }
      const parsed = parseImageMarks(value, item.imageMarks);
      return parsed.ok ? null : parsed.error;
    }

    case 'file': {
      if (Array.isArray(value) && value.length === 0) {
        return item.required ? { code: 'required' } : null;
      }
      return validateFiles(item, value);
    }
  }
}

export interface FormatValidationErrorContext {
  item?: FormItem;
  language?: string;
  defaultLanguage?: string;
}

/** A formatted validation message and, for the form's own message, the language of its entry. */
export interface FormValidationErrorEntry {
  text: string;
  /** Set when the text is a rule or field message from the definition; absent for catalog text. */
  language?: string;
}

/**
 * Whether the error names a limit on all files of the answer. No single field
 * can have a limit that high.
 */
function isAnswerFileLimit(
  error: FormValidationError | FormFieldError,
): boolean {
  const limit = Number(error.limit ?? 0);
  return (
    (error.code === 'file_too_many' && limit > MAX_FILES_PER_FIELD) ||
    (error.code === 'file_too_large' && limit > MAX_FILE_BYTES)
  );
}

/**
 * Format a structured validation error into localized user-facing text.
 * Precedence: rule `message` → field `messages[code]` → overrides / English defaults.
 * A limit of the whole answer skips the field's message, which is about its own limit.
 */
export function formatValidationError(
  error: FormValidationError | FormFieldError,
  overrides?: Partial<FormValidationMessages>,
  context?: FormatValidationErrorContext,
): string {
  return formatValidationErrorEntry(error, overrides, context).text;
}

/**
 * Format a structured validation error as `formatValidationError` does, and
 * name the language of the definition entry when the text is the form's own
 * message, so a caller can mark text that fell back to the default language.
 */
export function formatValidationErrorEntry(
  error: FormValidationError | FormFieldError,
  overrides?: Partial<FormValidationMessages>,
  context?: FormatValidationErrorContext,
): FormValidationErrorEntry {
  if (context?.item) {
    const { item, language, defaultLanguage } = context;
    if (error.code === 'rule_failed' && error.ruleKey && item.rules) {
      const matchingRule = item.rules.find((r) => r.key === error.ruleKey);
      const ruleEntry = textEntryFor(
        matchingRule?.message,
        language,
        defaultLanguage ?? '',
      );
      if (ruleEntry !== undefined) return ruleEntry;
    }
    const fieldEntry = isAnswerFileLimit(error)
      ? undefined
      : textEntryFor(
          ownEntry(item.messages, error.code),
          language,
          defaultLanguage ?? '',
        );
    if (fieldEntry !== undefined) return fieldEntry;
  }
  return { text: catalogValidationMessage(error, overrides) };
}

function catalogValidationMessage(
  error: FormValidationError | FormFieldError,
  overrides?: Partial<FormValidationMessages>,
): string {
  const m = overrides
    ? { ...DEFAULT_FORM_VALIDATION_MESSAGES, ...overrides }
    : DEFAULT_FORM_VALIDATION_MESSAGES;
  switch (error.numberReason ?? error.code) {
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
      return m.scaleRange(
        Number(error.limit ?? 0),
        Number(error.limitMax ?? 0),
      );
    case 'scale_step':
      return m.scaleStep(Number(error.limit ?? 1));
    case 'min_instances':
      return m.minInstances(Number(error.limit ?? 1));
    case 'max_instances':
      return m.maxInstances(Number(error.limit ?? 0));
    case 'invalid_instance':
      return m.invalidInstance;
    case 'invalid_format':
      return m.invalidFormat(
        typeof error.limit === 'string' ? error.limit : undefined,
      );
    case 'pattern_mismatch':
      return m.patternMismatch;
    case 'rule_failed':
      return m.ruleFailed;
    case 'invalid_image_mark':
      return m.invalidImageMark;
    case 'mark_out_of_bounds':
      return m.markOutOfBounds;
    case 'max_marks':
      return m.maxMarks(Number(error.limit ?? DEFAULT_MAX_IMAGE_MARKS));
    case 'file_too_large':
      return m.fileTooLarge(Number(error.limit ?? DEFAULT_MAX_FILE_BYTES));
    case 'file_type_not_allowed':
      return m.fileTypeNotAllowed;
    case 'file_too_many':
      return m.fileTooMany(Number(error.limit ?? DEFAULT_MAX_FILES_PER_FIELD));
    case 'file_missing':
      return m.fileMissing;
    case 'file_upload_failed':
      return m.fileUploadFailed;
  }
}

// Form resolution (dependency graph compiled once per definition)

export interface FormResolution {
  visiblePages: Record<string, boolean>;
  visible: Record<string, boolean>;
  required: Record<string, boolean>;
  visibleKeys: string[];
  requiredKeys: string[];
  calculated: Record<string, ExactDecimal>;
  calculatedText: Record<string, string>;
  stored: Record<string, unknown>;
  fired: Record<string, boolean>;
  instanceVisible: Record<string, Record<string, boolean>[]>;
  instanceRequired: Record<string, Record<string, boolean>[]>;
}

export interface ResolveFormOptions {
  changedKey?: string;
  budget?: ExpressionBudget;
  /** Instrumentation hook called once for each expression evaluated. */
  onEvaluate?: (sourceId: string) => void;
}

interface CompiledRule {
  key: string;
  whenExpr: Expr | null;
  validWhenExpr: Expr | null;
}

interface ResolveNode {
  id: string;
  kind: 'page' | 'item';
  page?: FormPage;
  item?: FormItem;
  pageKey: string;
  parentNode: string;
  repeatGroup: string;
  visibleExpr: Expr | null;
  requiredExpr: Expr | null;
  calcExpr: Expr | null;
  compiledRules: CompiledRule[];
}

interface CachedResolveSnapshot {
  inputValues: FormValues;
  visiblePages: Record<string, boolean>;
  visible: Record<string, boolean>;
  required: Record<string, boolean>;
  calculated: Record<string, ExactDecimal>;
  calculatedText: Record<string, string>;
  stored: Record<string, unknown>;
  fired: Record<string, boolean>;
  instanceVisible: Record<string, Record<string, boolean>[]>;
  instanceRequired: Record<string, Record<string, boolean>[]>;
  envAnswers: Record<string, EvalValue>;
  envRepeats: Record<string, Record<string, EvalValue>[]>;
  repeatRawRecords: Record<string, Record<string, unknown>[]>;
  repeatStoredRecords: Record<string, Record<string, unknown>[]>;
}

interface CompiledFormGraph {
  nodes: Map<string, ResolveNode>;
  declOrder: string[];
  evalOrder: string[];
  dependents: Map<string, string[]>;
  repeatGroupOfChild: Map<string, string>;
  textMaxLengths: Record<string, number>;
  fileFields: ReadonlySet<string>;
  lastSnapshot: CachedResolveSnapshot | null;
}

const compiledGraphCache = new WeakMap<FormDefinition, CompiledFormGraph>();

function pageNodeId(pageKey: string): string {
  return `page:${pageKey}`;
}

function pageVisibleSourceId(pageKey: string): string {
  return `page:${pageKey}:visible`;
}

function itemVisibleSourceId(itemKey: string): string {
  return `item:${itemKey}:visible`;
}

function itemRequiredSourceId(itemKey: string): string {
  return `item:${itemKey}:required`;
}

function itemRuleSourceId(itemKey: string, ruleKey: string): string {
  return `item:${itemKey}:rule:${ruleKey}`;
}

function itemPatternSourceId(itemKey: string): string {
  return `item:${itemKey}:pattern`;
}

function itemImageMarksSourceId(itemKey: string): string {
  return `item:${itemKey}:imageMarks`;
}

function itemCalculatedSourceId(itemKey: string): string {
  return `item:${itemKey}:calculated`;
}

function receiptPartVisibleSourceId(partKey: string): string {
  return `receipt:${partKey}:visible`;
}

function tryParseOptionalExpr(raw: unknown): Expr | null {
  if (raw === undefined || raw === null) return null;
  try {
    return parseExpression(raw);
  } catch {
    return null;
  }
}

function appendExprRefDeps(dst: string[], selfNode: string, expr: Expr): void {
  for (const ref of collectReferences(expr)) {
    if (ref.field !== '' && ref.field !== selfNode) {
      dst.push(ref.field);
    }
    if (ref.item !== '' && ref.item !== selfNode) {
      dst.push(ref.item);
    }
  }
}

function compileFormGraph(definition: FormDefinition): CompiledFormGraph {
  const cached = compiledGraphCache.get(definition);
  if (cached) return cached;

  const nodes = new Map<string, ResolveNode>();
  const declOrder: string[] = [];
  const deps = new Map<string, string[]>();
  const repeatGroupOfChild = new Map<string, string>();
  const textMaxLengths: Record<string, number> = {};
  const fileFields = new Set<string>();

  const collectItems = (
    items: readonly FormItem[],
    pageKey: string,
    parentNode: string,
    repeatGroup: string,
  ): void => {
    for (const item of items) {
      const visibleExpr = tryParseOptionalExpr(item.visibleWhen);
      const requiredExpr = tryParseOptionalExpr(item.requiredWhen);
      const calcExpr =
        item.type === 'calculated'
          ? tryParseOptionalExpr(item.expression)
          : null;
      const compiledRules: CompiledRule[] = (item.rules ?? []).map((rule) => ({
        key: rule.key,
        whenExpr: tryParseOptionalExpr(rule.when),
        validWhenExpr: tryParseOptionalExpr(rule.validWhen),
      }));

      const nodeId = item.key;
      if (nodeId !== '' && !nodes.has(nodeId)) {
        nodes.set(nodeId, {
          id: nodeId,
          kind: 'item',
          item,
          pageKey,
          parentNode,
          repeatGroup,
          visibleExpr,
          requiredExpr,
          calcExpr,
          compiledRules,
        });
        declOrder.push(nodeId);
        if (repeatGroup !== '') {
          repeatGroupOfChild.set(nodeId, repeatGroup);
        }

        const d: string[] = [];
        if (parentNode !== '' && parentNode !== nodeId) {
          d.push(parentNode);
        }
        if (visibleExpr) appendExprRefDeps(d, nodeId, visibleExpr);
        if (requiredExpr) appendExprRefDeps(d, nodeId, requiredExpr);
        if (calcExpr) appendExprRefDeps(d, nodeId, calcExpr);
        deps.set(nodeId, d);
        if (item.type === 'file') fileFields.add(nodeId);
        if (
          item.type === 'text' &&
          item.max !== undefined &&
          item.max !== null
        ) {
          const maxVal = parseStrictInteger(item.max);
          if (maxVal !== null && maxVal >= 0) {
            setOwnEntry(
              textMaxLengths,
              nodeId,
              Math.min(maxVal, MAX_MATCH_INPUT_RUNES),
            );
          }
        }
      }

      if (item.type === 'group') {
        const childRepeat = item.repeat ? item.key : repeatGroup;
        const nextParent = nodeId !== '' ? nodeId : parentNode;
        collectItems(item.items ?? [], pageKey, nextParent, childRepeat);
      }
    }
  };

  for (const page of definition.pages) {
    const visibleExpr = tryParseOptionalExpr(page.visibleWhen);
    const pId = pageNodeId(page.key);
    if (!nodes.has(pId)) {
      nodes.set(pId, {
        id: pId,
        kind: 'page',
        page,
        pageKey: page.key,
        parentNode: '',
        repeatGroup: '',
        visibleExpr,
        requiredExpr: null,
        calcExpr: null,
        compiledRules: [],
      });
      declOrder.push(pId);
      const d: string[] = [];
      if (visibleExpr) appendExprRefDeps(d, pId, visibleExpr);
      deps.set(pId, d);
    }
    collectItems(page.items, page.key, pId, '');
  }

  const { order } = orderDependencies(deps);
  const inOrder = new Set(order);
  const evalOrder = [...order];
  for (const id of declOrder) {
    if (!inOrder.has(id)) evalOrder.push(id);
  }

  const dependents = new Map<string, string[]>();
  for (const [nodeId, nodeDeps] of deps.entries()) {
    const seen = new Set<string>();
    for (const dep of nodeDeps) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      let list = dependents.get(dep);
      if (!list) {
        list = [];
        dependents.set(dep, list);
      }
      list.push(nodeId);
    }
  }

  const graph: CompiledFormGraph = {
    nodes,
    declOrder,
    evalOrder,
    dependents,
    repeatGroupOfChild,
    textMaxLengths,
    fileFields,
    lastSnapshot: null,
  };
  compiledGraphCache.set(definition, graph);
  return graph;
}

function reachableNodes(
  graph: CompiledFormGraph,
  seeds: Iterable<string>,
): Set<string> {
  const reached = new Set<string>();
  const queue: string[] = [];
  for (const seed of seeds) {
    if (!reached.has(seed)) {
      reached.add(seed);
      queue.push(seed);
    }
  }
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const nextList = graph.dependents.get(curr);
    if (!nextList) continue;
    for (const next of nextList) {
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  return reached;
}

function sameAnswerValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameAnswerValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (
    a !== null &&
    b !== null &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const aRec = a as Record<string, unknown>;
    const bRec = b as Record<string, unknown>;
    const aKeys = Object.keys(aRec);
    const bKeys = Object.keys(bRec);
    if (aKeys.length !== bKeys.length) return false;
    for (const k of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(bRec, k)) return false;
      if (!sameAnswerValue(ownEntry(aRec, k), ownEntry(bRec, k))) return false;
    }
    return true;
  }
  return false;
}

function cloneRecord<T>(src: Readonly<Record<string, T>>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(src)) {
    setOwnEntry(out, key, src[key]!);
  }
  return out;
}

function cloneRecordArrayMap<T>(
  src: Readonly<Record<string, readonly Readonly<Record<string, T>>[]>>,
): Record<string, Record<string, T>[]> {
  const out: Record<string, Record<string, T>[]> = {};
  for (const key of Object.keys(src)) {
    setOwnEntry(
      out,
      key,
      src[key]!.map((row) => cloneRecord(row)),
    );
  }
  return out;
}

function decimalToStoredValue(d: ExactDecimal): number | string {
  const formatted = formatDecimal(d);
  const asNum = Number(formatted);
  if (Number.isFinite(asNum)) {
    const roundTripped = parseDecimal(asNum);
    if (roundTripped && compareDecimals(roundTripped, d) === 0) {
      return Object.is(asNum, -0) ? 0 : asNum;
    }
  }
  return formatted;
}

function finalizeCalculatedValue(
  item: FormItem,
  val: EvalValue,
): { decimal: ExactDecimal; stored: number | string } | null {
  if (val.kind !== 'decimal') return null;
  if (item.dataType === 'integer') {
    const rounded = roundDecimal(val.value, 0);
    if (!rounded) return null;
    const intVal = decimalToSafeInteger(rounded);
    if (intVal === null) return null;
    return { decimal: rounded, stored: intVal };
  }
  if (item.dataType === 'decimal') {
    let d: ExactDecimal | null = val.value;
    if (item.decimals !== undefined) {
      d = roundDecimal(d, item.decimals);
      if (!d) return null;
    }
    const formatted = formatDecimal(d);
    const checked = parseDecimalString(formatted);
    if (!checked) return null;
    return { decimal: checked, stored: decimalToStoredValue(checked) };
  }
  return null;
}

function parseResolveLeafValue(
  item: FormItem,
  raw: unknown,
): { envVal: EvalValue; storedVal: unknown; ok: boolean } {
  switch (item.type) {
    case 'text':
      if (typeof raw !== 'string' || raw.includes('\0')) {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return { envVal: textValue(raw), storedVal: raw, ok: true };
    case 'integer':
    case 'scale': {
      const n = parseStrictInteger(raw);
      if (n === null) {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return {
        envVal: decimalValue(normalizeDecimal({ coeff: BigInt(n), exp: 0 })),
        storedVal: n,
        ok: true,
      };
    }
    case 'decimal': {
      const d = parseDecimal(raw);
      if (!d) {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return {
        envVal: decimalValue(d),
        storedVal: decimalToStoredValue(d),
        ok: true,
      };
    }
    case 'date':
      if (!isValidDateString(raw)) {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return { envVal: dateValue(raw), storedVal: raw, ok: true };
    case 'time':
      if (!isValidTimeString(raw)) {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return { envVal: timeValue(raw), storedVal: raw, ok: true };
    case 'datetime': {
      const nanos = parseDateTimeNanos(raw);
      if (nanos === null || typeof raw !== 'string') {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return { envVal: dateTimeValue(raw, nanos), storedVal: raw, ok: true };
    }
    case 'boolean':
      if (typeof raw !== 'boolean') {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return { envVal: boolValue(raw), storedVal: raw, ok: true };
    case 'choice':
      if (typeof raw !== 'string') {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return { envVal: textValue(raw), storedVal: raw, ok: true };
    case 'choices': {
      if (!Array.isArray(raw)) {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      const out: string[] = [];
      for (const elem of raw) {
        if (typeof elem !== 'string') {
          return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
        }
        out.push(elem);
      }
      return { envVal: choicesValue(out), storedVal: out, ok: true };
    }
    case 'imageMarks': {
      const parsed = parseImageMarks(raw, item.imageMarks);
      if (!parsed.ok) {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return {
        envVal: imageMarksValue(parsed.marks.length),
        storedVal: parsed.marks,
        ok: true,
      };
    }
    case 'file': {
      // An entry without its details stays, so a missing file never reads as
      // an empty field.
      const files = parseFileValues(raw);
      if (!files) {
        return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
      }
      return { envVal: filesValue(files.length), storedVal: files, ok: true };
    }
    default:
      return { envVal: EMPTY_VALUE, storedVal: undefined, ok: false };
  }
}

function extractRepeatRecords(
  raw: unknown,
  budget: ExpressionBudget,
): Record<string, unknown>[] | null {
  if (!Array.isArray(raw)) return null;
  budget.charge(raw.length);
  const out: Record<string, unknown>[] = [];
  for (const elem of raw) {
    if (elem === null || typeof elem !== 'object' || Array.isArray(elem)) {
      return null;
    }
    out.push(elem as Record<string, unknown>);
  }
  return out;
}

function resolveFormInternal(
  definition: FormDefinition,
  values: FormValues,
  options?: ResolveFormOptions,
): { resolution: FormResolution; env: EvalEnv; graph: CompiledFormGraph } {
  const graph = compileFormGraph(definition);
  const budget = options?.budget ?? new ExpressionBudget(MAX_EXPRESSION_WORK);
  const onEvaluate = options?.onEvaluate;

  const evalExpr = (sourceId: string, expr: Expr, env: EvalEnv): EvalValue => {
    onEvaluate?.(sourceId);
    return evaluate(expr, env, budget);
  };

  let reached: Set<string> | null = null;
  let visiblePages: Record<string, boolean>;
  let visible: Record<string, boolean>;
  let required: Record<string, boolean>;
  let calculated: Record<string, ExactDecimal>;
  let calculatedText: Record<string, string>;
  let stored: Record<string, unknown>;
  let fired: Record<string, boolean>;
  let instanceVisible: Record<string, Record<string, boolean>[]>;
  let instanceRequired: Record<string, Record<string, boolean>[]>;
  let envAnswers: Record<string, EvalValue>;
  let envRepeats: Record<string, Record<string, EvalValue>[]>;
  let repeatRawRecords: Record<string, Record<string, unknown>[]>;
  let repeatStoredRecords: Record<string, Record<string, unknown>[]>;

  if (options?.changedKey && graph.lastSnapshot) {
    const prev = graph.lastSnapshot;
    const dirtySeeds = new Set<string>([options.changedKey]);
    const allKeys = new Set([
      ...Object.keys(prev.inputValues),
      ...Object.keys(values),
    ]);
    for (const k of allKeys) {
      if (k === options.changedKey) continue;
      if (
        !sameAnswerValue(ownEntry(prev.inputValues, k), ownEntry(values, k))
      ) {
        dirtySeeds.add(k);
      }
    }
    reached = reachableNodes(graph, dirtySeeds);

    visiblePages = cloneRecord(prev.visiblePages);
    visible = cloneRecord(prev.visible);
    required = cloneRecord(prev.required);
    calculated = cloneRecord(prev.calculated);
    calculatedText = cloneRecord(prev.calculatedText);
    stored = cloneRecord(prev.stored);
    fired = cloneRecord(prev.fired);
    instanceVisible = cloneRecordArrayMap(prev.instanceVisible);
    instanceRequired = cloneRecordArrayMap(prev.instanceRequired);
    envAnswers = cloneRecord(prev.envAnswers);
    envRepeats = cloneRecordArrayMap(prev.envRepeats);
    repeatRawRecords = cloneRecordArrayMap(prev.repeatRawRecords);
    repeatStoredRecords = cloneRecordArrayMap(prev.repeatStoredRecords);
  } else {
    visiblePages = {};
    visible = {};
    required = {};
    calculated = {};
    calculatedText = {};
    stored = {};
    fired = {};
    instanceVisible = {};
    instanceRequired = {};
    envAnswers = {};
    envRepeats = {};
    repeatRawRecords = {};
    repeatStoredRecords = {};
  }

  const env: EvalEnv = {
    answers: envAnswers,
    repeats: envRepeats,
    textMaxLengths: graph.textMaxLengths,
    fileFields: graph.fileFields,
  };

  const isParentVisible = (node: ResolveNode): boolean => {
    if (node.parentNode === '') return true;
    const pNode = graph.nodes.get(node.parentNode);
    if (!pNode) return true;
    if (pNode.kind === 'page') {
      return ownEntry(visiblePages, pNode.pageKey) === true;
    }
    return ownEntry(visible, pNode.item!.key) === true;
  };

  for (const id of graph.evalOrder) {
    if (reached !== null && !reached.has(id)) continue;
    const node = graph.nodes.get(id);
    if (!node) continue;

    if (node.kind === 'page') {
      let vis = true;
      const srcId = pageVisibleSourceId(node.pageKey);
      if (node.visibleExpr) {
        const val = evalExpr(srcId, node.visibleExpr, env);
        vis = val.kind === 'boolean' && val.value;
        setOwnEntry(fired, srcId, vis);
      } else {
        deleteOwnEntry(fired, srcId);
      }
      setOwnEntry(visiblePages, node.pageKey, vis);
      continue;
    }

    const item = node.item!;

    // Item inside a repeat group: evaluate per instance.
    if (node.repeatGroup !== '') {
      const rgKey = node.repeatGroup;
      if (ownEntry(visible, rgKey) !== true) {
        setOwnEntry(visible, item.key, false);
        setOwnEntry(required, item.key, false);
        deleteOwnEntry(fired, itemVisibleSourceId(item.key));
        deleteOwnEntry(fired, itemRequiredSourceId(item.key));
        continue;
      }

      const rawRecs = ownEntry(repeatRawRecords, rgKey) ?? [];
      if (rawRecs.length === 0) {
        const pVis = isParentVisible(node);
        let vis = pVis;
        if (pVis && node.visibleExpr) {
          const srcId = itemVisibleSourceId(item.key);
          const val = evalExpr(srcId, node.visibleExpr, env);
          vis = val.kind === 'boolean' && val.value;
          setOwnEntry(fired, srcId, vis);
        } else {
          deleteOwnEntry(fired, itemVisibleSourceId(item.key));
        }
        deleteOwnEntry(fired, itemRequiredSourceId(item.key));
        setOwnEntry(visible, item.key, vis);
        setOwnEntry(required, item.key, false);
        continue;
      }

      let anyVis = false;
      let anyReq = false;
      deleteOwnEntry(fired, itemVisibleSourceId(item.key));
      deleteOwnEntry(fired, itemRequiredSourceId(item.key));
      const rgEnvRows = ownEntry(envRepeats, rgKey)!;
      const rgVisRows = ownEntry(instanceVisible, rgKey)!;
      const rgReqRows = ownEntry(instanceRequired, rgKey)!;
      const rgStoredRows = ownEntry(repeatStoredRecords, rgKey)!;

      for (let idx = 0; idx < rawRecs.length; idx++) {
        budget.charge(1);
        const rec = rawRecs[idx]!;
        const instEnv: EvalEnv = {
          answers: envAnswers,
          repeats: envRepeats,
          repeatGroup: rgKey,
          instance: rgEnvRows[idx],
          textMaxLengths: env.textMaxLengths,
          fileFields: env.fileFields,
        };

        let pVis = true;
        if (node.parentNode !== rgKey) {
          const pNode = graph.nodes.get(node.parentNode);
          if (pNode && pNode.repeatGroup === rgKey && pNode.item) {
            pVis = ownEntry(rgVisRows[idx], pNode.item.key) === true;
          }
        }
        let vis = pVis;
        if (pVis && node.visibleExpr) {
          const srcId = itemVisibleSourceId(item.key);
          const val = evalExpr(srcId, node.visibleExpr, instEnv);
          vis = val.kind === 'boolean' && val.value;
          setOwnEntry(fired, srcId, ownEntry(fired, srcId) === true || vis);
        }
        setOwnEntry(rgVisRows[idx]!, item.key, vis);

        if (!vis) {
          setOwnEntry(rgReqRows[idx]!, item.key, false);
          deleteOwnEntry(rgEnvRows[idx]!, item.key);
          deleteOwnEntry(rgStoredRows[idx]!, item.key);
          continue;
        }
        anyVis = true;

        if (item.type === 'group') {
          setOwnEntry(rgReqRows[idx]!, item.key, false);
          continue;
        }

        let req = Boolean(item.required);
        if (node.requiredExpr) {
          const srcId = itemRequiredSourceId(item.key);
          const val = evalExpr(srcId, node.requiredExpr, instEnv);
          const condReq = val.kind === 'boolean' && val.value;
          setOwnEntry(fired, srcId, ownEntry(fired, srcId) === true || condReq);
          req = req || condReq;
        }
        setOwnEntry(rgReqRows[idx]!, item.key, req);
        if (req) anyReq = true;

        const rawVal = ownEntry(rec, item.key);
        if (rawVal !== undefined && rawVal !== null) {
          const parsed = parseResolveLeafValue(item, rawVal);
          if (parsed.ok) {
            setOwnEntry(rgEnvRows[idx]!, item.key, parsed.envVal);
            if (parsed.storedVal !== undefined) {
              setOwnEntry(rgStoredRows[idx]!, item.key, parsed.storedVal);
            } else {
              deleteOwnEntry(rgStoredRows[idx]!, item.key);
            }
          } else {
            deleteOwnEntry(rgEnvRows[idx]!, item.key);
            deleteOwnEntry(rgStoredRows[idx]!, item.key);
          }
        } else {
          deleteOwnEntry(rgEnvRows[idx]!, item.key);
          deleteOwnEntry(rgStoredRows[idx]!, item.key);
        }
      }

      setOwnEntry(visible, item.key, anyVis);
      setOwnEntry(required, item.key, anyReq);
      continue;
    }

    // Top-level item (page-level or inside non-repeat section groups).
    const pVis = isParentVisible(node);
    let vis = pVis;
    if (pVis && node.visibleExpr) {
      const srcId = itemVisibleSourceId(item.key);
      const val = evalExpr(srcId, node.visibleExpr, env);
      vis = val.kind === 'boolean' && val.value;
      setOwnEntry(fired, srcId, vis);
    } else {
      deleteOwnEntry(fired, itemVisibleSourceId(item.key));
    }
    setOwnEntry(visible, item.key, vis);

    if (!vis) {
      setOwnEntry(required, item.key, false);
      deleteOwnEntry(fired, itemRequiredSourceId(item.key));
      deleteOwnEntry(fired, itemCalculatedSourceId(item.key));
      deleteOwnEntry(calculated, item.key);
      deleteOwnEntry(calculatedText, item.key);
      deleteOwnEntry(stored, item.key);
      if (item.type === 'group' && item.repeat) {
        deleteOwnEntry(envRepeats, item.key);
        deleteOwnEntry(repeatRawRecords, item.key);
        deleteOwnEntry(repeatStoredRecords, item.key);
        deleteOwnEntry(instanceVisible, item.key);
        deleteOwnEntry(instanceRequired, item.key);
      } else if (item.type !== 'group') {
        setOwnEntry(envAnswers, item.key, EMPTY_VALUE);
      }
      continue;
    }

    // Non-repeat section group.
    if (item.type === 'group' && !item.repeat) {
      setOwnEntry(required, item.key, false);
      continue;
    }

    // Repeat group.
    if (item.type === 'group' && item.repeat) {
      let req = Boolean(item.required);
      if (node.requiredExpr) {
        const srcId = itemRequiredSourceId(item.key);
        const val = evalExpr(srcId, node.requiredExpr, env);
        const condReq = val.kind === 'boolean' && val.value;
        setOwnEntry(fired, srcId, condReq);
        req = req || condReq;
      } else {
        deleteOwnEntry(fired, itemRequiredSourceId(item.key));
      }
      setOwnEntry(required, item.key, req);

      const rawRecs = extractRepeatRecords(ownEntry(values, item.key), budget);
      if (rawRecs !== null) {
        budget.charge(rawRecs.length);
        setOwnEntry(repeatRawRecords, item.key, rawRecs);
        setOwnEntry(
          envRepeats,
          item.key,
          rawRecs.map(() => ({})),
        );
        setOwnEntry(
          instanceVisible,
          item.key,
          rawRecs.map(() => ({})),
        );
        setOwnEntry(
          instanceRequired,
          item.key,
          rawRecs.map(() => ({})),
        );
        setOwnEntry(
          repeatStoredRecords,
          item.key,
          rawRecs.map(() => ({})),
        );
      } else {
        deleteOwnEntry(repeatRawRecords, item.key);
        deleteOwnEntry(envRepeats, item.key);
        deleteOwnEntry(instanceVisible, item.key);
        deleteOwnEntry(instanceRequired, item.key);
        deleteOwnEntry(repeatStoredRecords, item.key);
        deleteOwnEntry(stored, item.key);
      }
      continue;
    }

    // Calculated item.
    if (item.type === 'calculated') {
      setOwnEntry(required, item.key, false);
      if (!node.calcExpr) {
        setOwnEntry(envAnswers, item.key, EMPTY_VALUE);
        deleteOwnEntry(calculated, item.key);
        deleteOwnEntry(calculatedText, item.key);
        deleteOwnEntry(stored, item.key);
        continue;
      }
      const srcId = itemCalculatedSourceId(item.key);
      const val = evalExpr(srcId, node.calcExpr, env);
      const finalized = finalizeCalculatedValue(item, val);
      setOwnEntry(fired, srcId, finalized !== null);
      if (!finalized) {
        setOwnEntry(envAnswers, item.key, EMPTY_VALUE);
        deleteOwnEntry(calculated, item.key);
        deleteOwnEntry(calculatedText, item.key);
        deleteOwnEntry(stored, item.key);
        continue;
      }
      setOwnEntry(envAnswers, item.key, decimalValue(finalized.decimal));
      setOwnEntry(calculated, item.key, finalized.decimal);
      setOwnEntry(calculatedText, item.key, formatDecimal(finalized.decimal));
      setOwnEntry(stored, item.key, finalized.stored);
      continue;
    }

    // Regular leaf item.
    let req = Boolean(item.required);
    if (node.requiredExpr) {
      const srcId = itemRequiredSourceId(item.key);
      const val = evalExpr(srcId, node.requiredExpr, env);
      const condReq = val.kind === 'boolean' && val.value;
      setOwnEntry(fired, srcId, condReq);
      req = req || condReq;
    } else {
      deleteOwnEntry(fired, itemRequiredSourceId(item.key));
    }
    setOwnEntry(required, item.key, req);

    const rawVal = ownEntry(values, item.key);
    if (rawVal === undefined || rawVal === null) {
      setOwnEntry(envAnswers, item.key, EMPTY_VALUE);
      deleteOwnEntry(stored, item.key);
      continue;
    }
    const parsed = parseResolveLeafValue(item, rawVal);
    if (!parsed.ok) {
      setOwnEntry(envAnswers, item.key, EMPTY_VALUE);
      deleteOwnEntry(stored, item.key);
      continue;
    }
    setOwnEntry(envAnswers, item.key, parsed.envVal);
    if (parsed.storedVal !== undefined) {
      setOwnEntry(stored, item.key, parsed.storedVal);
    } else {
      deleteOwnEntry(stored, item.key);
    }
  }

  // Materialize stored repeat-group slices after all child items have resolved.
  for (const rgKey of Object.keys(repeatStoredRecords)) {
    if (ownEntry(visible, rgKey) === true) {
      setOwnEntry(
        stored,
        rgKey,
        repeatStoredRecords[rgKey]!.map((row) => cloneRecord(row)),
      );
    } else {
      deleteOwnEntry(stored, rgKey);
    }
  }

  // Save snapshot for incremental changedKey calls on this definition.
  graph.lastSnapshot = {
    inputValues: cloneRecord(values),
    visiblePages: cloneRecord(visiblePages),
    visible: cloneRecord(visible),
    required: cloneRecord(required),
    calculated: cloneRecord(calculated),
    calculatedText: cloneRecord(calculatedText),
    stored: cloneRecord(stored),
    fired: cloneRecord(fired),
    instanceVisible: cloneRecordArrayMap(instanceVisible),
    instanceRequired: cloneRecordArrayMap(instanceRequired),
    envAnswers: cloneRecord(envAnswers),
    envRepeats: cloneRecordArrayMap(envRepeats),
    repeatRawRecords: cloneRecordArrayMap(repeatRawRecords),
    repeatStoredRecords: cloneRecordArrayMap(repeatStoredRecords),
  };

  const orderedVisiblePages: Record<string, boolean> = {};
  for (const page of definition.pages) {
    const pageVis = ownEntry(visiblePages, page.key);
    if (pageVis !== undefined) {
      setOwnEntry(orderedVisiblePages, page.key, pageVis);
    }
  }

  const visibleKeys: string[] = [];
  const requiredKeys: string[] = [];
  for (const id of graph.declOrder) {
    const node = graph.nodes.get(id);
    if (!node || node.kind !== 'item') continue;
    const key = node.item!.key;
    if (ownEntry(visible, key) === true) {
      visibleKeys.push(key);
    }
    if (ownEntry(required, key) === true) {
      requiredKeys.push(key);
    }
  }

  const resolution: FormResolution = {
    visiblePages: orderedVisiblePages,
    visible,
    required,
    visibleKeys,
    requiredKeys,
    calculated,
    calculatedText,
    stored,
    fired,
    instanceVisible,
    instanceRequired,
  };

  return { resolution, env, graph };
}

/**
 * Evaluate visibility, requiredness, calculated values and stored answers for
 * `definition` against `values`. The dependency graph is built once per
 * definition; passing `changedKey` re-evaluates only nodes reached from that key.
 */
export function resolveForm(
  definition: FormDefinition,
  values: FormValues,
  options?: ResolveFormOptions,
): FormResolution {
  return resolveFormInternal(definition, values, options).resolution;
}

export interface FormProgress {
  step: number;
  total: number;
  percent: number;
}

export interface FormProgressOptions {
  complete?: boolean;
}

/**
 * Compute 1-based step, visible page count, and floored completion percentage
 * over the currently visible pages. Reaches 100 % only when `options.complete`
 * is true.
 */
export function formProgress(
  resolution: Pick<FormResolution, 'visiblePages'>,
  pageKey: string,
  options?: FormProgressOptions,
): FormProgress {
  const visiblePageKeys: string[] = [];
  for (const key of Object.keys(resolution.visiblePages)) {
    if (ownEntry(resolution.visiblePages, key) === true) {
      visiblePageKeys.push(key);
    }
  }
  const total = visiblePageKeys.length;
  if (total === 0) {
    return { step: 0, total: 0, percent: options?.complete ? 100 : 0 };
  }
  if (options?.complete) {
    return { step: total, total, percent: 100 };
  }
  const index = visiblePageKeys.indexOf(pageKey);
  const step = (index >= 0 ? index : 0) + 1;
  return {
    step,
    total,
    percent: Math.min(99, Math.floor((100 * step) / total)),
  };
}

export interface ReceiptPartsOptions {
  budget?: ExpressionBudget;
}

function recordReceiptTextMaxLength(
  dst: Record<string, number>,
  item: FormItem,
): void {
  if (
    item.type !== 'text' ||
    item.key === '' ||
    item.max === undefined ||
    item.max === null
  ) {
    return;
  }
  const maxVal = parseStrictInteger(item.max);
  if (maxVal !== null && maxVal >= 0) {
    setOwnEntry(dst, item.key, Math.min(maxVal, MAX_MATCH_INPUT_RUNES));
  }
}

function parseStoredCalculatedForReceipt(
  item: FormItem,
  raw: unknown,
): EvalValue {
  if (item.dataType === 'integer') {
    const n = parseStrictInteger(raw);
    if (n !== null) {
      return decimalValue(normalizeDecimal({ coeff: BigInt(n), exp: 0 }));
    }
    return EMPTY_VALUE;
  }
  if (item.dataType === 'decimal') {
    const d = parseDecimal(raw);
    if (d) return decimalValue(d);
    return EMPTY_VALUE;
  }
  return EMPTY_VALUE;
}

function buildReceiptEnv(
  definition: FormDefinition,
  stored: Readonly<FormValues>,
): EvalEnv {
  const answers: Record<string, EvalValue> = {};
  const repeats: Record<string, Record<string, EvalValue>[]> = {};
  const textMaxLengths: Record<string, number> = {};
  const fileFields = new Set<string>();

  const visit = (items: readonly FormItem[]): void => {
    for (const item of items) {
      if (item.type === 'group') {
        if (!item.repeat) {
          visit(item.items ?? []);
          continue;
        }
        if (item.key === '') continue;
        const leaves = collectLeafItems(item.items ?? []);
        for (const leaf of leaves) {
          recordReceiptTextMaxLength(textMaxLengths, leaf);
          if (leaf.type === 'file') fileFields.add(leaf.key);
        }
        const rawGroup = ownEntry(stored, item.key);
        if (!Array.isArray(rawGroup) || rawGroup.length === 0) continue;
        const envInsts: Record<string, EvalValue>[] = [];
        let valid = true;
        for (const elem of rawGroup) {
          if (elem === null || typeof elem !== 'object' || Array.isArray(elem)) {
            valid = false;
            break;
          }
          const rec = elem as Record<string, unknown>;
          const inst: Record<string, EvalValue> = {};
          for (const leaf of leaves) {
            const rawVal = ownEntry(rec, leaf.key);
            if (rawVal === undefined || rawVal === null) continue;
            const parsed = parseResolveLeafValue(leaf, rawVal);
            if (parsed.ok) {
              setOwnEntry(inst, leaf.key, parsed.envVal);
            }
          }
          envInsts.push(inst);
        }
        if (valid) {
          setOwnEntry(repeats, item.key, envInsts);
        }
        continue;
      }

      if (item.key === '') continue;
      recordReceiptTextMaxLength(textMaxLengths, item);
      if (item.type === 'file') fileFields.add(item.key);

      const rawVal = ownEntry(stored, item.key);
      if (rawVal === undefined || rawVal === null) {
        setOwnEntry(answers, item.key, EMPTY_VALUE);
        continue;
      }
      if (item.type === 'calculated') {
        setOwnEntry(
          answers,
          item.key,
          parseStoredCalculatedForReceipt(item, rawVal),
        );
        continue;
      }
      const parsed = parseResolveLeafValue(item, rawVal);
      setOwnEntry(answers, item.key, parsed.ok ? parsed.envVal : EMPTY_VALUE);
    }
  };

  for (const page of definition.pages) {
    visit(page.items);
  }
  return { answers, repeats, textMaxLengths, fileFields };
}

/**
 * Evaluate `definition.receipt` parts against `resolution.stored` (where
 * hidden items are absent and therefore read as empty) and return matching
 * receipt parts in definition order.
 */
export function receiptParts(
  definition: FormDefinition,
  resolution: FormResolution,
  options?: ReceiptPartsOptions,
): FormReceiptPart[] {
  const parts = definition.receipt?.parts;
  if (!parts || parts.length === 0) return [];

  const budget = options?.budget ?? new ExpressionBudget(MAX_EXPRESSION_WORK);
  const env = buildReceiptEnv(definition, resolution.stored);
  const matched: FormReceiptPart[] = [];

  for (const part of parts) {
    if (part.visibleWhen === undefined || part.visibleWhen === null) {
      matched.push(part);
      continue;
    }
    const parsed = parseExpression(part.visibleWhen);
    const val = evaluate(parsed, env, budget);
    if (val.kind === 'boolean' && val.value) {
      matched.push(part);
    }
  }
  return matched;
}

// Whole-form answer validation (single owner of `required`)

export interface ValidateAnswersOptions extends ResolveFormOptions {
  pageKey?: string;
  incomplete?: IncompleteInput;
}

type RuleOutcome = 'inactive' | 'passed' | 'failed';

function isAnswerEmpty(
  item: FormItem,
  raw: unknown,
  required: boolean,
): boolean {
  if (raw === undefined || raw === null) return true;
  if (item.type === 'text') {
    if (typeof raw !== 'string') return false;
    if (raw === '') return true;
    return required && !hasNonWhitespace(raw);
  }
  if (
    item.type === 'choices' ||
    item.type === 'imageMarks' ||
    item.type === 'file'
  ) {
    return Array.isArray(raw) && raw.length === 0;
  }
  return false;
}

function evaluateItemRules(
  item: FormItem,
  compiledRules: readonly CompiledRule[],
  env: EvalEnv,
  budget: ExpressionBudget,
  instance: number | undefined,
  onlyConditional: boolean,
  outcomes: Map<string, RuleOutcome> | undefined,
): FormFieldError | null {
  let firstError: FormFieldError | null = null;
  const rules = item.rules ?? [];
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    const compiled = compiledRules[i];
    const hasWhen = rule.when !== undefined && rule.when !== null;

    let active = !onlyConditional || hasWhen;
    if (active && hasWhen) {
      const whenExpr = compiled?.whenExpr ?? parseExpression(rule.when);
      const whenVal = evaluate(whenExpr, env, budget);
      active = whenVal.kind === 'boolean' && whenVal.value;
    }

    let outcome: RuleOutcome = 'inactive';
    if (active) {
      const validExpr =
        compiled?.validWhenExpr ?? parseExpression(rule.validWhen);
      const validVal = evaluate(validExpr, env, budget);
      outcome =
        validVal.kind === 'boolean' && validVal.value ? 'passed' : 'failed';
    }
    if (outcomes) {
      const source = itemRuleSourceId(item.key, rule.key);
      const previous = outcomes.get(source);
      if (
        previous === undefined ||
        previous === 'inactive' ||
        outcome === 'failed'
      ) {
        outcomes.set(source, outcome);
      }
    }

    if (outcome === 'failed' && !firstError) {
      firstError = {
        key: item.key,
        code: 'rule_failed',
        ruleKey: rule.key,
      };
      if (instance !== undefined) firstError.instance = instance;
      if (!outcomes) return firstError;
    }
  }
  return firstError;
}

function answerFileSite(key: string, instance: number | undefined): string {
  return instance === undefined ? key : `${key}\0${instance}`;
}

/** Visit every visible file field of the answer, once for each repeat row. */
function visitVisibleFileFields(
  definition: FormDefinition,
  values: FormValues,
  resolution: FormResolution,
  onField: (
    item: FormItem,
    files: readonly FormFileValue[],
    instance?: number,
  ) => void,
): void {
  const check = (item: FormItem, raw: unknown, instance?: number): void => {
    if (item.type !== 'file') return;
    const files = parseFileValues(raw);
    if (files && files.length > 0) onField(item, files, instance);
  };

  const visit = (items: readonly FormItem[]): void => {
    for (const item of items) {
      if (ownEntry(resolution.visible, item.key) !== true) continue;
      if (item.type !== 'group') {
        check(item, ownEntry(values, item.key));
        continue;
      }
      if (!item.repeat) {
        visit(item.items ?? []);
        continue;
      }
      const rows = ownEntry(values, item.key);
      if (!Array.isArray(rows)) continue;
      const leaves = collectLeafItems(item.items ?? []);
      const rowVisible = ownEntry(resolution.instanceVisible, item.key) ?? [];
      for (let idx = 0; idx < rowVisible.length; idx++) {
        const row = rows[idx] as Record<string, unknown>;
        for (const leaf of leaves) {
          if (ownEntry(rowVisible[idx], leaf.key) === true) {
            check(leaf, ownEntry(row, leaf.key), idx);
          }
        }
      }
    }
  };
  for (const page of definition.pages) {
    if (ownEntry(resolution.visiblePages, page.key) === true) visit(page.items);
  }
}

/** Number and bytes of all visible files of the answer. */
export function answerFileTotals(
  definition: FormDefinition,
  values: FormValues,
  resolution: FormResolution,
): Pick<FormFileCounts, 'answer' | 'answerBytes'> {
  const totals = { answer: 0, answerBytes: 0 };
  visitVisibleFileFields(definition, values, resolution, (_item, files) => {
    totals.answer += files.length;
    for (const file of files) totals.answerBytes += file.size ?? 0;
  });
  return totals;
}

/**
 * Find the errors that need all visible files of the answer: the value that
 * passes MAX_ANSWER_FILE_BYTES or MAX_ANSWER_FILES, and a file that an earlier
 * value already holds.
 */
function checkAnswerFiles(
  definition: FormDefinition,
  values: FormValues,
  resolution: FormResolution,
): Map<string, FormFieldError> {
  const found = new Map<string, FormFieldError>();
  const seen = new Set<string>();
  let totalBytes = 0;
  let totalCount = 0;

  visitVisibleFileFields(
    definition,
    values,
    resolution,
    (item, files, instance) => {
      const bytesFit = totalBytes <= MAX_ANSWER_FILE_BYTES;
      const countFits = totalCount <= MAX_ANSWER_FILES;
      totalCount += files.length;
      for (const file of files) {
        // Once over the limit the sum no longer matters.
        if (totalBytes <= MAX_ANSWER_FILE_BYTES) totalBytes += file.size ?? 0;
      }
      const missing = missingFileIds(files, seen);

      const error: FormFieldError = { key: item.key, code: 'file_missing' };
      if (instance !== undefined) error.instance = instance;
      if (bytesFit && totalBytes > MAX_ANSWER_FILE_BYTES) {
        error.code = 'file_too_large';
        error.limit = MAX_ANSWER_FILE_BYTES;
      } else if (countFits && totalCount > MAX_ANSWER_FILES) {
        error.code = 'file_too_many';
        error.limit = MAX_ANSWER_FILES;
      } else if (missing.length > 0) {
        error.fileIds = missing;
      } else {
        return;
      }
      found.set(answerFileSite(item.key, instance), error);
    },
  );
  return found;
}

function validateLeafAnswer(
  item: FormItem,
  compiledRules: readonly CompiledRule[],
  raw: unknown,
  required: boolean,
  env: EvalEnv,
  budget: ExpressionBudget,
  instance: number | undefined,
  outcomes: Map<string, RuleOutcome> | undefined,
  fileErrors: ReadonlyMap<string, FormFieldError> | undefined,
  incomplete?: IncompleteInput,
): FormFieldError | null {
  if (!incomplete?.(item) && isAnswerEmpty(item, raw, required)) {
    if (required) {
      const err: FormFieldError = { key: item.key, code: 'required' };
      if (instance !== undefined) err.instance = instance;
      return err;
    }
    return evaluateItemRules(
      item,
      compiledRules,
      env,
      budget,
      instance,
      true,
      outcomes,
    );
  }

  const fileError = fileErrors?.get(answerFileSite(item.key, instance));
  if (fileError) return fileError;

  const itemErr = validateItem(item, raw, incomplete);
  if (itemErr) {
    const err: FormFieldError = { key: item.key, code: itemErr.code };
    if (instance !== undefined) err.instance = instance;
    if (itemErr.numberReason !== undefined) err.numberReason = itemErr.numberReason;
    if (itemErr.limit !== undefined) err.limit = itemErr.limit;
    if (itemErr.limitMax !== undefined) err.limitMax = itemErr.limitMax;
    if (itemErr.fileIds !== undefined) err.fileIds = itemErr.fileIds;
    return err;
  }

  if (item.type === 'text' && typeof raw === 'string') {
    if (item.format && !checkFormat(item.format, raw)) {
      const err: FormFieldError = {
        key: item.key,
        code: 'invalid_format',
        limit: item.format,
      };
      if (instance !== undefined) err.instance = instance;
      return err;
    }
    if (item.pattern && !matchRegexWithBudget(item.pattern, raw, budget)) {
      const err: FormFieldError = {
        key: item.key,
        code: 'pattern_mismatch',
      };
      if (instance !== undefined) err.instance = instance;
      return err;
    }
  }

  return evaluateItemRules(
    item,
    compiledRules,
    env,
    budget,
    instance,
    false,
    outcomes,
  );
}

function validateRepeatGroupAnswers(
  item: FormItem,
  raw: unknown,
  resolution: FormResolution,
  env: EvalEnv,
  graph: CompiledFormGraph,
  budget: ExpressionBudget,
  outcomes: Map<string, RuleOutcome> | undefined,
  fileErrors: ReadonlyMap<string, FormFieldError> | undefined,
  incomplete?: IncompleteInput,
): FormFieldError[] {
  const repeat = item.repeat!;
  let minRequired = repeat.min;
  if (ownEntry(resolution.required, item.key) === true && minRequired < 1) {
    minRequired = 1;
  }

  if (raw === undefined || raw === null) {
    if (minRequired > 0) {
      return [{ key: item.key, code: 'min_instances', limit: minRequired }];
    }
    return [];
  }

  if (!Array.isArray(raw)) {
    return [{ key: item.key, code: 'invalid_type' }];
  }

  budget.charge(raw.length);
  const records: Record<string, unknown>[] = [];
  for (const elem of raw) {
    if (elem === null || typeof elem !== 'object' || Array.isArray(elem)) {
      return [{ key: item.key, code: 'invalid_instance' }];
    }
    records.push(elem as Record<string, unknown>);
  }

  const errs: FormFieldError[] = [];
  if (records.length < minRequired) {
    errs.push({ key: item.key, code: 'min_instances', limit: minRequired });
  } else if (records.length > repeat.max) {
    errs.push({ key: item.key, code: 'max_instances', limit: repeat.max });
  }

  const leaves = collectLeafItems(item.items ?? []);
  const allowedKeys = new Set(leaves.map((leaf) => leaf.key));
  const instVis = ownEntry(resolution.instanceVisible, item.key) ?? [];
  const instReq = ownEntry(resolution.instanceRequired, item.key) ?? [];
  const instEnvRows = ownEntry(env.repeats, item.key) ?? [];

  for (let idx = 0; idx < records.length; idx++) {
    budget.charge(1);
    const rec = records[idx]!;

    let unknownKey = false;
    for (const k of Object.keys(rec)) {
      if (!allowedKeys.has(k)) {
        unknownKey = true;
        break;
      }
    }
    if (unknownKey) {
      errs.push({ key: item.key, instance: idx, code: 'invalid_instance' });
      continue;
    }

    const instEnv: EvalEnv = {
      answers: env.answers,
      repeats: env.repeats,
      repeatGroup: item.key,
      instance: instEnvRows[idx],
      textMaxLengths: env.textMaxLengths,
      fileFields: env.fileFields,
    };

    for (const leaf of leaves) {
      if (idx < instVis.length && ownEntry(instVis[idx], leaf.key) !== true) {
        continue;
      }
      const required =
        idx < instReq.length
          ? ownEntry(instReq[idx], leaf.key) === true
          : Boolean(leaf.required);
      const compiledRules = graph.nodes.get(leaf.key)?.compiledRules ?? [];
      const fe = validateLeafAnswer(
        leaf,
        compiledRules,
        ownEntry(rec, leaf.key),
        required,
        instEnv,
        budget,
        idx,
        outcomes,
        fileErrors,
        incomplete && ((child) => incomplete(child, item, idx)),
      );
      if (fe) errs.push(fe);
    }
  }

  return errs;
}

/**
 * Resolve `definition` against `values` and validate every visible field across
 * all visible pages (or only `options.pageKey` when given). Hidden fields never
 * produce errors.
 */
export function validateAnswers(
  definition: FormDefinition,
  values: FormValues,
  options?: ValidateAnswersOptions,
): FormFieldError[] {
  return validateAnswersInternal(definition, values, options).fieldErrors;
}

/**
 * Inspect each eligible logical rule using the same scoped answers as validation.
 * A repeat rule reports failure if any visible instance fails it.
 */
export function inspectAnswers(
  definition: FormDefinition,
  values: FormValues,
  options?: ValidateAnswersOptions,
) {
  const ruleOutcomes = new Map<string, RuleOutcome>();
  const checks = validateAnswersInternal(
    definition,
    values,
    options,
    ruleOutcomes,
  );
  return { ...checks, ruleOutcomes };
}

function validateAnswersInternal(
  definition: FormDefinition,
  values: FormValues,
  options?: ValidateAnswersOptions,
  outcomes?: Map<string, RuleOutcome>,
): { resolution: FormResolution; fieldErrors: FormFieldError[] } {
  const budget = options?.budget ?? new ExpressionBudget(MAX_EXPRESSION_WORK);
  const { resolution, env, graph } = resolveFormInternal(definition, values, {
    changedKey: options?.changedKey,
    onEvaluate: options?.onEvaluate,
    budget,
  });

  const fieldErrors: FormFieldError[] = [];
  const fileErrors =
    graph.fileFields.size > 0
      ? checkAnswerFiles(definition, values, resolution)
      : undefined;

  const validateItems = (items: readonly FormItem[]): void => {
    for (const item of items) {
      if (ownEntry(resolution.visible, item.key) !== true) continue;

      if (item.type === 'group') {
        if (!item.repeat) {
          validateItems(item.items ?? []);
          continue;
        }
        fieldErrors.push(
          ...validateRepeatGroupAnswers(
            item,
            ownEntry(values, item.key),
            resolution,
            env,
            graph,
            budget,
            outcomes,
            fileErrors,
            options?.incomplete,
          ),
        );
        continue;
      }

      if (item.type === 'calculated' || item.type === 'part') continue;

      const compiledRules = graph.nodes.get(item.key)?.compiledRules ?? [];
      const fe = validateLeafAnswer(
        item,
        compiledRules,
        ownEntry(values, item.key),
        ownEntry(resolution.required, item.key) === true,
        env,
        budget,
        undefined,
        outcomes,
        fileErrors,
        options?.incomplete,
      );
      if (fe) fieldErrors.push(fe);
    }
  };

  for (const page of definition.pages) {
    if (options?.pageKey !== undefined && page.key !== options.pageKey) {
      continue;
    }
    if (ownEntry(resolution.visiblePages, page.key) !== true) continue;
    validateItems(page.items);
  }

  return { resolution, fieldErrors };
}

/**
 * Group flat `validateAnswers` field errors into the per-item map consumed by
 * `FormRenderer` and `FormFieldItem`, nesting repeat-instance child errors
 * under their repeat group's `instanceErrors`.
 */
export function fieldErrorsToMap(
  definition: FormDefinition,
  fieldErrors: readonly FormFieldError[],
): Record<string, FormValidationError> {
  const graph = compileFormGraph(definition);
  const map: Record<string, FormValidationError> = {};

  for (const fe of fieldErrors) {
    if (fe.instance !== undefined) {
      const parentGroup = graph.repeatGroupOfChild.get(fe.key);
      if (parentGroup) {
        let existing = ownEntry(map, parentGroup);
        if (!existing) {
          existing = { code: 'invalid_instance', instanceErrors: {} };
          setOwnEntry(map, parentGroup, existing);
        }
        const instMap = existing.instanceErrors ?? {};
        existing.instanceErrors = instMap;
        const row = instMap[fe.instance] ?? {};
        instMap[fe.instance] = row;
        if (!ownEntry(row, fe.key)) {
          const entry: FormValidationError = { code: fe.code };
          if (fe.numberReason !== undefined) entry.numberReason = fe.numberReason;
          if (fe.limit !== undefined) entry.limit = fe.limit;
          if (fe.limitMax !== undefined) entry.limitMax = fe.limitMax;
          if (fe.ruleKey !== undefined) entry.ruleKey = fe.ruleKey;
          if (fe.fileIds !== undefined) entry.fileIds = fe.fileIds;
          setOwnEntry(row, fe.key, entry);
        }
        continue;
      }
    }

    if (!ownEntry(map, fe.key)) {
      const entry: FormValidationError = { code: fe.code };
      if (fe.numberReason !== undefined) entry.numberReason = fe.numberReason;
      if (fe.limit !== undefined) entry.limit = fe.limit;
      if (fe.limitMax !== undefined) entry.limitMax = fe.limitMax;
      if (fe.ruleKey !== undefined) entry.ruleKey = fe.ruleKey;
      if (fe.fileIds !== undefined) entry.fileIds = fe.fileIds;
      setOwnEntry(map, fe.key, entry);
    }
  }

  return map;
}

/**
 * Reduce every entry that a `file_missing` error names to its file ID and
 * name, so it stays in the list as a missing file. All other values are kept.
 */
export function markMissingFiles(
  definition: FormDefinition,
  values: FormValues,
  errors: readonly FormFieldError[],
): FormValues {
  const { repeatGroupOfChild } = compileFormGraph(definition);
  const reduce = (
    record: Record<string, unknown>,
    key: string,
    fileIds: ReadonlySet<string>,
  ): Record<string, unknown> => {
    const files = parseFileValues(ownEntry(record, key));
    if (!files) return record;
    const next = cloneRecord(record);
    setOwnEntry(
      next,
      key,
      files.map((file) => {
        if (!fileIds.has(file.fileId)) return file;
        return file.name === undefined
          ? { fileId: file.fileId }
          : { fileId: file.fileId, name: file.name };
      }),
    );
    return next;
  };

  let next = values;
  for (const error of errors) {
    if (error.code !== 'file_missing' || !error.fileIds) continue;
    const fileIds = new Set(error.fileIds.map((id) => id.toLowerCase()));
    const group = repeatGroupOfChild.get(error.key);
    if (group === undefined || error.instance === undefined) {
      next = reduce(next, error.key, fileIds);
      continue;
    }
    const rows = ownEntry(next, group);
    const row: unknown = Array.isArray(rows) ? rows[error.instance] : undefined;
    if (row === null || typeof row !== 'object') continue;
    const nextRows = [...(rows as unknown[])];
    nextRows[error.instance] = reduce(
      row as Record<string, unknown>,
      error.key,
      fileIds,
    );
    next = cloneRecord(next);
    setOwnEntry(next, group, nextRows);
  }
  return next;
}

// Draft definition checking (matches Core's CheckDraft problem codes)

export type FormDraftProblemCode =
  | 'definition_invalid'
  | 'unknown_field'
  | 'type_mismatch'
  | 'later_page_reference'
  | 'self_reference'
  | 'repeat_scope'
  | 'cycle'
  | 'regex_refused'
  | 'missing_rule_message'
  | 'work_limit_exceeded'
  | 'part_unavailable'
  | 'duplicate_key'
  | 'image_asset_missing'
  | 'image_asset_unavailable';

export interface FormDraftProblem {
  code: FormDraftProblemCode;
  reason: string;
  location: string;
  pageKey?: string;
  itemKey?: string;
  ruleKey?: string;
  referencedKey?: string;
}

function exprDataTypeForItem(item: FormItem): ExprDataType | null {
  switch (item.type) {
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
      return 'choice';
    case 'choices':
      return 'choices';
    case 'imageMarks':
      return 'imageMarks';
    case 'file':
      return 'file';
    case 'calculated':
      if (item.dataType === 'integer') return 'integer';
      if (item.dataType === 'decimal') return 'decimal';
      return null;
    case 'group':
      return item.repeat ? 'repeat' : null;
    case 'part':
      return null;
  }
}

function buildFieldTable(definition: FormDefinition): FieldTable {
  const fields: Record<string, FieldInfo> = {};

  const collect = (
    items: readonly FormItem[],
    pageIndex: number,
    repeatGroup: string,
  ): void => {
    for (const item of items) {
      if (item.type === 'group') {
        let childRepeat = repeatGroup;
        if (item.repeat) {
          if (item.key !== '' && ownEntry(fields, item.key) === undefined) {
            setOwnEntry(fields, item.key, {
              dataType: 'repeat',
              pageIndex,
            });
          }
          childRepeat = item.key;
        }
        collect(item.items ?? [], pageIndex, childRepeat);
        continue;
      }
      if (item.key === '' || ownEntry(fields, item.key) !== undefined) {
        continue;
      }
      const dt = exprDataTypeForItem(item);
      if (!dt) continue;
      setOwnEntry(fields, item.key, {
        dataType: dt,
        optionValues:
          (dt === 'choice' || dt === 'choices') &&
          (item.optionsFrom === undefined || (item.options?.length ?? 0) > 0)
            ? new Set((item.options ?? []).map((option) => option.value))
            : undefined,
        pageIndex,
        repeat: repeatGroup || undefined,
      });
    }
  };

  for (let pageIndex = 0; pageIndex < definition.pages.length; pageIndex++) {
    collect(definition.pages[pageIndex]!.items, pageIndex, '');
  }
  return fields;
}

const WORST_CASE_WORK_CAP = MAX_EXPRESSION_WORK + 1;

function addWorkSat(a: number, b: number): number {
  if (a >= WORST_CASE_WORK_CAP || b >= WORST_CASE_WORK_CAP) {
    return WORST_CASE_WORK_CAP;
  }
  const sum = a + b;
  return sum >= WORST_CASE_WORK_CAP ? WORST_CASE_WORK_CAP : sum;
}

function mulWorkSat(a: number, b: number): number {
  if (a <= 0 || b <= 0) return 0;
  if (a >= WORST_CASE_WORK_CAP || b >= WORST_CASE_WORK_CAP) {
    return WORST_CASE_WORK_CAP;
  }
  if (a > Math.floor(WORST_CASE_WORK_CAP / b)) return WORST_CASE_WORK_CAP;
  const prod = a * b;
  return prod >= WORST_CASE_WORK_CAP ? WORST_CASE_WORK_CAP : prod;
}

function exprWorstCaseWork(
  expr: Expr,
  repeatMax: ReadonlyMap<string, number>,
  textMaxLen: ReadonlyMap<string, number>,
): number {
  switch (expr.kind) {
    case 'literal':
    case 'field':
      return 1;
    case 'not':
      return addWorkSat(
        1,
        exprWorstCaseWork(expr.child, repeatMax, textMaxLen),
      );
    case 'and':
    case 'or':
    case 'add':
    case 'mul': {
      let total = 1;
      for (const child of expr.children) {
        total = addWorkSat(
          total,
          exprWorstCaseWork(child, repeatMax, textMaxLen),
        );
      }
      return total;
    }
    case 'sub':
    case 'div':
      return addWorkSat(
        addWorkSat(1, exprWorstCaseWork(expr.left, repeatMax, textMaxLen)),
        exprWorstCaseWork(expr.right, repeatMax, textMaxLen),
      );
    case 'round':
      return addWorkSat(
        1,
        exprWorstCaseWork(expr.child, repeatMax, textMaxLen),
      );
    case 'sum':
    case 'count':
      return addWorkSat(1, repeatMax.get(expr.ref.item) ?? 0);
    case 'if':
      return addWorkSat(
        addWorkSat(
          addWorkSat(1, exprWorstCaseWork(expr.cond, repeatMax, textMaxLen)),
          exprWorstCaseWork(expr.thenExpr, repeatMax, textMaxLen),
        ),
        exprWorstCaseWork(expr.elseExpr, repeatMax, textMaxLen),
      );
    case 'compare': {
      if (expr.op === 'isEmpty') return 1;
      if (expr.op === 'in') return addWorkSat(1, expr.inList?.length ?? 0);
      if (expr.op === 'matches') {
        const patternBytes = utf8ByteLength(expr.pattern ?? '');
        const n = textMaxLen.get(expr.ref.field) ?? MAX_MATCH_INPUT_RUNES;
        return addWorkSat(1, patternBytes > 0 ? regexWork(patternBytes, n) : 0);
      }
      if (!expr.right) return 1;
      return addWorkSat(
        1,
        exprWorstCaseWork(expr.right, repeatMax, textMaxLen),
      );
    }
  }
}

/**
 * Compute the static worst-case evaluation work bound W for a structurally
 * valid form definition, saturating at MAX_EXPRESSION_WORK + 1. Matches Core's
 * `definition.WorstCaseWork`.
 */
export function worstCaseWork(definition: FormDefinition): number {
  const repeatMax = new Map<string, number>();
  const repeatItemCount = new Map<string, number>();
  const textMaxLen = new Map<string, number>();

  const countDescendants = (items: readonly FormItem[]): number => {
    let count = 0;
    for (const item of items) {
      count++;
      if (item.type === 'group') {
        count += countDescendants(item.items ?? []);
      }
    }
    return count;
  };

  const indexItems = (items: readonly FormItem[]): void => {
    for (const item of items) {
      if (item.type === 'group') {
        if (item.repeat && item.key !== '' && !repeatMax.has(item.key)) {
          repeatMax.set(item.key, item.repeat.max);
          repeatItemCount.set(item.key, countDescendants(item.items ?? []));
        }
        indexItems(item.items ?? []);
        continue;
      }
      if (
        item.type === 'text' &&
        item.key !== '' &&
        !textMaxLen.has(item.key)
      ) {
        let n = MAX_MATCH_INPUT_RUNES;
        if (item.max !== undefined && item.max !== null) {
          const maxVal = parseStrictInteger(item.max);
          if (maxVal !== null && maxVal >= 0) {
            // Even a one-byte pattern saturates the bound at this length.
            n = Math.min(maxVal, MAX_EXPRESSION_WORK);
          }
        }
        textMaxLen.set(item.key, n);
      }
    }
  };

  for (const page of definition.pages) {
    indexItems(page.items);
  }

  let total = 0;
  const addSite = (raw: unknown, mult: number): void => {
    if (total >= WORST_CASE_WORK_CAP || raw === undefined || raw === null) {
      return;
    }
    let parsed: Expr;
    try {
      parsed = parseExpression(raw);
    } catch {
      return;
    }
    total = addWorkSat(
      total,
      mulWorkSat(mult, exprWorstCaseWork(parsed, repeatMax, textMaxLen)),
    );
  };

  const walkItems = (items: readonly FormItem[], mult: number): void => {
    for (const item of items) {
      if (total >= WORST_CASE_WORK_CAP) return;
      addSite(item.visibleWhen, mult);
      addSite(item.requiredWhen, mult);

      if (item.type === 'group') {
        if (item.repeat) {
          const itemsInGroup = repeatItemCount.get(item.key) ?? 0;
          total = addWorkSat(
            total,
            mulWorkSat(item.repeat.max, addWorkSat(itemsInGroup, 4)),
          );
          walkItems(item.items ?? [], item.repeat.max);
        } else {
          walkItems(item.items ?? [], mult);
        }
        continue;
      }

      if (item.type === 'calculated') {
        addSite(item.expression, mult);
        continue;
      }

      if (item.type === 'text' && item.pattern) {
        const patternBytes = utf8ByteLength(item.pattern);
        if (patternBytes > 0) {
          const n = textMaxLen.get(item.key) ?? MAX_MATCH_INPUT_RUNES;
          total = addWorkSat(
            total,
            mulWorkSat(mult, regexWork(patternBytes, n)),
          );
        }
      }

      for (const rule of item.rules ?? []) {
        if (total >= WORST_CASE_WORK_CAP) return;
        addSite(rule.when, mult);
        addSite(rule.validWhen, mult);
      }
    }
  };

  for (const page of definition.pages) {
    if (total >= WORST_CASE_WORK_CAP) return WORST_CASE_WORK_CAP;
    addSite(page.visibleWhen, 1);
    walkItems(page.items, 1);
  }

  for (const part of definition.receipt?.parts ?? []) {
    if (total >= WORST_CASE_WORK_CAP) return WORST_CASE_WORK_CAP;
    addSite(part.visibleWhen, 1);
  }

  return total;
}

function hasValidPublishBounds(item: FormItem): boolean {
  const { min, max } = item;
  if (min == null && max == null) return true;

  switch (item.type) {
    case 'text':
    case 'integer':
    case 'choices': {
      const lower =
        min == null ? Number.MIN_SAFE_INTEGER : parseStrictInteger(min);
      const upper =
        max == null ? Number.MAX_SAFE_INTEGER : parseStrictInteger(max);
      if (lower === null || upper === null || lower > upper) return false;
      if (item.type === 'integer') return true;
      if (
        item.type === 'choices' &&
        item.optionsFrom !== undefined &&
        (item.options?.length ?? 0) === 0
      ) {
        return (min == null || lower >= 0) && (max == null || upper > 0);
      }
      const cap =
        item.type === 'choices'
          ? (item.options?.length ?? 0)
          : MAX_FORM_TEXT_LENGTH;
      return (
        (min == null || (lower >= 0 && lower <= cap)) &&
        (max == null || (upper > 0 && upper <= cap))
      );
    }
    case 'decimal': {
      const lower = parseDecimal(min);
      const upper = parseDecimal(max);
      return (
        (min == null || lower !== null) &&
        (max == null || upper !== null) &&
        (!lower || !upper || compareDecimals(lower, upper) <= 0)
      );
    }
    case 'date':
    case 'time': {
      const parse =
        item.type === 'date' ? isValidDateString : isValidTimeString;
      return (
        (min == null || parse(min)) &&
        (max == null || parse(max)) &&
        (min == null || max == null || min <= max)
      );
    }
    case 'datetime': {
      const lower = parseDateTimeNanos(min);
      const upper = parseDateTimeNanos(max);
      return (
        (min == null || lower !== null) &&
        (max == null || upper !== null) &&
        (lower === null || upper === null || lower <= upper)
      );
    }
    default:
      return false;
  }
}

function hasValidFileProperties(item: FormItem): boolean {
  const { accept, maxBytes, maxCount } = item;
  if (item.default !== undefined && item.default !== null) return false;
  if (accept !== undefined) {
    if (accept.length === 0 || new Set(accept).size !== accept.length) {
      return false;
    }
    if (!accept.every((kind) => FORM_FILE_KINDS.includes(kind))) return false;
  }
  if (
    maxBytes !== undefined &&
    (!Number.isSafeInteger(maxBytes) ||
      maxBytes < MIN_MAX_FILE_BYTES ||
      maxBytes > MAX_FILE_BYTES)
  ) {
    return false;
  }
  return (
    maxCount === undefined ||
    (Number.isSafeInteger(maxCount) &&
      maxCount >= 1 &&
      maxCount <= MAX_FILES_PER_FIELD)
  );
}

function isStructurallyValidForWorkBound(definition: FormDefinition): boolean {
  if (definition.schema !== FORM_SCHEMA_VERSION) return false;
  if (
    !Array.isArray(definition.pages) ||
    definition.pages.length === 0 ||
    definition.pages.length > MAX_FORM_PAGES
  ) {
    return false;
  }
  if (definitionFieldInstances(definition) > MAX_FIELD_INSTANCES) return false;

  const languages = new Set(definition.languages);
  if (!languages.has(definition.defaultLanguage)) return false;
  const validKey = (key: string) =>
    key.length <= MAX_FIELD_KEY_BYTES && /^[a-z][a-z0-9_]*$/.test(key);
  const validText = (text: FormText | undefined, required = false) => {
    const label = ownEntry(text, definition.defaultLanguage);
    if (required && (typeof label !== 'string' || !hasNonWhitespace(label)))
      return false;
    return Object.entries(text ?? {}).every(
      ([language, value]) =>
        languages.has(language) &&
        utf8ByteLength(value) >= 0 &&
        runeCount(value) <= MAX_FORM_TEXT_LENGTH,
    );
  };

  const seenPages = new Set<string>();
  const seenItems = new Set<string>();
  let totalItems = 0;
  let totalExprNodes = 0;

  const checkExprCap = (raw: unknown): boolean => {
    if (raw === undefined || raw === null) return true;
    try {
      const parsed = parseExpression(raw);
      totalExprNodes += countExpressionNodes(parsed);
      return totalExprNodes <= MAX_NODES_PER_DEFINITION;
    } catch {
      return false;
    }
  };

  const walk = (
    items: readonly FormItem[],
    insideRepeat: boolean,
    depth: number,
  ): boolean => {
    if (items.length > 0 && depth > 4) return false;
    for (const item of items) {
      totalItems++;
      if (totalItems > MAX_FORM_FIELDS) return false;
      if (!validKey(item.key) || seenItems.has(item.key)) return false;
      seenItems.add(item.key);
      if (item.type === 'part') return false;
      if (!validText(item.label, true) || !validText(item.help)) return false;
      if (!checkExprCap(item.visibleWhen)) return false;
      if (!checkExprCap(item.requiredWhen)) return false;

      if (item.type === 'group') {
        let childInsideRepeat = insideRepeat;
        if (item.repeat) {
          if (insideRepeat) return false;
          const { min, max } = item.repeat;
          if (
            !Number.isSafeInteger(min) ||
            !Number.isSafeInteger(max) ||
            min < 0 ||
            max < 1 ||
            min > max ||
            max > MAX_REPEAT_MAX
          ) {
            return false;
          }
          childInsideRepeat = true;
        }
        if (!walk(item.items ?? [], childInsideRepeat, depth + 1)) return false;
        continue;
      }

      if (item.type === 'calculated') {
        if (insideRepeat) return false;
        if (item.dataType !== 'integer' && item.dataType !== 'decimal') {
          return false;
        }
        if (item.expression === undefined || item.expression === null) {
          return false;
        }
        if (!checkExprCap(item.expression)) return false;
        continue;
      }

      if (item.type === 'choice' || item.type === 'choices') {
        const hasExternalOptions =
          item.optionsFrom !== undefined && (item.options?.length ?? 0) === 0;
        if (
          !hasExternalOptions &&
          (!item.options?.length || item.options.length > MAX_OPTIONS_PER_ITEM)
        ) {
          return false;
        }
        const values = new Set<string>();
        for (const option of item.options ?? []) {
          const bytes = utf8ByteLength(option.value);
          if (
            bytes < 1 ||
            bytes > MAX_OPTION_VALUE_BYTES ||
            /\p{Cc}|^\p{White_Space}|\p{White_Space}$/u.test(option.value) ||
            values.has(option.value) ||
            !validText(option.label, true)
          )
            return false;
          values.add(option.value);
        }
      }

      if (item.type === 'scale') {
        const scale = item.scale;
        const step = scale?.step ?? 1;
        if (
          !scale ||
          !Number.isSafeInteger(scale.min) ||
          !Number.isSafeInteger(scale.max) ||
          !Number.isSafeInteger(step) ||
          scale.min >= scale.max ||
          step <= 0 ||
          (BigInt(scale.max) - BigInt(scale.min)) % BigInt(step) !== 0n ||
          BigInt(step) > BigInt(scale.max) - BigInt(scale.min) ||
          !validText(
            scale.minLabel,
            Boolean(Object.keys(scale.minLabel ?? {}).length),
          ) ||
          !validText(
            scale.maxLabel,
            Boolean(Object.keys(scale.maxLabel ?? {}).length),
          )
        )
          return false;
      }

      if (item.type === 'imageMarks') {
        const cfg = item.imageMarks;
        if (cfg) {
          if (cfg.assetId !== undefined && !isValidNonNilUuid(cfg.assetId)) {
            return false;
          }
          if (
            cfg.width !== undefined &&
            (!Number.isSafeInteger(cfg.width) ||
              cfg.width < 0 ||
              cfg.width > MAX_IMAGE_ASSET_DIMENSION)
          ) {
            return false;
          }
          if (
            cfg.height !== undefined &&
            (!Number.isSafeInteger(cfg.height) ||
              cfg.height < 0 ||
              cfg.height > MAX_IMAGE_ASSET_DIMENSION)
          ) {
            return false;
          }
          if (cfg.allowedKinds !== undefined) {
            if (cfg.allowedKinds.length === 0) return false;
            const seenKinds = new Set<string>();
            for (const kind of cfg.allowedKinds) {
              if (!isValidImageMarkKind(kind) || seenKinds.has(kind)) {
                return false;
              }
              seenKinds.add(kind);
            }
          }
          if (
            cfg.maxMarks !== undefined &&
            (!Number.isSafeInteger(cfg.maxMarks) ||
              cfg.maxMarks < 1 ||
              cfg.maxMarks > MAX_IMAGE_MARKS)
          ) {
            return false;
          }
          if (!validText(cfg.alt)) return false;
        }
      }

      if (item.type === 'file' && !hasValidFileProperties(item)) return false;

      if (!hasValidPublishBounds(item) || validateItem(item, item.default))
        return false;
      if (item.type === 'text' && item.pattern) {
        const bytes = utf8ByteLength(item.pattern);
        if (bytes < 0 || bytes > MAX_PATTERN_BYTES) return false;
      }
      if ((item.rules?.length ?? 0) > 20) return false;
      const ruleKeys = new Set<string>();
      for (const rule of item.rules ?? []) {
        if (
          !validKey(rule.key) ||
          ruleKeys.has(rule.key) ||
          !validText(rule.message)
        ) {
          return false;
        }
        ruleKeys.add(rule.key);
        if (!checkExprCap(rule.when)) return false;
        if (rule.validWhen === undefined || rule.validWhen === null) {
          return false;
        }
        if (!checkExprCap(rule.validWhen)) return false;
      }
    }
    return true;
  };

  for (const page of definition.pages) {
    if (
      !validKey(page.key) ||
      seenPages.has(page.key) ||
      !validText(page.title)
    )
      return false;
    seenPages.add(page.key);
    if (!checkExprCap(page.visibleWhen)) return false;
    if (!walk(page.items, false, 1)) return false;
  }

  if (definition.receipt !== undefined) {
    if (!validText(definition.receipt.title)) return false;
    if (
      !Array.isArray(definition.receipt.parts) ||
      definition.receipt.parts.length > MAX_RECEIPT_PARTS
    ) {
      return false;
    }
    const seenReceiptParts = new Set<string>();
    for (const part of definition.receipt.parts) {
      if (!validKey(part.key) || seenReceiptParts.has(part.key)) return false;
      seenReceiptParts.add(part.key);
      if (!validText(part.text, true)) return false;
      if (!checkExprCap(part.visibleWhen)) return false;
    }
  }

  if (definition.contextFields !== undefined) {
    if (
      !Array.isArray(definition.contextFields) ||
      definition.contextFields.length > MAX_CONTEXT_FIELDS
    ) {
      return false;
    }
    const seenContextFields = new Set<string>();
    for (const field of definition.contextFields) {
      if (
        !validKey(field.key) ||
        isReservedContextFieldKey(field.key) ||
        seenContextFields.has(field.key)
      ) {
        return false;
      }
      seenContextFields.add(field.key);
    }
  }

  return true;
}

/**
 * Check a form definition for expression reference, type, regex, cycle,
 * missing rule-message, and worst-case work problems matching Core's
 * `CheckDraft` problem codes.
 */
export function checkDefinition(
  definition: FormDefinition,
): FormDraftProblem[] {
  const problems: FormDraftProblem[] = [];
  let hasDefinitionInvalid = false;
  const addProblem = (p: FormDraftProblem): boolean => {
    if (p.code === 'definition_invalid') {
      hasDefinitionInvalid = true;
    }
    if (problems.length >= MAX_DRAFT_PROBLEMS) return false;
    problems.push(p);
    return problems.length < MAX_DRAFT_PROBLEMS;
  };

  const fields = buildFieldTable(definition);
  const deps = new Map<string, string[]>();
  const itemPages = new Map<string, string>();
  const itemLocations = new Map<string, string>();

  const checkExprAt = (
    raw: unknown,
    site: CheckSite,
    location: string,
    pageKey: string,
    itemKey: string,
    ruleKey: string,
  ): Expr | null => {
    if (raw === undefined || raw === null) return null;
    let parsed: Expr;
    try {
      parsed = parseExpression(raw);
    } catch (err) {
      const reason = err instanceof ExpressionError ? err.message : String(err);
      const p: FormDraftProblem = {
        code: 'definition_invalid',
        reason,
        location,
      };
      if (pageKey) p.pageKey = pageKey;
      if (itemKey) p.itemKey = itemKey;
      if (ruleKey) p.ruleKey = ruleKey;
      addProblem(p);
      return null;
    }

    for (const issue of checkExpression(parsed, fields, site)) {
      const p: FormDraftProblem = {
        code: issue.code,
        reason: issue.reason,
        location,
      };
      if (pageKey) p.pageKey = pageKey;
      if (itemKey) p.itemKey = itemKey;
      if (ruleKey) p.ruleKey = ruleKey;
      if (issue.referencedKey) p.referencedKey = issue.referencedKey;
      if (!addProblem(p)) break;
    }
    return parsed;
  };

  const walkItems = (
    items: readonly FormItem[],
    pageIndex: number,
    pageKey: string,
    parentNode: string,
    repeatGroup: string,
  ): void => {
    for (const item of items) {
      if (problems.length >= MAX_DRAFT_PROBLEMS) return;

      if (item.type === 'part') {
        continue;
      }

      const nodeKey = item.key;
      if (nodeKey !== '') {
        itemPages.set(nodeKey, pageKey);
        let nodeDeps = deps.get(nodeKey);
        if (!nodeDeps) {
          nodeDeps = [];
          deps.set(nodeKey, nodeDeps);
        }
        if (parentNode !== '' && parentNode !== nodeKey) {
          nodeDeps.push(parentNode);
        }
      }

      if (item.visibleWhen !== undefined && item.visibleWhen !== null) {
        const loc = itemVisibleSourceId(item.key);
        if (nodeKey !== '' && !itemLocations.has(nodeKey)) {
          itemLocations.set(nodeKey, loc);
        }
        const parsed = checkExprAt(
          item.visibleWhen,
          {
            pageIndex,
            ownKey: item.key,
            repeat: repeatGroup,
            expected: 'boolean',
          },
          loc,
          pageKey,
          item.key,
          '',
        );
        if (parsed && nodeKey !== '') {
          appendExprRefDeps(deps.get(nodeKey)!, nodeKey, parsed);
        }
      }
      if (problems.length >= MAX_DRAFT_PROBLEMS) return;

      if (item.requiredWhen !== undefined && item.requiredWhen !== null) {
        const loc = itemRequiredSourceId(item.key);
        if (nodeKey !== '' && !itemLocations.has(nodeKey)) {
          itemLocations.set(nodeKey, loc);
        }
        const parsed = checkExprAt(
          item.requiredWhen,
          {
            pageIndex,
            ownKey: item.key,
            repeat: repeatGroup,
            expected: 'boolean',
          },
          loc,
          pageKey,
          item.key,
          '',
        );
        if (parsed && nodeKey !== '') {
          appendExprRefDeps(deps.get(nodeKey)!, nodeKey, parsed);
        }
      }
      if (problems.length >= MAX_DRAFT_PROBLEMS) return;

      if (item.type === 'group') {
        const childRepeat = item.repeat ? item.key : repeatGroup;
        const nextParent = nodeKey !== '' ? nodeKey : parentNode;
        walkItems(
          item.items ?? [],
          pageIndex,
          pageKey,
          nextParent,
          childRepeat,
        );
        continue;
      }

      if (item.type === 'calculated') {
        const loc = itemCalculatedSourceId(item.key);
        if (nodeKey !== '') {
          itemLocations.set(nodeKey, loc);
        }
        if (item.expression === undefined || item.expression === null) {
          addProblem({
            code: 'definition_invalid',
            reason: `calculated item "${item.key}" must provide an expression`,
            location: loc,
            pageKey,
            itemKey: item.key,
          });
          continue;
        }
        const parsed = checkExprAt(
          item.expression,
          {
            pageIndex,
            ownKey: item.key,
            repeat: repeatGroup,
            expected: 'numeric',
          },
          loc,
          pageKey,
          item.key,
          '',
        );
        if (parsed && nodeKey !== '') {
          appendExprRefDeps(deps.get(nodeKey)!, nodeKey, parsed);
        }
        continue;
      }

      if (item.type === 'text' && item.pattern) {
        const checked = checkRegex(item.pattern);
        if (!checked.ok) {
          if (
            !addProblem({
              code: 'regex_refused',
              reason: checked.reason,
              location: itemPatternSourceId(item.key),
              pageKey,
              itemKey: item.key,
            })
          ) {
            return;
          }
        }
      }

      if (item.type === 'imageMarks') {
        const assetId = item.imageMarks?.assetId;
        if (!assetId || !isValidNonNilUuid(assetId)) {
          if (
            !addProblem({
              code: 'image_asset_missing',
              reason: `imageMarks item "${item.key}" must reference an uploaded image asset`,
              location: itemImageMarksSourceId(item.key),
              pageKey,
              itemKey: item.key,
            })
          ) {
            return;
          }
        }
      }

      for (const rule of item.rules ?? []) {
        if (problems.length >= MAX_DRAFT_PROBLEMS) return;
        const loc = itemRuleSourceId(item.key, rule.key);
        const ruleSite: CheckSite = {
          pageIndex,
          ownKey: '',
          repeat: repeatGroup,
          expected: 'boolean',
        };
        if (rule.when !== undefined && rule.when !== null) {
          checkExprAt(rule.when, ruleSite, loc, pageKey, item.key, rule.key);
        }
        if (problems.length >= MAX_DRAFT_PROBLEMS) return;
        checkExprAt(rule.validWhen, ruleSite, loc, pageKey, item.key, rule.key);
        if (problems.length >= MAX_DRAFT_PROBLEMS) return;

        const defaultMsg = ownEntry(rule.message, definition.defaultLanguage);
        if (typeof defaultMsg !== 'string' || !hasNonWhitespace(defaultMsg)) {
          if (
            !addProblem({
              code: 'missing_rule_message',
              reason: `rule "${rule.key}" on item "${item.key}" must provide a message in the default language "${definition.defaultLanguage}"`,
              location: loc,
              pageKey,
              itemKey: item.key,
              ruleKey: rule.key,
            })
          ) {
            return;
          }
        }
      }
    }
  };

  for (let pageIndex = 0; pageIndex < definition.pages.length; pageIndex++) {
    if (problems.length >= MAX_DRAFT_PROBLEMS) return problems;
    const page = definition.pages[pageIndex]!;
    const pNode = pageNodeId(page.key);
    if (!deps.has(pNode)) deps.set(pNode, []);
    if (page.visibleWhen !== undefined && page.visibleWhen !== null) {
      const parsed = checkExprAt(
        page.visibleWhen,
        { pageIndex, expected: 'boolean' },
        pageVisibleSourceId(page.key),
        page.key,
        '',
        '',
      );
      if (parsed) {
        appendExprRefDeps(deps.get(pNode)!, pNode, parsed);
      }
    }
    walkItems(page.items, pageIndex, page.key, pNode, '');
  }

  if (problems.length >= MAX_DRAFT_PROBLEMS) return problems;

  const declaredLanguages = new Set(definition.languages);
  const checkOptionalTextMap = (
    text: FormText | undefined,
    location: string,
    label: string,
  ): void => {
    if (!text) return;
    for (const [lang, value] of Object.entries(text)) {
      if (!declaredLanguages.has(lang)) {
        if (
          !addProblem({
            code: 'definition_invalid',
            reason: `${label} uses undeclared language "${lang}"`,
            location,
          })
        ) {
          return;
        }
      }
      if (runeCount(value) > MAX_FORM_TEXT_LENGTH) {
        if (
          !addProblem({
            code: 'definition_invalid',
            reason: `${label} exceeds ${MAX_FORM_TEXT_LENGTH} characters`,
            location,
          })
        ) {
          return;
        }
      }
    }
  };

  if (definition.options !== undefined) {
    if (definition.options.length > MAX_OPTIONS_PER_ITEM) {
      addProblem({
        code: 'definition_invalid',
        reason: `definition exceeds ${MAX_OPTIONS_PER_ITEM} options`,
        location: 'options',
      });
    }
    for (let i = 0; i < definition.options.length; i++) {
      if (problems.length >= MAX_DRAFT_PROBLEMS) break;
      const opt = definition.options[i]!;
      checkOptionalTextMap(
        opt.label,
        `options[${i}].label`,
        `options[${i}].label`,
      );
    }
  }

  if (definition.receipt !== undefined) {
    checkOptionalTextMap(
      definition.receipt.title,
      'receipt:title',
      'receipt.title',
    );
    const parts = definition.receipt.parts ?? [];
    if (parts.length > MAX_RECEIPT_PARTS) {
      addProblem({
        code: 'definition_invalid',
        reason: `receipt exceeds ${MAX_RECEIPT_PARTS} parts`,
        location: 'receipt',
      });
    }
    const seenPartKeys = new Set<string>();
    for (let i = 0; i < parts.length; i++) {
      if (problems.length >= MAX_DRAFT_PROBLEMS) break;
      const part = parts[i]!;
      const partLoc = part.key ? `receipt:${part.key}` : `receipt:${i}`;
      if (!isValidFormKey(part.key)) {
        if (
          !addProblem({
            code: 'definition_invalid',
            reason: `receipt.parts[${i}].key "${part.key}" is invalid`,
            location: `${partLoc}:key`,
          })
        ) {
          break;
        }
      } else if (seenPartKeys.has(part.key)) {
        if (
          !addProblem({
            code: 'definition_invalid',
            reason: `receipt.parts[${i}].key "${part.key}" duplicates an earlier receipt part key`,
            location: `${partLoc}:key`,
          })
        ) {
          break;
        }
      } else {
        seenPartKeys.add(part.key);
      }

      checkOptionalTextMap(
        part.text,
        `${partLoc}:text`,
        `receipt.parts[${i}].text`,
      );
      if (problems.length >= MAX_DRAFT_PROBLEMS) break;

      if (part.visibleWhen !== undefined && part.visibleWhen !== null) {
        checkExprAt(
          part.visibleWhen,
          { pageIndex: definition.pages.length, expected: 'boolean' },
          receiptPartVisibleSourceId(part.key),
          '',
          '',
          '',
        );
      }
    }
  }

  if (
    definition.contextFields !== undefined &&
    problems.length < MAX_DRAFT_PROBLEMS
  ) {
    if (definition.contextFields.length > MAX_CONTEXT_FIELDS) {
      addProblem({
        code: 'definition_invalid',
        reason: `definition exceeds ${MAX_CONTEXT_FIELDS} context fields`,
        location: 'contextFields',
      });
    }
    const seenContextKeys = new Set<string>();
    for (let i = 0; i < definition.contextFields.length; i++) {
      if (problems.length >= MAX_DRAFT_PROBLEMS) break;
      const field = definition.contextFields[i]!;
      const loc = `contextFields:${i}`;
      if (!isValidFormKey(field.key)) {
        addProblem({
          code: 'definition_invalid',
          reason: `contextFields[${i}].key "${field.key}" is invalid`,
          location: loc,
        });
      } else if (isReservedContextFieldKey(field.key)) {
        addProblem({
          code: 'definition_invalid',
          reason: `contextFields[${i}].key "${field.key}" is reserved`,
          location: loc,
        });
      } else if (seenContextKeys.has(field.key)) {
        addProblem({
          code: 'definition_invalid',
          reason: `contextFields[${i}].key "${field.key}" duplicates an earlier context field key`,
          location: loc,
        });
      } else {
        seenContextKeys.add(field.key);
      }
      if (
        problems.length < MAX_DRAFT_PROBLEMS &&
        field.value !== undefined &&
        field.value !== ''
      ) {
        if (
          typeof field.value !== 'string' ||
          utf8ByteLength(field.value) < 0 ||
          hasControlCharacters(field.value)
        ) {
          addProblem({
            code: 'definition_invalid',
            reason: `contextFields[${i}].value must be valid UTF-8 with no control characters`,
            location: loc,
          });
        } else if (/^\p{White_Space}|\p{White_Space}$/u.test(field.value)) {
          addProblem({
            code: 'definition_invalid',
            reason: `contextFields[${i}].value must not have surrounding whitespace`,
            location: loc,
          });
        } else if (runeCount(field.value) > MAX_CONTEXT_VALUE_LENGTH) {
          addProblem({
            code: 'definition_invalid',
            reason: `contextFields[${i}].value exceeds ${MAX_CONTEXT_VALUE_LENGTH} characters`,
            location: loc,
          });
        }
      }
    }
  }

  if (problems.length >= MAX_DRAFT_PROBLEMS) return problems;

  const { issues: cycleIssues } = orderDependencies(deps);
  for (const issue of cycleIssues) {
    const ref = issue.referencedKey;
    if (ref.startsWith('page:')) {
      const pageKey = ref.slice('page:'.length);
      if (
        !addProblem({
          code: 'cycle',
          reason: issue.reason,
          location: pageVisibleSourceId(pageKey),
          pageKey,
          referencedKey: pageKey,
        })
      ) {
        break;
      }
      continue;
    }
    const loc = itemLocations.get(ref) ?? itemVisibleSourceId(ref);
    const p: FormDraftProblem = {
      code: 'cycle',
      reason: issue.reason,
      location: loc,
      itemKey: ref,
      referencedKey: ref,
    };
    const pk = itemPages.get(ref);
    if (pk) p.pageKey = pk;
    if (!addProblem(p)) break;
  }

  if (
    !hasDefinitionInvalid &&
    problems.length < MAX_DRAFT_PROBLEMS &&
    isStructurallyValidForWorkBound(definition) &&
    worstCaseWork(definition) > MAX_EXPRESSION_WORK
  ) {
    addProblem({
      code: 'work_limit_exceeded',
      reason: `form worst-case evaluation work exceeds ${MAX_EXPRESSION_WORK}`,
      location: 'definition',
    });
  }

  return problems;
}
