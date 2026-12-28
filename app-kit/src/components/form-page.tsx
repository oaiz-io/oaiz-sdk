import { useRef, type ReactNode, type Ref } from 'react';
import { Check, Copy } from 'lucide-react';

import { useCopy } from '../hooks/use-copy';
import { formatDateTime } from '../lib/format';
import { formTextDirection } from '../lib/form-logic';
import { cn } from '../lib/utils';
import { EmptyState } from './empty-state';
import { ErrorState } from './error-state';
import { formRendererCatalogFor } from './form-renderer';
import { Logo } from './logo';
import { Alert, AlertDescription } from './ui/alert';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { FormField } from './ui/form-field';
import { Heading } from './ui/heading';
import { Input } from './ui/input';
import { Text } from './ui/text';

export interface FormPageMessages {
  closedTitle: string;
  closedText: string;
  opensAt: (dateTime: string) => string;
  closedForTodayTitle: string;
  closedForTodayText: string;
  notFoundTitle: string;
  notFoundText: string;
  tooManyAnswers: string;
  tooManyVisits: string;
  loadFailed: string;
  tryAgain: string;
  dailyLimit: string;
  dailyLimitWithoutDrafts: string;
  draftLimit: string;
  closedWhileWriting: string;
  goneWhileWriting: string;
  resumeLinkGoneTitle: string;
  resumeLinkGoneText: string;
  startEmptyForm: string;
  resumeLinkGoneWhileWriting: string;
  linkUsedTitle: string;
  linkUsedText: string;
  linkUsedWhileWriting: string;
  linkAnonymous: string;
  linkNotAnonymous: string;
  versionChanged: string;
  draftsOff: string;
  notSent: string;
  notSaved: string;
  notConfirmed: string;
  tooLarge: string;
  linkInvalid: string;
  changeNotIncluded: string;
  resumeLinkTitle: string;
  resumeLinkText: (dateTime: string) => string;
  resumeLinkLabel: string;
  resumeLinkWarning: string;
  copy: string;
  copied: string;
  continueAnswering: string;
  close: string;
  formBy: (organisation: string) => string;
  accessibility: string;
  privacy: string;
}

export const DEFAULT_FORM_PAGE_MESSAGES: FormPageMessages = {
  closedTitle: 'This form is closed',
  closedText: 'It does not take answers right now.',
  opensAt: (dateTime) => `It opens ${dateTime}.`,
  closedForTodayTitle: 'This form is closed for today',
  closedForTodayText:
    'It has taken all the answers it can for today. Try again tomorrow.',
  notFoundTitle: 'There is no form here',
  notFoundText:
    'Check that the link is complete, or ask the person who gave it to you.',
  tooManyAnswers:
    'Too many answers from your network right now. Your answers are still here. Try again in a few minutes.',
  tooManyVisits:
    'Too many visits from your network right now. Try again in a few minutes.',
  loadFailed:
    'This form could not be loaded. Check your connection and try again.',
  tryAgain: 'Try again',
  dailyLimit:
    'This form cannot take more answers today. Your answers are still here. Save them and send them tomorrow.',
  dailyLimitWithoutDrafts:
    'This form cannot take more answers today. Your answers are still here. Keep this page open and try again tomorrow.',
  draftLimit:
    'Your answers cannot be saved today. They are still on this page.',
  closedWhileWriting:
    'This form is now closed. Your answers are still on this page, but they cannot be sent.',
  goneWhileWriting:
    'This form can no longer be reached. Your answers are still on this page. Copy what you need.',
  resumeLinkGoneTitle: 'This personal link no longer works',
  resumeLinkGoneText: 'It has expired, or its answers are already sent.',
  startEmptyForm: 'Start an empty form',
  resumeLinkGoneWhileWriting:
    'Your personal link no longer works. Its answers may already be sent. What you wrote is still here, and you can send it.',
  linkUsedTitle: 'This link has already been used',
  linkUsedText:
    'Each personal link takes one answer. Ask for a new link if you need to answer again.',
  linkUsedWhileWriting:
    'Your personal link has already been used. What you wrote is still here, and you can send it. A new answer will then not be connected to the message you got.',
  linkAnonymous:
    'Your answer is anonymous. It is not linked to the address this form was sent to.',
  linkNotAnonymous: 'The sender can see that this answer came from your link.',
  versionChanged:
    'This form has changed. Check your answers before you send them.',
  draftsOff:
    'This form no longer saves answers for later. Your answers are still on this page, and you can send them.',
  notSent:
    'Your answers were not sent. Check your connection and try again.',
  notSaved:
    'Your answers were not saved. Check your connection and try again.',
  notConfirmed:
    'We could not confirm that your answers were sent. Check your connection and try again. They are stored only once.',
  tooLarge:
    'Your answers are too large to send. They are still on this page. Shorten the longest ones and send them again.',
  linkInvalid:
    'This form cannot be answered from this link, because the link holds a value that cannot be sent. Ask the person who gave it to you for a new one.',
  changeNotIncluded:
    'Your answers were already sent the first time. What you changed after that is not included.',
  resumeLinkTitle: 'Your answers are saved',
  resumeLinkText: (dateTime) =>
    `Open this link to continue. It works until ${dateTime}. We cannot show it again.`,
  resumeLinkLabel: 'Your personal link',
  resumeLinkWarning:
    'Anyone with this link can read and change your answers. Do not share it.',
  copy: 'Copy',
  copied: 'Copied',
  continueAnswering: 'Continue answering',
  close: 'Close',
  formBy: (organisation) => `Form by ${organisation}`,
  accessibility: 'Accessibility',
  privacy: 'Privacy',
};

export const SWEDISH_FORM_PAGE_MESSAGES: FormPageMessages = {
  closedTitle: 'Formuläret är stängt',
  closedText: 'Det tar inte emot svar just nu.',
  opensAt: (dateTime) => `Det öppnar ${dateTime}.`,
  closedForTodayTitle: 'Formuläret är stängt för idag',
  closedForTodayText:
    'Det har tagit emot så många svar det kan idag. Försök igen i morgon.',
  notFoundTitle: 'Det finns inget formulär här',
  notFoundText:
    'Kontrollera att länken är hel, eller fråga den som gav dig den.',
  tooManyAnswers:
    'Just nu kommer för många svar från ditt nätverk. Dina svar finns kvar här. Försök igen om några minuter.',
  tooManyVisits:
    'Just nu kommer för många besök från ditt nätverk. Försök igen om några minuter.',
  loadFailed:
    'Formuläret kunde inte laddas. Kontrollera anslutningen och försök igen.',
  tryAgain: 'Försök igen',
  dailyLimit:
    'Formuläret kan inte ta emot fler svar idag. Dina svar finns kvar här. Spara dem och skicka dem i morgon.',
  dailyLimitWithoutDrafts:
    'Formuläret kan inte ta emot fler svar idag. Dina svar finns kvar här. Ha sidan öppen och försök igen i morgon.',
  draftLimit:
    'Dina svar kan inte sparas idag. De finns kvar på den här sidan.',
  closedWhileWriting:
    'Formuläret är nu stängt. Dina svar finns kvar på sidan, men de kan inte skickas.',
  goneWhileWriting:
    'Formuläret går inte längre att nå. Dina svar finns kvar på sidan. Kopiera det du behöver.',
  resumeLinkGoneTitle: 'Den personliga länken fungerar inte längre',
  resumeLinkGoneText: 'Den har gått ut, eller så är svaren redan skickade.',
  startEmptyForm: 'Börja på ett tomt formulär',
  resumeLinkGoneWhileWriting:
    'Din personliga länk fungerar inte längre. Svaren kan redan vara skickade. Det du har skrivit finns kvar här, och du kan skicka det.',
  linkUsedTitle: 'Länken har redan använts',
  linkUsedText:
    'Varje personlig länk tar emot ett svar. Be om en ny länk om du behöver svara igen.',
  linkUsedWhileWriting:
    'Din personliga länk har redan använts. Det du har skrivit finns kvar här, och du kan skicka det. Ett nytt svar kopplas då inte till meddelandet du fick.',
  linkAnonymous:
    'Ditt svar är anonymt. Det kopplas inte till adressen som formuläret skickades till.',
  linkNotAnonymous: 'Avsändaren kan se att det här svaret kom från din länk.',
  versionChanged:
    'Formuläret har ändrats. Kontrollera dina svar innan du skickar dem.',
  draftsOff:
    'Formuläret sparar inte längre svar till senare. Dina svar finns kvar på sidan, och du kan skicka dem.',
  notSent:
    'Dina svar skickades inte. Kontrollera anslutningen och försök igen.',
  notSaved:
    'Dina svar sparades inte. Kontrollera anslutningen och försök igen.',
  notConfirmed:
    'Vi kunde inte bekräfta att dina svar skickades. Kontrollera anslutningen och försök igen. De sparas bara en gång.',
  tooLarge:
    'Dina svar är för stora för att skickas. De finns kvar på sidan. Korta de längsta och skicka dem igen.',
  linkInvalid:
    'Formuläret kan inte besvaras från den här länken, eftersom länken innehåller ett värde som inte kan skickas. Be den som gav dig den om en ny.',
  changeNotIncluded:
    'Dina svar skickades redan första gången. Det du ändrade efter det är inte med.',
  resumeLinkTitle: 'Dina svar är sparade',
  resumeLinkText: (dateTime) =>
    `Öppna länken för att fortsätta. Den fungerar till ${dateTime}. Vi kan inte visa den igen.`,
  resumeLinkLabel: 'Din personliga länk',
  resumeLinkWarning:
    'Alla som har länken kan läsa och ändra dina svar. Dela den inte.',
  copy: 'Kopiera',
  copied: 'Kopierad',
  continueAnswering: 'Fortsätt svara',
  close: 'Stäng',
  formBy: (organisation) => `Formulär från ${organisation}`,
  accessibility: 'Tillgänglighet',
  privacy: 'Integritet',
};

export interface FormPageLanguage {
  /** The language that the respondent reads the form in. */
  language: string;
  /** The form's default language, for a form in a language the kit has no texts for. */
  defaultLanguage?: string;
}

function pageCatalog({ language, defaultLanguage }: FormPageLanguage) {
  const renderer = formRendererCatalogFor(language, defaultLanguage);
  const swedish = renderer.language === 'sv';
  return {
    messages: swedish ? SWEDISH_FORM_PAGE_MESSAGES : DEFAULT_FORM_PAGE_MESSAGES,
    saveDraft: renderer.messages.saveDraft,
    locale: swedish ? 'sv' : 'en-GB',
    /** Marks the kit's own texts, which can differ from the form's language. */
    text: {
      lang: renderer.language,
      dir: formTextDirection(renderer.language),
    },
  };
}

function PageLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Text asChild size="sm" variant="muted">
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {children}
      </a>
    </Text>
  );
}

export interface FormPageShellProps extends FormPageLanguage {
  organisationName: string;
  /** Leave it out on a closed page and above a receipt. */
  formName?: string;
  /** The page is in a frame on another website: no logo, and the height follows the content. */
  embedded?: boolean;
  /** Whether the brand kit stylesheet has a logo. Without one, the name shows. */
  hasLogo?: boolean;
  privacyUrl?: string;
  accessibilityUrl?: string;
  /** A message between the form's name and its content, such as `FormPageNotice`. */
  notice?: ReactNode;
  children: ReactNode;
}

/** The page around a form that anyone with the link can answer. */
export function FormPageShell({
  organisationName,
  formName,
  language,
  defaultLanguage,
  embedded = false,
  hasLogo = false,
  privacyUrl,
  accessibilityUrl,
  notice,
  children,
}: FormPageShellProps) {
  const { messages, text } = pageCatalog({ language, defaultLanguage });
  return (
    <div
      lang={language}
      dir={formTextDirection(language)}
      className={cn(
        'mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-section bg-background text-foreground [overflow-wrap:anywhere]',
        embedded ? 'p-stack mobile:p-6' : 'min-h-svh px-stack py-section',
      )}
    >
      {!embedded && (
        <header className="flex">
          {hasLogo ? (
            <Logo alt={organisationName} size="lg" />
          ) : (
            <Text weight="semibold">{organisationName}</Text>
          )}
        </header>
      )}
      <main className="flex min-w-0 flex-1 flex-col gap-section">
        {formName && (
          <Heading level={1} size="lg">
            {formName}
          </Heading>
        )}
        {notice}
        {children}
      </main>
      <footer
        {...text}
        className="flex flex-wrap items-center justify-between gap-x-stack gap-y-inline border-t border-border pt-stack"
      >
        <Text variant="muted">{messages.formBy(organisationName)}</Text>
        <div className="flex flex-wrap gap-x-panel gap-y-inline">
          {accessibilityUrl && (
            <PageLink href={accessibilityUrl}>{messages.accessibility}</PageLink>
          )}
          {privacyUrl && (
            <PageLink href={privacyUrl}>{messages.privacy}</PageLink>
          )}
        </div>
      </footer>
    </div>
  );
}

function PageState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <EmptyState
      // The page has its own gutter already.
      className="-mx-page"
      title={
        <Heading
          as="span"
          role="heading"
          aria-level={1}
          size="lg"
          weight="normal"
        >
          {title}
        </Heading>
      }
      description={description}
      action={action}
    />
  );
}

export interface FormPageStateProps extends FormPageLanguage {
  /** The page is in a frame on another website, so the height follows the content. */
  embedded?: boolean;
}

function ShellState({
  embedded = false,
  language,
  defaultLanguage,
  ...state
}: FormPageStateProps & Parameters<typeof PageState>[0]) {
  return (
    <div
      {...pageCatalog({ language, defaultLanguage }).text}
      className={cn(
        'flex flex-col items-center justify-center',
        !embedded && 'min-h-[50svh]',
      )}
    >
      <PageState {...state} />
    </div>
  );
}

function FullPage({
  embedded = false,
  language,
  defaultLanguage,
  children,
}: FormPageStateProps & { children: ReactNode }) {
  return (
    <main
      {...pageCatalog({ language, defaultLanguage }).text}
      className={cn(
        'mx-auto flex w-full max-w-[720px] flex-col items-center justify-center bg-background px-stack py-section text-foreground',
        !embedded && 'min-h-svh',
      )}
    >
      {children}
    </main>
  );
}

export interface FormPageClosedProps extends FormPageStateProps {
  /** When the form opens. A time that has passed is not shown. */
  opensAt?: string | Date;
}

/** In `FormPageShell`, for a form that is paused or outside its open period. */
export function FormPageClosed({ opensAt, ...page }: FormPageClosedProps) {
  const { messages, locale } = pageCatalog(page);
  const opensLater =
    opensAt !== undefined && new Date(opensAt).getTime() > Date.now();
  return (
    <ShellState
      {...page}
      title={messages.closedTitle}
      description={
        opensLater
          ? messages.opensAt(formatDateTime(opensAt, { locale }))
          : messages.closedText
      }
    />
  );
}

/** In `FormPageShell`, for a form that has reached its limit of answers for the day. */
export function FormPageClosedForToday(page: FormPageStateProps) {
  const { messages } = pageCatalog(page);
  return (
    <ShellState
      {...page}
      title={messages.closedForTodayTitle}
      description={messages.closedForTodayText}
    />
  );
}

export interface FormPageResumeLinkGoneProps extends FormPageStateProps {
  onStartEmpty: () => void;
}

/** In `FormPageShell`, for the link of a saved draft that has expired or was sent. */
export function FormPageResumeLinkGone({
  onStartEmpty,
  ...page
}: FormPageResumeLinkGoneProps) {
  const { messages } = pageCatalog(page);
  return (
    <ShellState
      {...page}
      title={messages.resumeLinkGoneTitle}
      description={messages.resumeLinkGoneText}
      action={
        <Button type="button" className="min-h-11" onClick={onStartEmpty}>
          {messages.startEmptyForm}
        </Button>
      }
    />
  );
}

/** In `FormPageShell`, for the personal link of a send-out that has taken its answer. */
export function FormPageLinkUsed(page: FormPageStateProps) {
  const { messages } = pageCatalog(page);
  return (
    <ShellState
      {...page}
      title={messages.linkUsedTitle}
      description={messages.linkUsedText}
    />
  );
}

export interface FormPageLinkNoteProps extends FormPageLanguage {
  /** The element that can take focus when the note is new to the person. */
  ref?: Ref<HTMLParagraphElement>;
  /** Whether the send-out of the link is anonymous. */
  anonymous: boolean;
}

/**
 * What the sender can see of an answer through the personal link of a send-out.
 * It goes in `submitNote` of `FormRenderer`.
 */
export function FormPageLinkNote({
  ref,
  anonymous,
  ...language
}: FormPageLinkNoteProps) {
  const { messages, text } = pageCatalog(language);
  return (
    <Text
      ref={ref}
      {...text}
      tabIndex={-1}
      variant="muted"
      className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {anonymous ? messages.linkAnonymous : messages.linkNotAnonymous}
    </Text>
  );
}

/** The whole page for a link without a form. It names no organisation. */
export function FormPageNotFound(page: FormPageStateProps) {
  const { messages } = pageCatalog(page);
  return (
    <FullPage {...page}>
      <PageState
        title={messages.notFoundTitle}
        description={messages.notFoundText}
      />
    </FullPage>
  );
}

export interface FormPageRetryProps extends FormPageStateProps {
  onRetry: () => void;
}

function RetryPage({
  text,
  onRetry,
  ...page
}: FormPageRetryProps & { text: 'tooManyVisits' | 'loadFailed' }) {
  const { messages } = pageCatalog(page);
  return (
    <FullPage {...page}>
      <ErrorState
        error={{ message: messages[text] }}
        onRetry={onRetry}
        labels={{ retry: messages.tryAgain }}
      />
    </FullPage>
  );
}

/** The whole page when the limit refuses the visit. The organisation is not known then. */
export function FormPageTooManyVisits(page: FormPageRetryProps) {
  return <RetryPage {...page} text="tooManyVisits" />;
}

/** The whole page when the form could not be read, such as without a connection. */
export function FormPageLoadFailed(page: FormPageRetryProps) {
  return <RetryPage {...page} text="loadFailed" />;
}

export type FormPageNoticeState =
  | 'tooManyAnswers'
  | 'notSent'
  | 'notSaved'
  | 'notConfirmed'
  | 'dailyLimit'
  | 'draftLimit'
  | 'closed'
  | 'gone'
  | 'resumeLinkGone'
  | 'linkUsed'
  | 'versionChanged'
  | 'draftsOff'
  | 'tooLarge'
  | 'linkInvalid'
  | 'changeNotIncluded';

export interface FormPageNoticeProps extends FormPageLanguage {
  /** The element that can take focus when the notice appears. */
  ref?: Ref<HTMLDivElement>;
  state: FormPageNoticeState;
  /** Tries again, for `tooManyAnswers`, `notSent`, `notSaved` and `notConfirmed`. */
  onRetry?: () => void;
  /** Saves the answers, for `dailyLimit`. Leave it out when the form has no drafts. */
  onSaveDraft?: () => void;
}

/**
 * What happened to the answers, above a form that keeps them.
 * `changeNotIncluded` goes above a receipt.
 */
export function FormPageNotice({
  ref,
  state,
  language,
  defaultLanguage,
  onRetry,
  onSaveDraft,
}: FormPageNoticeProps) {
  const { messages, saveDraft, text } = pageCatalog({
    language,
    defaultLanguage,
  });

  function notice(): ReactNode {
    switch (state) {
      case 'tooManyAnswers':
      case 'notSent':
      case 'notSaved':
      case 'notConfirmed':
        return (
          <ErrorState
            error={{ message: messages[state] }}
            onRetry={onRetry}
            labels={{ retry: messages.tryAgain }}
          />
        );
      case 'dailyLimit':
        return (
          <ErrorState
            error={{
              message: onSaveDraft
                ? messages.dailyLimit
                : messages.dailyLimitWithoutDrafts,
            }}
            onRetry={onSaveDraft}
            labels={{ retry: saveDraft }}
          />
        );
      case 'draftLimit':
      case 'tooLarge':
      case 'linkInvalid':
        return <ErrorState error={{ message: messages[state] }} />;
      case 'closed':
        return <ErrorState error={{ message: messages.closedWhileWriting }} />;
      case 'gone':
        return <ErrorState error={{ message: messages.goneWhileWriting }} />;
      case 'resumeLinkGone':
      case 'linkUsed':
      case 'versionChanged':
      case 'draftsOff':
      case 'changeNotIncluded':
        return (
          <Alert variant="warning">
            <AlertDescription>
              {state === 'resumeLinkGone'
                ? messages.resumeLinkGoneWhileWriting
                : state === 'linkUsed'
                  ? messages.linkUsedWhileWriting
                  : messages[state]}
            </AlertDescription>
          </Alert>
        );
    }
  }

  return (
    <div
      ref={ref}
      {...text}
      tabIndex={-1}
      className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {notice()}
    </div>
  );
}

export interface FormResumeLinkDialogProps extends FormPageLanguage {
  /** The page is in a frame on another website, so the dialog is at the top of the frame. */
  embedded?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  link: string;
  expiresAt: string | Date;
}

/**
 * Shows a personal link once, after the first save. Only its buttons close it:
 * a press on Escape or outside would lose the link.
 */
export function FormResumeLinkDialog({
  embedded = false,
  open,
  onOpenChange,
  link,
  expiresAt,
  language,
  defaultLanguage,
}: FormResumeLinkDialogProps) {
  const { messages, locale, text } = pageCatalog({ language, defaultLanguage });
  const { copied, copy } = useCopy();
  const linkRef = useRef<HTMLInputElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        {...text}
        closeLabel={messages.close}
        // The middle of a frame that is taller than the screen can be far away.
        className={embedded ? 'top-stack translate-y-0' : undefined}
        // Copy is what the person needs first, and this focus can scroll to the
        // dialog, which the dialog's own focus does not.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          copyRef.current?.focus();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{messages.resumeLinkTitle}</DialogTitle>
          <DialogDescription>
            {messages.resumeLinkText(formatDateTime(expiresAt, { locale }))}
          </DialogDescription>
        </DialogHeader>
        <FormField label={messages.resumeLinkLabel}>
          {(control) => (
            <div className="flex items-center gap-inline">
              <Input
                {...control}
                ref={linkRef}
                readOnly
                value={link}
                onFocus={(event) => event.currentTarget.select()}
                className="min-w-0 flex-1 font-mono"
              />
              <Button
                ref={copyRef}
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() =>
                  void copy(link).then((done) => {
                    if (done) return;
                    linkRef.current?.focus();
                    linkRef.current?.select();
                  })
                }
              >
                {copied ? (
                  <Check aria-hidden="true" />
                ) : (
                  <Copy aria-hidden="true" />
                )}
                {copied ? messages.copied : messages.copy}
              </Button>
              <span role="status" className="sr-only">
                {copied ? messages.copied : ''}
              </span>
            </div>
          )}
        </FormField>
        <Text variant="muted">{messages.resumeLinkWarning}</Text>
        <DialogFooter>
          <Button
            type="button"
            className="min-h-11"
            onClick={() => onOpenChange(false)}
          >
            {messages.continueAnswering}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
