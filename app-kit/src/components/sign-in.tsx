import { useEffect, useState, type ReactNode } from 'react';
import type { OaizAuth, OaizUser } from '@oaiz/sdk';

import { useOaizSession } from '../hooks/oaiz-session';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Button } from './ui/button';
import { Heading } from './ui/heading';
import { Skeleton } from './ui/skeleton';
import { Text } from './ui/text';

export type SignInScreenProps = {
  title?: ReactNode;
  /** Use a div when this screen is embedded inside an existing page landmark. */
  as?: 'main' | 'div';
  errorTitle?: ReactNode;
  description?: ReactNode;
  /** Shown above the title, for example the app's logo. */
  logo?: ReactNode;
  signInLabel?: ReactNode;
  onSignIn: () => unknown;
  loading?: boolean;
  error?: { message: string } | null;
  /** Small text under the card. */
  footer?: ReactNode;
};

/** A centred sign-in card with its loading and error states. */
export function SignInScreen({
  title = 'Welcome',
  as: Container = 'main',
  errorTitle = 'Something went wrong',
  description = 'Sign in with your OAIZ account to continue.',
  logo,
  signInLabel = 'Sign in with OAIZ',
  onSignIn,
  loading = false,
  error,
  footer,
}: SignInScreenProps) {
  const [pending, setPending] = useState(false);

  async function signIn() {
    setPending(true);
    try {
      await onSignIn();
    } finally {
      setPending(false);
    }
  }

  return (
    <Container
      aria-busy={loading}
      className="flex min-h-svh flex-col items-center justify-center gap-stack bg-muted p-page"
    >
      <section className="flex w-full max-w-sm flex-col gap-section rounded-lg border bg-card p-section text-foreground shadow-sm">
        {loading ? (
          <div className="flex flex-col items-center gap-stack">
            <Skeleton className="size-12 rounded-full" />
            <Skeleton className="h-6 w-40" />
            <Skeleton className="h-4 w-56" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : (
          <>
            <div className="flex flex-col items-center gap-stack text-center">
              {logo}
              <div className="flex flex-col gap-1">
                <Heading level={1} size="2xl">
                  {title}
                </Heading>
                <Text variant="muted">{description}</Text>
              </div>
            </div>
            <Button
              size="lg"
              className="w-full"
              disabled={pending}
              onClick={() => void signIn()}
            >
              {signInLabel}
            </Button>
          </>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertTitle level={2}>{errorTitle}</AlertTitle>
            <AlertDescription className="break-words">
              {error.message}
            </AlertDescription>
          </Alert>
        )}
      </section>
      {footer && (
        <Text size="xs" variant="muted">
          {footer}
        </Text>
      )}
    </Container>
  );
}

export type SessionGateProps = Omit<
  SignInScreenProps,
  'onSignIn' | 'loading' | 'error'
> & {
  /** `client.auth` of the app's `@oaiz/sdk` client. */
  auth: OaizAuth;
  /**
   * Signs the member in without a click, at most once per page load, while the page is embedded in
   * OAIZ (a canvas iframe or the OAIZ mobile WebView), where the member is already signed in to
   * OAIZ. Pass `false` to always show the sign-in screen.
   */
  autoSignIn?: boolean;
  /** The app, for a signed-in member. */
  children: (session: {
    user: OaizUser;
    signOut: () => Promise<void>;
  }) => ReactNode;
};

const OAIZ_MOBILE_WEBVIEW_UA_TOKEN = 'OaizMobileApp';

function isFramed() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function isEmbeddedInOaiz() {
  if (isFramed()) return true;
  return (
    typeof navigator !== 'undefined' &&
    navigator.userAgent.includes(OAIZ_MOBILE_WEBVIEW_UA_TOKEN)
  );
}

/**
 * The clients whose page has used its one sign-in without a click: one started, a member was
 * signed in, or a sign-in failed. The client lives as long as the page, so a sign-out or a refused
 * sign-in never starts another before the page loads again.
 */
const autoSignInSpent = new WeakSet<OaizAuth>();

/**
 * Shows the sign-in screen until a member is signed in, then the app. When
 * embedded in OAIZ it starts the sign-in itself, at most once per page load,
 * and never after a sign-in error or once a member was signed in.
 */
export function SessionGate({
  auth,
  children,
  autoSignIn = isEmbeddedInOaiz(),
  ...screen
}: SessionGateProps) {
  const session = useOaizSession(auth);
  const { status, signIn, error } = session;
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!autoSignIn || status === 'loading') return;
    if (status === 'signed-in' || error || autoSignInSpent.has(auth)) {
      autoSignInSpent.add(auth);
      return;
    }
    autoSignInSpent.add(auth);
    setStarting(true);
    void signIn();
  }, [auth, autoSignIn, status, error, signIn]);

  if (status === 'signed-in' && session.user) {
    return children({ user: session.user, signOut: session.signOut });
  }
  return (
    <SignInScreen
      {...screen}
      loading={status === 'loading' || (starting && !session.error)}
      error={session.error}
      onSignIn={signIn}
    />
  );
}
