import { useCallback, useEffect, useState } from "react";
import { api, ApiError, canOpenSettings, type BillingReturn, type Me } from "./lib/api.ts";
import { Customers } from "./pages/Customers.tsx";
import { Inbox } from "./pages/Inbox.tsx";
import { Incidents } from "./pages/Incidents.tsx";
import { Knowledge } from "./pages/Knowledge.tsx";
import { Reports } from "./pages/Reports.tsx";
import { Settings, type SettingsSection } from "./pages/Settings.tsx";
import { SignIn } from "./pages/SignIn.tsx";

// The agent desk. The customer portal and admin settings are separate
// surfaces that arrive next; see BUILD_SPEC.md section 14.

/**
 * A payment provider sends the administrator back here with a note in the
 * address. It is read once and removed, so a reload does not repeat it.
 */
function takeBillingReturn(): BillingReturn | null {
  const params = new URLSearchParams(window.location.search);
  const kind = params.get("billing");
  if (kind !== "stripe" && kind !== "paystack" && kind !== "cancelled" && kind !== "portal") return null;
  window.history.replaceState(null, "", window.location.pathname);
  return { kind, reference: params.get("reference") ?? params.get("trxref") };
}
const billingReturn = takeBillingReturn();

export function App() {
  // undefined: still checking the session. null: signed out.
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [screen, setScreen] = useState<"inbox" | "settings" | "reports" | "knowledge" | "incidents" | "customers">(billingReturn ? "settings" : "inbox");
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(billingReturn ? "billing" : undefined);

  const loadSession = useCallback(async () => {
    try {
      setMe(await api.me());
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setMe(null);
      else throw error;
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  if (me === undefined) {
    return <div className="grid h-full place-items-center bg-white text-sm text-muted">Loading…</div>;
  }
  if (me === null) return <SignIn onSignedIn={loadSession} />;

  if (screen === "settings" && canOpenSettings(me)) {
    return (
      <Settings
        me={me}
        initialSection={settingsSection}
        billingReturn={billingReturn}
        onBillingChanged={() => void loadSession()}
        onBack={() => setScreen("inbox")}
        onSessionExpired={() => setMe(null)}
      />
    );
  }

  if (screen === "customers" && me.desk === "customer") {
    return <Customers me={me} onBack={() => setScreen("inbox")} onSessionExpired={() => setMe(null)} />;
  }
  if (screen === "incidents") {
    return <Incidents me={me} onBack={() => setScreen("inbox")} onSessionExpired={() => setMe(null)} />;
  }
  if (screen === "knowledge") {
    return <Knowledge me={me} onBack={() => setScreen("inbox")} onSessionExpired={() => setMe(null)} />;
  }
  if (screen === "reports") {
    return <Reports me={me} onBack={() => setScreen("inbox")} onSessionExpired={() => setMe(null)} />;
  }

  return (
    <Inbox
      me={me}
      onOpenReports={() => setScreen("reports")}
      onOpenKnowledge={() => setScreen("knowledge")}
      onOpenIncidents={() => setScreen("incidents")}
      onOpenCustomers={() => setScreen("customers")}
      onOpenSettings={(section) => {
        setSettingsSection(section);
        setScreen("settings");
      }}
      onSignOut={async () => {
        await api.signOut();
        setMe(null);
      }}
      onSessionExpired={() => setMe(null)}
    />
  );
}
