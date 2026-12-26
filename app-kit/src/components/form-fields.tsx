import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Temporal } from 'temporal-polyfill';

import {
  canAddInstance,
  canRemoveInstance,
  effectiveRepeatMin,
  effectiveScaleStep,
  emptyInstance,
  formatValidationErrorEntry,
  formTextDirection,
  numberLiteralHoldsExactly,
  ownEntry,
  parseImageMarks,
  setOwnEntry,
  textEntryFor,
  textFor,
  type FormFileCounts,
  type FormItem,
  type FormRepeatInstance,
  type FormText,
  type FormValidationError,
  type FormValidationErrorEntry,
  type FormValidationMessages,
  type FormValues,
  type LocalizedTextEntry,
} from '../lib/form-logic';
import type { FormFiles } from '../hooks/form-files';
import { cn } from '../lib/utils';
import {
  DateInput,
  DateTimeField,
  resolveDateTime,
  rfc3339ToWallDateTime,
  TimeInput,
  type DateTimeDisambiguation,
  type DateTimeMessages,
} from './date-input';
import {
  DEFAULT_FORM_FILE_FIELD_MESSAGES,
  FormFileField,
  formFileHint,
  type FormFileFieldMessages,
} from './form-file-field';
import {
  FormImageMarkField,
  type FormImageMarkFieldMessages,
} from './form-image-mark-field';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { FieldGroup, FormField } from './ui/form-field';
import { Input } from './ui/input';
import { RadioGroup } from './ui/radio-group';
import { Separator } from './ui/separator';
import { Slider } from './ui/slider';
import { Text } from './ui/text';
import { Textarea } from './ui/textarea';

export interface FormFieldMessages {
  required: string;
  yes: string;
  no: string;
  addInstance: (label: string) => string;
  removeInstance: (label: string, index: number) => string;
  instanceHeading: (label: string, index: number) => string;
  scaleNotSelected: string;
  invalidScale: string;
  validation: FormValidationMessages;
  dateTime?: Partial<DateTimeMessages>;
  imageMarks?: Partial<FormImageMarkFieldMessages>;
  files?: Partial<FormFileFieldMessages>;
}

export interface FormFieldItemProps {
  item: FormItem;
  idPrefix: string;
  language: string;
  defaultLanguage: string;
  values: FormValues;
  onFieldChange: (key: string, value: unknown) => void;
  onFieldBlur?: (key: string, entry?: { index: number; field: string }) => void;
  onAnyFieldBlur?: () => void;
  errors: Record<string, FormValidationError>;
  messages: FormFieldMessages;
  disabled?: boolean;
  readOnly?: boolean;
  imageUrls?: Readonly<Record<string, string>>;
  failedImageAssetIds?: ReadonlySet<string>;
  onRetryImageAsset?: (assetId: string) => void;
  /** Uploads and downloads of the answer. Without it, a file question only lists its files. */
  files?: FormFiles;
  /** Files and waiting uploads of the whole answer, for the limits of one answer. */
  answerFiles?: Pick<FormFileCounts, 'answer' | 'answerBytes'>;
  /** The repeat row that this item is in. */
  row?: { group: string; index: number };
  timeZone: string;
  visibleMap?: Readonly<Record<string, boolean>>;
  requiredMap?: Readonly<Record<string, boolean>>;
  instanceVisible?: Readonly<
    Record<string, readonly Readonly<Record<string, boolean>>[]>
  >;
  instanceRequired?: Readonly<
    Record<string, readonly Readonly<Record<string, boolean>>[]>
  >;
  calculatedText?: Readonly<Record<string, string>>;
  announcedCalculated?: Readonly<Record<string, string>>;
  chromeLang?: string;
}

/**
 * Renders one localized text entry as a React text node. When the resolved
 * entry fell back from `language` to `defaultLanguage`, wraps it in a `<span>`
 * carrying the entry's own `lang` and `dir`. `format` builds the shown text
 * from the entry or the fallback.
 */
export function FormTextNode({
  text,
  language,
  defaultLanguage,
  fallback,
  format,
}: {
  text: FormText | undefined;
  language: string;
  defaultLanguage: string;
  fallback?: string;
  format?: (text: string) => string;
}): ReactNode {
  const entry = textEntryFor(text, language, defaultLanguage);
  if (!entry) {
    if (fallback === undefined) return null;
    return format ? format(fallback) : fallback;
  }
  const shown = format ? format(entry.text) : entry.text;
  if (entry.language !== language) {
    return (
      <span lang={entry.language} dir={formTextDirection(entry.language)}>
        {shown}
      </span>
    );
  }
  return shown;
}

function chromeDirFor(
  chromeLang: string | undefined,
  activeLanguage: string,
): 'ltr' | 'rtl' | undefined {
  if (!chromeLang) return undefined;
  const dir = formTextDirection(chromeLang);
  return dir !== formTextDirection(activeLanguage) ? dir : undefined;
}

function wrapChromeText(
  text: string,
  chromeLang: string | undefined,
  activeLanguage: string,
): ReactNode {
  if (!chromeLang) return text;
  return (
    <span lang={chromeLang} dir={chromeDirFor(chromeLang, activeLanguage)}>
      {text}
    </span>
  );
}

const LABEL_SLOT = '\uE000';

/**
 * Kit text built around a definition label, such as "Add {label}". The kit
 * text takes the language of the element it is in; the label keeps its own
 * entry language when that differs from `textLanguage`.
 */
function chromeTextAroundLabel(
  build: (label: string) => string,
  label: LocalizedTextEntry | undefined,
  textLanguage: string,
): ReactNode {
  if (!label || label.language === textLanguage) return build(label?.text ?? '');
  const parts = build(LABEL_SLOT).split(LABEL_SLOT);
  if (parts.length !== 2) return build(label.text);
  return (
    <>
      {parts[0]}
      <span lang={label.language} dir={formTextDirection(label.language)}>
        {label.text}
      </span>
      {parts[1]}
    </>
  );
}

/**
 * Format a resolved calculated value string to the item's declared decimal
 * places without floating-point rounding.
 */
export function formatCalculatedDisplay(
  rawText: string | undefined,
  decimals: number | undefined,
  dataType: FormItem['dataType'],
): string {
  if (rawText === undefined) return '';
  if (dataType !== 'decimal' || decimals === undefined || decimals <= 0) {
    return rawText;
  }
  const dot = rawText.indexOf('.');
  if (dot === -1) {
    return `${rawText}.${'0'.repeat(decimals)}`;
  }
  const fracLen = rawText.length - dot - 1;
  if (fracLen >= decimals) return rawText;
  return `${rawText}${'0'.repeat(decimals - fracLen)}`;
}

function textInputFormatAttributes(format: FormItem['format']): {
  type: 'text' | 'email' | 'tel';
  inputMode?: 'email' | 'tel' | 'numeric';
  autoComplete?: string;
} {
  switch (format) {
    case 'email':
      return { type: 'email', inputMode: 'email', autoComplete: 'email' };
    case 'phone':
      return { type: 'tel', inputMode: 'tel', autoComplete: 'tel' };
    case 'postcode':
      return {
        type: 'text',
        inputMode: 'numeric',
        autoComplete: 'postal-code',
      };
    default:
      return { type: 'text' };
  }
}

const FOCUSABLE_CONTROL_SELECTOR =
  'input:not(:disabled):not([type="file"]), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), [role="slider"]:not([aria-disabled="true"]), [role="checkbox"]:not(:disabled), [role="application"][tabindex="0"]';

/** Focus the first interactive control inside a composite field when ErrorSummary targets its id. */
function focusInnerControl(event: FocusEvent<HTMLDivElement>) {
  if (event.target !== event.currentTarget) return;
  event.currentTarget
    .querySelector<HTMLElement>(FOCUSABLE_CONTROL_SELECTOR)
    ?.focus();
}

/** Fire field blur only when focus leaves the composite field container. */
function handleContainerBlur(
  event: FocusEvent<HTMLElement>,
  onBlur: () => void,
) {
  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
    onBlur();
  }
}

function joinDescribedBy(...ids: (string | undefined)[]): string | undefined {
  const joined = ids.filter(Boolean).join(' ');
  return joined || undefined;
}

/**
 * Locales for Intl formatting in `language`: the tag when Intl accepts it,
 * else its base language, else none (the runtime default). A declared tag such
 * as `zh-cmn` is valid BCP 47 that Intl refuses.
 */
export function intlFormattingLocales(language: string): string[] {
  for (const candidate of [language, language.split('-')[0] ?? '']) {
    try {
      return Intl.getCanonicalLocales(candidate);
    } catch {
      // Try the next, shorter candidate.
    }
  }
  return [];
}

export function fieldElementId(idPrefix: string, key: string): string {
  return `${idPrefix}-${key}`;
}

function inferDisambiguation(
  value: unknown,
  wallValue: string,
  timeZone: string,
): DateTimeDisambiguation | undefined {
  if (typeof value !== 'string' || value === '' || wallValue === '') {
    return undefined;
  }
  if (resolveDateTime(wallValue, timeZone).status !== 'ambiguous') {
    return undefined;
  }
  try {
    const instant = Temporal.Instant.from(value);
    const earlier = resolveDateTime(wallValue, timeZone, 'earlier');
    if (
      earlier.status === 'valid' &&
      Temporal.Instant.from(earlier.instant).epochNanoseconds ===
        instant.epochNanoseconds
    ) {
      return 'earlier';
    }
    const later = resolveDateTime(wallValue, timeZone, 'later');
    if (
      later.status === 'valid' &&
      Temporal.Instant.from(later.instant).epochNanoseconds ===
        instant.epochNanoseconds
    ) {
      return 'later';
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function NumberFieldInput({
  item,
  fieldId,
  label,
  help,
  error,
  value,
  onChange,
  onBlur,
  required,
  requiredLabel,
  disabled,
  integer,
}: {
  item: FormItem;
  fieldId: string;
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  value: unknown;
  onChange: (value: unknown) => void;
  onBlur: () => void;
  required: boolean;
  requiredLabel: ReactNode;
  disabled?: boolean;
  integer: boolean;
}) {
  const externalText =
    typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : typeof value === 'string'
        ? value
        : '';
  const [draft, setDraft] = useState<{ text: string; value: unknown } | null>(
    null,
  );
  const displayValue =
    draft && Object.is(draft.value, value) ? draft.text : externalText;
  if (draft && !Object.is(draft.value, value)) setDraft(null);

  const minAttr =
    typeof item.min === 'number' || typeof item.min === 'string'
      ? item.min
      : undefined;
  const maxAttr =
    typeof item.max === 'number' || typeof item.max === 'string'
      ? item.max
      : undefined;

  return (
    <FormField
      id={fieldId}
      label={label}
      hint={help || undefined}
      error={error}
      required={required}
      requiredLabel={requiredLabel}
    >
      {(control) => (
        <Input
          {...control}
          type="number"
          inputMode={
            minAttr === undefined || Number(minAttr) < 0
              ? 'text'
              : integer
                ? 'numeric'
                : 'decimal'
          }
          step={integer ? 1 : 'any'}
          min={minAttr}
          max={maxAttr}
          disabled={disabled}
          value={displayValue}
          className="min-h-11 tabular-nums"
          onInput={(event) => {
            // Both a partial number and a cleared input have value '', so
            // React can omit onChange when the user clears the partial edit.
            const input = event.currentTarget;
            if (
              Number.isNaN(value) &&
              !input.validity.badInput &&
              input.value === ''
            ) {
              setDraft(null);
              onChange(undefined);
            }
          }}
          onChange={(event) => {
            const raw = event.target.value;
            if (event.target.validity.badInput) {
              setDraft({ text: raw, value: Number.NaN });
              onChange(Number.NaN);
              return;
            }
            if (raw.trim() === '') {
              setDraft(null);
              onChange(undefined);
              return;
            }
            const parsed = Number(raw);
            if (!Number.isFinite(parsed)) {
              setDraft({ text: raw, value: Number.NaN });
              onChange(Number.NaN);
              return;
            }
            const next = numberLiteralHoldsExactly(
              raw,
              integer ? 'integer' : 'decimal',
            )
              ? Object.is(parsed, -0)
                ? 0
                : parsed
              : raw.trim();
            setDraft({ text: raw, value: next });
            onChange(next);
          }}
          onBlur={(event) => {
            if (!event.currentTarget.validity.badInput) {
              setDraft(null);
              if (
                event.currentTarget.value.trim() === '' &&
                typeof value === 'number' &&
                Number.isNaN(value)
              ) {
                onChange(undefined);
              }
            }
            onBlur();
          }}
        />
      )}
    </FormField>
  );
}

function DateTimeItemField({
  fieldId,
  label,
  help,
  error,
  value,
  onChange,
  onBlur,
  required,
  requiredLabel,
  messages,
  disabled,
  timeZone,
  language,
  chromeLang,
}: {
  fieldId: string;
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  value: unknown;
  onChange: (value: unknown) => void;
  onBlur: () => void;
  required: boolean;
  requiredLabel: ReactNode;
  messages: FormFieldMessages;
  disabled?: boolean;
  timeZone: string;
  language: string;
  chromeLang: string | undefined;
}) {
  const [disambiguation, setDisambiguation] = useState<
    DateTimeDisambiguation | undefined
  >(undefined);
  const wallValue = rfc3339ToWallDateTime(value, timeZone);
  const effectiveDisambiguation =
    disambiguation ?? inferDisambiguation(value, wallValue, timeZone);
  const currentResolution = resolveDateTime(
    wallValue,
    timeZone,
    effectiveDisambiguation,
  );

  function emitWallValue(
    nextWall: string,
    nextDisambiguation: DateTimeDisambiguation | undefined,
  ) {
    if (nextWall === '') {
      onChange(undefined);
      return;
    }
    const resolution = resolveDateTime(nextWall, timeZone, nextDisambiguation);
    if (resolution.status === 'valid') {
      onChange(resolution.instant);
    } else {
      onChange(nextWall);
    }
  }

  return (
    <div
      id={fieldId}
      data-temporal-field=""
      tabIndex={-1}
      onFocus={focusInnerControl}
      onBlur={(event) => handleContainerBlur(event, onBlur)}
      className="outline-none [&_button]:min-h-11 [&_input]:min-h-11"
    >
      <DateTimeField
        label={label}
        hint={help || undefined}
        error={
          currentResolution.status === 'gap' ||
          currentResolution.status === 'ambiguous'
            ? undefined
            : error
        }
        required={required}
        requiredLabel={requiredLabel}
        disabled={disabled}
        value={wallValue}
        timeZone={timeZone}
        disambiguation={effectiveDisambiguation}
        messages={messages.dateTime}
        messagesLang={chromeLang}
        messagesDir={chromeDirFor(chromeLang, language)}
        onChange={(nextWall) => {
          setDisambiguation(undefined);
          emitWallValue(nextWall, undefined);
        }}
        onDisambiguationChange={(nextChoice) => {
          setDisambiguation(nextChoice);
          if (nextChoice !== undefined) {
            emitWallValue(wallValue, nextChoice);
          }
        }}
      />
    </div>
  );
}

/**
 * One choice as radios. Radios carry option positions: a draft option value
 * may be empty or repeated, and the radio group reads an empty value as no
 * selection. The picked position is kept while its value is the answer, so
 * picking the second of two equal values keeps the second checked.
 */
function ChoiceItemField({
  item,
  fieldId,
  label,
  help,
  errorNode,
  value,
  language,
  defaultLanguage,
  required,
  requiredLabel,
  disabled,
  onFieldChange,
  onBlur,
}: {
  item: FormItem;
  fieldId: string;
  label: ReactNode;
  help?: ReactNode;
  errorNode: ReactNode;
  value: unknown;
  language: string;
  defaultLanguage: string;
  required: boolean;
  requiredLabel: ReactNode;
  disabled: boolean | undefined;
  onFieldChange: (key: string, value: unknown) => void;
  onBlur: () => void;
}) {
  const [pickedIndex, setPickedIndex] = useState<number | null>(null);
  const choiceOptions = item.options ?? [];
  const selectedIndex =
    typeof value !== 'string'
      ? -1
      : pickedIndex !== null && choiceOptions[pickedIndex]?.value === value
        ? pickedIndex
        : choiceOptions.findIndex((opt) => opt.value === value);
  const selected = selectedIndex >= 0 ? String(selectedIndex) : '';
  const options = choiceOptions.map((opt, index) => ({
    value: String(index),
    label: (
      <FormTextNode
        text={opt.label}
        language={language}
        defaultLanguage={defaultLanguage}
      />
    ),
  }));
  return (
    <div
      id={fieldId}
      tabIndex={-1}
      onFocus={focusInnerControl}
      onBlur={(event) => handleContainerBlur(event, onBlur)}
      className="outline-none"
    >
      <RadioGroup
        label={label}
        name={fieldId}
        value={selected}
        options={options}
        description={help || undefined}
        error={errorNode}
        required={required}
        requiredLabel={requiredLabel}
        disabled={disabled}
        optionClassName="min-h-11 items-center"
        onValueChange={(next) => {
          const index = Number(next);
          const chosen = choiceOptions[index];
          if (!chosen) return;
          setPickedIndex(index);
          onFieldChange(item.key, chosen.value);
        }}
      />
    </div>
  );
}

/**
 * Keep one React key per repeat instance across removals, so the controls of
 * a removed instance do not hand their local state to the next one.
 */
function useStableInstanceKeys(count: number): {
  keys: readonly string[];
  remove: (index: number) => void;
} {
  const next = useRef(0);
  const keys = useRef<string[]>([]);
  while (keys.current.length < count) {
    keys.current.push(`instance-${next.current++}`);
  }
  if (keys.current.length > count) {
    keys.current.length = count;
  }
  return {
    keys: keys.current,
    remove: (index) => {
      keys.current.splice(index, 1);
    },
  };
}

function RepeatGroupField({
  item,
  idPrefix,
  language,
  defaultLanguage,
  value,
  onChange,
  onBlur,
  onAnyFieldBlur,
  required,
  error,
  messages,
  disabled,
  readOnly,
  imageUrls,
  failedImageAssetIds,
  onRetryImageAsset,
  files,
  answerFiles,
  timeZone,
  instanceVisible,
  instanceRequired,
  chromeLang,
}: {
  item: FormItem;
  idPrefix: string;
  language: string;
  defaultLanguage: string;
  value: unknown;
  onChange: (value: FormRepeatInstance[]) => void;
  onBlur: (index: number, field: string) => void;
  onAnyFieldBlur?: () => void;
  required: boolean;
  error?: FormValidationError;
  messages: FormFieldMessages;
  disabled?: boolean;
  readOnly?: boolean;
  imageUrls?: Readonly<Record<string, string>>;
  failedImageAssetIds?: ReadonlySet<string>;
  onRetryImageAsset?: (assetId: string) => void;
  files?: FormFiles;
  answerFiles?: Pick<FormFileCounts, 'answer' | 'answerBytes'>;
  timeZone: string;
  instanceVisible?: readonly Readonly<Record<string, boolean>>[];
  instanceRequired?: readonly Readonly<Record<string, boolean>>[];
  chromeLang?: string;
}) {
  const labelEntry = textEntryFor(item.label, language, defaultLanguage);
  const label = labelEntry?.text ?? '';
  const labelNode = (
    <FormTextNode
      text={item.label}
      language={language}
      defaultLanguage={defaultLanguage}
    />
  );
  const hasHelp = textEntryFor(item.help, language, defaultLanguage) !== undefined;
  const helpNode = hasHelp ? (
    <FormTextNode
      text={item.help}
      language={language}
      defaultLanguage={defaultLanguage}
    />
  ) : undefined;
  const chromeDir = chromeDirFor(chromeLang, language);
  const instances: FormRepeatInstance[] = Array.isArray(value)
    ? (value as FormRepeatInstance[])
    : [];
  const fieldId = fieldElementId(idPrefix, item.key);
  const isRequired = required || effectiveRepeatMin(item) > 0;
  const groupError =
    error && (error.code !== 'invalid_instance' || !error.instanceErrors)
      ? fieldErrorNode(
          item,
          error,
          messages.validation,
          timeZone,
          language,
          defaultLanguage,
          chromeLang,
        )
      : undefined;
  const instanceKeys = useStableInstanceKeys(instances.length);
  const touched = useRef(new Map<string, Set<string>>());
  const allowAdd = !disabled && canAddInstance(item, instances.length);
  const allowRemove = !disabled && canRemoveInstance(item, instances.length);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const legendRef = useRef<HTMLSpanElement>(null);
  const focusAfterRemove = useRef(false);
  const addedInstance = useRef<HTMLDivElement>(null);
  const focusAfterAdd = useRef(false);
  const [announcement, setAnnouncement] = useState('');
  const describedBy = joinDescribedBy(
    hasHelp ? `${fieldId}-hint` : undefined,
    groupError ? `${fieldId}-error` : undefined,
  );

  useEffect(() => {
    if (focusAfterAdd.current) {
      focusAfterAdd.current = false;
      const row = addedInstance.current;
      (
        row?.querySelector<HTMLElement>(FOCUSABLE_CONTROL_SELECTOR) ?? row
      )?.focus();
      setAnnouncement(messages.instanceHeading(label, instances.length));
    }
    if (focusAfterRemove.current) {
      setAnnouncement('');
      focusAfterRemove.current = false;
      const add = addButtonRef.current;
      (add?.disabled ? legendRef.current : add)?.focus();
    }
  }, [instances.length, label, messages]);

  function updateInstanceField(
    index: number,
    childKey: string,
    childValue: unknown,
  ) {
    const id = instanceKeys.keys[index]!;
    const fields = touched.current.get(id) ?? new Set<string>();
    fields.add(childKey);
    touched.current.set(id, fields);
    const next = instances.map((entry, idx) => {
      if (idx !== index) return entry;
      const updated: FormRepeatInstance = { ...entry };
      if (childValue === undefined) {
        delete updated[childKey];
      } else {
        setOwnEntry(updated, childKey, childValue);
      }
      return updated;
    });
    onChange(next);
  }

  function handleAdd() {
    if (!canAddInstance(item, instances.length)) return;
    focusAfterAdd.current = true;
    onChange([...instances, emptyInstance(item)]);
  }

  function handleRemove(index: number) {
    if (!canRemoveInstance(item, instances.length)) return;
    focusAfterRemove.current = true;
    touched.current.delete(instanceKeys.keys[index]!);
    instanceKeys.remove(index);
    files?.removeRow(item.key, index);
    onChange(instances.filter((_, idx) => idx !== index));
  }

  return (
    <div
      id={fieldId}
      tabIndex={-1}
      onFocus={focusInnerControl}
      className="outline-none"
    >
      <FieldGroup
        legend={
          <>
            <span ref={legendRef} tabIndex={-1}>
              {labelNode}
            </span>
            {isRequired && (
              <span
                lang={chromeLang}
                dir={chromeDir}
                className="ml-1 text-xs font-normal text-muted-foreground"
              >
                ({messages.required})
              </span>
            )}
          </>
        }
        disabled={disabled}
        aria-describedby={describedBy}
      >
        {helpNode && (
          <Text id={`${fieldId}-hint`} size="sm" variant="muted">
            {helpNode}
          </Text>
        )}
        <div className="flex flex-col gap-stack">
          <span role="status" className="sr-only">
            {announcement}
          </span>
          {instances.map((instance, index) => {
            const instancePrefix = `${fieldId}-${index}`;
            const instanceErrors = error?.instanceErrors?.[index] ?? {};
            return (
              <div
                ref={index === instances.length - 1 ? addedInstance : undefined}
                tabIndex={-1}
                key={instanceKeys.keys[index]}
                className="flex flex-col gap-stack"
              >
                {index > 0 && <Separator />}
                <FieldGroup
                  legend={
                    <FormTextNode
                      text={item.label}
                      language={language}
                      defaultLanguage={defaultLanguage}
                      fallback=""
                      format={(groupLabel) =>
                        messages.instanceHeading(groupLabel, index + 1)
                      }
                    />
                  }
                  disabled={disabled}
                >
                  <div className="flex flex-col gap-stack">
                    {(item.items ?? []).map((child) => (
                      <FormFieldItem
                        key={child.key}
                        item={child}
                        idPrefix={instancePrefix}
                        language={language}
                        defaultLanguage={defaultLanguage}
                        values={instance}
                        onFieldChange={(childKey, childValue) =>
                          updateInstanceField(index, childKey, childValue)
                        }
                        onFieldBlur={(field) => {
                          onAnyFieldBlur?.();
                          if (
                            touched.current
                              .get(instanceKeys.keys[index]!)
                              ?.has(field)
                          )
                            onBlur(index, field);
                        }}
                        errors={instanceErrors}
                        messages={messages}
                        disabled={disabled}
                        readOnly={readOnly}
                        imageUrls={imageUrls}
                        failedImageAssetIds={failedImageAssetIds}
                        onRetryImageAsset={onRetryImageAsset}
                        files={files}
                        answerFiles={answerFiles}
                        row={{ group: item.key, index }}
                        timeZone={timeZone}
                        visibleMap={instanceVisible?.[index]}
                        requiredMap={instanceRequired?.[index]}
                        chromeLang={chromeLang}
                      />
                    ))}
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        lang={chromeLang}
                        dir={chromeDir}
                        disabled={!allowRemove}
                        onClick={() => handleRemove(index)}
                        className="h-auto min-h-11 max-w-full whitespace-normal [overflow-wrap:anywhere]"
                      >
                        <Trash2 aria-hidden="true" />
                        {chromeTextAroundLabel(
                          (name) => messages.removeInstance(name, index + 1),
                          labelEntry,
                          chromeLang ?? language,
                        )}
                      </Button>
                    </div>
                  </div>
                </FieldGroup>
              </div>
            );
          })}
          {groupError && (
            <Text id={`${fieldId}-error`} size="sm" variant="destructive">
              {groupError}
            </Text>
          )}
          <div>
            <Button
              ref={addButtonRef}
              type="button"
              variant="outline"
              lang={chromeLang}
              dir={chromeDir}
              disabled={!allowAdd}
              onClick={handleAdd}
              className="h-auto min-h-11 max-w-full whitespace-normal [overflow-wrap:anywhere]"
            >
              <Plus aria-hidden="true" />
              {chromeTextAroundLabel(
                messages.addInstance,
                labelEntry,
                chromeLang ?? language,
              )}
            </Button>
          </div>
        </div>
      </FieldGroup>
    </div>
  );
}

function fieldErrorEntry(
  item: FormItem,
  error: FormValidationError,
  messages: FormValidationMessages,
  timeZone: string,
  language: string,
  defaultLanguage: string,
): FormValidationErrorEntry {
  const context = { item, language, defaultLanguage };
  if (item.type === 'datetime' && typeof error.limit === 'string') {
    const local = Temporal.Instant.from(error.limit).toZonedDateTimeISO(
      timeZone,
    );
    const limit =
      local.toPlainDateTime().toString().replace('T', ' ') + ' ' + local.offset;
    return formatValidationErrorEntry({ ...error, limit }, messages, context);
  }
  return formatValidationErrorEntry(error, messages, context);
}

export function fieldErrorText(
  item: FormItem,
  error: FormValidationError,
  messages: FormValidationMessages,
  timeZone: string,
  language: string,
  defaultLanguage: string,
): string {
  return fieldErrorEntry(
    item,
    error,
    messages,
    timeZone,
    language,
    defaultLanguage,
  ).text;
}

/**
 * Resolve a field validation error to a ReactNode carrying `lang` and `dir`
 * when an author-written message fell back to `defaultLanguage`, or `lang`
 * when a kit-default message comes from a catalog in another language.
 */
export function fieldErrorNode(
  item: FormItem,
  error: FormValidationError,
  messages: FormValidationMessages,
  timeZone: string,
  language: string,
  defaultLanguage: string,
  chromeLang?: string,
): ReactNode {
  const entry = fieldErrorEntry(
    item,
    error,
    messages,
    timeZone,
    language,
    defaultLanguage,
  );
  if (entry.language === undefined) {
    return wrapChromeText(entry.text, chromeLang, language);
  }
  if (entry.language !== language) {
    return (
      <span lang={entry.language} dir={formTextDirection(entry.language)}>
        {entry.text}
      </span>
    );
  }
  return entry.text;
}

/** Render one form definition item using existing app-kit controls. */
export function FormFieldItem({
  item,
  idPrefix,
  language,
  defaultLanguage,
  values,
  onFieldChange,
  onFieldBlur,
  onAnyFieldBlur,
  errors,
  messages,
  disabled,
  readOnly,
  imageUrls,
  failedImageAssetIds,
  onRetryImageAsset,
  files,
  answerFiles,
  row,
  timeZone,
  visibleMap,
  requiredMap,
  instanceVisible,
  instanceRequired,
  calculatedText,
  announcedCalculated,
  chromeLang,
}: FormFieldItemProps) {
  if (visibleMap !== undefined && ownEntry(visibleMap, item.key) === false) {
    return null;
  }

  const fieldId = fieldElementId(idPrefix, item.key);
  const labelText = textFor(item.label, language, defaultLanguage);
  const labelNode = (
    <FormTextNode
      text={item.label}
      language={language}
      defaultLanguage={defaultLanguage}
    />
  );
  const hasHelp =
    textEntryFor(item.help, language, defaultLanguage) !== undefined;
  const helpNode = hasHelp ? (
    <FormTextNode
      text={item.help}
      language={language}
      defaultLanguage={defaultLanguage}
    />
  ) : undefined;
  const chromeDir = chromeDirFor(chromeLang, language);
  const requiredNode = wrapChromeText(messages.required, chromeLang, language);
  const isRequired =
    requiredMap !== undefined
      ? ownEntry(requiredMap, item.key) === true
      : Boolean(item.required);
  const rawError = ownEntry(errors, item.key);
  const errorNode = rawError
    ? fieldErrorNode(
        item,
        rawError,
        messages.validation,
        timeZone,
        language,
        defaultLanguage,
        chromeLang,
      )
    : undefined;
  const value = ownEntry(values, item.key);
  const handleBlur = () => onFieldBlur?.(item.key);

  switch (item.type) {
    case 'part':
      return null;
    case 'calculated': {
      const displayValue = formatCalculatedDisplay(
        ownEntry(calculatedText, item.key),
        item.decimals,
        item.dataType,
      );
      const announcedValue = ownEntry(announcedCalculated, item.key);
      return (
        <div id={fieldId} className="flex min-w-0 flex-col gap-inline">
          <Text
            as="p"
            id={`${fieldId}-label`}
            size="sm"
            weight="medium"
            leading="none"
          >
            {labelNode}
          </Text>
          {helpNode && (
            <Text id={`${fieldId}-hint`} size="sm" variant="muted">
              {helpNode}
            </Text>
          )}
          <Text
            size="md"
            weight="medium"
            variant={displayValue !== '' ? 'default' : 'muted'}
            className="tabular-nums"
          >
            {displayValue !== '' ? displayValue : '—'}
          </Text>
          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="sr-only"
          >
            {announcedValue !== undefined && announcedValue !== ''
              ? `${labelText}: ${announcedValue}`
              : ''}
          </span>
        </div>
      );
    }

    case 'group': {
      if (item.repeat) {
        return (
          <RepeatGroupField
            item={item}
            idPrefix={idPrefix}
            language={language}
            defaultLanguage={defaultLanguage}
            value={value}
            onChange={(next) => onFieldChange(item.key, next)}
            onBlur={(index, field) => onFieldBlur?.(item.key, { index, field })}
            onAnyFieldBlur={onAnyFieldBlur}
            required={isRequired}
            error={rawError}
            messages={messages}
            disabled={disabled}
            readOnly={readOnly}
            imageUrls={imageUrls}
            failedImageAssetIds={failedImageAssetIds}
            onRetryImageAsset={onRetryImageAsset}
            files={files}
            answerFiles={answerFiles}
            timeZone={timeZone}
            instanceVisible={ownEntry(instanceVisible, item.key)}
            instanceRequired={ownEntry(instanceRequired, item.key)}
            chromeLang={chromeLang}
          />
        );
      }
      return (
        <FieldGroup
          legend={labelNode}
          description={helpNode}
          disabled={disabled}
        >
          <div className="flex flex-col gap-stack">
            {(item.items ?? []).map((child) => (
              <FormFieldItem
                key={child.key}
                item={child}
                idPrefix={idPrefix}
                language={language}
                defaultLanguage={defaultLanguage}
                values={values}
                onFieldChange={onFieldChange}
                onFieldBlur={onFieldBlur}
                onAnyFieldBlur={onAnyFieldBlur}
                errors={errors}
                messages={messages}
                disabled={disabled}
                readOnly={readOnly}
                imageUrls={imageUrls}
                failedImageAssetIds={failedImageAssetIds}
                onRetryImageAsset={onRetryImageAsset}
                files={files}
                answerFiles={answerFiles}
                row={row}
                timeZone={timeZone}
                visibleMap={visibleMap}
                requiredMap={requiredMap}
                instanceVisible={instanceVisible}
                instanceRequired={instanceRequired}
                calculatedText={calculatedText}
                announcedCalculated={announcedCalculated}
                chromeLang={chromeLang}
              />
            ))}
          </div>
        </FieldGroup>
      );
    }

    case 'text': {
      const textValue = typeof value === 'string' ? value : '';
      const formatAttrs = textInputFormatAttributes(item.format);
      return (
        <FormField
          id={fieldId}
          label={labelNode}
          hint={helpNode}
          error={errorNode}
          required={isRequired}
          requiredLabel={requiredNode}
        >
          {(control) =>
            item.multiline ? (
              <Textarea
                {...control}
                autoComplete={formatAttrs.autoComplete}
                value={textValue}
                disabled={disabled}
                className="min-h-24"
                onChange={(event) => {
                  const next = event.target.value;
                  onFieldChange(item.key, next === '' ? undefined : next);
                }}
                onBlur={handleBlur}
              />
            ) : (
              <Input
                {...control}
                type={formatAttrs.type}
                inputMode={formatAttrs.inputMode}
                autoComplete={formatAttrs.autoComplete}
                value={textValue}
                disabled={disabled}
                className="min-h-11"
                onChange={(event) => {
                  const next = event.target.value;
                  onFieldChange(item.key, next === '' ? undefined : next);
                }}
                onBlur={handleBlur}
              />
            )
          }
        </FormField>
      );
    }

    case 'integer':
      return (
        <NumberFieldInput
          item={item}
          fieldId={fieldId}
          label={labelNode}
          help={helpNode}
          error={errorNode}
          value={value}
          onChange={(next) => onFieldChange(item.key, next)}
          onBlur={handleBlur}
          required={isRequired}
          requiredLabel={requiredNode}
          disabled={disabled}
          integer
        />
      );

    case 'decimal':
      return (
        <NumberFieldInput
          item={item}
          fieldId={fieldId}
          label={labelNode}
          help={helpNode}
          error={errorNode}
          value={value}
          onChange={(next) => onFieldChange(item.key, next)}
          onBlur={handleBlur}
          required={isRequired}
          requiredLabel={requiredNode}
          disabled={disabled}
          integer={false}
        />
      );

    case 'date': {
      const dateValue = typeof value === 'string' ? value : '';
      return (
        <div
          id={fieldId}
          data-temporal-field=""
          tabIndex={-1}
          onFocus={focusInnerControl}
          onBlur={handleBlur}
          className="outline-none [&_input]:min-h-11"
        >
          <DateInput
            badInputMessage={wrapChromeText(
              messages.validation.invalidDate,
              chromeLang,
              language,
            )}
            label={labelNode}
            hint={helpNode}
            error={errorNode}
            required={isRequired}
            requiredLabel={requiredNode}
            disabled={disabled}
            value={dateValue}
            min={typeof item.min === 'string' ? item.min : undefined}
            max={typeof item.max === 'string' ? item.max : undefined}
            onChange={(next) =>
              onFieldChange(item.key, next === '' ? undefined : next)
            }
          />
        </div>
      );
    }

    case 'time': {
      const timeValue = typeof value === 'string' ? value : '';
      return (
        <div
          id={fieldId}
          data-temporal-field=""
          tabIndex={-1}
          onFocus={focusInnerControl}
          onBlur={handleBlur}
          className="outline-none [&_input]:min-h-11"
        >
          <TimeInput
            badInputMessage={wrapChromeText(
              messages.validation.invalidTime,
              chromeLang,
              language,
            )}
            label={labelNode}
            hint={helpNode}
            error={errorNode}
            required={isRequired}
            requiredLabel={requiredNode}
            disabled={disabled}
            value={timeValue}
            min={typeof item.min === 'string' ? item.min : undefined}
            max={typeof item.max === 'string' ? item.max : undefined}
            onChange={(next) => {
              const normalized = next.length >= 5 ? next.slice(0, 5) : next;
              onFieldChange(
                item.key,
                normalized === '' ? undefined : normalized,
              );
            }}
          />
        </div>
      );
    }

    case 'datetime':
      return (
        <DateTimeItemField
          fieldId={fieldId}
          label={labelNode}
          help={helpNode}
          error={errorNode}
          value={value}
          onChange={(next) => onFieldChange(item.key, next)}
          onBlur={handleBlur}
          required={isRequired}
          requiredLabel={requiredNode}
          messages={messages}
          disabled={disabled}
          timeZone={timeZone}
          language={language}
          chromeLang={chromeLang}
        />
      );

    case 'boolean': {
      const selected = value === true ? 'true' : value === false ? 'false' : '';
      return (
        <div
          id={fieldId}
          tabIndex={-1}
          onFocus={focusInnerControl}
          onBlur={(event) => handleContainerBlur(event, handleBlur)}
          className="outline-none"
        >
          <RadioGroup
            label={labelNode}
            name={fieldId}
            value={selected}
            options={[
              {
                value: 'true',
                label: wrapChromeText(messages.yes, chromeLang, language),
              },
              {
                value: 'false',
                label: wrapChromeText(messages.no, chromeLang, language),
              },
            ]}
            description={helpNode}
            error={errorNode}
            required={isRequired}
            requiredLabel={requiredNode}
            disabled={disabled}
            optionClassName="min-h-11 items-center"
            onValueChange={(next) => onFieldChange(item.key, next === 'true')}
          />
        </div>
      );
    }

    case 'choice':
      return (
        <ChoiceItemField
          item={item}
          fieldId={fieldId}
          label={labelNode}
          help={helpNode}
          errorNode={errorNode}
          value={value}
          language={language}
          defaultLanguage={defaultLanguage}
          required={isRequired}
          requiredLabel={requiredNode}
          disabled={disabled}
          onFieldChange={onFieldChange}
          onBlur={handleBlur}
        />
      );

    case 'choices': {
      const selected = Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === 'string')
        : [];
      const options = item.options ?? [];
      const describedBy = joinDescribedBy(
        hasHelp ? `${fieldId}-hint` : undefined,
        errorNode ? `${fieldId}-error` : undefined,
      );

      function toggleOption(optionValue: string, checked: boolean) {
        const nextSet = new Set(selected);
        if (checked) nextSet.add(optionValue);
        else nextSet.delete(optionValue);
        const ordered = options
          .map((opt) => opt.value)
          .filter((val) => nextSet.has(val));
        onFieldChange(item.key, ordered.length > 0 ? ordered : undefined);
      }

      return (
        <FieldGroup
          legend={
            <>
              {labelNode}
              {isRequired && (
                <span
                  lang={chromeLang}
                  dir={chromeDir}
                  className="ml-1 text-xs font-normal text-muted-foreground"
                >
                  ({messages.required})
                </span>
              )}
            </>
          }
          disabled={disabled}
          aria-describedby={describedBy}
          onBlur={(event) => handleContainerBlur(event, handleBlur)}
        >
          {helpNode && (
            <Text id={`${fieldId}-hint`} size="sm" variant="muted">
              {helpNode}
            </Text>
          )}
          <div className="grid gap-inline">
            {options.map((opt, index) => {
              const optionId = index === 0 ? fieldId : `${fieldId}-${index}`;
              const isChecked = selected.includes(opt.value);
              return (
                <label
                  key={index}
                  htmlFor={optionId}
                  className={cn(
                    'flex min-h-11 cursor-pointer items-center gap-inline rounded-md p-inline has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50',
                  )}
                >
                  <Checkbox
                    id={optionId}
                    checked={isChecked}
                    disabled={disabled}
                    aria-invalid={errorNode ? true : undefined}
                    aria-describedby={describedBy}
                    onCheckedChange={(state) =>
                      toggleOption(opt.value, state === true)
                    }
                  />
                  <span className="text-sm font-medium">
                    <FormTextNode
                      text={opt.label}
                      language={language}
                      defaultLanguage={defaultLanguage}
                    />
                  </span>
                </label>
              );
            })}
          </div>
          {errorNode && (
            <Text id={`${fieldId}-error`} size="sm" variant="destructive">
              {errorNode}
            </Text>
          )}
        </FieldGroup>
      );
    }

    case 'scale': {
      const scale = item.scale ?? { min: 1, max: 5, step: 1 };
      const step = effectiveScaleStep(scale);
      if (scale.min >= scale.max || step <= 0 || step > scale.max - scale.min) {
        return (
          <Text id={fieldId} variant="destructive">
            {labelNode} —{' '}
            {wrapChromeText(messages.invalidScale, chromeLang, language)}
          </Text>
        );
      }
      // The slider ends on the last value of the step grid, because a
      // maximum off the grid is not a valid answer.
      const lastOnGrid = Number(
        BigInt(scale.min) +
          ((BigInt(scale.max) - BigInt(scale.min)) / BigInt(step)) *
            BigInt(step),
      );
      const hasValue = typeof value === 'number' && Number.isFinite(value);
      const sliderValue = hasValue ? value : scale.min;
      const hasMinLabel =
        textEntryFor(scale.minLabel, language, defaultLanguage) !== undefined;
      const hasMaxLabel =
        textEntryFor(scale.maxLabel, language, defaultLanguage) !== undefined;

      return (
        <FormField
          id={fieldId}
          label={labelNode}
          hint={helpNode}
          error={errorNode}
          required={isRequired}
          requiredLabel={requiredNode}
        >
          {(control) => (
            <div
              id={control.id}
              tabIndex={-1}
              onFocus={focusInnerControl}
              onBlur={handleBlur}
              className="flex flex-col gap-inline outline-none"
            >
              <div className="flex min-h-11 items-center">
                <Slider
                  min={scale.min}
                  max={lastOnGrid}
                  step={step}
                  disabled={disabled}
                  value={[sliderValue]}
                  aria-labelledby={`${control.id}-label`}
                  aria-describedby={joinDescribedBy(
                    control['aria-describedby'],
                    isRequired ? fieldId + '-required' : undefined,
                    fieldId + '-minimum',
                    fieldId + '-maximum',
                  )}
                  aria-invalid={control['aria-invalid']}
                  aria-valuetext={
                    hasValue ? undefined : messages.scaleNotSelected
                  }
                  className="min-h-11 py-4"
                  onValueChange={([next]) => {
                    if (next !== undefined) onFieldChange(item.key, next);
                  }}
                  onValueCommit={([next]) => {
                    if (!hasValue && next !== undefined) {
                      onFieldChange(item.key, next);
                    }
                  }}
                  // An unanswered slider already sits at the minimum, so a
                  // press there changes no value and Radix reports none; a
                  // press elsewhere reports its value after this handler.
                  // Only a primary press (main mouse button, touch or pen
                  // tip) answers or moves the slider; preventing any other
                  // press stops Radix from starting a slide.
                  onPointerDown={(event) => {
                    if (event.button !== 0) {
                      event.preventDefault();
                      return;
                    }
                    if (disabled || hasValue) return;
                    onFieldChange(item.key, scale.min);
                  }}
                  onKeyDown={(event) => {
                    if (disabled || hasValue) return;
                    if (
                      event.key === ' ' ||
                      event.key === 'Enter' ||
                      event.key === 'Home' ||
                      event.key === 'ArrowLeft' ||
                      event.key === 'ArrowDown'
                    ) {
                      event.preventDefault();
                      onFieldChange(item.key, scale.min);
                    }
                  }}
                />
              </div>
              <div className="flex items-baseline justify-between gap-inline text-xs text-muted-foreground tabular-nums">
                {isRequired && (
                  <span
                    id={fieldId + '-required'}
                    lang={chromeLang}
                    dir={chromeDir}
                    className="sr-only"
                  >
                    {messages.required}
                  </span>
                )}
                <span id={fieldId + '-minimum'}>
                  {scale.min}
                  {hasMinLabel && (
                    <>
                      {' · '}
                      <FormTextNode
                        text={scale.minLabel}
                        language={language}
                        defaultLanguage={defaultLanguage}
                      />
                    </>
                  )}
                </span>
                <Text
                  as="span"
                  size="sm"
                  weight="medium"
                  variant={hasValue ? 'default' : 'muted'}
                  lang={!hasValue ? chromeLang : undefined}
                  dir={!hasValue ? chromeDir : undefined}
                  className="tabular-nums"
                >
                  {hasValue ? String(value) : messages.scaleNotSelected}
                </Text>
                <span id={fieldId + '-maximum'}>
                  {lastOnGrid}
                  {hasMaxLabel && (
                    <>
                      {' · '}
                      <FormTextNode
                        text={scale.maxLabel}
                        language={language}
                        defaultLanguage={defaultLanguage}
                      />
                    </>
                  )}
                </span>
              </div>
            </div>
          )}
        </FormField>
      );
    }

    case 'imageMarks': {
      const parsed = parseImageMarks(value, item.imageMarks);
      const assetId = item.imageMarks?.assetId;
      const imageUrl = assetId ? ownEntry(imageUrls, assetId) : undefined;
      return (
        <FormField
          id={fieldId}
          label={labelNode}
          hint={helpNode}
          error={errorNode}
          required={isRequired}
          requiredLabel={requiredNode}
        >
          {(control) => (
            <div
              id={control.id}
              tabIndex={-1}
              onFocus={focusInnerControl}
              onBlur={(event) => handleContainerBlur(event, handleBlur)}
              className="outline-none"
            >
              <FormImageMarkField
                id={`${control.id}-marks`}
                item={item}
                value={parsed.ok ? parsed.marks : []}
                onChange={(next) =>
                  onFieldChange(item.key, next.length > 0 ? next : undefined)
                }
                imageUrl={imageUrl}
                imageLoadFailed={Boolean(assetId && failedImageAssetIds?.has(assetId))}
                onRetryImage={
                  assetId && onRetryImageAsset
                    ? () => onRetryImageAsset(assetId)
                    : undefined
                }
                language={language}
                defaultLanguage={defaultLanguage}
                readOnly={readOnly}
                disabled={disabled}
                invalid={Boolean(control['aria-invalid'])}
                describedBy={control['aria-describedby']}
                labelledBy={`${control.id}-label`}
                messages={messages.imageMarks}
                chromeLang={chromeLang}
                chromeDir={chromeDir}
              />
            </div>
          )}
        </FormField>
      );
    }

    case 'file': {
      const fileMessages = {
        ...DEFAULT_FORM_FILE_FIELD_MESSAGES,
        ...messages.files,
      };
      return (
        <FormField
          id={fieldId}
          label={labelNode}
          hint={
            readOnly ? undefined : (
              <>
                {helpNode}
                {helpNode && ' '}
                {wrapChromeText(
                  formFileHint(item, fileMessages, files?.anonymous),
                  chromeLang,
                  language,
                )}
              </>
            )
          }
          error={errorNode}
          required={isRequired}
          requiredLabel={requiredNode}
        >
          {(control) => (
            <FormFileField
              id={control.id}
              labelledBy={`${control.id}-label`}
              describedBy={control['aria-describedby']}
              item={item}
              value={value}
              onChange={(next) =>
                onFieldChange(item.key, next.length > 0 ? next : undefined)
              }
              onBlur={handleBlur}
              files={files}
              row={row}
              answerFiles={answerFiles}
              readOnly={readOnly}
              disabled={disabled}
              refusalNode={(refusal, typeNotAllowed) => {
                const text = fieldErrorNode(
                  item,
                  refusal,
                  { ...messages.validation, fileTypeNotAllowed: typeNotAllowed },
                  timeZone,
                  language,
                  defaultLanguage,
                  chromeLang,
                );
                // The author's text sits inside kit text of another language.
                return chromeLang ? (
                  <span lang={language} dir={formTextDirection(language)}>
                    {text}
                  </span>
                ) : (
                  text
                );
              }}
              missingText={messages.validation.fileMissing}
              messages={fileMessages}
              locale={intlFormattingLocales(language)[0]}
              chromeLang={chromeLang}
              chromeDir={chromeDir}
            />
          )}
        </FormField>
      );
    }
  }
}
