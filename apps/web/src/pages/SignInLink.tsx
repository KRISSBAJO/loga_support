import { useEffect, useState } from "react";
import { api, type WorkspaceChoices } from "../lib/api.ts";
import { primaryButton, Question, Shell } from "../signup/Shell.tsx";
import { WorkspaceList } from "./SignIn.tsx";

// Where an emailed sign-in link lands. It signs the person in by itself; they
// only have to act if they belong to several workspaces.

// The token arrives in the URL fragment and is read exactly once, before it is
// removed from the address bar, whatever React does with effects.
let linkToken: string | null | undefined;
function takeToken(): string | null {
  if (linkToken === undefined) {
    linkToken = new URLSearchParams(window.location.hash.slice(1)).get("token");
    window.history.replaceState(null, "", window.location.pathname);
  }
  return linkToken;
}

// The exchange spends the link, so it must run once per page load.
let exchange: Promise<WorkspaceChoices | undefined> | null = null;

export function SignInLink() {
  const [token] = useState(takeToken);
  const [workspaces, setWorkspaces] = useState<WorkspaceChoices["workspaces"] | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);

  const enter = (result: WorkspaceChoices | undefined) => {
    if (result?.workspaces) setWorkspaces(result.workspaces);
    // Signed in: load the desk.
    else window.location.replace("/desk/");
  };

  useEffect(() => {
    if (!token) return setExpired(true);
    exchange ??= api.signInWithLink(token);
    exchange.then(enter, () => setExpired(true));
  }, [token]);

  if (expired) {
    return (
      <Shell>
        <h1 className="text-[2rem] font-semibold leading-[1.15] tracking-tight">This link can't be used</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">
          It has expired or was already used. Sign-in links work once, for 15 minutes.
        </p>
        <a href="/desk/" className={`${primaryButton} mt-8`}>
          Back to sign in
        </a>
      </Shell>
    );
  }

  if (workspaces) {
    return (
      <Shell>
        <div className="signup-step">
          <Question title="Which workspace?" hint="You belong to more than one.">
            <WorkspaceList
              workspaces={workspaces}
              disabled={busy}
              onChoose={(slug) => {
                setBusy(true);
                api.signInWithLink(token!, slug).then(enter, () => setExpired(true));
              }}
            />
          </Question>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <p className="text-[15px] text-muted">Signing you in…</p>
    </Shell>
  );
}
