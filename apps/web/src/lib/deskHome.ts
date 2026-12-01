// Where the desk itself lives. In production the home page has the site's
// root and the desk is at /desk/; in development the desk has the root. A link
// to a place in the desk (a request, an alert) is built from this, never from
// "/", or it would land on the home page. Matches landing/src/hooks/useDeskSession.ts.

export const DESK_HOME: string = (import.meta.env.VITE_DESK_HOME || (import.meta.env.DEV ? "/" : "/desk/")).replace(/\/?$/, "/");

/** A place in the desk: deskLink("?ticket=…") is "/desk/?ticket=…" in production. */
export const deskLink = (query = ""): string => `${DESK_HOME}${query}`;
