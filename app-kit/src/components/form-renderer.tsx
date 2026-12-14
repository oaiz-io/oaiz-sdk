import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';

import {
  collectLeafItems,
  DEFAULT_FORM_VALIDATION_MESSAGES,
  definitionFieldInstances,
  MAX_FIELD_INSTANCES,
  MAX_DECIMAL_EXPONENT,
  MAX_DECIMAL_SIGNIFICANT_DIGITS,
  MAX_DECIMAL_SCALE,
  textFor,
  ownEntry,
  setOwnEntry,
  validateItem,
  validatePage,
  validateRepeatGroup,
  type FormDefinition,
  type FormItem,
  type FormPage,
  type FormValidationError,
  type FormValidationMessages,
  type FormValues,
} from '../lib/form-logic';
import { cn } from '../lib/utils';
import type { DateTimeMessages } from './date-input';
import {
  fieldElementId,
  fieldErrorText,
  FormFieldItem,
  type FormFieldMessages,
} from './form-fields';
import { Stepper } from './stepper';
import { Button } from './ui/button';
import { ErrorSummary } from './ui/form-field';
import { Heading } from './ui/heading';
import { Text } from './ui/text';

export type FormRendererMode = 'preview' | 'answer' | 'readOnly';

export interface FormRendererMessages {
  required: string;
  yes: string;
  no: string;
  next: string;
  back: string;
  previewCheck: string;
  previewValidNotice: string;
  submit: string;
  errorSummaryTitle: string;
  stepsLabel: string;
  stepPosition: (step: number, total: number) => string;
  stepDone: string;
  pageTitleFallback: (index: number) => string;
  addInstance: (label: string) => string;
  removeInstance: (label: string, index: number) => string;
  instanceHeading: (label: string, index: number) => string;
  scaleNotSelected: string;
  invalidScale: string;
  emptyPage: string;
  tooLarge: string;
  validation: FormValidationMessages;
  dateTime?: Partial<DateTimeMessages>;
}

export const DEFAULT_FORM_RENDERER_MESSAGES: FormRendererMessages = {
  required: 'required',
  yes: 'Yes',
  no: 'No',
  next: 'Next',
  back: 'Back',
  previewCheck: 'Check answers',
  previewValidNotice:
    'All answers on this page are valid. Preview mode does not submit responses.',
  submit: 'Submit',
  errorSummaryTitle: 'Check the following fields',
  stepsLabel: 'Form steps',
  stepPosition: (step, total) => `Step ${step} of ${total}`,
  stepDone: 'done',
  pageTitleFallback: (index) => `Page ${index}`,
  addInstance: (label) => (label ? `Add ${label}` : 'Add entry'),
  removeInstance: (label, index) =>
    label ? `Remove ${label} ${index}` : `Remove entry ${index}`,
  instanceHeading: (label, index) =>
    label ? `${label} ${index}` : `Entry ${index}`,
  scaleNotSelected: 'Not selected',
  invalidScale: 'Check the scale minimum, maximum and step.',
  emptyPage: 'This page has no questions yet.',
  tooLarge: `This form needs more than ${MAX_FIELD_INSTANCES.toLocaleString('en')} fields, options and entries, so it cannot be shown. Reduce repeats or remove fields or options.`,
  validation: DEFAULT_FORM_VALIDATION_MESSAGES,
};

/** Swedish renderer chrome; the form's own texts come from its definition. */
export const SWEDISH_FORM_RENDERER_MESSAGES: FormRendererMessages = {
  required: 'obligatoriskt',
  yes: 'Ja',
  no: 'Nej',
  next: 'Nästa',
  back: 'Tillbaka',
  previewCheck: 'Kontrollera svar',
  previewValidNotice:
    'Alla svar på den här sidan är giltiga. Förhandsgranskningen skickar inga svar.',
  submit: 'Skicka',
  errorSummaryTitle: 'Kontrollera följande fält',
  stepsLabel: 'Formulärsteg',
  stepPosition: (step, total) => `Steg ${step} av ${total}`,
  stepDone: 'klar',
  pageTitleFallback: (index) => `Sida ${index}`,
  addInstance: (label) => (label ? `Lägg till ${label}` : 'Lägg till post'),
  removeInstance: (label, index) =>
    label ? `Ta bort ${label} ${index}` : `Ta bort post ${index}`,
  instanceHeading: (label, index) =>
    label ? `${label} ${index}` : `Post ${index}`,
  scaleNotSelected: 'Inte valt',
  invalidScale: 'Kontrollera skalans minimi- och maximivärden och steglängd.',
  emptyPage: 'Den här sidan har inga frågor ännu.',
  tooLarge: `Formuläret behöver fler än ${MAX_FIELD_INSTANCES.toLocaleString('sv')} fält, alternativ och poster och kan inte visas. Minska antalet upprepningar eller ta bort fält eller alternativ.`,
  validation: {
    required: 'Fyll i det här fältet.',
    invalidType: 'Ange ett giltigt värde.',
    minLength: (min) => `Ange minst ${min} tecken.`,
    maxLength: (max) => `Ange högst ${max} tecken.`,
    minValue: (min) => `Ange minst ${min}.`,
    maxValue: (max) => `Ange högst ${max}.`,
    invalidInteger: 'Ange ett heltal utan decimaltecken eller exponent.',
    invalidDecimal: 'Ange ett giltigt decimaltal.',
    decimalPrecision: `Ange högst ${MAX_DECIMAL_SIGNIFICANT_DIGITS} värdesiffror.`,
    decimalScale: `Ange högst ${MAX_DECIMAL_SCALE} decimaler.`,
    decimalExponent: `Använd en exponent mellan -${MAX_DECIMAL_EXPONENT} och ${MAX_DECIMAL_EXPONENT}.`,
    invalidDate: 'Ange ett giltigt datum (ÅÅÅÅ-MM-DD).',
    invalidTime: 'Ange en giltig tid (TT:MM).',
    invalidDateTime: 'Ange ett giltigt datum och en giltig tid.',
    invalidOption: 'Välj ett av alternativen.',
    duplicateOption: 'Varje alternativ kan bara väljas en gång.',
    minSelections: (min) => `Välj minst ${min} alternativ.`,
    maxSelections: (max) => `Välj högst ${max} alternativ.`,
    scaleRange: (min, max) => `Välj ett värde mellan ${min} och ${max}.`,
    scaleStep: (step) => `Välj ett värde i steg om ${step}.`,
    minInstances: (min) =>
      min === 1 ? 'Lägg till minst 1 post.' : `Lägg till minst ${min} poster.`,
    maxInstances: (max) =>
      max === 1 ? 'Lägg till högst 1 post.' : `Lägg till högst ${max} poster.`,
    invalidInstance: 'Kontrollera posterna i den här gruppen.',
  },
  dateTime: {
    zone: (zone) => `Tidszon: ${zone}`,
    invalid: 'Ange ett giltigt datum, en giltig tid och en tidszon.',
    gap: 'Den här tiden finns inte eftersom klockan ställs fram. Välj en annan tid.',
    ambiguous: 'Den här tiden inträffar två gånger. Välj vilken som gäller.',
    occurrence: 'Tillfälle',
    choose: 'Välj ett tillfälle',
    earlier: (offset) => `Första tillfället (${offset})`,
    later: (offset) => `Andra tillfället (${offset})`,
    beforeMin: (min) => `Välj ett datum och en tid från och med ${min}.`,
    afterMax: (max) => `Välj ett datum och en tid till och med ${max}.`,
  },
};

/** Renderer chrome for a form language: Swedish for `sv`, English otherwise. */
export function formRendererMessagesFor(
  language: string,
): FormRendererMessages {
  return language.toLowerCase().split('-')[0] === 'sv'
    ? SWEDISH_FORM_RENDERER_MESSAGES
    : DEFAULT_FORM_RENDERER_MESSAGES;
}

export interface FormRendererProps {
  definition: FormDefinition;
  values: FormValues;
  onChange: (values: FormValues, editedKey: string) => void;
  language?: string;
  messages?: Partial<FormRendererMessages>;
  mode?: FormRendererMode;
  timeZone?: string;
  onComplete?: (values: FormValues) => void;
  onPageChange?: (pageIndex: number) => void;
  className?: string;
}

interface SummaryEntry {
  id: string;
  label: string;
  message: string;
}

function buildErrorSummaryEntries(
  page: FormPage,
  errors: Record<string, FormValidationError>,
  idPrefix: string,
  language: string,
  defaultLanguage: string,
  messages: FormRendererMessages,
  timeZone: string,
): SummaryEntry[] {
  const entries: SummaryEntry[] = [];
  for (const item of collectLeafItems(page.items)) {
    const error = ownEntry(errors, item.key);
    if (!error) continue;
    const itemLabel =
      textFor(item.label, language, defaultLanguage) || item.key;

    if (
      item.type === 'group' &&
      item.repeat &&
      error.code === 'invalid_instance' &&
      error.instanceErrors
    ) {
      const childLeaves = collectLeafItems(item.items ?? []);
      const indices = Object.keys(error.instanceErrors)
        .map(Number)
        .sort((a, b) => a - b);
      for (const idx of indices) {
        const rowErrors = error.instanceErrors[idx];
        if (!rowErrors) continue;
        const instancePrefix = `${fieldElementId(idPrefix, item.key)}-${idx}`;
        const instanceLabel = messages.instanceHeading(itemLabel, idx + 1);
        for (const leaf of childLeaves) {
          const leafError = ownEntry(rowErrors, leaf.key);
          if (!leafError) continue;
          const leafLabel =
            textFor(leaf.label, language, defaultLanguage) || leaf.key;
          entries.push({
            id: fieldElementId(instancePrefix, leaf.key),
            label: `${instanceLabel} — ${leafLabel}`,
            message: fieldErrorText(
              leaf,
              leafError,
              messages.validation,
              timeZone,
            ),
          });
        }
      }
      continue;
    }

    entries.push({
      id: fieldElementId(idPrefix, item.key),
      label: itemLabel,
      message: fieldErrorText(item, error, messages.validation, timeZone),
    });
  }
  return entries;
}

/**
 * Renders a form definition from app-kit components with typed answer values,
 * repeat-group bounds, multi-page navigation and accessible validation feedback.
 */
export function FormRenderer({
  definition,
  values,
  onChange,
  language,
  messages: messageOverrides,
  mode = 'preview',
  timeZone,
  onComplete,
  onPageChange,
  className,
}: FormRendererProps) {
  const idPrefix = useId();
  const activeLanguage = language ?? definition.defaultLanguage;
  const resolvedTimeZone = useMemo(
    () => timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    [timeZone],
  );
  const messages = useMemo<FormRendererMessages>(() => {
    const base = formRendererMessagesFor(activeLanguage);
    return {
      ...base,
      ...messageOverrides,
      validation: {
        ...base.validation,
        ...messageOverrides?.validation,
      },
      dateTime: { ...base.dateTime, ...messageOverrides?.dateTime },
    };
  }, [activeLanguage, messageOverrides]);
  const fieldInstances = useMemo(
    () => definitionFieldInstances(definition),
    [definition],
  );
  const fieldMessages = useMemo<FormFieldMessages>(
    () => ({
      required: messages.required,
      yes: messages.yes,
      no: messages.no,
      addInstance: messages.addInstance,
      removeInstance: messages.removeInstance,
      instanceHeading: messages.instanceHeading,
      scaleNotSelected: messages.scaleNotSelected,
      invalidScale: messages.invalidScale,
      validation: messages.validation,
      dateTime: messages.dateTime,
    }),
    [messages],
  );

  const pages = definition.pages;
  const [rawPageIndex, setRawPageIndex] = useState(0);
  const pageIndex =
    pages.length === 0 ? 0 : Math.min(rawPageIndex, pages.length - 1);
  const currentPage = pages[pageIndex];

  const [errors, setErrors] = useState<Record<string, FormValidationError>>({});
  // A blur between mouse down and mouse up must not move the pressed
  // control out from under the pointer before the browser targets the click.
  const [pressedErrors, setPressedErrors] = useState<typeof errors | null>(null);
  const visibleErrors = pressedErrors ?? errors;
  useLayoutEffect(() => {
    if (!pressedErrors) return;
    const controller = new AbortController();
    const release = () => setPressedErrors(null);
    const options = { capture: true, signal: controller.signal };
    window.addEventListener('mouseup', release, options);
    window.addEventListener('pointercancel', release, options);
    window.addEventListener('dragstart', release, options);
    window.addEventListener('keydown', release, options);
    window.addEventListener('blur', release, { signal: controller.signal });
    return () => controller.abort();
  }, [pressedErrors]);

  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [errorAttempt, setErrorAttempt] = useState(0);
  const [validatedDefinition, setValidatedDefinition] = useState<FormDefinition | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const movedPage = useRef(false);

  useLayoutEffect(() => {
    if (errorAttempt > 0) {
      summaryRef.current?.focus();
    }
  }, [errorAttempt]);

  useEffect(() => {
    if (movedPage.current) {
      movedPage.current = false;
      headingRef.current?.focus();
    }
  }, [pageIndex]);

  const itemByKey = useMemo(() => {
    const map = new Map<string, FormItem>();
    if (!currentPage) return map;
    for (const item of collectLeafItems(currentPage.items)) {
      map.set(item.key, item);
    }
    return map;
  }, [currentPage]);

  const [checkedItems, setCheckedItems] = useState(itemByKey);
  if (checkedItems !== itemByKey) {
    setCheckedItems(itemByKey);
    const retained = Object.entries(errors).filter(([key]) =>
      itemByKey.has(key) &&
      JSON.stringify(checkedItems.get(key)) === JSON.stringify(itemByKey.get(key)),
    );
    if (retained.length !== Object.keys(errors).length) {
      setErrors(Object.fromEntries(retained));
    }
  }

  const readOnly = mode === 'readOnly';
  const hasMultiplePages = pages.length > 1;
  const isFirstPage = pageIndex === 0;
  const isLastPage = pages.length <= 1 || pageIndex === pages.length - 1;

  function goToPage(nextIndex: number) {
    if (nextIndex < 0 || nextIndex >= pages.length || nextIndex === pageIndex) {
      return;
    }
    movedPage.current = true;
    setRawPageIndex(nextIndex);
    setErrors({});
    setValidatedDefinition(null);
    onPageChange?.(nextIndex);
  }

  function handleFieldChange(key: string, nextValue: unknown) {
    if (readOnly) return;
    const nextValues: FormValues = { ...values };
    if (nextValue === undefined) {
      delete nextValues[key];
    } else {
      setOwnEntry(nextValues, key, nextValue);
    }
    onChange(nextValues, key);
    setValidatedDefinition(null);
    setTouched((prev) =>
      ownEntry(prev, key) ? prev : { ...prev, [key]: true },
    );

    if (ownEntry(errors, key)) {
      const item = itemByKey.get(key);
      if (item) {
        const previous = ownEntry(values, key);
        const removed = item.repeat && Array.isArray(previous) && Array.isArray(nextValue) && nextValue.length < previous.length
          ? previous.findIndex((entry, index) => entry !== nextValue[index])
          : -1;
        const rows = ownEntry(errors, key)?.instanceErrors;
        const problem = item.repeat
          ? validateRepeatGroup(item, nextValue, incompleteInputs(key, removed), (index, field) => {
              const source = removed >= 0 && index >= removed ? index + 1 : index;
              return !!ownEntry(rows?.[source] ?? {}, field);
            })
          : validateItem(item, nextValue, incompleteInputs());
        setErrors((prev) => {
          const updated = { ...prev };
          if (problem) setOwnEntry(updated, key, problem);
          else delete updated[key];
          return updated;
        });
      }
    }
  }

  function handleFieldBlur(key: string, entry?: { index: number; field: string }) {
    if (readOnly || !ownEntry(touched, key)) return;
    const item = itemByKey.get(key);
    if (!item) return;
    const value = ownEntry(values, key);
    const rows = ownEntry(errors, key)?.instanceErrors;
    const problem = entry
      ? validateRepeatGroup(item, value, incompleteInputs(), (index, field) =>
          (index === entry.index && field === entry.field) || !!ownEntry(rows?.[index] ?? {}, field),
        )
      : validateItem(item, value, incompleteInputs());
    setErrors((prev) => {
      if (!problem && !ownEntry(prev, key)) return prev;
      const updated = { ...prev };
      if (problem) setOwnEntry(updated, key, problem);
      else delete updated[key];
      return updated;
    });
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !currentPage) return;

    const found = validatePage(currentPage, values, incompleteInputs());
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setValidatedDefinition(null);
      setErrorAttempt((count) => count + 1);
      return;
    }

    if (!isLastPage) {
      goToPage(pageIndex + 1);
      return;
    }

    if (mode === 'preview') {
      setValidatedDefinition(definition);
    }
    onComplete?.(values);
  }

  function incompleteInputs(changedKey?: string, removed = -1) {
    // Partial native edits can leave the value empty without firing a change.
    const incomplete = new Set<string>();
    for (const control of formRef.current?.elements ?? []) {
      if (control instanceof HTMLInputElement && control.validity.badInput) {
        incomplete.add(
          control.closest('[data-temporal-field]')?.id ?? control.id,
        );
      }
    }
    return (item: FormItem, group?: FormItem, index?: number) => {
      // The DOM still has the old indices until React commits the removal.
      if (group?.key === changedKey && removed >= 0 && index !== undefined && index >= removed) {
        index += 1;
      }
      const prefix = group
        ? `${fieldElementId(idPrefix, group.key)}-${index}`
        : idPrefix;
      return incomplete.has(fieldElementId(prefix, item.key));
    };
  }

  if (fieldInstances > MAX_FIELD_INSTANCES) {
    return (
      <div lang={activeLanguage} className={cn('min-w-0', className)}>
        <Text role="alert" size="sm" variant="destructive">
          {messages.tooLarge}
        </Text>
      </div>
    );
  }

  if (!currentPage) {
    return (
      <div lang={activeLanguage} className={cn('min-w-0', className)}>
        <Text size="sm" variant="muted">
          {messages.emptyPage}
        </Text>
      </div>
    );
  }

  const pageTitle =
    textFor(currentPage.title, activeLanguage, definition.defaultLanguage) ||
    (hasMultiplePages ? messages.pageTitleFallback(pageIndex + 1) : '');

  const summaryEntries = buildErrorSummaryEntries(
    currentPage,
    visibleErrors,
    idPrefix,
    activeLanguage,
    definition.defaultLanguage,
    messages,
    resolvedTimeZone,
  );

  const steps = hasMultiplePages
    ? pages.map((page, index) => ({
        key: page.key,
        label:
          textFor(page.title, activeLanguage, definition.defaultLanguage) ||
          messages.pageTitleFallback(index + 1),
      }))
    : [];

  return (
    <div
      lang={activeLanguage}
      className={cn('mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-section [overflow-wrap:anywhere]', className)}
    >
      {hasMultiplePages && (
        <Stepper
          steps={steps}
          current={currentPage.key}
          label={messages.stepsLabel}
          messages={{
            position: messages.stepPosition,
            done: messages.stepDone,
          }}
          onStepSelect={(stepKey) => {
            const target = pages.findIndex((page) => page.key === stepKey);
            if (target >= 0 && target < pageIndex) {
              goToPage(target);
            }
          }}
        />
      )}

      <form
        ref={formRef}
        onMouseDownCapture={(event) => {
          if (
            event.button === 0 &&
            event.target !== document.activeElement &&
            event.currentTarget.contains(document.activeElement)
          ) {
            setPressedErrors(errors);
          }
        }}
        onInput={() => setValidatedDefinition(null)}
        onKeyUp={(event) => {
          if (
            event.target instanceof HTMLInputElement &&
            event.target.validity.badInput
          )
            setValidatedDefinition(null);
        }}
        noValidate
        onSubmit={handleFormSubmit}
        className="flex min-w-0 flex-col gap-section"
      >
        {pageTitle && (
          <Heading
            ref={headingRef}
            level={2}
            tabIndex={-1}
            className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {pageTitle}
          </Heading>
        )}

        <ErrorSummary
          ref={summaryRef}
          title={messages.errorSummaryTitle}
          errors={summaryEntries}
        />

        {currentPage.items.length === 0 ? (
          <Text size="sm" variant="muted">
            {messages.emptyPage}
          </Text>
        ) : (
          <div className="flex min-w-0 flex-col gap-section">
            {currentPage.items.map((item) => (
              <FormFieldItem
                key={item.key}
                item={item}
                idPrefix={idPrefix}
                language={activeLanguage}
                defaultLanguage={definition.defaultLanguage}
                values={values}
                onFieldChange={handleFieldChange}
                onFieldBlur={handleFieldBlur}
                errors={visibleErrors}
                messages={fieldMessages}
                disabled={readOnly}
                timeZone={resolvedTimeZone}
              />
            ))}
          </div>
        )}

        {validatedDefinition === definition && mode === 'preview' && (
          <Text role="status" size="sm" variant="muted">
            {messages.previewValidNotice}
          </Text>
        )}

        {(!readOnly || hasMultiplePages) && (
          <div className="flex flex-wrap items-center justify-between gap-inline pt-inline">
            <div>
              {!isFirstPage && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => goToPage(pageIndex - 1)}
                  className="min-h-11"
                >
                  {messages.back}
                </Button>
              )}
            </div>
            <div>
              {readOnly ? (
                !isLastPage && (
                  <Button
                    type="button"
                    onClick={() => goToPage(pageIndex + 1)}
                    className="min-h-11"
                  >
                    {messages.next}
                  </Button>
                )
              ) : !isLastPage ? (
                <Button type="submit" className="min-h-11">
                  {messages.next}
                </Button>
              ) : (
                <Button type="submit" className="min-h-11">
                  {mode === 'answer' ? messages.submit : messages.previewCheck}
                </Button>
              )}
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
