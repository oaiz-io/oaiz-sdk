import {
  Fragment,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { Check, Loader2, Printer, RotateCcw } from 'lucide-react';

import {
  ExpressionError,
  formatDecimal,
  parseDecimalUnbounded,
} from '../lib/form-expression';
import {
  answerFileTotals,
  chooseFormLanguage,
  collectLeafItems,
  DEFAULT_FORM_VALIDATION_MESSAGES,
  definitionFieldInstances,
  fieldErrorsToMap,
  formatValidationError,
  formLanguageDisplayName,
  formProgress,
  formTextDirection,
  inspectAnswers,
  MAX_FIELD_INSTANCES,
  MAX_FILE_BYTES,
  MAX_FILES_PER_FIELD,
  MAX_DECIMAL_EXPONENT,
  MAX_DECIMAL_SIGNIFICANT_DIGITS,
  MAX_DECIMAL_SCALE,
  ownEntry,
  parseFileValues,
  parseImageMarks,
  resolveForm,
  setOwnEntry,
  textEntryFor,
  validateAnswers,
  type FormDefinition,
  type FormFieldError,
  type FormItem,
  type FormPage,
  type FormResolution,
  type FormText,
  type FormValidationCode,
  type FormValidationError,
  type FormValidationMessages,
  type FormValues,
  type ValidateAnswersOptions,
} from '../lib/form-logic';
import {
  waitsForUpload,
  type FormFiles,
  type FormFileUpload,
} from '../hooks/form-files';
import { formatFileSize } from '../lib/format';
import { cn } from '../lib/utils';
import type { DateTimeMessages } from './date-input';
import {
  fieldElementId,
  fieldErrorNode,
  formatCalculatedDisplay,
  FormFieldItem,
  FormTextNode,
  intlFormattingLocales,
  type FormFieldMessages,
} from './form-fields';
import {
  DEFAULT_FORM_FILE_FIELD_MESSAGES,
  SWEDISH_FORM_FILE_FIELD_MESSAGES,
  type FormFileFieldMessages,
} from './form-file-field';
import {
  DEFAULT_FORM_IMAGE_MARK_MESSAGES,
  FormImageMarkField,
  SWEDISH_FORM_IMAGE_MARK_MESSAGES,
  type FormImageMarkFieldMessages,
  type FormImageMarkFieldProps,
} from './form-image-mark-field';
import { Stepper, type StepperStep } from './stepper';
import { Button } from './ui/button';
import { ErrorSummary } from './ui/form-field';
import { Heading } from './ui/heading';
import { SegmentedControl } from './ui/segmented-control';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import { Text } from './ui/text';

export {
  DEFAULT_FORM_IMAGE_MARK_MESSAGES,
  FormImageMarkField,
  SWEDISH_FORM_IMAGE_MARK_MESSAGES,
  type FormImageMarkFieldMessages,
  type FormImageMarkFieldProps,
};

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
  submitChanges?: string;
  submitting?: string;
  saveDraft?: string;
  draftSaving?: string;
  draftSavedToday?: (time: string) => string;
  draftSaved?: (dateTime: string) => string;
  draftFailed?: string;
  draftClosed?: string;
  draftTooLarge?: string;
  deleteDraft?: string;
  cancel?: string;
  receiptTitle?: string;
  receiptReference?: string;
  /** Live-region text that tells a screen reader the answer was sent. */
  receiptAnnouncement?: (reference: string) => string;
  receiptSubmitted?: string;
  receiptForm?: string;
  receiptVersion?: (version: number) => string;
  yourAnswers?: string;
  print?: string;
  answerAgain?: string;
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
  languagePickerLabel?: string;
  marksCount?: (count: number) => string;
  validation: FormValidationMessages;
  dateTime?: Partial<DateTimeMessages>;
  imageMarks?: Partial<FormImageMarkFieldMessages>;
  files?: Partial<FormFileFieldMessages>;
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
  submitChanges: 'Send changes',
  submitting: 'Submitting…',
  saveDraft: 'Save and continue later',
  draftSaving: 'Saving…',
  draftSavedToday: (time) => `Saved today, ${time}`,
  draftSaved: (dateTime) => `Saved ${dateTime}`,
  draftFailed: 'Not saved. Your answers are still on this page.',
  draftClosed: 'This form is closed. Your latest answers are not saved.',
  draftTooLarge: 'Too large to save.',
  deleteDraft: 'Delete the draft',
  cancel: 'Cancel',
  receiptTitle: 'Thank you, we have your answer',
  receiptReference: 'Reference',
  receiptAnnouncement: (reference) =>
    `Your answer was sent. Reference ${reference}.`,
  receiptSubmitted: 'Submitted',
  receiptForm: 'Form',
  receiptVersion: (version) => `version ${version}`,
  yourAnswers: 'Your answers',
  print: 'Print',
  answerAgain: 'Answer again',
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
  languagePickerLabel: 'Language',
  marksCount: (count) => (count === 1 ? '1 mark' : `${count} marks`),
  validation: DEFAULT_FORM_VALIDATION_MESSAGES,
  imageMarks: DEFAULT_FORM_IMAGE_MARK_MESSAGES,
  files: DEFAULT_FORM_FILE_FIELD_MESSAGES,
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
  submitChanges: 'Skicka ändringar',
  submitting: 'Skickar…',
  saveDraft: 'Spara och fortsätt senare',
  draftSaving: 'Sparar…',
  draftSavedToday: (time) => `Sparat idag, ${time}`,
  draftSaved: (dateTime) => `Sparat ${dateTime}`,
  draftFailed: 'Inte sparat. Dina svar finns kvar på den här sidan.',
  draftClosed: 'Formuläret är stängt. Dina senaste svar är inte sparade.',
  draftTooLarge: 'För stort för att spara.',
  deleteDraft: 'Ta bort utkastet',
  cancel: 'Avbryt',
  receiptTitle: 'Tack, vi har tagit emot ditt svar',
  receiptReference: 'Referens',
  receiptAnnouncement: (reference) =>
    `Ditt svar har skickats. Referens ${reference}.`,
  receiptSubmitted: 'Inskickat',
  receiptForm: 'Formulär',
  receiptVersion: (version) => `version ${version}`,
  yourAnswers: 'Dina svar',
  print: 'Skriv ut',
  answerAgain: 'Svara igen',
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
  languagePickerLabel: 'Språk',
  marksCount: (count) => (count === 1 ? '1 markering' : `${count} markeringar`),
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
    invalidImageMark: 'En eller flera markeringar är ogiltiga.',
    markOutOfBounds: 'Håll alla markeringar innanför bilden.',
    maxMarks: (max) =>
      max === 1
        ? 'Placera högst 1 markering.'
        : `Placera högst ${max} markeringar.`,
    fileTooLarge: (max) => {
      const size = formatFileSize(max, { locale: 'sv', limit: true });
      return max > MAX_FILE_BYTES
        ? `Alla filer i formuläret får vara högst ${size} tillsammans.`
        : `Filen är större än ${size}.`;
    },
    fileTypeNotAllowed: 'Den här typen av fil är inte tillåten här.',
    fileTooMany: (max) =>
      max > MAX_FILES_PER_FIELD
        ? `Formuläret kan ha högst ${max} filer totalt.`
        : max === 1
          ? 'Ladda upp högst 1 fil.'
          : `Ladda upp högst ${max} filer.`,
    fileMissing: 'Filen finns inte kvar. Ta bort den och ladda upp den igen.',
    fileUploadFailed: 'Vänta tills alla filer är uppladdade, eller ta bort dem.',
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
  imageMarks: SWEDISH_FORM_IMAGE_MARK_MESSAGES,
  files: SWEDISH_FORM_FILE_FIELD_MESSAGES,
};

export interface FormRendererCatalog {
  language: 'en' | 'sv';
  messages: FormRendererMessages;
}

function baseLanguageSubtag(language: string | undefined): string {
  if (!language) return '';
  return language.toLowerCase().split('-')[0] ?? '';
}

function catalogForTag(
  language: string | undefined,
): FormRendererCatalog | undefined {
  const base = baseLanguageSubtag(language);
  if (base === 'sv') {
    return { language: 'sv', messages: SWEDISH_FORM_RENDERER_MESSAGES };
  }
  if (base === 'en') {
    return { language: 'en', messages: DEFAULT_FORM_RENDERER_MESSAGES };
  }
  return undefined;
}

/**
 * Renderer chrome catalog for a form language: the kit catalog for `language`
 * (`en` or `sv`), else for `defaultLanguage`, else English.
 */
export function formRendererCatalogFor(
  language: string,
  defaultLanguage?: string,
): FormRendererCatalog {
  return (
    catalogForTag(language) ??
    catalogForTag(defaultLanguage) ?? {
      language: 'en',
      messages: DEFAULT_FORM_RENDERER_MESSAGES,
    }
  );
}

/** Renderer chrome for a form language: Swedish for `sv`, English otherwise. */
export function formRendererMessagesFor(
  language: string,
): FormRendererMessages {
  return formRendererCatalogFor(language).messages;
}

export interface FormLanguagePickerProps {
  definition: Pick<FormDefinition, 'languages' | 'defaultLanguage'>;
  language: string;
  onLanguageChange: (language: string) => void;
  label?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Respondent language selector for a multi-language form: a segmented control
 * for up to three languages and a select above three, labelled with endonyms,
 * else with the name in the active language, else with the tag.
 */
export function FormLanguagePicker({
  definition,
  language,
  onLanguageChange,
  label = DEFAULT_FORM_RENDERER_MESSAGES.languagePickerLabel!,
  disabled = false,
  className,
}: FormLanguagePickerProps) {
  const activeLanguage = chooseFormLanguage(definition, { link: language });
  const options = useMemo(
    () =>
      definition.languages.map((tag) => ({
        value: tag,
        label:
          formLanguageDisplayName(tag) ??
          formLanguageDisplayName(tag, activeLanguage) ??
          tag,
      })),
    [definition.languages, activeLanguage],
  );

  if (options.length <= 1) return null;

  if (options.length <= 3) {
    return (
      <SegmentedControl
        label={label}
        value={activeLanguage}
        onValueChange={onLanguageChange}
        options={options}
        disabled={disabled}
        className={cn('min-h-11', className)}
      />
    );
  }

  return (
    <Select
      value={activeLanguage}
      disabled={disabled}
      onValueChange={onLanguageChange}
    >
      <SelectTrigger
        aria-label={label}
        className={cn('min-h-11 w-auto min-w-[9rem]', className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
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
  pageKey?: string;
  pageCount: number;
  visibleKeys: string[];
  requiredKeys: string[];
  calculated: Record<string, string>;
  errors: number;
  rules: FormRuleState[];
}

/** Imperative entry points a host can call on a mounted FormRenderer. */
export interface FormRendererHandle {
  /**
   * Validates every visible page and, when the answer is valid, calls
   * `onComplete` with the current values, whatever page is shown.
   */
  submit: () => void;
  /** Goes to the last page, which has the submit button and the `submitNote`. */
  showLastPage: () => void;
}

/** Key and error code for one failed validation check, without any answer value. */
export interface FormValidationFailure {
  key: string;
  code: FormValidationCode;
}

export type FormDraftFailureReason = 'failed' | 'closed' | 'tooLarge';

export interface FormDraftStatus {
  state: 'saving' | 'saved' | 'failed';
  savedAt?: string | Date;
  reason?: FormDraftFailureReason;
}

export interface FormRendererProps {
  ref?: Ref<FormRendererHandle>;
  definition: FormDefinition;
  values: FormValues;
  onChange: (values: FormValues, editedKey: string) => void;
  language?: string;
  onLanguageChange?: (language: string) => void;
  messages?: Partial<FormRendererMessages>;
  imageUrls?: Readonly<Record<string, string>>;
  failedImageAssetIds?: ReadonlySet<string>;
  onRetryImageAsset?: (assetId: string) => void;
  /** Uploads and downloads from `useFormFiles`. Without it, a file question only lists its files. */
  files?: FormFiles;
  mode?: FormRendererMode;
  timeZone?: string;
  submitting?: boolean;
  serverErrors?: readonly FormFieldError[];
  initialPageKey?: string;
  draftStatus?: FormDraftStatus;
  onSaveDraft?: (pageKey: string) => void;
  onDeleteDraft?: () => void;
  onCancel?: () => void;
  changing?: boolean;
  /** What a person reads before they send, above the submit button of the last page. */
  submitNote?: ReactNode;
  onComplete?: (values: FormValues) => void;
  onValidationFailed?: (failures: readonly FormValidationFailure[]) => void;
  onPageChange?: (pageIndex: number, pageKey: string) => void;
  onStateChange?: (state: FormRendererState) => void;
  className?: string;
}

export interface FormReceiptPartValue {
  key: string;
  text: FormText;
}

export interface FormReceiptProps {
  reference?: string;
  submittedAt?: string | Date;
  formName: string;
  version?: number;
  title?: FormText;
  parts: readonly FormReceiptPartValue[];
  values: FormValues;
  definition: FormDefinition;
  language?: string;
  messages?: Partial<FormRendererMessages>;
  imageUrls?: Readonly<Record<string, string>>;
  failedImageAssetIds?: ReadonlySet<string>;
  onRetryImageAsset?: (assetId: string) => void;
  timeZone?: string;
  onPrint?: () => void;
  onAnswerAgain?: () => void;
  className?: string;
}

interface SummaryEntry {
  id: string;
  label: ReactNode;
  message: ReactNode;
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
  chromeLang?: string,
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

      if (error.code !== 'invalid_instance' || !error.instanceErrors) {
        entries.push({
          id: fieldElementId(idPrefix, item.key),
          label: (
            <FormTextNode
              text={item.label}
              language={language}
              defaultLanguage={defaultLanguage}
              fallback={item.key}
            />
          ),
          message: fieldErrorNode(
            item,
            error,
            messages.validation,
            timeZone,
            language,
            defaultLanguage,
            chromeLang,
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
          for (const leaf of childLeaves) {
            if (instVisRow && ownEntry(instVisRow, leaf.key) !== true) {
              continue;
            }
            const leafError = ownEntry(rowErrors, leaf.key);
            if (!leafError) continue;
            entries.push({
              id: fieldElementId(instancePrefix, leaf.key),
              label: (
                <>
                  <FormTextNode
                    text={item.label}
                    language={language}
                    defaultLanguage={defaultLanguage}
                    fallback={item.key}
                    format={(groupLabel) =>
                      messages.instanceHeading(groupLabel, idx + 1)
                    }
                  />
                  {' — '}
                  <FormTextNode
                    text={leaf.label}
                    language={language}
                    defaultLanguage={defaultLanguage}
                    fallback={leaf.key}
                  />
                </>
              ),
              message: fieldErrorNode(
                leaf,
                leafError,
                messages.validation,
                timeZone,
                language,
                defaultLanguage,
                chromeLang,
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

function resolveFormRendererMessages(
  base: FormRendererMessages,
  overrides?: Partial<FormRendererMessages>,
): FormRendererMessages {
  return {
    ...base,
    ...overrides,
    submitChanges: overrides?.submitChanges ?? base.submitChanges,
    submitting: overrides?.submitting ?? base.submitting,
    saveDraft: overrides?.saveDraft ?? base.saveDraft,
    draftSaving: overrides?.draftSaving ?? base.draftSaving,
    draftSavedToday: overrides?.draftSavedToday ?? base.draftSavedToday,
    draftSaved: overrides?.draftSaved ?? base.draftSaved,
    draftFailed: overrides?.draftFailed ?? base.draftFailed,
    draftClosed: overrides?.draftClosed ?? base.draftClosed,
    draftTooLarge: overrides?.draftTooLarge ?? base.draftTooLarge,
    deleteDraft: overrides?.deleteDraft ?? base.deleteDraft,
    cancel: overrides?.cancel ?? base.cancel,
    receiptTitle: overrides?.receiptTitle ?? base.receiptTitle,
    receiptReference: overrides?.receiptReference ?? base.receiptReference,
    receiptAnnouncement:
      overrides?.receiptAnnouncement ?? base.receiptAnnouncement,
    receiptSubmitted: overrides?.receiptSubmitted ?? base.receiptSubmitted,
    receiptForm: overrides?.receiptForm ?? base.receiptForm,
    receiptVersion: overrides?.receiptVersion ?? base.receiptVersion,
    yourAnswers: overrides?.yourAnswers ?? base.yourAnswers,
    print: overrides?.print ?? base.print,
    answerAgain: overrides?.answerAgain ?? base.answerAgain,
    ruleEvaluationFailed:
      overrides?.ruleEvaluationFailed ?? base.ruleEvaluationFailed,
    languagePickerLabel:
      overrides?.languagePickerLabel ?? base.languagePickerLabel,
    marksCount: overrides?.marksCount ?? base.marksCount,
    validation: {
      ...base.validation,
      ...overrides?.validation,
    },
    dateTime: { ...base.dateTime, ...overrides?.dateTime },
    imageMarks: { ...base.imageMarks, ...overrides?.imageMarks },
    files: { ...base.files, ...overrides?.files },
  };
}

function mergeErrorMaps(
  local: Record<string, FormValidationError>,
  server: Record<string, FormValidationError>,
): Record<string, FormValidationError> {
  const merged: Record<string, FormValidationError> = { ...local };
  for (const key of Object.keys(server)) {
    const serverErr = ownEntry(server, key);
    if (!serverErr) continue;
    const localErr = ownEntry(merged, key);
    if (localErr?.instanceErrors && serverErr.instanceErrors) {
      const instanceErrors: NonNullable<FormValidationError['instanceErrors']> =
        { ...localErr.instanceErrors };
      for (const idxStr of Object.keys(serverErr.instanceErrors)) {
        const idx = Number(idxStr);
        const serverRow = serverErr.instanceErrors[idx];
        if (!serverRow) continue;
        instanceErrors[idx] = {
          ...instanceErrors[idx],
          ...serverRow,
        };
      }
      setOwnEntry(merged, key, {
        ...localErr,
        ...serverErr,
        instanceErrors,
      });
    } else {
      setOwnEntry(merged, key, serverErr);
    }
  }
  return merged;
}

/** Whether the question of an upload, in its repeat row, is part of the answer. */
function isUploadVisible(
  { itemKey, row }: FormFileUpload,
  resolution: FormResolution,
): boolean {
  if (ownEntry(resolution.visible, itemKey) !== true) return false;
  if (!row) return true;
  const rows = ownEntry(resolution.instanceVisible, row.group);
  return ownEntry(rows?.[row.index] ?? {}, itemKey) === true;
}

function toUniqueValidationFailures(
  fieldErrors: readonly FormFieldError[],
): FormValidationFailure[] {
  const seen = new Set<string>();
  const failures: FormValidationFailure[] = [];
  for (const error of fieldErrors) {
    const dedupeKey = `${error.key}\0${error.code}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    failures.push({ key: error.key, code: error.code });
  }
  return failures;
}

/**
 * Renders a form definition from app-kit components with typed answer values,
 * expression-driven visibility, required markers, calculated values,
 * repeat-group bounds, multi-page navigation and accessible validation feedback.
 */
export function FormRenderer({
  ref,
  definition,
  values,
  onChange,
  language,
  onLanguageChange,
  messages: messageOverrides,
  imageUrls,
  failedImageAssetIds,
  onRetryImageAsset,
  files,
  mode = 'preview',
  timeZone,
  submitting = false,
  serverErrors,
  initialPageKey,
  draftStatus,
  onSaveDraft,
  onDeleteDraft,
  onCancel,
  changing = false,
  submitNote,
  onComplete,
  onValidationFailed,
  onPageChange,
  onStateChange,
  className,
}: FormRendererProps) {
  const idPrefix = useId();
  const activeLanguage = chooseFormLanguage(definition, { link: language });
  const activeDir = formTextDirection(activeLanguage);
  const resolvedTimeZone = useMemo(
    () => timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    [timeZone],
  );
  const catalog = useMemo(
    () => formRendererCatalogFor(activeLanguage, definition.defaultLanguage),
    [activeLanguage, definition.defaultLanguage],
  );
  const chromeLang =
    baseLanguageSubtag(catalog.language) !== baseLanguageSubtag(activeLanguage)
      ? catalog.language
      : undefined;
  const chromeDir =
    chromeLang && formTextDirection(chromeLang) !== activeDir
      ? formTextDirection(chromeLang)
      : undefined;
  const messages = useMemo<FormRendererMessages>(
    () => resolveFormRendererMessages(catalog.messages, messageOverrides),
    [catalog.messages, messageOverrides],
  );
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
      imageMarks: messages.imageMarks,
      files: messages.files,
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
  const uploads = files?.uploads;
  const answerFiles = useMemo(() => {
    const totals = answerFileTotals(definition, values, resolution);
    for (const upload of uploads ?? []) {
      if (!waitsForUpload(upload) || !isUploadVisible(upload, resolution)) {
        continue;
      }
      totals.answer += 1;
      totals.answerBytes += upload.file.size;
    }
    return totals;
  }, [definition, resolution, uploads, values]);

  const visiblePages = useMemo(
    () =>
      definition.pages.filter(
        (page) => ownEntry(resolution.visiblePages, page.key) === true,
      ),
    [definition.pages, resolution.visiblePages],
  );

  const serverErrorsSignature =
    serverErrors && serverErrors.length > 0 ? JSON.stringify(serverErrors) : '';
  const [serverErrorState, setServerErrorState] = useState<{
    sig: string;
    map: Record<string, FormValidationError>;
  }>(() => ({
    sig: serverErrorsSignature,
    map:
      serverErrors && serverErrors.length > 0
        ? fieldErrorsToMap(definition, serverErrors)
        : {},
  }));

  const [pageAnchor, setPageAnchor] = useState<{
    key: string | null;
    fallbackIndex: number;
  }>(() => {
    if (serverErrors && serverErrors.length > 0) {
      const initialMap = fieldErrorsToMap(definition, serverErrors);
      const initialEntries = buildErrorSummaryEntries(
        visiblePages,
        resolution,
        initialMap,
        idPrefix,
        activeLanguage,
        definition.defaultLanguage,
        messages,
        resolvedTimeZone,
      );
      const firstErrorPageKey = initialEntries[0]?.pageKey;
      if (firstErrorPageKey) {
        const targetIdx = visiblePages.findIndex(
          (page) => page.key === firstErrorPageKey,
        );
        if (targetIdx >= 0) {
          return { key: firstErrorPageKey, fallbackIndex: targetIdx };
        }
      }
    }
    if (initialPageKey) {
      const targetIdx = visiblePages.findIndex(
        (page) => page.key === initialPageKey,
      );
      if (targetIdx >= 0) {
        return { key: initialPageKey, fallbackIndex: targetIdx };
      }
    }
    return {
      key: definition.pages[0]?.key ?? null,
      fallbackIndex: 0,
    };
  });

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
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [errorAttempt, setErrorAttempt] = useState(() =>
    serverErrors && serverErrors.length > 0 ? 1 : 0,
  );
  const [validatedDefinition, setValidatedDefinition] =
    useState<FormDefinition | null>(null);
  const [validationFailure, setValidationFailure] = useState<
    'page' | 'form' | null
  >(null);
  const [pendingServerPage, setPendingServerPage] = useState<{
    index: number;
    key: string;
  } | null>(null);

  if (serverErrorsSignature !== serverErrorState.sig) {
    const nextServerMap =
      serverErrors && serverErrors.length > 0
        ? fieldErrorsToMap(definition, serverErrors)
        : {};
    setServerErrorState({ sig: serverErrorsSignature, map: nextServerMap });
    if (serverErrors && serverErrors.length > 0) {
      setValidatedDefinition(null);
      const routingEntries = buildErrorSummaryEntries(
        visiblePages,
        resolution,
        mergeErrorMaps(errors, nextServerMap),
        idPrefix,
        activeLanguage,
        definition.defaultLanguage,
        messages,
        resolvedTimeZone,
      );
      const firstErrorPageKey = routingEntries[0]?.pageKey;
      if (firstErrorPageKey && firstErrorPageKey !== currentPage?.key) {
        const targetIdx = visiblePages.findIndex(
          (page) => page.key === firstErrorPageKey,
        );
        if (targetIdx >= 0) {
          setPageAnchor({
            key: firstErrorPageKey,
            fallbackIndex: targetIdx,
          });
          setPendingServerPage({ index: targetIdx, key: firstErrorPageKey });
        }
      }
      setErrorAttempt((count) => count + 1);
    }
  }

  const combinedErrors = useMemo(
    () =>
      Object.keys(serverErrorState.map).length === 0
        ? errors
        : mergeErrorMaps(errors, serverErrorState.map),
    [errors, serverErrorState.map],
  );
  // A blur between mouse down and mouse up must not move the pressed
  // control out from under the pointer before the browser targets the click.
  const [pressedErrors, setPressedErrors] = useState<typeof errors | null>(
    null,
  );
  const visibleErrors = pressedErrors ?? combinedErrors;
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
        chromeLang,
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
      chromeLang,
    ],
  );

  const rendererState = useMemo<FormRendererState>(
    () => ({
      pageIndex,
      pageKey: currentPage?.key,
      pageCount: visiblePages.length,
      visibleKeys: resolution.visibleKeys,
      requiredKeys: resolution.requiredKeys,
      calculated: buildCalculatedDisplayMap(definition, resolution),
      errors: summaryEntries.length + Number(validationFailure !== null),
      rules: buildRuleStates(definition, resolution, ruleOutcomes),
    }),
    [
      currentPage?.key,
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
    if (pendingServerPage !== null) {
      setPendingServerPage(null);
      onPageChange?.(pendingServerPage.index, pendingServerPage.key);
    }
  }, [onPageChange, pendingServerPage]);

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
    const retainMatching = (source: Record<string, FormValidationError>) =>
      Object.entries(source).filter(
        ([key]) =>
          itemByKey.has(key) &&
          JSON.stringify(checkedItems.get(key)) ===
            JSON.stringify(itemByKey.get(key)),
      );
    const retained = retainMatching(errors);
    if (retained.length !== Object.keys(errors).length) {
      setErrors(Object.fromEntries(retained));
    }
    const retainedServer = retainMatching(serverErrorState.map);
    if (retainedServer.length !== Object.keys(serverErrorState.map).length) {
      setServerErrorState((prev) => ({
        sig: prev.sig,
        map: Object.fromEntries(retainedServer),
      }));
    }
  }

  const readOnly = mode === 'readOnly';
  const controlsDisabled = readOnly || submitting;
  const hasMultiplePages = visiblePages.length > 1;
  const isFirstPage = pageIndex === 0;
  const isLastPage =
    visiblePages.length <= 1 || pageIndex === visiblePages.length - 1;

  function goToPage(nextIndex: number) {
    if (
      submitting ||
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
    onPageChange?.(nextIndex, nextPage.key);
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
    if (controlsDisabled) return;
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

    const hadServerError = ownEntry(serverErrorState.map, key) !== undefined;
    if (hadServerError) {
      setServerErrorState((prev) => {
        if (ownEntry(prev.map, key) === undefined) return prev;
        const nextMap = { ...prev.map };
        delete nextMap[key];
        return { sig: prev.sig, map: nextMap };
      });
    }

    if (
      Object.keys(errors).length > 0 ||
      hadServerError ||
      validationFailure !== null
    ) {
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
      refreshShownErrors(found, { key, removed, hadServerError });
    }
  }

  /** Shows the current problem of each field that shows one, and adds no field. */
  function refreshShownErrors(
    found: readonly FormFieldError[],
    edit?: { key: string; removed: number; hadServerError: boolean },
  ) {
    const refreshed = fieldErrorsToMap(definition, found);
    setErrors((prev) => {
      const updated: Record<string, FormValidationError> = {};
      const keysToCheck = new Set(Object.keys(prev));
      if (edit?.hadServerError) keysToCheck.add(edit.key);
      for (const errKey of keysToCheck) {
        const problem = ownEntry(refreshed, errKey);
        if (problem) {
          const retained = filterInstanceErrors(
            problem,
            ownEntry(prev, errKey) ?? ownEntry(serverErrorState.map, errKey),
            errKey === edit?.key ? edit.removed : -1,
          );
          if (retained) setOwnEntry(updated, errKey, retained);
        }
      }
      return updated;
    });
  }

  // Uploads start and end outside the fields, so an error that waits for one
  // is checked again when the files of the answer change.
  const fileState = [
    answerFiles.answer,
    ...(uploads ?? []).map((upload) => `${upload.id}:${upload.status}`),
  ].join(' ');
  const checkedFileState = useRef(fileState);
  useEffect(() => {
    if (checkedFileState.current === fileState) return;
    checkedFileState.current = fileState;
    setValidatedDefinition(null);
    if (Object.keys(errors).length === 0 && validationFailure === null) return;
    const found = validateForRenderer(values);
    if (found) refreshShownErrors(found);
  });

  function handleFieldBlur(
    key: string,
    entry?: { index: number; field: string },
  ) {
    if (controlsDisabled) return;
    announceChangedCalculated();
    if (!currentPage || !ownEntry(touched, key)) return;
    const found = validateCurrentPage(values);
    if (!found) return;
    if (ownEntry(serverErrorState.map, key) !== undefined) {
      setServerErrorState((prev) => {
        if (ownEntry(prev.map, key) === undefined) return prev;
        const nextMap = { ...prev.map };
        delete nextMap[key];
        return { sig: prev.sig, map: nextMap };
      });
    }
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
    onPageChange?.(targetIdx, entry.pageKey);
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (controlsDisabled || !currentPage) return;

    if (!isLastPage) {
      const fieldErrors = validateForRenderer(values, {
        pageKey: currentPage.key,
      });
      if (fieldErrors === null) return;
      const found = fieldErrorsToMap(definition, fieldErrors);
      setErrors(found);
      if (fieldErrors.length > 0) {
        setValidatedDefinition(null);
        setErrorAttempt((count) => count + 1);
        onValidationFailed?.(toUniqueValidationFailures(fieldErrors));
        return;
      }
      goToPage(pageIndex + 1);
      return;
    }

    submitAnswer();
  }

  function submitAnswer() {
    if (controlsDisabled || !currentPage) return;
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
          onPageChange?.(targetIdx, firstErrorPageKey);
        }
      }
      setErrorAttempt((count) => count + 1);
      onValidationFailed?.(toUniqueValidationFailures(fieldErrors));
      return;
    }

    if (mode === 'preview') {
      setValidatedDefinition(definition);
    }
    onComplete?.(values);
  }

  useImperativeHandle(ref, () => ({
    submit: submitAnswer,
    showLastPage: () => goToPage(visiblePages.length - 1),
  }));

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
      if (item.type === 'file') {
        return files?.isPending(item.key, group ? index : undefined) ?? false;
      }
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
      <div
        lang={activeLanguage}
        dir={activeDir}
        className={cn('min-w-0', className)}
      >
        <Text
          role="alert"
          size="sm"
          variant="destructive"
          lang={chromeLang}
          dir={chromeDir}
        >
          {resolvedForm === null
            ? messages.ruleEvaluationFailed
            : messages.tooLarge}
        </Text>
      </div>
    );
  }

  if (!currentPage) {
    return (
      <div
        lang={activeLanguage}
        dir={activeDir}
        className={cn('min-w-0', className)}
      >
        <Text size="sm" variant="muted" lang={chromeLang} dir={chromeDir}>
          {messages.emptyPage}
        </Text>
      </div>
    );
  }

  const pageTitleEntry = textEntryFor(
    currentPage.title,
    activeLanguage,
    definition.defaultLanguage,
  );
  const pageTitleNode: ReactNode = pageTitleEntry ? (
    <FormTextNode
      text={currentPage.title}
      language={activeLanguage}
      defaultLanguage={definition.defaultLanguage}
    />
  ) : hasMultiplePages ? (
    chromeLang ? (
      <span lang={chromeLang} dir={chromeDir}>
        {messages.pageTitleFallback(pageIndex + 1)}
      </span>
    ) : (
      messages.pageTitleFallback(pageIndex + 1)
    )
  ) : null;

  const steps: StepperStep[] = hasMultiplePages
    ? visiblePages.map((page, index) => {
        const titleEntry = textEntryFor(
          page.title,
          activeLanguage,
          definition.defaultLanguage,
        );
        // The stepper sits in the chrome container, so a title marks its own
        // language whenever it differs from the chrome's.
        const titleLang =
          titleEntry && titleEntry.language !== (chromeLang ?? activeLanguage)
            ? titleEntry.language
            : undefined;
        return {
          key: page.key,
          label: titleEntry?.text ?? messages.pageTitleFallback(index + 1),
          lang: titleLang,
          dir: titleLang ? formTextDirection(titleLang) : undefined,
        };
      })
    : [];
  const progress = formProgress(resolution, currentPage.key);
  const showLanguagePicker =
    onLanguageChange !== undefined && definition.languages.length > 1;
  const draftStatusText = draftStatus
    ? formatDraftStatusText(
        draftStatus,
        catalog.language,
        resolvedTimeZone,
        messages,
      )
    : undefined;
  const showDraftStatusRow = Boolean(draftStatusText || onDeleteDraft);
  const hasDraftStatusRegion = Boolean(onSaveDraft || showDraftStatusRow);

  return (
    <div
      lang={activeLanguage}
      dir={activeDir}
      className={cn(
        'mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-section [overflow-wrap:anywhere]',
        className,
      )}
    >
      {showLanguagePicker && (
        <div lang={chromeLang} dir={chromeDir} className="flex justify-end">
          <FormLanguagePicker
            definition={definition}
            language={activeLanguage}
            onLanguageChange={onLanguageChange}
            label={messages.languagePickerLabel}
            disabled={submitting}
          />
        </div>
      )}

      {hasMultiplePages && (
        <div lang={chromeLang} dir={chromeDir} className="min-w-0">
          <Stepper
            steps={steps}
            current={currentPage.key}
            percent={progress.percent}
            label={messages.stepsLabel}
            messages={{
              position: messages.stepPosition,
              done: messages.stepDone,
            }}
            onStepSelect={
              submitting
                ? undefined
                : (stepKey) => {
                    const target = visiblePages.findIndex(
                      (page) => page.key === stepKey,
                    );
                    if (target >= 0 && target < pageIndex) {
                      goToPage(target);
                    }
                  }
            }
          />
        </div>
      )}

      <form
        ref={formRef}
        aria-busy={submitting || undefined}
        onMouseDownCapture={(event) => {
          if (
            event.button === 0 &&
            event.target !== document.activeElement &&
            event.currentTarget.contains(document.activeElement)
          ) {
            setPressedErrors(combinedErrors);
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
        {(pageTitleNode || hasDraftStatusRegion) && (
          <div
            className={cn(
              'flex flex-col gap-stack',
              !pageTitleNode && !showDraftStatusRow && 'sr-only',
            )}
          >
            {pageTitleNode && (
              <Heading
                ref={headingRef}
                level={2}
                tabIndex={-1}
                className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {pageTitleNode}
              </Heading>
            )}
            {hasDraftStatusRegion && (
              <div
                lang={chromeLang}
                dir={chromeDir}
                className={cn(
                  'flex flex-wrap items-center gap-x-stack gap-y-1',
                  !showDraftStatusRow && 'sr-only',
                )}
              >
                {(onSaveDraft || draftStatusText) && (
                  <Text
                    role="status"
                    size="sm"
                    variant={
                      draftStatus?.state === 'failed' ? 'destructive' : 'muted'
                    }
                    className={cn(!draftStatusText && 'sr-only')}
                    data-testid="form-draft-status"
                  >
                    {draftStatusText ?? ''}
                  </Text>
                )}
                {onDeleteDraft && (
                  <Button
                    type="button"
                    variant="link"
                    disabled={submitting}
                    onClick={onDeleteDraft}
                    className="h-auto min-h-6 p-0 font-normal text-muted-foreground underline hover:text-foreground"
                  >
                    {messages.deleteDraft}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}

        <ErrorSummary
          ref={summaryRef}
          title={
            chromeLang ? (
              <span lang={chromeLang} dir={chromeDir}>
                {messages.errorSummaryTitle}
              </span>
            ) : (
              messages.errorSummaryTitle
            )
          }
          errors={summaryEntries}
          onClick={handleSummaryClick}
        />

        {validationFailure !== null && (
          <Text
            role="alert"
            size="sm"
            variant="destructive"
            lang={chromeLang}
            dir={chromeDir}
          >
            {messages.ruleEvaluationFailed}
          </Text>
        )}

        {currentPage.items.length === 0 ? (
          <Text size="sm" variant="muted" lang={chromeLang} dir={chromeDir}>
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
                disabled={controlsDisabled}
                readOnly={readOnly}
                imageUrls={imageUrls}
                failedImageAssetIds={failedImageAssetIds}
                onRetryImageAsset={onRetryImageAsset}
                files={files}
                answerFiles={answerFiles}
                timeZone={resolvedTimeZone}
                visibleMap={resolution.visible}
                requiredMap={resolution.required}
                instanceVisible={resolution.instanceVisible}
                instanceRequired={resolution.instanceRequired}
                calculatedText={resolution.calculatedText}
                announcedCalculated={announcedCalculated}
                chromeLang={chromeLang}
              />
            ))}
          </div>
        )}

        {validatedDefinition === definition && mode === 'preview' && (
          <Text
            role="status"
            size="sm"
            variant="muted"
            lang={chromeLang}
            dir={chromeDir}
          >
            {messages.previewValidNotice}
          </Text>
        )}

        {mode === 'answer' && isLastPage && submitNote}

        {(!readOnly || hasMultiplePages) && (
          <div
            lang={chromeLang}
            dir={chromeDir}
            className="flex flex-wrap items-center justify-between gap-inline pt-inline"
          >
            <div className="flex flex-wrap items-center gap-inline">
              {!isFirstPage && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => goToPage(pageIndex - 1)}
                  className="min-h-11"
                >
                  {messages.back}
                </Button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-inline">
              {!readOnly && onSaveDraft && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => onSaveDraft(currentPage.key)}
                  className="min-h-11"
                >
                  {messages.saveDraft}
                </Button>
              )}
              {!readOnly && onCancel && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  onClick={onCancel}
                  className="min-h-11"
                >
                  {messages.cancel}
                </Button>
              )}
              {readOnly ? (
                !isLastPage && (
                  <Button
                    type="button"
                    disabled={submitting}
                    onClick={() => goToPage(pageIndex + 1)}
                    className="min-h-11"
                  >
                    {messages.next}
                  </Button>
                )
              ) : !isLastPage ? (
                <Button type="submit" disabled={submitting} className="min-h-11">
                  {messages.next}
                </Button>
              ) : (
                <Button
                  type="submit"
                  disabled={submitting}
                  aria-busy={submitting || undefined}
                  className="min-h-11"
                >
                  {submitting && (
                    <Loader2
                      aria-hidden="true"
                      className="size-4 motion-safe:animate-spin"
                    />
                  )}
                  {submitting
                    ? messages.submitting
                    : mode === 'answer'
                      ? changing
                        ? messages.submitChanges
                        : messages.submit
                      : messages.previewCheck}
                </Button>
              )}
            </div>
          </div>
        )}
      </form>
    </div>
  );
}

interface ReceiptAnswerRow {
  key: string;
  label: ReactNode;
  value: ReactNode;
}

function isReceiptValueEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function calendarDayInTimeZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value ?? '';
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  return `${year}-${month}-${day}`;
}

function draftFormattingLocales(language: string): string[] {
  if (language.toLowerCase() === 'en') {
    return ['en-GB'];
  }
  return intlFormattingLocales(language);
}

function formatDraftStatusText(
  draftStatus: FormDraftStatus,
  language: string,
  timeZone: string,
  messages: FormRendererMessages,
): string | undefined {
  if (draftStatus.state === 'saving') {
    return messages.draftSaving ?? DEFAULT_FORM_RENDERER_MESSAGES.draftSaving;
  }
  if (draftStatus.state === 'failed') {
    if (draftStatus.reason === 'closed') {
      return messages.draftClosed ?? DEFAULT_FORM_RENDERER_MESSAGES.draftClosed;
    }
    if (draftStatus.reason === 'tooLarge') {
      return (
        messages.draftTooLarge ?? DEFAULT_FORM_RENDERER_MESSAGES.draftTooLarge
      );
    }
    return messages.draftFailed ?? DEFAULT_FORM_RENDERER_MESSAGES.draftFailed;
  }
  if (draftStatus.savedAt === undefined) return undefined;
  const date =
    draftStatus.savedAt instanceof Date
      ? draftStatus.savedAt
      : new Date(draftStatus.savedAt);
  if (Number.isNaN(date.getTime())) {
    return (
      messages.draftSaved ?? DEFAULT_FORM_RENDERER_MESSAGES.draftSaved!
    )(String(draftStatus.savedAt));
  }
  const locales = draftFormattingLocales(language);
  const now = new Date();
  if (calendarDayInTimeZone(date, timeZone) === calendarDayInTimeZone(now, timeZone)) {
    const time = new Intl.DateTimeFormat(locales, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
    }).format(date);
    return (
      messages.draftSavedToday ?? DEFAULT_FORM_RENDERER_MESSAGES.draftSavedToday!
    )(time);
  }
  const dateTime = new Intl.DateTimeFormat(locales, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(date);
  return (messages.draftSaved ?? DEFAULT_FORM_RENDERER_MESSAGES.draftSaved!)(
    dateTime,
  );
}

function formatReceiptInstant(
  value: string | Date,
  language: string,
  timeZone: string,
): { formatted: string; dateTime?: string } {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return { formatted: String(value) };
  }
  const formatted = new Intl.DateTimeFormat(intlFormattingLocales(language), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(date);
  return { formatted, dateTime: date.toISOString() };
}

/**
 * One piece of a formatted answer value: kit chrome (Yes, No), an option label
 * entry from the definition with its language, or plain text.
 */
interface AnswerValueSegment {
  text: string;
  language?: string;
  chrome?: boolean;
}

function formAnswerValueSegments(
  item: FormItem,
  raw: unknown,
  language: string,
  defaultLanguage: string,
  messages: Pick<FormRendererMessages, 'yes' | 'no'> &
    Partial<Pick<FormRendererMessages, 'marksCount' | 'files'>>,
  timeZone: string,
): AnswerValueSegment[] {
  const optionSegment = (value: unknown): AnswerValueSegment => {
    const str = String(value);
    const option = item.options?.find((opt) => opt.value === str);
    return (
      (option && textEntryFor(option.label, language, defaultLanguage)) || {
        text: str,
      }
    );
  };
  switch (item.type) {
    case 'boolean':
      if (raw === true) return [{ text: messages.yes, chrome: true }];
      if (raw === false) return [{ text: messages.no, chrome: true }];
      return [{ text: String(raw) }];
    case 'choice':
      return [optionSegment(raw)];
    case 'choices':
      if (!Array.isArray(raw)) return [{ text: String(raw) }];
      return raw.flatMap((entry, idx) =>
        idx > 0
          ? [{ text: ', ' }, optionSegment(entry)]
          : [optionSegment(entry)],
      );
    case 'datetime':
      if (typeof raw === 'string') {
        return [
          { text: formatReceiptInstant(raw, language, timeZone).formatted },
        ];
      }
      return [{ text: String(raw) }];
    case 'integer':
    case 'decimal':
      return [{ text: plainNumberText(raw) }];
    case 'calculated':
      return [
        {
          text: formatCalculatedDisplay(
            item.dataType === 'integer' || item.dataType === 'decimal'
              ? plainNumberText(raw)
              : String(raw),
            item.decimals,
            item.dataType,
          ),
        },
      ];
    case 'imageMarks': {
      if (!Array.isArray(raw) || raw.length === 0) return [];
      const formatCount =
        messages.marksCount ??
        formRendererCatalogFor(language, defaultLanguage).messages.marksCount!;
      return [{ text: formatCount(raw.length), chrome: true }];
    }
    case 'file': {
      const unnamedFile =
        messages.files?.unnamedFile ??
        formRendererCatalogFor(language, defaultLanguage).messages.files!
          .unnamedFile!;
      const names = (parseFileValues(raw) ?? []).map(
        (file) => file.name ?? unnamedFile,
      );
      return names.length > 0 ? [{ text: names.join(', ') }] : [];
    }
    default:
      return [{ text: String(raw) }];
  }
}

/**
 * Writes one stored answer value of a leaf item as the receipt shows it:
 * option labels, Yes or No, file names, a formatted instant, and calculated
 * decimals at their configured places. Callers skip empty values themselves.
 */
export function formatFormAnswerValue(
  item: FormItem,
  raw: unknown,
  language: string,
  defaultLanguage: string,
  messages: Pick<FormRendererMessages, 'yes' | 'no'> &
    Partial<Pick<FormRendererMessages, 'marksCount' | 'files'>>,
  timeZone: string,
): string {
  return formAnswerValueSegments(
    item,
    raw,
    language,
    defaultLanguage,
    messages,
    timeZone,
  )
    .map((segment) => segment.text)
    .join('');
}

/** Writes a stored number in plain decimal notation, never with an exponent. */
function plainNumberText(raw: unknown): string {
  const text = String(raw);
  const parsed = typeof raw === 'number' ? parseDecimalUnbounded(text) : null;
  return parsed ? formatDecimal(parsed) : text;
}

function renderReceiptAnswerValue(
  item: FormItem,
  raw: unknown,
  language: string,
  defaultLanguage: string,
  messages: FormRendererMessages,
  timeZone: string,
  imageUrls?: Readonly<Record<string, string>>,
  failedImageAssetIds?: ReadonlySet<string>,
  onRetryImageAsset?: (assetId: string) => void,
  chromeLang?: string,
  chromeDir?: 'ltr' | 'rtl',
): ReactNode {
  if (item.type === 'imageMarks') {
    const parsed = parseImageMarks(raw, item.imageMarks);
    if (!parsed.ok) return formatValidationError(parsed.error, messages.validation);
    const assetId = item.imageMarks?.assetId;
    return (
      <FormImageMarkField
        readOnly
        item={item}
        value={parsed.marks}
        imageUrl={assetId ? ownEntry(imageUrls, assetId) : undefined}
        imageLoadFailed={Boolean(assetId && failedImageAssetIds?.has(assetId))}
        onRetryImage={
          assetId && onRetryImageAsset
            ? () => onRetryImageAsset(assetId)
            : undefined
        }
        language={language}
        defaultLanguage={defaultLanguage}
        messages={messages.imageMarks}
        chromeLang={chromeLang}
        chromeDir={chromeDir}
      />
    );
  }
  return formAnswerValueSegments(
    item,
    raw,
    language,
    defaultLanguage,
    messages,
    timeZone,
  ).map((segment, idx) => {
    if (segment.chrome && chromeLang) {
      return (
        <span key={idx} lang={chromeLang} dir={chromeDir}>
          {segment.text}
        </span>
      );
    }
    if (segment.language !== undefined && segment.language !== language) {
      return (
        <span
          key={idx}
          lang={segment.language}
          dir={formTextDirection(segment.language)}
        >
          {segment.text}
        </span>
      );
    }
    return <Fragment key={idx}>{segment.text}</Fragment>;
  });
}

function buildReceiptAnswerRows(
  definition: FormDefinition,
  values: FormValues,
  language: string,
  defaultLanguage: string,
  messages: FormRendererMessages,
  timeZone: string,
  imageUrls?: Readonly<Record<string, string>>,
  failedImageAssetIds?: ReadonlySet<string>,
  onRetryImageAsset?: (assetId: string) => void,
  chromeLang?: string,
  chromeDir?: 'ltr' | 'rtl',
): ReceiptAnswerRow[] {
  const rows: ReceiptAnswerRow[] = [];

  const visitItems = (items: readonly FormItem[]) => {
    for (const item of items) {
      if (item.type === 'group') {
        if (!item.repeat) {
          visitItems(item.items ?? []);
          continue;
        }
        const rawGroup = ownEntry(values, item.key);
        if (!Array.isArray(rawGroup) || rawGroup.length === 0) continue;
        const leaves = collectLeafItems(item.items ?? []);
        for (let idx = 0; idx < rawGroup.length; idx++) {
          const entry = rawGroup[idx];
          if (
            entry === null ||
            typeof entry !== 'object' ||
            Array.isArray(entry)
          ) {
            continue;
          }
          const rec = entry as Record<string, unknown>;
          for (const leaf of leaves) {
            const rawVal = ownEntry(rec, leaf.key);
            if (isReceiptValueEmpty(rawVal)) continue;
            rows.push({
              key: `${item.key}-${idx}-${leaf.key}`,
              label: (
                <>
                  <FormTextNode
                    text={item.label}
                    language={language}
                    defaultLanguage={defaultLanguage}
                    fallback={item.key}
                    format={(groupLabel) =>
                      messages.instanceHeading(groupLabel, idx + 1)
                    }
                  />
                  {' — '}
                  <FormTextNode
                    text={leaf.label}
                    language={language}
                    defaultLanguage={defaultLanguage}
                    fallback={leaf.key}
                  />
                </>
              ),
              value: renderReceiptAnswerValue(
                leaf,
                rawVal,
                language,
                defaultLanguage,
                messages,
                timeZone,
                imageUrls,
                failedImageAssetIds,
                onRetryImageAsset,
                chromeLang,
                chromeDir,
              ),
            });
          }
        }
        continue;
      }

      const rawVal = ownEntry(values, item.key);
      if (isReceiptValueEmpty(rawVal)) continue;
      rows.push({
        key: item.key,
        label: (
          <FormTextNode
            text={item.label}
            language={language}
            defaultLanguage={defaultLanguage}
            fallback={item.key}
          />
        ),
        value: renderReceiptAnswerValue(
          item,
          rawVal,
          language,
          defaultLanguage,
          messages,
          timeZone,
          imageUrls,
          failedImageAssetIds,
          onRetryImageAsset,
          chromeLang,
          chromeDir,
        ),
      });
    }
  };

  for (const page of definition.pages) {
    visitItems(page.items);
  }
  return rows;
}

/**
 * Confirmation view shown after submitting a form: displays the receipt title
 * and text parts chosen by the caller (never evaluating conditions itself),
 * submission metadata, a read-only summary of stored answers, and optional
 * Print and Answer again actions. Every text renders as a React text node.
 * Its heading takes focus when the receipt mounts.
 */
export function FormReceipt({
  reference,
  submittedAt,
  formName,
  version,
  title,
  parts,
  values,
  definition,
  language,
  messages: messageOverrides,
  imageUrls,
  failedImageAssetIds,
  onRetryImageAsset,
  timeZone,
  onPrint,
  onAnswerAgain,
  className,
}: FormReceiptProps) {
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  const activeLanguage = chooseFormLanguage(definition, { link: language });
  const activeDir = formTextDirection(activeLanguage);
  const resolvedTimeZone = useMemo(
    () => timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    [timeZone],
  );
  const catalog = useMemo(
    () => formRendererCatalogFor(activeLanguage, definition.defaultLanguage),
    [activeLanguage, definition.defaultLanguage],
  );
  const chromeLang =
    baseLanguageSubtag(catalog.language) !== baseLanguageSubtag(activeLanguage)
      ? catalog.language
      : undefined;
  const chromeDir =
    chromeLang && formTextDirection(chromeLang) !== activeDir
      ? formTextDirection(chromeLang)
      : undefined;
  const messages = useMemo<FormRendererMessages>(
    () => resolveFormRendererMessages(catalog.messages, messageOverrides),
    [catalog.messages, messageOverrides],
  );

  const titleEntry = textEntryFor(
    title,
    activeLanguage,
    definition.defaultLanguage,
  );
  const fallbackReceiptTitle =
    messages.receiptTitle || DEFAULT_FORM_RENDERER_MESSAGES.receiptTitle!;
  const resolvedTitleNode: ReactNode = titleEntry ? (
    <FormTextNode
      text={title}
      language={activeLanguage}
      defaultLanguage={definition.defaultLanguage}
    />
  ) : chromeLang ? (
    <span lang={chromeLang} dir={chromeDir}>
      {fallbackReceiptTitle}
    </span>
  ) : (
    fallbackReceiptTitle
  );

  const resolvedParts = useMemo(
    () =>
      parts.filter(
        (part) =>
          textEntryFor(part.text, activeLanguage, definition.defaultLanguage) !==
          undefined,
      ),
    [activeLanguage, definition.defaultLanguage, parts],
  );

  const formattedSubmittedAt = useMemo(
    () =>
      submittedAt !== undefined
        ? formatReceiptInstant(submittedAt, activeLanguage, resolvedTimeZone)
        : null,
    [activeLanguage, resolvedTimeZone, submittedAt],
  );

  const versionText =
    version !== undefined && messages.receiptVersion
      ? messages.receiptVersion(version)
      : undefined;

  const hasMetadata =
    Boolean(reference) ||
    formattedSubmittedAt !== null ||
    Boolean(formName);

  const answerRows = useMemo(
    () =>
      buildReceiptAnswerRows(
        definition,
        values,
        activeLanguage,
        definition.defaultLanguage,
        messages,
        resolvedTimeZone,
        imageUrls,
        failedImageAssetIds,
        onRetryImageAsset,
        chromeLang,
        chromeDir,
      ),
    [
      activeLanguage,
      chromeDir,
      chromeLang,
      definition,
      failedImageAssetIds,
      imageUrls,
      messages,
      onRetryImageAsset,
      resolvedTimeZone,
      values,
    ],
  );

  return (
    <section
      lang={activeLanguage}
      dir={activeDir}
      aria-labelledby={titleId}
      className={cn(
        'mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-section [overflow-wrap:anywhere]',
        className,
      )}
    >
      <div className="flex flex-col items-start gap-stack">
        <span
          aria-hidden="true"
          className="inline-flex size-11 items-center justify-center rounded-full bg-primary text-primary-foreground"
        >
          <Check className="size-5" strokeWidth={2.5} />
        </span>
        <Heading
          ref={headingRef}
          id={titleId}
          level={2}
          tabIndex={-1}
          className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {resolvedTitleNode}
        </Heading>
        {resolvedParts.length > 0 && (
          <div className="flex flex-col gap-inline">
            {resolvedParts.map((part) => (
              <Text key={part.key} size="sm" className="whitespace-pre-line">
                <FormTextNode
                  text={part.text}
                  language={activeLanguage}
                  defaultLanguage={definition.defaultLanguage}
                />
              </Text>
            ))}
          </div>
        )}
      </div>

      {hasMetadata && (
        <dl className="flex flex-col gap-3 border-y border-border py-stack text-sm">
          {reference && (
            <div className="flex flex-col gap-0.5 mobile:flex-row mobile:gap-stack">
              <dt
                lang={chromeLang}
                dir={chromeDir}
                className="shrink-0 text-muted-foreground mobile:w-40"
              >
                {messages.receiptReference}
              </dt>
              <dd
                className="min-w-0 flex-1 font-mono text-foreground tabular-nums"
                data-testid="form-receipt-reference"
              >
                {reference}
              </dd>
            </div>
          )}
          {formattedSubmittedAt && (
            <div className="flex flex-col gap-0.5 mobile:flex-row mobile:gap-stack">
              <dt
                lang={chromeLang}
                dir={chromeDir}
                className="shrink-0 text-muted-foreground mobile:w-40"
              >
                {messages.receiptSubmitted}
              </dt>
              <dd className="min-w-0 flex-1 text-foreground">
                {formattedSubmittedAt.dateTime ? (
                  <time dateTime={formattedSubmittedAt.dateTime}>
                    {formattedSubmittedAt.formatted}
                  </time>
                ) : (
                  formattedSubmittedAt.formatted
                )}
              </dd>
            </div>
          )}
          {formName && (
            <div className="flex flex-col gap-0.5 mobile:flex-row mobile:gap-stack">
              <dt
                lang={chromeLang}
                dir={chromeDir}
                className="shrink-0 text-muted-foreground mobile:w-40"
              >
                {messages.receiptForm}
              </dt>
              <dd className="min-w-0 flex-1 text-foreground">
                {formName}
                {versionText && (
                  <>
                    {' · '}
                    {chromeLang ? (
                      <span lang={chromeLang} dir={chromeDir}>
                        {versionText}
                      </span>
                    ) : (
                      versionText
                    )}
                  </>
                )}
              </dd>
            </div>
          )}
        </dl>
      )}

      {answerRows.length > 0 && (
        <div className="flex flex-col gap-inline">
          <Heading
            level={3}
            size="sm"
            weight="semibold"
            lang={chromeLang}
            dir={chromeDir}
          >
            {messages.yourAnswers}
          </Heading>
          <dl className="flex flex-col" data-testid="form-receipt-answers">
            {answerRows.map((row) => (
              <div
                key={row.key}
                className="flex flex-col gap-0.5 border-b border-border py-2 text-sm mobile:flex-row mobile:gap-stack"
              >
                <dt className="shrink-0 text-muted-foreground mobile:w-[260px]">
                  {row.label}
                </dt>
                <dd className="min-w-0 flex-1 whitespace-pre-line text-foreground">
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {(onPrint || onAnswerAgain) && (
        <div
          lang={chromeLang}
          dir={chromeDir}
          className="flex flex-wrap gap-inline print:hidden"
        >
          {onPrint && (
            <Button
              type="button"
              variant="outline"
              onClick={onPrint}
              className="min-h-11"
            >
              <Printer aria-hidden="true" />
              {messages.print}
            </Button>
          )}
          {onAnswerAgain && (
            <Button
              type="button"
              variant="ghost"
              onClick={onAnswerAgain}
              className="min-h-11"
            >
              <RotateCcw aria-hidden="true" />
              {messages.answerAgain}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
