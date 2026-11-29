// Which of the workspace's two desks this browser is working in: Customer
// Support or Employee Support. The server checks it against what the person
// has been given on every request; this only remembers their choice.

export type Desk = "customer" | "employee";

const KEY = "desk";
const isDesk = (value: string | null): value is Desk => value === "customer" || value === "employee";

function initial(): Desk | null {
  // A link from an email can name the desk its request lives in.
  const linked = new URLSearchParams(window.location.search).get("desk");
  try {
    if (isDesk(linked)) {
      window.localStorage.setItem(KEY, linked);
      return linked;
    }
    const stored = window.localStorage.getItem(KEY);
    return isDesk(stored) ? stored : null;
  } catch {
    return isDesk(linked) ? linked : null;
  }
}

let current: Desk | null = initial();

/** Null until the person has chosen: the server then picks the desk they work in. */
export const chosenDesk = (): Desk | null => current;

export function chooseDesk(desk: Desk | null): void {
  current = desk;
  try {
    if (desk) window.localStorage.setItem(KEY, desk);
    else window.localStorage.removeItem(KEY);
  } catch {
    // Private browsing: the choice lasts for this page only.
  }
}

/** Sent with every staff request. */
export const deskHeaders = (): Record<string, string> => (current ? { "x-desk": current } : {});

export const DESK_LABEL: Record<Desk, string> = { customer: "Customers", employee: "Employees" };
