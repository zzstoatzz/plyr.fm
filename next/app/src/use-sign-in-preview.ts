import { useEffect, useState } from 'react';
import { signInPreview, type SignInPreview } from '@plyr/next-core/sign-in-preview';

// who a typed handle is and where its sign-in goes, looked up once typing pauses
export function useSignInPreview(identifier: string, enabled = true): SignInPreview | undefined {
  const [preview, setPreview] = useState<SignInPreview>();
  useEffect(() => {
    setPreview(undefined);
    if (!enabled || !(identifier.includes('.') || identifier.startsWith('did:'))) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      void signInPreview(identifier, signal)
        .then(account => { if (account && !signal.aborted) setPreview(account); })
        .catch(() => {});
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [identifier, enabled]);
  return preview;
}
