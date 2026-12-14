import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react';

import { ExpressionError } from '../lib/form-expression';
import {
  collectLeafItems,
  DEFAULT_FORM_VALIDATION_MESSAGES,
  definitionFieldInstances,
  fieldErrorsToMap,
  inspectAnswers,
  MAX_FIELD_INSTANCES,
  MAX_DECIMAL_EXPONENT,
  MAX_DECIMAL_SIGNIFICANT_DIGITS,
  MAX_DECIMAL_SCALE,
  ownEntry,
  resolveForm,
  setOwnEntry,
  textFor,
  validateAnswers,
  type FormDefinition,
  type FormItem,
  type FormPage,
  type FormResolution,
  type FormValidationError,
  type FormValidationMessages,
  type FormValues,
  type ValidateAnswersOptions,
} from '../lib/form-logic';
import { cn } from '../lib/utils';
import type { DateTimeMessages } from './date-input';
import {
  fieldElementId,
  formatCalculatedDisplay,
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
  ruleEvaluationFailed?: string;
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
  ruleEvaluationFailed:
    'This form’s rules could not be checked. Contact the form owner.',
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
  ruleEvaluationFailed:
    'Det gick inte att kontrollera formulärets regler. Kontakta formulärets ägare.',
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
    invalidFormat: (format) => {
      switch (format) {
        case 'email':
          return 'Ange en giltig e-postadress.';
        case 'phone':
          return 'Ange ett giltigt telefonnummer.';
        case 'postcode':
          return 'Ange ett giltigt postnummer.';
        case 'personnummer':
          return 'Ange ett giltigt personnummer.';
        default:
          return 'Ange ett värde i rätt format.';
      }
    },
    patternMismatch: 'Ange ett värde som följer mönstret.',
    ruleFailed: 'Det här svaret är inte giltigt.',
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

export type FormRuleStateKind = 'visible' | 'required' | 'rule' | 'calculated';

export interface FormRuleState {
  source: string;
  kind: FormRuleStateKind;
  result: boolean;
  pageKey?: string;
  itemKey?: string;
  ruleKey?: string;
}

export interface FormRendererState {
  pageIndex: number;
  pageCount: number;
  visibleKeys: string[];
  requiredKeys: string[];
  calculated: Record<string, string>;
  errors: number;
  rules: FormRuleState[];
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
  onStateChange?: (state: FormRendererState) => void;
  className?: string;
}

interface SummaryEntry {
  id: string;
  label: string;
  message: string;
  pageKey: string;
}

const EMPTY_RESOLUTION: FormResolution = {
  visiblePages: {},
  visible: {},
  required: {},
  visibleKeys: [],
  requiredKeys: [],
  calculated: {},
  calculatedText: {},
  stored: {},
  fired: {},
  instanceVisible: {},
  instanceRequired: {},
};

function collectVisibleCalculatedItems(
  items: readonly FormItem[],
  visibleMap: Readonly<Record<string, boolean>>,
): FormItem[] {
  const result: FormItem[] = [];
  for (const item of items) {
    if (ownEntry(visibleMap, item.key) !== true) continue;
    if (item.type === 'calculated') {
      result.push(item);
      continue;
    }
    if (item.type === 'group' && !item.repeat) {
      result.push(
        ...collectVisibleCalculatedItems(item.items ?? [], visibleMap),
      );
    }
  }
  return result;
}

function readPageCalculatedDisplay(
  page: FormPage | undefined,
  resolution: FormResolution,
): Record<string, string> {
  const snapshot: Record<string, string> = {};
  if (!page) return snapshot;
  for (const item of collectVisibleCalculatedItems(
    page.items,
    resolution.visible,
  )) {
    const formatted = formatCalculatedDisplay(
      ownEntry(resolution.calculatedText, item.key),
      item.decimals,
      item.dataType,
    );
    setOwnEntry(snapshot, item.key, formatted);
  }
  return snapshot;
}

function buildCalculatedDisplayMap(
  definition: FormDefinition,
  resolution: FormResolution,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const page of definition.pages) {
    if (ownEntry(resolution.visiblePages, page.key) !== true) continue;
    for (const item of collectVisibleCalculatedItems(
      page.items,
      resolution.visible,
    )) {
      const rawText = ownEntry(resolution.calculatedText, item.key);
      if (rawText === undefined) continue;
      setOwnEntry(
        result,
        item.key,
        formatCalculatedDisplay(rawText, item.decimals, item.dataType),
      );
    }
  }
  return result;
}

function isWorkLimitError(error: unknown): boolean {
  return (
    error instanceof ExpressionError && error.code === 'work_limit_exceeded'
  );
}

type RuleOutcomes = ReturnType<typeof inspectAnswers>['ruleOutcomes'];

function buildRuleStates(
  definition: FormDefinition,
  resolution: FormResolution,
  ruleOutcomes?: RuleOutcomes,
): FormRuleState[] {
  const rules: FormRuleState[] = [];

  const walkItems = (items: readonly FormItem[], pageKey: string) => {
    for (const item of items) {
      if (item.visibleWhen !== undefined && item.visibleWhen !== null) {
        const source = `item:${item.key}:visible`;
        const fired = ownEntry(resolution.fired, source);
        if (typeof fired === 'boolean') {
          rules.push({
            source,
            kind: 'visible',
            pageKey,
            itemKey: item.key,
            result: fired,
          });
        }
      }
      if (item.requiredWhen !== undefined && item.requiredWhen !== null) {
        const source = `item:${item.key}:required`;
        const fired = ownEntry(resolution.fired, source);
        if (typeof fired === 'boolean') {
          rules.push({
            source,
            kind: 'required',
            pageKey,
            itemKey: item.key,
            result: ownEntry(resolution.required, item.key) === true,
          });
        }
      }
      if (item.type === 'calculated') {
        const source = `item:${item.key}:calculated`;
        const fired = ownEntry(resolution.fired, source);
        if (typeof fired === 'boolean') {
          rules.push({
            source,
            kind: 'calculated',
            pageKey,
            itemKey: item.key,
            result: fired,
          });
        }
        continue;
      }
      if (item.type === 'group') {
        walkItems(item.items ?? [], pageKey);
        continue;
      }
      if (ruleOutcomes && item.rules) {
        for (const rule of item.rules) {
          const source = `item:${item.key}:rule:${rule.key}`;
          const outcome = ruleOutcomes.get(source);
          if (outcome === 'passed' || outcome === 'failed') {
            rules.push({
              source,
              kind: 'rule',
              pageKey,
              itemKey: item.key,
              ruleKey: rule.key,
              result: outcome === 'passed',
            });
          }
        }
      }
    }
  };

  for (const page of definition.pages) {
    if (page.visibleWhen !== undefined && page.visibleWhen !== null) {
      const source = `page:${page.key}:visible`;
      const fired = ownEntry(resolution.fired, source);
      if (typeof fired === 'boolean') {
        rules.push({
          source,
          kind: 'visible',
          pageKey: page.key,
          result: fired,
        });
      }
    }
    walkItems(page.items, page.key);
  }

  return rules;
}

function filterInstanceErrors(
  problem: FormValidationError,
  previous: FormValidationError | undefined,
  removed: number,
  entry?: { index: number; field: string },
): FormValidationError | undefined {
  if (!problem.instanceErrors) return problem;
  const instanceErrors: NonNullable<FormValidationError['instanceErrors']> = {};
  for (const [row, fields] of Object.entries(problem.instanceErrors)) {
    const index = Number(row);
    const source = removed >= 0 && index >= removed ? index + 1 : index;
    const retained = Object.entries(fields).filter(
      ([field]) =>
        (entry?.index === index && entry.field === field) ||
        !!ownEntry(previous?.instanceErrors?.[source] ?? {}, field),
    );
    if (retained.length) instanceErrors[index] = Object.fromEntries(retained);
  }
  return Object.keys(instanceErrors).length
    ? { ...problem, instanceErrors }
    : undefined;
}

function buildErrorSummaryEntries(
  visiblePages: readonly FormPage[],
  resolution: FormResolution,
  errors: Record<string, FormValidationError>,
  idPrefix: string,
  language: string,
  defaultLanguage: string,
  messages: FormRendererMessages,
  timeZone: string,
): SummaryEntry[] {
  const entries: SummaryEntry[] = [];

  const visitItems = (items: readonly FormItem[], pageKey: string) => {
    for (const item of items) {
      if (ownEntry(resolution.visible, item.key) !== true) continue;
      if (item.type === 'calculated') continue;
      if (item.type === 'group' && !item.repeat) {
        visitItems(item.items ?? [], pageKey);
        continue;
      }

      const error = ownEntry(errors, item.key);
      if (!error) continue;
      const itemLabel =
        textFor(item.label, language, defaultLanguage) || item.key;

      if (error.code !== 'invalid_instance' || !error.instanceErrors) {
        entries.push({
          id: fieldElementId(idPrefix, item.key),
          label: itemLabel,
          message: fieldErrorText(
            item,
            error,
            messages.validation,
            timeZone,
            language,
            defaultLanguage,
          ),
          pageKey,
        });
      }

      if (item.type === 'group' && item.repeat && error.instanceErrors) {
        const childLeaves = collectLeafItems(item.items ?? []);
        const instVisRows = ownEntry(resolution.instanceVisible, item.key);
        const indices = Object.keys(error.instanceErrors)
          .map(Number)
          .sort((a, b) => a - b);
        for (const idx of indices) {
          const rowErrors = error.instanceErrors[idx];
          if (!rowErrors) continue;
          const instVisRow = instVisRows?.[idx];
          const instancePrefix = `${fieldElementId(idPrefix, item.key)}-${idx}`;
          const instanceLabel = messages.instanceHeading(itemLabel, idx + 1);
          for (const leaf of childLeaves) {
            if (instVisRow && ownEntry(instVisRow, leaf.key) !== true) {
              continue;
            }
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
                language,
                defaultLanguage,
              ),
              pageKey,
            });
          }
        }
      }
    }
  };

  for (const page of visiblePages) {
    visitItems(page.items, page.key);
  }
  return entries;
}

/**
 * Renders a form definition from app-kit components with typed answer values,
 * expression-driven visibility, required markers, calculated values,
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
  onStateChange,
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
      ruleEvaluationFailed:
        messageOverrides?.ruleEvaluationFailed ?? base.ruleEvaluationFailed,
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

  const lastChangedKeyRef = useRef<string | undefined>(undefined);
  const resolvedForm = useMemo<FormResolution | null>(() => {
    if (fieldInstances > MAX_FIELD_INSTANCES) {
      return EMPTY_RESOLUTION;
    }
    try {
      const changedKey = lastChangedKeyRef.current;
      return resolveForm(
        definition,
        values,
        changedKey ? { changedKey } : undefined,
      );
    } catch (error) {
      if (!isWorkLimitError(error)) throw error;
      return null;
    }
  }, [definition, fieldInstances, values]);
  const resolution = resolvedForm ?? EMPTY_RESOLUTION;
  const evaluationBlocked =
    resolvedForm === null || fieldInstances > MAX_FIELD_INSTANCES;

  const visiblePages = useMemo(
    () =>
      definition.pages.filter(
        (page) => ownEntry(resolution.visiblePages, page.key) === true,
      ),
    [definition.pages, resolution.visiblePages],
  );

  const [pageAnchor, setPageAnchor] = useState<{
    key: string | null;
    fallbackIndex: number;
  }>(() => ({
    key: definition.pages[0]?.key ?? null,
    fallbackIndex: 0,
  }));

  const anchoredIndex =
    pageAnchor.key !== null
      ? visiblePages.findIndex((page) => page.key === pageAnchor.key)
      : -1;
  const pageIndex =
    visiblePages.length === 0
      ? 0
      : anchoredIndex >= 0
        ? anchoredIndex
        : Math.min(pageAnchor.fallbackIndex, visiblePages.length - 1);
  const currentPage = visiblePages[pageIndex];

  const [checkedRules, setCheckedRules] = useState<{
    definition: FormDefinition;
    values: FormValues;
    outcomes: RuleOutcomes;
  } | null>(null);
  const ruleOutcomes =
    checkedRules?.definition === definition && checkedRules.values === values
      ? checkedRules.outcomes
      : undefined;
  const [errors, setErrors] = useState<Record<string, FormValidationError>>({});
  // A blur between mouse down and mouse up must not move the pressed
  // control out from under the pointer before the browser targets the click.
  const [pressedErrors, setPressedErrors] = useState<typeof errors | null>(
    null,
  );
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
  const [validatedDefinition, setValidatedDefinition] =
    useState<FormDefinition | null>(null);
  const [validationFailure, setValidationFailure] = useState<
    'page' | 'form' | null
  >(null);
  const [announcedCalculated, setAnnouncedCalculated] = useState<
    Record<string, string>
  >({});

  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const movedPage = useRef(false);
  const pendingFocusIdRef = useRef<string | null>(null);
  const currentPageCalculated = useMemo(
    () => readPageCalculatedDisplay(currentPage, resolution),
    [currentPage, resolution],
  );
  const currentPageCalculatedRef = useRef(currentPageCalculated);
  const baselineCalcRef = useRef<Record<string, string>>(currentPageCalculated);
  const lastPageKeyRef = useRef<string | undefined>(currentPage?.key);

  useEffect(() => {
    currentPageCalculatedRef.current = currentPageCalculated;
    const baseline = baselineCalcRef.current;
    let removedFromBaseline = false;
    const nextBaseline: Record<string, string> = {};
    for (const key of Object.keys(baseline)) {
      if (ownEntry(currentPageCalculated, key) !== undefined) {
        setOwnEntry(nextBaseline, key, baseline[key]!);
      } else {
        removedFromBaseline = true;
      }
    }
    if (removedFromBaseline) {
      baselineCalcRef.current = nextBaseline;
    }
    setAnnouncedCalculated((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const key of Object.keys(prev)) {
        if (ownEntry(currentPageCalculated, key) !== undefined) {
          setOwnEntry(next, key, prev[key]!);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [currentPageCalculated]);

  useEffect(() => {
    if (lastPageKeyRef.current !== currentPage?.key) {
      lastPageKeyRef.current = currentPage?.key;
      baselineCalcRef.current = currentPageCalculatedRef.current;
      setAnnouncedCalculated({});
    }
  }, [currentPage?.key]);

  const summaryEntries = useMemo(
    () =>
      buildErrorSummaryEntries(
        visiblePages,
        resolution,
        visibleErrors,
        idPrefix,
        activeLanguage,
        definition.defaultLanguage,
        messages,
        resolvedTimeZone,
      ),
    [
      resolvedTimeZone,
      visiblePages,
      resolution,
      visibleErrors,
      idPrefix,
      activeLanguage,
      definition.defaultLanguage,
      messages,
    ],
  );

  const rendererState = useMemo<FormRendererState>(
    () => ({
      pageIndex,
      pageCount: visiblePages.length,
      visibleKeys: resolution.visibleKeys,
      requiredKeys: resolution.requiredKeys,
      calculated: buildCalculatedDisplayMap(definition, resolution),
      errors: summaryEntries.length + Number(validationFailure !== null),
      rules: buildRuleStates(definition, resolution, ruleOutcomes),
    }),
    [
      definition,
      ruleOutcomes,
      pageIndex,
      resolution,
      summaryEntries.length,
      validationFailure,
      visiblePages.length,
    ],
  );

  const onStateChangeRef = useRef(onStateChange);
  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  }, [onStateChange]);

  useEffect(() => {
    if (evaluationBlocked) return;
    onStateChangeRef.current?.(rendererState);
  }, [evaluationBlocked, rendererState]);

  useLayoutEffect(() => {
    if (errorAttempt > 0) {
      summaryRef.current?.focus();
    }
  }, [errorAttempt]);

  useEffect(() => {
    if (pendingFocusIdRef.current !== null) {
      const targetId = pendingFocusIdRef.current;
      pendingFocusIdRef.current = null;
      document.getElementById(targetId)?.focus();
      return;
    }
    if (movedPage.current) {
      movedPage.current = false;
      headingRef.current?.focus();
    }
  }, [currentPage?.key]);

  const itemByKey = useMemo(
    () =>
      new Map(
        definition.pages.flatMap((page) =>
          collectLeafItems(page.items).map((item) => [item.key, item] as const),
        ),
      ),
    [definition],
  );

  const [checkedItems, setCheckedItems] = useState(itemByKey);
  if (checkedItems !== itemByKey) {
    setCheckedItems(itemByKey);
    const retained = Object.entries(errors).filter(
      ([key]) =>
        itemByKey.has(key) &&
        JSON.stringify(checkedItems.get(key)) ===
          JSON.stringify(itemByKey.get(key)),
    );
    if (retained.length !== Object.keys(errors).length) {
      setErrors(Object.fromEntries(retained));
    }
  }

  const readOnly = mode === 'readOnly';
  const hasMultiplePages = visiblePages.length > 1;
  const isFirstPage = pageIndex === 0;
  const isLastPage =
    visiblePages.length <= 1 || pageIndex === visiblePages.length - 1;

  function goToPage(nextIndex: number) {
    if (
      nextIndex < 0 ||
      nextIndex >= visiblePages.length ||
      nextIndex === pageIndex
    ) {
      return;
    }
    const nextPage = visiblePages[nextIndex];
    if (!nextPage) return;
    movedPage.current = true;
    setPageAnchor({ key: nextPage.key, fallbackIndex: nextIndex });
    setErrors({});
    setValidatedDefinition(null);
    setValidationFailure(null);
    onPageChange?.(nextIndex);
  }

  function validateForRenderer(
    nextValues: FormValues,
    options?: ValidateAnswersOptions,
  ) {
    const scope = options?.pageKey === undefined ? 'form' : 'page';
    try {
      const validationOptions = {
        ...options,
        incomplete: options?.incomplete ?? incompleteInputs(),
      };
      const inspected = onStateChange
        ? inspectAnswers(definition, nextValues, validationOptions)
        : null;
      const found = inspected
        ? inspected.fieldErrors
        : validateAnswers(definition, nextValues, validationOptions);
      if (inspected) {
        setCheckedRules({
          definition,
          values: nextValues,
          outcomes: inspected.ruleOutcomes,
        });
      }
      setValidationFailure((previous) =>
        scope === 'form' || previous === 'page' ? null : previous,
      );
      return found;
    } catch (error) {
      if (!isWorkLimitError(error)) throw error;
      setValidationFailure((previous) =>
        previous === 'form' ? previous : scope,
      );
      setValidatedDefinition(null);
      setCheckedRules(null);
      setErrors({});
      return null;
    }
  }

  function validateCurrentPage(nextValues: FormValues) {
    const found = validateForRenderer(nextValues, {
      pageKey: currentPage?.key,
    });
    return found === null ? null : fieldErrorsToMap(definition, found);
  }

  function announceChangedCalculated() {
    const latest = readPageCalculatedDisplay(currentPage, resolution);
    const baseline = baselineCalcRef.current;
    const nextAnnounced: Record<string, string> = {};
    let hasChanges = false;
    for (const key of Object.keys(latest)) {
      const nextVal = ownEntry(latest, key) ?? '';
      const prevVal = ownEntry(baseline, key) ?? '';
      if (nextVal !== prevVal) {
        setOwnEntry(nextAnnounced, key, nextVal);
        hasChanges = true;
      }
    }
    baselineCalcRef.current = latest;
    if (hasChanges) {
      setAnnouncedCalculated((prev) => ({ ...prev, ...nextAnnounced }));
    }
  }

  function handleFieldChange(key: string, nextValue: unknown) {
    if (readOnly) return;
    lastChangedKeyRef.current = key;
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

    if (Object.keys(errors).length > 0 || validationFailure !== null) {
      const previous = ownEntry(values, key);
      const removed =
        Array.isArray(previous) &&
        Array.isArray(nextValue) &&
        nextValue.length < previous.length
          ? previous.findIndex((entry, index) => entry !== nextValue[index])
          : -1;
      const found = validateForRenderer(nextValues, {
        changedKey: key,
        incomplete: incompleteInputs(key, removed),
      });
      if (found === null) return;
      const refreshed = fieldErrorsToMap(definition, found);
      setErrors((prev) => {
        const updated: Record<string, FormValidationError> = {};
        for (const errKey of Object.keys(prev)) {
          const problem = ownEntry(refreshed, errKey);
          if (problem) {
            const retained = filterInstanceErrors(
              problem,
              ownEntry(prev, errKey),
              errKey === key ? removed : -1,
            );
            if (retained) setOwnEntry(updated, errKey, retained);
          }
        }
        return updated;
      });
    }
  }

  function handleFieldBlur(
    key: string,
    entry?: { index: number; field: string },
  ) {
    if (readOnly) return;
    announceChangedCalculated();
    if (!currentPage || !ownEntry(touched, key)) return;
    const found = validateCurrentPage(values);
    if (!found) return;
    setErrors((previous) => {
      const updated = { ...previous };
      const problem = ownEntry(found, key);
      const retained =
        problem && entry
          ? filterInstanceErrors(problem, ownEntry(previous, key), -1, entry)
          : problem;
      if (retained) {
        setOwnEntry(updated, key, retained);
      } else {
        delete updated[key];
      }
      return updated;
    });
  }

  function handleSummaryClick(event: MouseEvent<HTMLDivElement>) {
    const link = (
      event.target as HTMLElement | null
    )?.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (!href) return;
    const targetId = href.slice(1);
    const entry = summaryEntries.find((item) => item.id === targetId);
    if (!entry || !currentPage || entry.pageKey === currentPage.key) return;
    const targetIdx = visiblePages.findIndex(
      (page) => page.key === entry.pageKey,
    );
    if (targetIdx < 0) return;
    pendingFocusIdRef.current = targetId;
    setPageAnchor({ key: entry.pageKey, fallbackIndex: targetIdx });
    onPageChange?.(targetIdx);
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !currentPage) return;

    if (!isLastPage) {
      const found = validateCurrentPage(values);
      if (found === null) return;
      setErrors(found);
      if (Object.keys(found).length > 0) {
        setValidatedDefinition(null);
        setErrorAttempt((count) => count + 1);
        return;
      }
      goToPage(pageIndex + 1);
      return;
    }

    const fieldErrors = validateForRenderer(values);
    if (fieldErrors === null) return;
    const allFound = fieldErrorsToMap(definition, fieldErrors);
    setErrors(allFound);
    const allEntries = buildErrorSummaryEntries(
      visiblePages,
      resolution,
      allFound,
      idPrefix,
      activeLanguage,
      definition.defaultLanguage,
      messages,
      resolvedTimeZone,
    );
    if (fieldErrors.length > 0) {
      setValidatedDefinition(null);
      const firstErrorPageKey = allEntries[0]?.pageKey;
      if (firstErrorPageKey && firstErrorPageKey !== currentPage.key) {
        const targetIdx = visiblePages.findIndex(
          (page) => page.key === firstErrorPageKey,
        );
        if (targetIdx >= 0) {
          setPageAnchor({
            key: firstErrorPageKey,
            fallbackIndex: targetIdx,
          });
          onPageChange?.(targetIdx);
        }
      }
      setErrorAttempt((count) => count + 1);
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
      if (
        group?.key === changedKey &&
        removed >= 0 &&
        index !== undefined &&
        index >= removed
      ) {
        index += 1;
      }
      const prefix = group
        ? `${fieldElementId(idPrefix, group.key)}-${index}`
        : idPrefix;
      return incomplete.has(fieldElementId(prefix, item.key));
    };
  }

  if (evaluationBlocked) {
    return (
      <div lang={activeLanguage} className={cn('min-w-0', className)}>
        <Text role="alert" size="sm" variant="destructive">
          {resolvedForm === null
            ? messages.ruleEvaluationFailed
            : messages.tooLarge}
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

  const steps = hasMultiplePages
    ? visiblePages.map((page, index) => ({
        key: page.key,
        label:
          textFor(page.title, activeLanguage, definition.defaultLanguage) ||
          messages.pageTitleFallback(index + 1),
      }))
    : [];

  return (
    <div
      lang={activeLanguage}
      className={cn(
        'mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-section [overflow-wrap:anywhere]',
        className,
      )}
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
            const target = visiblePages.findIndex(
              (page) => page.key === stepKey,
            );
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
          onClick={handleSummaryClick}
        />

        {validationFailure !== null && (
          <Text role="alert" size="sm" variant="destructive">
            {messages.ruleEvaluationFailed}
          </Text>
        )}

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
                onAnyFieldBlur={announceChangedCalculated}
                errors={visibleErrors}
                messages={fieldMessages}
                disabled={readOnly}
                timeZone={resolvedTimeZone}
                visibleMap={resolution.visible}
                requiredMap={resolution.required}
                instanceVisible={resolution.instanceVisible}
                instanceRequired={resolution.instanceRequired}
                calculatedText={resolution.calculatedText}
                announcedCalculated={announcedCalculated}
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
