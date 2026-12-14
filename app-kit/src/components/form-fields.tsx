import { useEffect, useRef, useState, type FocusEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Temporal } from 'temporal-polyfill';

import {
  canAddInstance,
  canRemoveInstance,
  effectiveRepeatMin,
  effectiveScaleStep,
  emptyInstance,
  formatValidationError,
  numberLiteralHoldsExactly,
  ownEntry,
  setOwnEntry,
  textFor,
  type FormItem,
  type FormRepeatInstance,
  type FormValidationError,
  type FormValidationMessages,
  type FormValues,
} from '../lib/form-logic';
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
  'input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), [role="slider"]:not([aria-disabled="true"]), [role="checkbox"]:not(:disabled)';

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
  label: string;
  help: string;
  error?: string;
  value: unknown;
  onChange: (value: unknown) => void;
  onBlur: () => void;
  required: boolean;
  requiredLabel: string;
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
  messages,
  disabled,
  timeZone,
}: {
  fieldId: string;
  label: string;
  help: string;
  error?: string;
  value: unknown;
  onChange: (value: unknown) => void;
  onBlur: () => void;
  required: boolean;
  messages: FormFieldMessages;
  disabled?: boolean;
  timeZone: string;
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
        requiredLabel={messages.required}
        disabled={disabled}
        value={wallValue}
        timeZone={timeZone}
        disambiguation={effectiveDisambiguation}
        messages={messages.dateTime}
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
  errorText,
  value,
  language,
  defaultLanguage,
  required,
  messages,
  disabled,
  onFieldChange,
  onBlur,
}: {
  item: FormItem;
  fieldId: string;
  label: string;
  help: string;
  errorText: string | undefined;
  value: unknown;
  language: string;
  defaultLanguage: string;
  required: boolean;
  messages: FormFieldMessages;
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
    label: textFor(opt.label, language, defaultLanguage),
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
        error={errorText}
        required={required}
        requiredLabel={messages.required}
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
  timeZone,
  instanceVisible,
  instanceRequired,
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
  timeZone: string;
  instanceVisible?: readonly Readonly<Record<string, boolean>>[];
  instanceRequired?: readonly Readonly<Record<string, boolean>>[];
}) {
  const label = textFor(item.label, language, defaultLanguage);
  const help = textFor(item.help, language, defaultLanguage);
  const instances: FormRepeatInstance[] = Array.isArray(value)
    ? (value as FormRepeatInstance[])
    : [];
  const fieldId = fieldElementId(idPrefix, item.key);
  const isRequired = required || effectiveRepeatMin(item) > 0;
  const groupError =
    error && (error.code !== 'invalid_instance' || !error.instanceErrors)
      ? formatValidationError(error, messages.validation, {
          item,
          language,
          defaultLanguage,
        })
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
    help ? `${fieldId}-hint` : undefined,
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
              {label}
            </span>
            {isRequired && (
              <span className="ml-1 text-xs font-normal text-muted-foreground">
                ({messages.required})
              </span>
            )}
          </>
        }
        disabled={disabled}
        aria-describedby={describedBy}
      >
        {help && (
          <Text id={`${fieldId}-hint`} size="sm" variant="muted">
            {help}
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
                  legend={messages.instanceHeading(label, index + 1)}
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
                        timeZone={timeZone}
                        visibleMap={instanceVisible?.[index]}
                        requiredMap={instanceRequired?.[index]}
                      />
                    ))}
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!allowRemove}
                        onClick={() => handleRemove(index)}
                        className="h-auto min-h-11 max-w-full whitespace-normal [overflow-wrap:anywhere]"
                      >
                        <Trash2 aria-hidden="true" />
                        {messages.removeInstance(label, index + 1)}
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
              disabled={!allowAdd}
              onClick={handleAdd}
              className="h-auto min-h-11 max-w-full whitespace-normal [overflow-wrap:anywhere]"
            >
              <Plus aria-hidden="true" />
              {messages.addInstance(label)}
            </Button>
          </div>
        </div>
      </FieldGroup>
    </div>
  );
}

export function fieldErrorText(
  item: FormItem,
  error: FormValidationError,
  messages: FormValidationMessages,
  timeZone: string,
  language: string,
  defaultLanguage: string,
): string {
  const context = { item, language, defaultLanguage };
  if (item.type === 'datetime' && typeof error.limit === 'string') {
    const local = Temporal.Instant.from(error.limit).toZonedDateTimeISO(
      timeZone,
    );
    const limit =
      local.toPlainDateTime().toString().replace('T', ' ') + ' ' + local.offset;
    return formatValidationError({ ...error, limit }, messages, context);
  }
  return formatValidationError(error, messages, context);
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
  timeZone,
  visibleMap,
  requiredMap,
  instanceVisible,
  instanceRequired,
  calculatedText,
  announcedCalculated,
}: FormFieldItemProps) {
  if (visibleMap !== undefined && ownEntry(visibleMap, item.key) === false) {
    return null;
  }

  const fieldId = fieldElementId(idPrefix, item.key);
  const label = textFor(item.label, language, defaultLanguage);
  const help = textFor(item.help, language, defaultLanguage);
  const isRequired =
    requiredMap !== undefined
      ? ownEntry(requiredMap, item.key) === true
      : Boolean(item.required);
  const rawError = ownEntry(errors, item.key);
  const errorText = rawError
    ? fieldErrorText(
        item,
        rawError,
        messages.validation,
        timeZone,
        language,
        defaultLanguage,
      )
    : undefined;
  const value = ownEntry(values, item.key);
  const handleBlur = () => onFieldBlur?.(item.key);

  switch (item.type) {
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
            {label}
          </Text>
          {help && (
            <Text id={`${fieldId}-hint`} size="sm" variant="muted">
              {help}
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
              ? `${label}: ${announcedValue}`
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
            timeZone={timeZone}
            instanceVisible={ownEntry(instanceVisible, item.key)}
            instanceRequired={ownEntry(instanceRequired, item.key)}
          />
        );
      }
      return (
        <FieldGroup
          legend={label}
          description={help || undefined}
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
                timeZone={timeZone}
                visibleMap={visibleMap}
                requiredMap={requiredMap}
                instanceVisible={instanceVisible}
                instanceRequired={instanceRequired}
                calculatedText={calculatedText}
                announcedCalculated={announcedCalculated}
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
          label={label}
          hint={help || undefined}
          error={errorText}
          required={isRequired}
          requiredLabel={messages.required}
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
          label={label}
          help={help}
          error={errorText}
          value={value}
          onChange={(next) => onFieldChange(item.key, next)}
          onBlur={handleBlur}
          required={isRequired}
          requiredLabel={messages.required}
          disabled={disabled}
          integer
        />
      );

    case 'decimal':
      return (
        <NumberFieldInput
          item={item}
          fieldId={fieldId}
          label={label}
          help={help}
          error={errorText}
          value={value}
          onChange={(next) => onFieldChange(item.key, next)}
          onBlur={handleBlur}
          required={isRequired}
          requiredLabel={messages.required}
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
            badInputMessage={messages.validation.invalidDate}
            label={label}
            hint={help || undefined}
            error={errorText}
            required={isRequired}
            requiredLabel={messages.required}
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
            badInputMessage={messages.validation.invalidTime}
            label={label}
            hint={help || undefined}
            error={errorText}
            required={isRequired}
            requiredLabel={messages.required}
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
          label={label}
          help={help}
          error={errorText}
          value={value}
          onChange={(next) => onFieldChange(item.key, next)}
          onBlur={handleBlur}
          required={isRequired}
          messages={messages}
          disabled={disabled}
          timeZone={timeZone}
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
            label={label}
            name={fieldId}
            value={selected}
            options={[
              { value: 'true', label: messages.yes },
              { value: 'false', label: messages.no },
            ]}
            description={help || undefined}
            error={errorText}
            required={isRequired}
            requiredLabel={messages.required}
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
          label={label}
          help={help}
          errorText={errorText}
          value={value}
          language={language}
          defaultLanguage={defaultLanguage}
          required={isRequired}
          messages={messages}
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
        help ? `${fieldId}-hint` : undefined,
        errorText ? `${fieldId}-error` : undefined,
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
              {label}
              {isRequired && (
                <span className="ml-1 text-xs font-normal text-muted-foreground">
                  ({messages.required})
                </span>
              )}
            </>
          }
          disabled={disabled}
          aria-describedby={describedBy}
          onBlur={(event) => handleContainerBlur(event, handleBlur)}
        >
          {help && (
            <Text id={`${fieldId}-hint`} size="sm" variant="muted">
              {help}
            </Text>
          )}
          <div className="grid gap-inline">
            {options.map((opt, index) => {
              const optionId = index === 0 ? fieldId : `${fieldId}-${index}`;
              const optionLabel = textFor(opt.label, language, defaultLanguage);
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
                    aria-invalid={errorText ? true : undefined}
                    aria-describedby={describedBy}
                    onCheckedChange={(state) =>
                      toggleOption(opt.value, state === true)
                    }
                  />
                  <span className="text-sm font-medium">{optionLabel}</span>
                </label>
              );
            })}
          </div>
          {errorText && (
            <Text id={`${fieldId}-error`} size="sm" variant="destructive">
              {errorText}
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
            {label} — {messages.invalidScale}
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
      const minLabel = textFor(scale.minLabel, language, defaultLanguage);
      const maxLabel = textFor(scale.maxLabel, language, defaultLanguage);

      return (
        <FormField
          id={fieldId}
          label={label}
          hint={help || undefined}
          error={errorText}
          required={isRequired}
          requiredLabel={messages.required}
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
                  <span id={fieldId + '-required'} className="sr-only">
                    {messages.required}
                  </span>
                )}
                <span id={fieldId + '-minimum'}>
                  {scale.min}
                  {minLabel ? ` · ${minLabel}` : ''}
                </span>
                <Text
                  as="span"
                  size="sm"
                  weight="medium"
                  variant={hasValue ? 'default' : 'muted'}
                  className="tabular-nums"
                >
                  {hasValue ? String(value) : messages.scaleNotSelected}
                </Text>
                <span id={fieldId + '-maximum'}>
                  {lastOnGrid}
                  {maxLabel ? ` · ${maxLabel}` : ''}
                </span>
              </div>
            </div>
          )}
        </FormField>
      );
    }
  }
}
