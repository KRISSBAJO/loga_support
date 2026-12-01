import { useCallback, useEffect, useState } from "react";
import { Loading } from "./components/Loading.tsx";
import { connectLive, disconnectLive, useLive } from "./lib/live.ts";
import { api, ApiError, canOpenSettings, type BillingReturn, type Me } from "./lib/api.ts";
import { Activity } from "./pages/Activity.tsx";
import { Alerts } from "./pages/Alerts.tsx";
import { Calendar } from "./pages/Calendar.tsx";
import { Channels } from "./pages/Channels.tsx";
import { Customers } from "./pages/Customers.tsx";
import { Directory } from "./pages/Directory.tsx";
import { Inbox } from "./pages/Inbox.tsx";
import { Incidents } from "./pages/Incidents.tsx";
import { Knowledge } from "./pages/Knowledge.tsx";
import { Reports } from "./pages/Reports.tsx";
import { Search } from "./pages/Search.tsx";
import { Views } from "./pages/Views.tsx";
import { Settings, settingsSectionsFor, type SettingsSection } from "./pages/Settings.tsx";
import { GlobalSearch, type Destination } from "./components/GlobalSearch.tsx";
import { siteUrl } from "./lib/brand.tsx";
import { SignIn } from "./pages/SignIn.tsx";
import { deskLink } from "./lib/deskHome.ts";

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

type Screen = "inbox" | "settings" | "reports" | "knowledge" | "incidents" | "customers" | "channels" | "activity" | "directory" | "alerts" | "search" | "views" | "calendar";

/** Opens a request from somewhere that is not the inbox: on the desk it belongs to, at the note that was meant. */
function openTicket(ticketId: string, desk: string, messageId?: string | null): void {
  window.location.assign(deskLink(`?desk=${desk}&ticket=${ticketId}${messageId ? `#note-${messageId}` : ""}`));
}
/** A link can open the desk on one of its pages: /?screen=reports. Read once and taken out of the address. */
function takeOpeningScreen(): Screen | null {
  const params = new URLSearchParams(window.location.search);
  const asked = params.get("screen");
  if (asked !== "reports" && asked !== "knowledge" && asked !== "incidents" && asked !== "customers" && asked !== "channels" && asked !== "activity" && asked !== "directory" && asked !== "alerts" && asked !== "search" && asked !== "views" && asked !== "calendar") return null;
  params.delete("screen");
  const rest = params.toString();
  window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
  return asked;
}
const openingScreen = takeOpeningScreen();

/** A link from a notification, Slack or an email can lead to one alert, incident or channel thread: /?alert=<id>, /?incident=<id>, /?channel=<id>&thread=<id>. */
function takeOpeningRecord(): { alert: string | null; incident: string | null; channel: string | null; thread: string | null } {
  const params = new URLSearchParams(window.location.search);
  const found = { alert: params.get("alert"), incident: params.get("incident"), channel: params.get("channel"), thread: params.get("thread") };
  if (!found.alert && !found.incident && !found.channel) return found;
  params.delete("alert");
  params.delete("incident");
  params.delete("channel");
  params.delete("thread");
  const rest = params.toString();
  window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
  return found;
}
const openingRecord = takeOpeningRecord();

/** The home page's Sign in link says so (/?signin), so that someone who was looking at the demo gets the sign-in page and not the demo again. */
function takeSignInRequest(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("signin")) return false;
  params.delete("signin");
  const rest = params.toString();
  window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
  return true;
}
const askedToSignIn = takeSignInRequest();

let leftDemo = false;

export function App() {
  // undefined: still checking the session. null: signed out.
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  // Set when the platform has suspended this workspace: what the team is told in place of the desk.
  const [closed, setClosed] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>(billingReturn ? "settings" : openingRecord.alert ? "alerts" : openingRecord.incident ? "incidents" : openingRecord.channel ? "channels" : (openingScreen ?? "inbox"));
  const [alertId, setAlertId] = useState<string | null>(openingRecord.alert);
  const [incidentId, setIncidentId] = useState<string | null>(openingRecord.incident);
  const openAlert = (id: string) => {
    setAlertId(id);
    setScreen("alerts");
  };
  const openIncident = (id: string) => {
    setIncidentId(id);
    setScreen("incidents");
  };
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(billingReturn ? "billing" : undefined);
  // What the global search box asked a page to open on arrival.
  const [searchQuery, setSearchQuery] = useState<string | undefined>(undefined);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  // Bumped on each trip from the search box, so a page already open starts again at what was chosen.
  const [visit, setVisit] = useState(0);
  const [opening, setOpening] = useState<{ channelId: string; threadId?: string | null } | undefined>(openingRecord.channel ? { channelId: openingRecord.channel, threadId: openingRecord.thread } : undefined);
  // How much is waiting in Activity, for the inbox's side panel. The server says when it changes; a slow timer covers a lost connection.
  const [waiting, setWaiting] = useState(0);
  // And how many alerts are firing with nobody on them.
  const [alertsWaiting, setAlertsWaiting] = useState(0);
  const loadWaiting = useCallback(() => {
    void api.unacknowledgedAlerts().then((result) => setAlertsWaiting(result.unacknowledged), () => undefined);
    return api.unreadActivity().then((result) => setWaiting(result.unread), () => undefined);
  }, []);
  const signedIn = me !== undefined && me !== null;
  useEffect(() => {
    if (!signedIn) return;
    void loadWaiting();
    const timer = window.setInterval(() => !document.hidden && void loadWaiting(), 60_000);
    return () => window.clearInterval(timer);
  }, [signedIn, loadWaiting]);
  useLive(["activity", "alerts"], () => signedIn && void loadWaiting());
  const liveDesk = me?.desk;
  useEffect(() => {
    if (!liveDesk) return;
    connectLive(liveDesk);
    return disconnectLive;
  }, [liveDesk]);

  const loadSession = useCallback(async () => {
    try {
      const found = await api.me();
      // A demo visitor who asked to sign in leaves the demo first. Someone signed in to their own workspace just carries on.
      if (found.demo && askedToSignIn && !leftDemo) {
        leftDemo = true;
        await api.signOut();
        setMe(null);
        return;
      }
      setMe(found);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setMe(null);
      else if (error instanceof ApiError && error.code === "workspace_suspended") setClosed(error.message);
      else throw error;
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  if (closed) {
    return (
      <div className="grid h-full place-items-center bg-surface px-6 text-sm">
        <div className="max-w-md text-center">
          <p className="text-2xl font-medium tracking-tight">This workspace is suspended</p>
          <p className="mt-3 leading-relaxed text-muted">{closed}</p>
          <button
            type="button"
            className="mt-6 text-muted underline underline-offset-2 hover:text-ink"
            onClick={() =>
              void api.signOut().finally(() => {
                setClosed(null);
                setMe(null);
              })
            }
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }
  if (me === undefined) {
    return <Loading size="page" />;
  }
  if (me === null) return <SignIn onSignedIn={loadSession} />;

  /** Where a search result leads. */
  const go = (to: Destination) => {
    setVisit((current) => current + 1);
    if (to.kind === "request") return openTicket(to.ticket_id, to.desk, to.message_id ?? null);
    if (to.kind === "thread") {
      setOpening({ channelId: to.channel_id, threadId: to.thread_id ?? null });
      return setScreen("channels");
    }
    if (to.kind === "incident") return openIncident(to.incident_id);
    if (to.kind === "alert") return openAlert(to.alert_id);
    if (to.kind === "article") return setScreen("knowledge");
    if (to.kind === "organization") {
      setOrganizationId(to.organization_id);
      return setScreen("customers");
    }
    if (to.kind === "settings") {
      setSettingsSection(to.section as SettingsSection);
      return setScreen("settings");
    }
    if (to.kind === "search") {
      setSearchQuery(to.query);
      return setScreen("search");
    }
    if (to.kind === "person") {
      if (to.you) return setScreen("directory");
      // A teammate: straight into the direct conversation with them.
      return void api.openDirect([to.membership_id]).then(
        (found) => {
          setOpening({ channelId: found.id, threadId: null });
          setScreen("channels");
        },
        () => setScreen("directory"),
      );
    }
    if (to.screen === "customers") setOrganizationId(null);
    if (to.screen === "search") setSearchQuery(undefined);
    if (to.screen === "incidents") setIncidentId(null);
    if (to.screen === "alerts") setAlertId(null);
    setScreen(to.screen as Screen);
  };
  const search = <GlobalSearch me={me} settingsSections={settingsSectionsFor(me)} onGo={go} />;

  const page = (() => {
    if (screen === "settings" && canOpenSettings(me)) {
      return (
        <Settings
          key={`settings-${visit}`}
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
      return <Customers key={`customers-${visit}`} me={me} openOrganization={organizationId} onBack={() => setScreen("inbox")} onSessionExpired={() => setMe(null)} />;
    }
    if (screen === "incidents") {
      return (
        <Incidents
          key={`incidents-${visit}`}
          me={me}
          openingId={incidentId}
          onBack={() => setScreen("inbox")}
          onOpenChannel={(channelId) => {
            setOpening({ channelId });
            setScreen("channels");
          }}
          onOpenAlert={openAlert}
          onSessionExpired={() => setMe(null)}
        />
      );
    }
    if (screen === "search") {
      return (
        <Search
          key={`search-${visit}`}
          initialQuery={searchQuery}
          me={me}
          onBack={() => setScreen("inbox")}
          onOpenTicket={openTicket}
          onOpenThread={(channelId, threadId) => {
            setOpening({ channelId, threadId });
            setScreen("channels");
          }}
          onOpenAlert={openAlert}
          onOpenIncident={openIncident}
          onOpenKnowledge={() => setScreen("knowledge")}
          onSessionExpired={() => setMe(null)}
        />
      );
    }
    if (screen === "views") {
      return (
        <Views
          me={me}
          onBack={() => setScreen("inbox")}
          onOpenTicket={openTicket}
          onOpenThread={(channelId, threadId) => {
            setOpening({ channelId, threadId });
            setScreen("channels");
          }}
          onOpenAlert={openAlert}
          onOpenIncident={openIncident}
          onSessionExpired={() => setMe(null)}
        />
      );
    }
    if (screen === "alerts") {
      return (
        <Alerts
          key={`${alertId ?? "list"}-${visit}`}
          me={me}
          openingId={alertId}
          onBack={() => setScreen("inbox")}
          onOpenThread={(channelId, threadId) => {
            setOpening({ channelId, threadId });
            setScreen("channels");
          }}
          onOpenIncident={openIncident}
          onSessionExpired={() => setMe(null)}
          onChanged={() => void loadWaiting()}
        />
      );
    }
    if (screen === "knowledge") {
      return <Knowledge me={me} onBack={() => setScreen("inbox")} onSessionExpired={() => setMe(null)} />;
    }
    if (screen === "channels") {
    return <Channels key={`channels-${visit}`} me={me} opening={opening} onBack={() => setScreen("inbox")} onOpenTicket={openTicket} onOpenAlert={openAlert} onSessionExpired={() => setMe(null)} />;
  }
  if (screen === "directory") {
    return (
      <Directory
        me={me}
        onBack={() => setScreen("inbox")}
        onOpenChannel={(channelId) => {
          setOpening({ channelId });
          setScreen("channels");
        }}
        onSessionExpired={() => setMe(null)}
      />
    );
  }
  if (screen === "activity") {
    return (
      <Activity
        me={me}
        onBack={() => setScreen("inbox")}
        onOpenTicket={openTicket}
        onOpenThread={(channelId, threadId) => {
          setOpening({ channelId, threadId });
          setScreen("channels");
        }}
        onOpenAlert={openAlert}
        onOpenIncident={openIncident}
        onSessionExpired={() => setMe(null)}
        onChanged={() => void loadWaiting()}
      />
    );
  }
  if (screen === "calendar") {
    return (
      <Calendar
        me={me}
        onBack={() => setScreen("inbox")}
        onOpenTicket={openTicket}
        onOpenThread={(channelId, threadId) => {
          setOpening({ channelId, threadId });
          setScreen("channels");
        }}
        onOpenAlert={openAlert}
        onOpenIncident={openIncident}
        onSessionExpired={() => setMe(null)}
      />
    );
  }
  if (screen === "reports") {
      return <Reports me={me} onBack={() => setScreen("inbox")} onSessionExpired={() => setMe(null)} />;
    }

    return (
      <Inbox
        me={me}
        activityWaiting={waiting}
        alertsWaiting={alertsWaiting}
        onOpenSearch={() => setScreen("search")}
        onOpenViews={() => setScreen("views")}
        onOpenAlerts={() => {
          setAlertId(null);
          setScreen("alerts");
        }}
      onOpenActivity={() => setScreen("activity")}
      onOpenCalendar={() => setScreen("calendar")}
      onOpenChannels={(channelId, threadId) => {
        setOpening(channelId ? { channelId, threadId: threadId ?? null } : undefined);
        setScreen("channels");
      }}
      onOpenDirectory={() => setScreen("directory")}
      onOpenReports={() => setScreen("reports")}
        onOpenKnowledge={() => setScreen("knowledge")}
        onOpenIncidents={() => {
          setIncidentId(null);
          setScreen("incidents");
        }}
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
  })();

  if (me.support) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 bg-note px-4 py-2 text-center text-[13px] text-note-ink" role="status">
          <span>
            <strong className="font-semibold">Support access to {me.workspace.name}.</strong> Read-only, with this workspace's permission. It ends by itself, and this visit is recorded in their audit log.
          </span>
          <button type="button" className="font-medium underline underline-offset-2 hover:no-underline" onClick={() => void api.signOut().then(() => window.location.assign("/ops"))}>
            Leave now
          </button>
        </div>
        <div className="min-h-0 flex-1">{page}</div>
        {search}
      </div>
    );
  }
  if (!me.demo)
    return (
      <>
        {page}
        {search}
      </>
    );
  return (
    <div className="flex h-full flex-col">
      <DemoBar />
      <div className="min-h-0 flex-1">{page}</div>
      {search}
    </div>
  );
}

/** Shown above the desk to a visitor in the public demo, so it is never mistaken for their own workspace. */
function DemoBar() {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 bg-ink px-4 py-2 text-center text-[13px] text-white" role="status">
      <span>
        <strong className="font-semibold">You are in the demo.</strong> Look round as much as you like: nothing you do here is saved.
      </span>
      <span className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
        <a href="/signup" className="rounded-full bg-primary px-3.5 py-1 font-semibold text-on-primary transition-colors hover:bg-primary-hover">
          Start free with your own data
        </a>
        <a href={deskLink("?signin")} className="font-medium underline underline-offset-2 hover:no-underline">
          Sign in
        </a>
        <a href={siteUrl()} target="_top" className="font-medium underline underline-offset-2 hover:no-underline">
          Back to site
        </a>
      </span>
    </div>
  );
}
