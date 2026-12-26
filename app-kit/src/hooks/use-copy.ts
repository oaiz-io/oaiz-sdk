import { useEffect, useState } from 'react';

/**
 * Sets `copied` for two seconds after the text is on the clipboard. A refused
 * write sets nothing, and `copy` resolves with false.
 */
export function useCopy(): {
  copied: boolean;
  copy: (text: string) => Promise<boolean>;
} {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return {
    copied,
    copy: async (text) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        return false;
      }
      setCopied(true);
      return true;
    },
  };
}
