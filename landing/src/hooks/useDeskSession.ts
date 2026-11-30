import { useEffect, useState } from 'react';

/** Where the product itself lives. Its API answers under the same address. */
export const deskUrl = (import.meta.env.VITE_AGENT_DESK_URL || (import.meta.env.DEV ? 'http://localhost:4301/' : '/desk/')).replace(/\/?$/, '/');

export interface DeskSession {
  /** The name of the workspace this browser is signed in to. */
  workspace: string;
}

/**
 * Whether this browser is already signed in to the product, so the page can
 * offer "Open your desk" instead of "Sign in". Null while it is not known, or
 * when nobody is signed in: the page then looks exactly as it does to a
 * stranger. The product tells this site nothing else, and tells no other site
 * even this.
 */
export function useDeskSession(): DeskSession | null {
  const [session, setSession] = useState<DeskSession | null>(null);
  useEffect(() => {
    let current = true;
    fetch(`${deskUrl}v1/session`, { credentials: 'include' })
      .then((response) => (response.ok ? (response.json() as Promise<{ signed_in: boolean; workspace?: string }>) : null))
      .then((answer) => {
        if (current && answer?.signed_in && answer.workspace) setSession({ workspace: answer.workspace });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return session;
}
