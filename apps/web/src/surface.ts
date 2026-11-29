// One build serves three surfaces: the agent desk, a workspace's customer
// help center and its employee portal. Which one this is depends only on the
// address it was opened at, and is decided once, before anything is drawn.
//
//   <workspace>.help.<domain>   the customer help center
//   <workspace>.team.<domain>   the employee portal
//   a workspace's own domain    its customer help center
//   anything else               the agent desk
//
// A workspace's own domain looks like any other address, so for a name that is
// not plainly ours the API is asked whether it is a help center.

export type Surface = "desk" | "help" | "team";

const REMEMBERED = "lxp_surface";
let decided: Surface = "desk";

/** What this address is. Only meaningful once decideSurface() has finished. */
export const surface = (): Surface => decided;

async function askApi(): Promise<Surface | null> {
  try {
    const response = await fetch("/v1/portal/info", { headers: { accept: "application/json" } });
    if (response.status === 404) return "desk";
    if (!response.ok) return null;
    const info = (await response.json()) as { desk?: string };
    return info.desk === "employee" ? "team" : "help";
  } catch {
    return null;
  }
}

export async function decideSurface(): Promise<Surface> {
  const hostname = window.location.hostname;
  const label = hostname.split(".")[1];
  const appHost: string | undefined = import.meta.env.VITE_APP_HOST;

  if (label === "help") decided = "help";
  else if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === appHost) decided = "desk";
  else {
    // Either a workspace's own domain, or a name that reads like an employee
    // portal and may still be one (support.team.example). The answer does not
    // change while the tab is open.
    const remembered = sessionStorage.getItem(REMEMBERED);
    if (remembered === "desk" || remembered === "help" || remembered === "team") decided = remembered;
    else {
      const answer = await askApi();
      decided = answer ?? (label === "team" ? "team" : "desk");
      if (answer) sessionStorage.setItem(REMEMBERED, answer);
    }
  }
  return decided;
}
