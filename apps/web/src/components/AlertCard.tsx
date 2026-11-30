import {
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CloudCog,
  Code2,
  CreditCard,
  Database,
  ExternalLink,
  Eye,
  Globe,
  LineChart,
  PackageOpen,
  Server,
  ShieldCheck,
  ShoppingCart,
  Siren,
  Ticket,
  Truck,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import type { AlertCardData, AppIdentity } from "../lib/api.ts";
import { clockTime, hourTime, lasted, sameDay, timeAgo } from "../lib/time.ts";
import { darkPill } from "../lib/ui.tsx";

// How a connected app and its alerts are drawn, wherever they appear: in a
// channel, on the Alerts page, in an incident.

const ICON: Record<string, LucideIcon> = {
  app: PackageOpen,
  grafana: LineChart,
  chart: LineChart,
  bell: Bell,
  server: Server,
  database: Database,
  cart: ShoppingCart,
  truck: Truck,
  card: CreditCard,
  ticket: Ticket,
  code: Code2,
  shield: ShieldCheck,
  cloud: CloudCog,
  bolt: Zap,
};
export const appIcon = (name: string): LucideIcon => ICON[name] ?? PackageOpen;

/** The square an app's messages carry in place of a person's initials. */
export function AppAvatar({ app, size = "md" }: { app: Pick<AppIdentity, "icon">; size?: "md" | "lg" }) {
  const Icon = appIcon(app.icon);
  return (
    <span className={`grid shrink-0 place-items-center rounded-[11px] bg-gradient-to-br from-[#3a3d46] to-ink text-primary shadow-sm ring-1 ring-ink/10 ${size === "lg" ? "size-11" : "size-9"}`} aria-hidden="true">
      <Icon size={size === "lg" ? 20 : 17} />
    </span>
  );
}

/** Says a message was sent by an app, not typed by a teammate. */
export function AppBadge() {
  return <span className="rounded-[5px] border border-line-strong bg-surface px-1 py-px text-[9.5px] font-bold uppercase tracking-[0.06em] text-muted">App</span>;
}

const SEVERITY: Record<AlertCardData["severity"], string> = {
  critical: "bg-danger text-white",
  high: "bg-danger-soft text-danger",
  warning: "bg-note text-note-ink",
  info: "bg-sunken text-muted",
};
export function SeverityTag({ severity }: { severity: AlertCardData["severity"] }) {
  return <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold capitalize ${SEVERITY[severity]}`}>{severity}</span>;
}

export function StatusTag({ alert }: { alert: Pick<AlertCardData, "status" | "suppressed"> }) {
  if (alert.status === "resolved") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-verified-soft px-1.5 py-0.5 text-[11px] font-semibold text-verified">
        <CheckCircle2 size={12} aria-hidden="true" />
        Resolved
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-danger-soft px-1.5 py-0.5 text-[11px] font-semibold text-danger">
      {/* A live dot: this is happening now. Still for those who ask for less motion. */}
      <span className="relative grid size-2 place-items-center" aria-hidden="true">
        {!alert.suppressed && <span className="absolute inline-flex size-full animate-ping rounded-full bg-danger opacity-60 motion-reduce:hidden" />}
        <span className="relative size-1.5 rounded-full bg-danger" />
      </span>
      {alert.suppressed ? "Firing, silenced" : "Firing"}
    </span>
  );
}

/** A fact about the alert, as a small tablet: what it is, with a picture of the kind of thing. */
function Fact({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-canvas px-2 py-1 text-xs">
      <Icon size={12} className="shrink-0 text-muted" aria-hidden="true" />
      <span className="sr-only">{label}:</span>
      <span className="truncate font-medium">{children}</span>
    </span>
  );
}

const when = (iso: string) => (sameDay(iso, new Date().toISOString()) ? hourTime(iso) : clockTime(iso));

/**
 * One alert as it stands now: whether it is firing, what it is, how serious,
 * what it affects and since when. A coloured edge says its state at a glance.
 * The technical labels wait behind "Show details". The buttons are given by
 * whoever draws it, for those allowed.
 */
export function AlertCard(props: { alert: AlertCardData; onAcknowledge?: (() => void) | undefined; onOpen?: (() => void) | undefined; compact?: boolean }) {
  const { alert } = props;
  const [details, setDetails] = useState(false);
  const labels = Object.entries(alert.labels ?? {});
  const firing = alert.status === "firing";
  const live = firing && !alert.suppressed;
  const edge = !firing ? "bg-verified" : alert.suppressed ? "bg-line-strong" : alert.severity === "warning" || alert.severity === "info" ? "bg-note-line" : "bg-danger";
  const quiet = "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted transition-colors hover:bg-ink/5 hover:text-ink";
  return (
    <div className={`relative mt-1.5 max-w-2xl overflow-hidden rounded-2xl border bg-surface shadow-card ${live ? "border-danger/25" : "border-line"}`}>
      <span className={`absolute inset-y-0 left-0 w-1 ${edge}`} aria-hidden="true" />
      <div className={`py-3.5 pl-5 pr-4 ${live ? "bg-gradient-to-r from-danger-soft/50 to-transparent to-60%" : ""}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusTag alert={alert} />
          <SeverityTag severity={alert.severity} />
          {alert.reopened > 0 && <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-muted">came back {alert.reopened === 1 ? "once" : `${alert.reopened} times`}</span>}
          <span className="ml-auto text-xs tabular-nums text-muted" title={clockTime(firing ? alert.fired_at : (alert.resolved_at ?? alert.fired_at))}>
            {firing ? `for ${lasted(alert.fired_at, new Date().toISOString())}` : `lasted ${lasted(alert.fired_at, alert.resolved_at ?? alert.fired_at)}`}
          </span>
        </div>
        <p className="mt-2 text-base font-semibold leading-snug tracking-[-0.01em]">{alert.title}</p>
        {(alert.service || alert.environment) && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {alert.service && (
              <Fact icon={Server} label="Service">
                {alert.service}
              </Fact>
            )}
            {alert.environment && (
              <Fact icon={Globe} label="Environment">
                {alert.environment}
              </Fact>
            )}
          </div>
        )}
        <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
          <span>
            Fired <time dateTime={alert.fired_at}>{when(alert.fired_at)}</time>
          </span>
          {alert.resolved_at && (
            <>
              <span aria-hidden="true">→</span>
              <span className="font-medium text-verified">
                Resolved <time dateTime={alert.resolved_at}>{when(alert.resolved_at)}</time>
              </span>
            </>
          )}
          {alert.acknowledged_by && (
            <span className="inline-flex items-center gap-1 text-ink">
              <span aria-hidden="true" className="text-muted">
                ·
              </span>
              <Eye size={12} className="text-muted" aria-hidden="true" />
              {alert.acknowledged_by} is on it
            </span>
          )}
          {alert.owner_name && alert.owner_name !== alert.acknowledged_by && (
            <span>
              <span aria-hidden="true">· </span>Owner <span className="text-ink">{alert.owner_name}</span>
            </span>
          )}
          {live && !alert.acknowledged_by && (
            <span className="font-medium text-danger">
              <span aria-hidden="true">· </span>Nobody on it yet
            </span>
          )}
        </p>

        {details && (
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl border border-line bg-canvas px-3 py-2.5 font-mono text-xs">
            {labels.length === 0 && <dd className="col-span-2 font-sans text-muted">The app sent no labels with this alert.</dd>}
            {labels.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-muted">{name}</dt>
                <dd className="min-w-0 break-words">{String(value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1 border-t border-line bg-canvas/50 py-1.5 pl-4 pr-2">
        {firing && !alert.acknowledged_by && props.onAcknowledge && (
          <button type="button" className={`${darkPill} mr-1 h-8 px-3.5`} onClick={props.onAcknowledge}>
            <Eye size={14} aria-hidden="true" />
            Acknowledge
          </button>
        )}
        {!props.compact && (
          <button type="button" className={quiet} aria-expanded={details} onClick={() => setDetails(!details)}>
            {details ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            {details ? "Hide details" : "Show details"}
          </button>
        )}
        {alert.source_url && (
          <a href={alert.source_url} target="_blank" rel="noreferrer noopener" className={quiet}>
            <ExternalLink size={13} aria-hidden="true" />
            Open the source
          </a>
        )}
        {props.onOpen && (
          <button type="button" className={`${quiet} ml-auto text-primary-ink hover:bg-primary-soft hover:text-primary-ink`} onClick={props.onOpen}>
            Open alert
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
