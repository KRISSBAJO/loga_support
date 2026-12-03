import { AppWindow, MessageCircle, Send, Video, Smile, Bot, ArrowLeft, RefreshCw, Timer, Zap, ScrollText, CalendarClock, ClipboardList, IdCard, Check, CircleAlert, CircleCheck, CircleDashed, Copy, CreditCard, Globe, KeyRound, Mail, PenLine, Download, Gauge, Layers, Palette, Plug, Plus, ShieldCheck, SlidersHorizontal, Sparkles, TriangleAlert, UsersRound, Webhook, BellRing, MessagesSquare, LifeBuoy, PhoneCall, BellDot } from "lucide-react";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Eyebrow, NavHeading, NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { CARD_BAND, CardHeader, CardSection, EmptyState, SectionHeading, SETTINGS_CARD, Stat, StatusPill } from "../components/SettingsKit.tsx";
import { api, ApiError, can, type AdminApplication, type AdminEnvironment, type AiAdmin, type BillingReturn, type CreatedCredential, type Me } from "../lib/api.ts";
import { clockTime, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, Switch } from "../lib/ui.tsx";
import { BillingSettings } from "./settings/Billing.tsx";
import { BrandingSettings } from "./settings/Branding.tsx";
import { DataExportSettings } from "./settings/DataExport.tsx";
import { EmployeesSettings, ServicesSettings } from "./settings/EmployeeDesk.tsx";
import { FieldsSettings } from "./settings/Fields.tsx";
import { PeopleSettings } from "./settings/People.tsx";
import { QueuesSettings } from "./settings/Queues.tsx";
import { ApplicationSupportTopicsSettings } from "./settings/ApplicationSupportTopics.tsx";
import { AuditLogSettings } from "./settings/AuditLog.tsx";
import { AutomationSettings } from "./settings/Automation.tsx";
import { DirectorySyncSettings } from "./settings/DirectorySync.tsx";
import { CustomDomainSettings } from "./settings/CustomDomain.tsx";
import { EmailSendingSettings } from "./settings/EmailSending.tsx";
import { WidgetSitesSettings } from "./settings/WidgetSites.tsx";
import { RetentionSettings } from "./settings/Retention.tsx";
import { RolesSettings } from "./settings/Roles.tsx";
import { ServiceTargetsSettings } from "./settings/ServiceTargets.tsx";
import { CustomerRatingsSettings } from "./settings/CustomerRatings.tsx";
import { AiAgentSettingsPage } from "./settings/AiAgent.tsx";
import { WhatsAppSettings } from "./settings/WhatsApp.tsx";
import { SocialChannelsSettings } from "./settings/SocialChannels.tsx";
import { SingleSignOnSettings } from "./settings/SingleSignOn.tsx";
import { UsageSettings } from "./settings/Usage.tsx";
import { WebhooksSettings } from "./settings/Webhooks.tsx";
import { ConnectedAppsSettings } from "./settings/ConnectedApps.tsx";
import { SlackSettings } from "./settings/Slack.tsx";
import { SupportAccessSettings } from "./settings/SupportAccess.tsx";
import { OnCallSettings } from "./settings/OnCall.tsx";
import { VideoCallsSettings } from "./settings/VideoCalls.tsx";
import { ReachSettings } from "./settings/Reach.tsx";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";

const KIND_LABEL: Record<string, string> = { api_key: "API key", signing_secret: "Signing secret" };
type CredentialKind = "api_key" | "signing_secret";
const KIND_COPY: Record<CredentialKind, { noun: string; purpose: string; example: string; stored: string }> = {
  api_key: {
    noun: "API key",
    purpose:
      "Your server sends this key when it creates tickets. Keep it on your server: never put it in a web page or a mobile app.",
    example: "Booking backend",
    stored: "We keep only a one-way hash of it, so nobody can show it to you again.",
  },
  signing_secret: {
    noun: "signing secret",
    purpose:
      "Your server signs a customer's identity token with this secret, so they arrive in the help center already signed in.",
    example: "Web app sign-in",
    stored: "It is stored encrypted and cannot be shown to you again.",
  },
};
const KIND_USE: Record<string, string> = {
  api_key: "Your server uses it to create tickets",
  signing_secret: "Signs a customer's identity token",
};
const TYPE_LABEL: Record<string, string> = { string: "Text", number: "Number", boolean: "Yes / no", timestamp: "Date and time" };
const EVENT_LABEL: Record<string, string> = {
  ticket_created: "Ticket created through the API",
  identity_token_exchanged: "Customer signed in with an identity token",
};
const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const ALL_SECTIONS = [
  { id: "people", group: "Team", needs: "admin", label: "People", icon: UsersRound },
  { id: "roles", group: "Team", needs: "admin", label: "Roles", icon: ShieldCheck },
  { id: "sso", group: "Team", needs: "admin", label: "Single sign-on", icon: KeyRound },
  { id: "directory", group: "Team", needs: "admin", label: "Directory sync", icon: RefreshCw },
  { id: "queues", group: "Desk", needs: "settings.manage", label: "Queues", icon: Layers },
  { id: "services", group: "Desk", needs: "settings.manage", label: "Services", icon: ClipboardList },
  { id: "employees", group: "Desk", needs: "settings.manage", label: "Employees", icon: IdCard },
  { id: "targets", group: "Desk", needs: "settings.manage", label: "Service targets", icon: Timer },
  { id: "ratings", group: "Desk", needs: "settings.manage", label: "Customer ratings", icon: Smile },
  { id: "automation", group: "Desk", needs: "settings.manage", label: "Automation", icon: Zap },
  { id: "fields", group: "Desk", needs: "settings.manage", label: "Fields", icon: SlidersHorizontal },
  { id: "branding", group: "Desk", needs: "settings.manage", label: "Branding", icon: Palette },
  { id: "domain", group: "Desk", needs: "settings.manage", label: "Custom domain", icon: Globe },
  { id: "sending", group: "Desk", needs: "settings.manage", label: "Email sending", icon: Mail },
  { id: "ai", group: "Desk", needs: "settings.manage", label: "AI assistance", icon: Sparkles },
  { id: "ai-agent", group: "Desk", needs: "settings.manage", label: "AI agent", icon: Bot },
  { id: "applications", group: "Integrations", needs: "developer.manage", label: "Applications", icon: Plug },
  { id: "webhooks", group: "Integrations", needs: "developer.manage", label: "Webhooks", icon: Webhook },
  { id: "channel-apps", group: "Integrations", needs: "developer.manage", label: "Apps and alerts", icon: BellRing },
  { id: "on-call", group: "Integrations", needs: "developer.manage", label: "On call", icon: PhoneCall },
  { id: "notifications", group: "Integrations", needs: "developer.manage", label: "Notifications", icon: BellDot },
  { id: "slack", group: "Integrations", needs: "developer.manage", label: "Slack", icon: MessagesSquare },
  { id: "video", group: "Integrations", needs: "developer.manage", label: "Video calls", icon: Video },
  { id: "widget", group: "Integrations", needs: "settings.manage", label: "Widget", icon: AppWindow },
  { id: "whatsapp", group: "Integrations", needs: "settings.manage", label: "WhatsApp", icon: MessageCircle },
  { id: "social", group: "Integrations", needs: "settings.manage", label: "Messenger, Instagram, Telegram, SMS", icon: Send },
  { id: "usage", group: "Plan", needs: "billing.manage", label: "Usage", icon: Gauge },
  { id: "billing", group: "Plan", needs: "billing.manage", label: "Billing", icon: CreditCard },
  { id: "data", group: "Data and security", needs: "data.manage", label: "Your data", icon: Download },
  { id: "retention", group: "Data and security", needs: "data.manage", label: "Retention", icon: CalendarClock },
  { id: "audit", group: "Data and security", needs: "audit.view", label: "Audit log", icon: ScrollText },
  { id: "support", group: "Data and security", needs: "admin", label: "Support access", icon: LifeBuoy },
] as const;
type Section = (typeof ALL_SECTIONS)[number]["id"];
/** The sections this person's role opens. "admin" marks the two no role can grant. */
const sectionsFor = (me: Me) => ALL_SECTIONS.filter((section) => (section.needs === "admin" ? me.role === "admin" : can(me, section.needs)));
export type SettingsSection = Section;
/** The sections this person can open, by name: for the global search box. */
export const settingsSectionsFor = (me: Me): { id: SettingsSection; label: string }[] => sectionsFor(me).map((section) => ({ id: section.id, label: section.label }));

interface Props {
  me: Me;
  /** The section to open on. People, when not said. */
  initialSection?: SettingsSection | undefined;
  /** Set when the administrator has just come back from a payment provider's page. */
  billingReturn?: BillingReturn | null;
  /** The plan changed, so whoever holds the session's details should fetch them again. */
  onBillingChanged?: () => void;
  onBack: () => void;
  onSessionExpired: () => void;
}

export function Settings({ me, initialSection, billingReturn, onBillingChanged, onBack, onSessionExpired }: Props) {
  const SECTIONS = sectionsFor(me);
  const [wanted, setSection] = useState<Section>(initialSection ?? "people");
  // A section their role does not open falls back to the first one it does.
  const section: Section = SECTIONS.some((item) => item.id === wanted) ? wanted : (SECTIONS[0]?.id ?? "people");
  const seesApplications = can(me, "developer.manage");
  const [applications, setApplications] = useState<AdminApplication[] | null>(null);
  const [addingApplication, setAddingApplication] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fail = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.status === 401) onSessionExpired();
      else {
        const message = caught instanceof Error && caught.message ? caught.message : "Something went wrong.";
        setError(message);
        toast.error(message);
      }
    },
    [onSessionExpired],
  );

  const load = useCallback(async () => {
    if (!seesApplications) return;
    try {
      setApplications((await api.adminApplications()).applications);
      setError(null);
    } catch (caught) {
      fail(caught);
    }
  }, [fail, seesApplications]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(action: () => Promise<unknown>) {
    try {
      await action();
      await load();
    } catch (caught) {
      fail(caught);
    }
  }

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title={SECTIONS.find((item) => item.id === section)?.label ?? "Settings"} subtitle="Settings" />
      <nav onClick={phone.onRailClick} aria-label="Settings sections" className={`${RAIL} ${phone.rail} w-60 p-4`}>
        <RailBrand title={me.workspace.name} subtitle="Settings" />
        {/* The sections scroll inside the panel; the way back stays in sight below them. */}
        <div className="quiet-scroll -mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
          {[...new Set(SECTIONS.map((item) => item.group))].map((group, index) => (
            <div key={group} className={index === 0 ? "[&>div:first-child]:pt-4" : ""}>
              <NavHeading>{group}</NavHeading>
              <div className="space-y-1">
                {SECTIONS.filter((item) => item.group === group).map((item) => (
                  <NavItem
                    key={item.id}
                    icon={item.icon}
                    label={item.label}
                    count={null}
                    active={section === item.id}
                    onClick={() => setSection(item.id)}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="shrink-0 border-t border-line-strong/60 pt-3">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className={`mx-auto px-4 py-6 sm:px-10 sm:py-12 ${section === "branding" || section === "usage" ? "max-w-5xl" : "max-w-4xl"}`}>

          {me.billing.paused && !["billing", "data", "people", "usage"].includes(section) && (
            <div className="mb-8 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl bg-note px-5 py-4 text-note-ink">
              <p className="min-w-0 flex-1 basis-64 leading-relaxed">
                <span className="font-semibold">The desk is paused.</span> This workspace has no plan, so changes here are switched off
                until one is chosen. Nothing has been deleted.
              </p>
              <button className={darkPill} onClick={() => setSection("billing")}>
                Open billing
              </button>
            </div>
          )}

          {section === "people" ? (
            <PeopleSettings me={me} onError={fail} />
          ) : section === "sso" ? (
            <SingleSignOnSettings me={me} onError={fail} />
          ) : section === "directory" ? (
            <DirectorySyncSettings onError={fail} />
          ) : section === "roles" ? (
            <RolesSettings onError={fail} />
          ) : section === "queues" ? (
            <QueuesSettings me={me} onError={fail} />
          ) : section === "domain" ? (
            <CustomDomainSettings onError={fail} onChanged={onBillingChanged ?? (() => undefined)} />
          ) : section === "widget" ? (
            <WidgetSitesSettings onError={fail} />
          ) : section === "sending" ? (
            <EmailSendingSettings workspaceName={me.workspace.name} onError={fail} />
          ) : section === "retention" ? (
            <RetentionSettings onError={fail} />
          ) : section === "audit" ? (
            <AuditLogSettings onError={fail} />
          ) : section === "support" ? (
            <SupportAccessSettings me={me} onError={fail} />
          ) : section === "automation" ? (
            <AutomationSettings key={me.desk} me={me} onError={fail} />
          ) : section === "whatsapp" ? (
            <WhatsAppSettings me={me} onError={fail} />
          ) : section === "social" ? (
            <SocialChannelsSettings me={me} onError={fail} />
          ) : section === "ai-agent" ? (
            <AiAgentSettingsPage me={me} onError={fail} onOpenSection={setSection} />
          ) : section === "ratings" ? (
            <CustomerRatingsSettings me={me} onError={fail} />
          ) : section === "targets" ? (
            <ServiceTargetsSettings me={me} onError={fail} />
          ) : section === "services" ? (
            <ServicesSettings me={me} onError={fail} onChanged={onBillingChanged ?? (() => undefined)} />
          ) : section === "employees" ? (
            <EmployeesSettings me={me} onError={fail} onChanged={onBillingChanged ?? (() => undefined)} />
          ) : section === "billing" ? (
            <BillingSettings me={me} back={billingReturn ?? null} onChanged={onBillingChanged ?? (() => undefined)} onError={fail} />
          ) : section === "usage" ? (
            <UsageSettings me={me} onError={fail} />
          ) : section === "data" ? (
            <DataExportSettings me={me} onError={fail} />
          ) : section === "fields" ? (
            <FieldsSettings me={me} onError={fail} />
          ) : section === "branding" ? (
            <BrandingSettings me={me} onError={fail} />
          ) : section === "webhooks" ? (
            <WebhooksSettings me={me} onError={fail} />
          ) : section === "channel-apps" ? (
            <ConnectedAppsSettings me={me} onError={fail} />
          ) : section === "slack" ? (
            <SlackSettings me={me} onError={fail} />
          ) : section === "on-call" ? (
            <OnCallSettings me={me} onError={fail} />
          ) : section === "video" ? (
            <VideoCallsSettings me={me} onError={fail} />
          ) : section === "notifications" ? (
            <ReachSettings me={me} onError={fail} />
          ) : section === "applications" ? (
            <>
              <PageHeading trail={`${me.workspace.name} / Settings`} title="Connected applications">
                The keys your applications use, the facts they may send as verified, and whether their requests are arriving.{" "}
                <a href="/docs" target="_blank" rel="noreferrer" className="font-medium text-ink underline underline-offset-2">
                  Read the integration guide
                </a>
              </PageHeading>
              <div className="my-4">
                {addingApplication ? (
                  <form className={CARD + " flex flex-wrap items-end gap-3 p-5"} onSubmit={async (event) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    await act(async () => {
                      await api.createApplication({ name: String(data.get("name")), slug: String(data.get("slug")) });
                      setAddingApplication(false);
                    });
                  }}>
                    <label className="space-y-1"><span className="block font-medium">Application name</span>
                      <input name="name" minLength={2} maxLength={80} required className={fieldClass} placeholder="GatherPlux" />
                    </label>
                    <label className="space-y-1"><span className="block font-medium">Identifier</span>
                      <input name="slug" required pattern={String.raw`[a-z][a-z0-9\-]{1,62}`} title="Lowercase letters, numbers and hyphens, starting with a letter"
                        className={fieldClass} placeholder="gatherplux" />
                    </label>
                    <button type="submit" className={primaryPill}>Create application</button>
                    <button type="button" className={pillButton} onClick={() => setAddingApplication(false)}>Cancel</button>
                  </form>
                ) : <button type="button" className={primaryPill} onClick={() => setAddingApplication(true)}><Plus size={16} /> Add application</button>}
              </div>
              {applications === null && !error && <Loading />}
              <div className="space-y-6">
                {applications?.map((application) => (
                  <ApplicationCard
                    key={application.id}
                    application={application}
                    canManageTopics={me.desk === "customer" && can(me, "settings.manage")}
                    onChanged={load}
                    onRevoke={(id) => act(() => api.revokeCredential(id))}
                    onAddField={(field) => act(() => api.addContextField(application.id, field))}
                    onRemoveField={(id) => act(() => api.removeContextField(id))}
                  />
                ))}
              </div>
            </>
          ) : (
            <>
              <PageHeading trail={`${me.workspace.name} / Settings`} title="AI assistance">
                Summaries and draft replies for your agents. An agent always reads and sends the reply; nothing reaches a customer
                automatically.
              </PageHeading>
              <AiSettings available={me.ai.available} onError={fail} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A section heading inside an application card: a small icon and a quiet uppercase title. */
function AppHeading({ icon: Icon, children, aside }: { icon: typeof KeyRound; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">
        <Icon size={13} aria-hidden="true" />
        {children}
      </h3>
      {aside}
    </div>
  );
}

const ENV_DOT: Record<string, string> = { production: "bg-verified", sandbox: "bg-note-ink" };

function ApplicationCard(props: {
  application: AdminApplication;
  canManageTopics: boolean;
  /** Reloads the page's data after a credential is created. */
  onChanged: () => Promise<void>;
  onRevoke: (credentialId: string) => Promise<void>;
  onAddField: (field: { key: string; label: string; value_type: string }) => Promise<void>;
  onRemoveField: (id: string) => Promise<void>;
}) {
  const { application } = props;
  const [environmentId, setEnvironmentId] = useState(application.environments[0]?.id ?? "");
  const environment = application.environments.find((item) => item.id === environmentId) ?? application.environments[0];
  // Creating a credential is a deliberate, two-step act in a dialog, never a single click.
  const [creating, setCreating] = useState<CredentialKind | null>(null);
  // Adding a verified field opens its own page, with a way back.
  const [addingField, setAddingField] = useState(false);
  const [managingTopics, setManagingTopics] = useState(false);

  if (managingTopics) {
    return <ApplicationSupportTopicsSettings application={application} onBack={() => setManagingTopics(false)} />;
  }

  if (addingField) {
    return (
      <NewFieldPage
        applicationName={application.name}
        onBack={() => setAddingField(false)}
        onAdd={async (field) => {
          await props.onAddField(field);
          setAddingField(false);
        }}
      />
    );
  }

  return (
    <section className={`${CARD} overflow-hidden`}>
      <header className="flex flex-wrap items-center justify-between gap-4 px-6 py-6 sm:px-7">
        <div className="flex min-w-0 items-center gap-4">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-ink text-white" aria-hidden="true">
            <AppWindow size={20} />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-xl font-semibold tracking-tight">{application.name}</h2>
            <p className="mt-1.5 inline-flex max-w-full items-center gap-1.5 rounded-lg bg-stage py-0.5 pl-2 pr-0.5 text-[11px] text-muted">
              ID <span className="truncate font-mono text-ink">{application.id}</span>
              <CopyButton text={application.id} label="Copy application ID" />
            </p>
          </div>
        </div>
        {application.environments.length > 1 && (
          <div role="tablist" aria-label="Environment" className="inline-flex rounded-full bg-stage p-1">
            {application.environments.map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={item.id === environment?.id}
                onClick={() => setEnvironmentId(item.id)}
                className={`flex items-center gap-2 rounded-full px-4 py-1.5 text-[13px] font-semibold capitalize transition-colors ${
                  item.id === environment?.id ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
                }`}
              >
                <span className={`size-1.5 rounded-full ${ENV_DOT[item.name] ?? "bg-line-strong"}`} aria-hidden="true" />
                {item.name}
              </button>
            ))}
          </div>
        )}
      </header>

      {props.canManageTopics && application.slug !== "employee-portal" && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-6 sm:px-7">
          <div>
            <AppHeading icon={LifeBuoy}>Support topics</AppHeading>
            <p className="mt-2 text-[13px] text-muted">Choose which topics customers see and where each request goes.</p>
          </div>
          <button type="button" className={pillButton} onClick={() => setManagingTopics(true)}>Manage support topics</button>
        </div>
      )}

      {environment && (
        <>
          <div className="border-t border-line px-6 py-6 sm:px-7">
            <AppHeading icon={Plug}>Connection</AppHeading>
            <Health environment={environment} />
          </div>

          <div className="border-t border-line px-6 py-6 sm:px-7">
            <AppHeading
              icon={KeyRound}
              aside={
                <div className="flex flex-wrap gap-2">
                  <button className={pillButton} onClick={() => setCreating("api_key")}>
                    <Plus size={15} aria-hidden="true" />
                    API key
                  </button>
                  <button className={pillButton} onClick={() => setCreating("signing_secret")}>
                    <Plus size={15} aria-hidden="true" />
                    Signing secret
                  </button>
                </div>
              }
            >
              Credentials
            </AppHeading>

            {creating && (
              <CreateCredentialDialog
                kind={creating}
                applicationName={application.name}
                environment={environment}
                onCreated={props.onChanged}
                onClose={() => setCreating(null)}
              />
            )}

            {environment.credentials.length === 0 ? (
              <div className="mt-4 flex items-center gap-4 rounded-2xl border border-dashed border-line-strong px-5 py-5">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-stage text-muted" aria-hidden="true">
                  <KeyRound size={17} />
                </span>
                <p className="text-[13px] leading-relaxed text-muted">
                  <span className="block font-semibold text-ink">No credentials in {environment.name} yet</span>
                  An API key lets your backend create requests. A signing secret lets your customers arrive already signed in.
                </p>
              </div>
            ) : (
              <ul className="mt-4 space-y-2">
                {environment.credentials.map((credential) => {
                  const revoked = credential.revoked_at !== null;
                  const isKey = credential.kind === "api_key";
                  const Icon = isKey ? KeyRound : PenLine;
                  return (
                    <li key={credential.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-line px-4 py-3.5 ${revoked ? "bg-stage text-muted" : "bg-surface"}`}>
                      <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${revoked ? "bg-canvas" : isKey ? "bg-primary-soft text-primary-ink" : "bg-note text-note-ink"}`}>
                        <Icon size={16} aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1 basis-48">
                        <p className="flex flex-wrap items-center gap-2 font-semibold">
                          {credential.name ?? KIND_LABEL[credential.kind] ?? credential.kind}
                          {credential.name && <span className="rounded-full bg-stage px-2 py-0.5 text-[11px] font-semibold text-muted">{KIND_LABEL[credential.kind] ?? credential.kind}</span>}
                        </p>
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                          <span className="rounded-md bg-stage px-1.5 py-0.5 font-mono text-[11px] text-ink">{credential.key_id}</span>
                          <span>{KIND_USE[credential.kind]}</span>
                          <span aria-hidden="true">·</span>
                          <span>Created {clockTime(credential.created_at)}</span>
                          <span aria-hidden="true">·</span>
                          <span className={credential.last_used_at ? "text-verified" : ""}>{credential.last_used_at ? `Used ${timeAgo(credential.last_used_at)}` : "Never used"}</span>
                        </p>
                      </div>
                      {revoked ? (
                        <span className="rounded-full bg-sunken px-2.5 py-1 text-xs font-medium">Revoked</span>
                      ) : (
                        <ConfirmButton
                          label="Revoke"
                          question={`Stop ${credential.name ? `“${credential.name}”` : "this credential"} working now?`}
                          onConfirm={() => props.onRevoke(credential.id)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}

      <ContextFields application={application} onAddClick={() => setAddingField(true)} onRemove={props.onRemoveField} />
    </section>
  );
}

/**
 * Creating a credential, in two deliberate steps: say what it is for, then copy
 * the secret, which is shown once here and held nowhere else in the page.
 */
function CreateCredentialDialog(props: {
  kind: CredentialKind;
  applicationName: string;
  environment: AdminEnvironment;
  onCreated: () => Promise<void>;
  onClose: () => void;
}) {
  const copy = KIND_COPY[props.kind];
  const production = props.environment.name === "production";
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedCredential | null>(null);
  const [saved, setSaved] = useState(false);
  // Before the secret exists the dialog can be dismissed freely; after, only on purpose.
  const dismissable = !created && !busy;
  const { onClose } = props;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dismissable) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismissable, onClose]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result =
        props.kind === "api_key"
          ? await api.createApiKey(props.environment.id, name.trim())
          : await api.createSigningSecret(props.environment.id, name.trim());
      setCreated(result);
      await props.onCreated();
    } catch (caught) {
      setError(caught instanceof ApiError && caught.message ? caught.message : "That could not be created. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const Icon = props.kind === "api_key" ? KeyRound : PenLine;
  return (
    <div
      className="fixed inset-0 z-30 flex justify-center overflow-y-auto bg-ink/40 p-4 backdrop-blur-[2px]"
      onClick={() => dismissable && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="credential-title"
        className="my-auto w-full max-w-lg rounded-3xl border border-line bg-surface p-7 shadow-lift sm:p-8"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-4">
          <span
            className={`grid size-11 shrink-0 place-items-center rounded-2xl ${created ? "bg-verified-soft text-verified" : "bg-sunken text-ink"}`}
          >
            {created ? <Check size={20} aria-hidden="true" /> : <Icon size={20} aria-hidden="true" />}
          </span>
          <div className="min-w-0">
            <h2 id="credential-title" className="text-xl font-medium tracking-tight">
              {created ? `Copy your ${copy.noun} now` : `New ${copy.noun}`}
            </h2>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-muted">
              {props.applicationName}
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${
                  production ? "bg-ink text-white" : "bg-sunken text-ink"
                }`}
              >
                {props.environment.name}
              </span>
            </p>
          </div>
        </div>

        {created ? (
          <>
            <p className="mt-6 leading-relaxed text-muted">
              This is the only time it is shown. {copy.stored} If you lose it, revoke it and create another.
            </p>
            <div className="mt-4 rounded-2xl border border-line bg-canvas p-4">
              <p className="text-xs text-muted">
                {created.name} · <span className="font-mono">{created.key_id}</span>
              </p>
              <code className="mt-2 block select-all break-all font-mono text-[13px] leading-relaxed">{created.secret}</code>
              <div className="mt-4">
                <CopyButton text={created.secret} label={`Copy ${copy.noun}`} wide />
              </div>
            </div>
            <label className="mt-5 flex items-start gap-3">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-ink"
                checked={saved}
                onChange={(event) => setSaved(event.target.checked)}
              />
              <span>I have copied it and stored it somewhere safe.</span>
            </label>
            <div className="mt-6 flex justify-end">
              <button type="button" disabled={!saved} onClick={onClose} className={`${primaryPill} h-11 px-6`}>
                Done
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <p className="mt-6 leading-relaxed text-muted">{copy.purpose}</p>
            {production && (
              <p className="mt-4 flex items-start gap-2.5 rounded-2xl bg-note px-4 py-3 leading-relaxed text-note-ink">
                <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                This is the live environment. It works on real customer requests as soon as it is created.
              </p>
            )}
            <label className="mt-5 block font-medium">
              Name
              <input
                autoFocus
                className={`${fieldClass} mt-2 h-12 font-normal`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={`For example: ${copy.example}`}
                maxLength={60}
                required
              />
            </label>
            <p className="mt-2 text-xs text-muted">Shown in the list, so your team knows what it is for and which one is safe to revoke.</p>
            {error && (
              <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
                {error}
              </p>
            )}
            <div className="mt-7 flex justify-end gap-2">
              <button type="button" onClick={onClose} disabled={busy} className={`${pillButton} h-11 px-5`}>
                Cancel
              </button>
              <button type="submit" disabled={busy || !name.trim()} className={`${primaryPill} h-11 px-6`}>
                {busy ? "Creating…" : `Create ${copy.noun}`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function CopyButton({ text, label, wide = false }: { text: string; label: string; wide?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      toast.success("Copied to your clipboard");
      window.setTimeout(() => setCopied(false), 1500);
    });
  if (wide) {
    return (
      <button type="button" className={darkPill} onClick={copy}>
        {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        {copied ? "Copied" : label}
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={copy}
      className="grid size-6 place-items-center rounded-md text-muted transition-colors hover:bg-ink/5 hover:text-ink"
    >
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
    </button>
  );
}

/** Whether this workspace uses AI assistance, and what it has used. */
function AiSettings({ available, onError }: { available: boolean; onError: (caught: unknown) => void }) {
  const [state, setState] = useState<AiAdmin | null>(null);
  const load = useCallback(() => api.adminAi().then(setState, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!state) return <Loading />;

  const count = (value: number) => value.toLocaleString();
  const calls = state.usage.reduce((sum, row) => sum + row.calls, 0);
  const tokensIn = state.usage.reduce((sum, row) => sum + row.input_tokens, 0);
  const tokensOut = state.usage.reduce((sum, row) => sum + row.output_tokens, 0);
  return (
    <div className="space-y-6">
      <section className={SETTINGS_CARD}>
        <CardHeader
          icon={Sparkles}
          tone={state.enabled ? "primary" : "muted"}
          title="Summaries and draft replies"
          description="Agents can ask for a summary of a ticket or a draft reply. To do that, the ticket's messages and verified facts are sent to the AI provider. Nothing is ever sent to a customer without an agent reading it first."
          meta={
            <>
              <StatusPill tone={state.enabled ? "good" : "muted"} dot>
                {state.enabled ? "On for this workspace" : "Off for this workspace"}
              </StatusPill>
              {!available && <StatusPill tone="warn">No provider on this server</StatusPill>}
            </>
          }
          aside={<Switch checked={state.enabled} label="AI assistance for this workspace" onChange={(next) => void api.setAdminAi(next).then(load, onError)} />}
        />
        {!available && (
          <CardSection>
            <p className="flex items-start gap-2.5 rounded-2xl bg-stage px-4 py-3 text-[13px] leading-relaxed text-muted">
              <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              No AI provider is set up on this server, so the buttons are hidden from agents even while this is on.
            </p>
          </CardSection>
        )}
      </section>

      <section className={SETTINGS_CARD}>
        <div className={CARD_BAND}>
          <SectionHeading icon={Gauge} title="Use in the last 30 days" />
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <Stat label="Requests" value={count(calls)} />
            <Stat label="Tokens in" value={count(tokensIn)} />
            <Stat label="Tokens out" value={count(tokensOut)} />
          </div>
        </div>
        <CardSection>
          {state.usage.length === 0 ? (
            <EmptyState icon={Sparkles} title="Nothing has been asked of the AI yet">
              When an agent asks for a summary or a draft, it shows here with the model that answered.
            </EmptyState>
          ) : (
            <div className="quiet-scroll overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="text-[11px] uppercase tracking-[0.08em] text-muted">
                    <th className="pb-2.5 font-semibold">Feature</th>
                    <th className="pb-2.5 font-semibold">Model</th>
                    <th className="pb-2.5 text-right font-semibold">Calls</th>
                    <th className="pb-2.5 text-right font-semibold">Tokens in</th>
                    <th className="pb-2.5 text-right font-semibold">Tokens out</th>
                  </tr>
                </thead>
                <tbody>
                  {state.usage.map((row) => (
                    <tr key={`${row.kind}-${row.provider}-${row.model}`} className="border-t border-line tabular-nums">
                      <td className="py-3 font-semibold">{row.kind === "draft" ? "Draft replies" : "Summaries"}</td>
                      <td className="py-3">
                        <span className="rounded-md bg-stage px-1.5 py-0.5 font-mono text-[11px]">{row.model}</span>
                      </td>
                      <td className="py-3 text-right">{count(row.calls)}</td>
                      <td className="py-3 text-right">{count(row.input_tokens)}</td>
                      <td className="py-3 text-right">{count(row.output_tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardSection>
      </section>
    </div>
  );
}

/** Whether the integration is working: the last success, and the latest failure with its reason. */
function Health({ environment }: { environment: AdminEnvironment }) {
  const { last_success: success, latest_failure: failure } = environment;
  return (
    <div className="mt-4 space-y-2">
      {success ? (
        <div className="flex items-center gap-4 rounded-2xl border border-verified/20 bg-verified-soft px-5 py-4 text-verified">
          <span className="relative grid size-10 shrink-0 place-items-center rounded-full bg-surface" aria-hidden="true">
            <span className="absolute size-2.5 animate-ping rounded-full bg-verified/40" />
            <span className="size-2.5 rounded-full bg-verified" />
          </span>
          <p className="text-[13px] leading-relaxed">
            <span className="block text-[15px] font-semibold">Receiving</span>
            Last successful event {timeAgo(success.at)}: {EVENT_LABEL[success.kind] ?? success.kind}.
          </p>
        </div>
      ) : (
        <div className="flex items-center gap-4 rounded-2xl border border-dashed border-line-strong px-5 py-4">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-stage text-muted" aria-hidden="true">
            <CircleDashed size={18} />
          </span>
          <p className="text-[13px] leading-relaxed text-muted">
            <span className="block text-[15px] font-semibold text-ink">Waiting for the first request</span>
            Create an API key below and send a request from your {environment.name} backend. It shows here as soon as it arrives.
          </p>
        </div>
      )}
      {failure && (
        <p className={`flex items-start gap-2.5 rounded-2xl px-4 py-3 text-[13px] ${failure.resolved ? "bg-stage text-muted" : "bg-danger-soft text-danger"}`}>
          <CircleAlert size={16} className="mt-px shrink-0" aria-hidden="true" />
          <span>
            <span className="font-semibold">{failure.resolved ? "Earlier failure" : "Latest failure"}</span> {timeAgo(failure.at)} (
            {EVENT_LABEL[failure.kind] ?? failure.kind}): {failure.message}
            {failure.resolved && " A later request succeeded."}
          </span>
        </p>
      )}
    </div>
  );
}

function ContextFields(props: { application: AdminApplication; onAddClick: () => void; onRemove: (id: string) => Promise<void> }) {
  const fields = props.application.context_fields;
  return (
    <div className="border-t border-line px-6 py-6 sm:px-7">
      <AppHeading
        icon={ShieldCheck}
        aside={
          <button type="button" className={pillButton} onClick={props.onAddClick}>
            <Plus size={15} aria-hidden="true" />
            Field
          </button>
        }
      >
        Verified context fields
      </AppHeading>
      <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted">
        The only fields this application may send as verified context, in every environment. A request containing any other field is rejected.
      </p>

      {fields.length === 0 ? (
        <div className="mt-4 flex items-center gap-4 rounded-2xl border border-dashed border-line-strong px-5 py-5">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary-soft text-primary-ink" aria-hidden="true">
            <ShieldCheck size={17} />
          </span>
          <p className="text-[13px] leading-relaxed text-muted">
            <span className="block font-semibold text-ink">No verified fields yet</span>
            Add the facts your backend can vouch for, such as a booking reference or seat number. Agents see them marked as verified.
          </p>
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line">
          {fields.map((field) => (
            <li key={field.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-surface px-4 py-3">
              <span className="min-w-0 flex-1 basis-40 font-semibold">{field.label}</span>
              <span className="rounded-md bg-stage px-2 py-1 font-mono text-xs">{field.key}</span>
              <span className="w-24 rounded-full bg-primary-soft px-2 py-0.5 text-center text-[11px] font-semibold text-primary-ink">{TYPE_LABEL[field.value_type] ?? field.value_type}</span>
              <ConfirmButton label="Remove" question="Stop accepting this field?" onConfirm={() => props.onRemove(field.id)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Adding a verified field: its own page, with a way back to the application. */
function NewFieldPage(props: { applicationName: string; onBack: () => void; onAdd: (field: { key: string; label: string; value_type: string }) => Promise<void> }) {
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [type, setType] = useState("string");
  const [busy, setBusy] = useState(false);
  // The key follows the label until someone types their own.
  const [keyTouched, setKeyTouched] = useState(false);
  const derived = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "f_$1");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await props.onAdd({ key: (keyTouched ? key : derived).trim(), label: label.trim(), value_type: type });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" onClick={props.onBack} className="-ml-2 mb-3 inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[13px] font-medium text-muted hover:text-ink">
        <ArrowLeft size={14} aria-hidden="true" />
        {props.applicationName}
      </button>
      <form onSubmit={submit} className={`${CARD} max-w-2xl overflow-hidden`}>
        <header className="flex items-start gap-4 border-b border-line px-7 py-6">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary-soft text-primary-ink" aria-hidden="true">
            <ShieldCheck size={19} />
          </span>
          <div>
            <h2 className="text-xl font-semibold tracking-tight">New verified field</h2>
            <p className="mt-1 text-muted">A fact {props.applicationName}'s backend can vouch for. Requests may then carry it, signed.</p>
          </div>
        </header>
        <div className="space-y-6 px-7 py-6">
          <label className="block">
            <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Label agents see</span>
            <input className={`${fieldClass} mt-2 h-11 text-[15px]`} value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Seat number" maxLength={80} required autoFocus />
          </label>
          <label className="block">
            <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Key your backend sends</span>
            <input
              className={`${fieldClass} mt-2 h-11 font-mono`}
              value={keyTouched ? key : derived}
              onChange={(event) => {
                setKeyTouched(true);
                setKey(event.target.value);
              }}
              placeholder="seat_number"
              pattern="[a-z][a-z0-9_]*"
              title="Lowercase letters, digits and underscores, starting with a letter"
              required
            />
          </label>
          <fieldset>
            <legend className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Type</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {Object.entries(TYPE_LABEL).map(([value, name]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={type === value}
                  onClick={() => setType(value)}
                  className={`h-9 rounded-full border px-4 text-[13px] font-semibold transition-colors ${
                    type === value ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink hover:border-line-strong"
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>
          </fieldset>
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-7 py-4">
          <p className="max-w-sm text-xs leading-relaxed text-muted">Applies to every environment. A request with a field not on the list is rejected.</p>
          <div className="flex gap-2">
            <button type="button" className={pillButton} onClick={props.onBack}>
              Cancel
            </button>
            <button type="submit" className={primaryPill} disabled={busy || !label.trim()}>
              Add field
            </button>
          </div>
        </footer>
      </form>
    </>
  );
}

/** A destructive action that asks once before it runs. */
export function ConfirmButton(props: { label: string; question: string; onConfirm: () => Promise<void> | void; danger?: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button onClick={() => setAsking(true)} className="shrink-0 text-xs text-muted underline-offset-2 hover:text-danger hover:underline">
        {props.label}
      </button>
    );
  }
  return (
    <span className="flex basis-full flex-wrap items-center justify-end gap-2 text-xs">
      <span className="text-ink">{props.question}</span>
      <button
        onClick={() => {
          setAsking(false);
          void props.onConfirm();
        }}
        className="shrink-0 rounded-full bg-danger px-2.5 py-0.5 font-medium text-white"
      >
        {props.label}
      </button>
      <button onClick={() => setAsking(false)} className="text-muted">
        Cancel
      </button>
    </span>
  );
}
