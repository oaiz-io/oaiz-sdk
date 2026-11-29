import { useCallback, useEffect, useState } from 'react';
import type { OaizAuth, OaizError, OaizUser } from '@oaiz/sdk';

export type OaizSessionStatus = 'loading' | 'signed-out' | 'signed-in';

export type OaizSessionState = {
  status: OaizSessionStatus;
  /** The signed-in member; `null` unless `status` is `signed-in`. */
  user: OaizUser | null;
  /** The last sign-in, session or sign-out failure since a read last found the member signed in. */
  error: OaizError | null;
  /** Sends the browser to OAIZ; the page loads again, signed in. */
  signIn: () => Promise<void>;
  /** Ends the session. It shows signed out in this tab even when OAIZ answers with an error. */
  signOut: () => Promise<void>;
};

/**
 * The member signed in to this app through `auth` (`client.auth` of the app's `@oaiz/sdk` client).
 * The session is read again whenever the tab is shown or focused, so a sign-out in another tab of
 * the app shows here too.
 */
export function useOaizSession(auth: OaizAuth): OaizSessionState {
  const [status, setStatus] = useState<OaizSessionStatus>('loading');
  const [user, setUser] = useState<OaizUser | null>(null);
  const [error, setError] = useState<OaizError | null>(null);

  useEffect(() => {
    let current = true;
    let reading = false;
    // A read that fails says nothing of a sign-out elsewhere, so a signed-in tab stays signed in.
    function failed(readError: OaizError) {
      setError(readError);
      setStatus((shown) => (shown === 'signed-in' ? shown : 'signed-out'));
    }
    async function read() {
      if (reading) return;
      reading = true;
      try {
        const session = await auth.getSession();
        if (!current) return;
        if (session.error) {
          failed(session.error);
          return;
        }
        if (!session.data) {
          setUser(null);
          setStatus('signed-out');
          return;
        }
        const member = await auth.getUser();
        if (!current) return;
        if (member.error) {
          failed(member.error);
          return;
        }
        setError(null);
        setUser(member.data);
        setStatus('signed-in');
      } finally {
        reading = false;
      }
    }
    function readWhenShown() {
      if (document.visibilityState === 'visible') void read();
    }
    void read();
    document.addEventListener('visibilitychange', readWhenShown);
    window.addEventListener('focus', readWhenShown);
    return () => {
      current = false;
      document.removeEventListener('visibilitychange', readWhenShown);
      window.removeEventListener('focus', readWhenShown);
    };
  }, [auth]);

  const signIn = useCallback(async () => {
    setError(null);
    const answer = await auth.signIn();
    if (answer.error) setError(answer.error);
  }, [auth]);

  const signOut = useCallback(async () => {
    const answer = await auth.signOut();
    setError(answer.error);
    setUser(null);
    setStatus('signed-out');
  }, [auth]);

  return { status, user, error, signIn, signOut };
}
