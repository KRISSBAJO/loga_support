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
import { clockTime, timeAgo } from "../lib/time.ts";
import { pillButton } from "../lib/ui.tsx";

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
    <span className={`grid shrink-0 place-items-center rounded-xl bg-ink text-white ${size === "lg" ? "size-11" : "size-9"}`} aria-hidden="true">
      <Icon size={size === "lg" ? 20 : 17} />
    </span>
  );
}

/** Says a message was sent by an app, not typed by a teammate. */
export function AppBadge() {
  return <span className="rounded bg-sunken px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-muted">App</span>;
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
    <span className="inline-flex items-center gap-1 rounded-md bg-danger-soft px-1.5 py-0.5 text-[11px] font-semibold text-danger">
      <Siren size={12} aria-hidden="true" />
      {alert.suppressed ? "Firing, silenced" : "Firing"}
    </span>
  );
}

/**
 * One alert as it stands now: whether it is firing, what it is, how serious,
 * what it affects and since when. The technical labels wait behind "Show
 * details". The buttons are given by whoever draws it, for those allowed.
 */
export function AlertCard(props: { alert: AlertCardData; onAcknowledge?: (() => void) | undefined; onOpen?: (() => void) | undefined; compact?: boolean }) {
  const { alert } = props;
  const [details, setDetails] = useState(false);
  const labels = Object.entries(alert.labels ?? {});
  const firing = alert.status === "firing";
  return (
    <div className={`mt-1 rounded-2xl border bg-surface px-4 py-3 ${firing ? "border-danger/40" : "border-line"}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusTag alert={alert} />
        <SeverityTag severity={alert.severity} />
        {alert.reopened > 0 && <span className="text-xs text-muted">came back {alert.reopened === 1 ? "once" : `${alert.reopened} times`}</span>}
      </div>
      <p className="mt-1.5 text-[15px] font-semibold leading-snug">{alert.title}</p>
      <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted">
        {alert.service && (
          <div className="flex gap-1">
            <dt>Service</dt>
            <dd className="font-medium text-ink">{alert.service}</dd>
          </div>
        )}
        {alert.environment && (
          <div className="flex gap-1">
            <dt>Environment</dt>
            <dd className="font-medium text-ink">{alert.environment}</dd>
          </div>
        )}
        <div className="flex gap-1">
          <dt>{firing ? "Since" : "Resolved"}</dt>
          <dd className="font-medium text-ink">
            <time dateTime={firing ? alert.fired_at : (alert.resolved_at ?? alert.fired_at)} title={clockTime(firing ? alert.fired_at : (alert.resolved_at ?? alert.fired_at))}>
              {timeAgo(firing ? alert.fired_at : (alert.resolved_at ?? alert.fired_at))}
            </time>
          </dd>
        </div>
      </dl>
      {(alert.acknowledged_by || alert.owner_name) && (
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 text-xs text-muted">
          {alert.acknowledged_by && (
            <span className="inline-flex items-center gap-1">
              <Eye size={12} aria-hidden="true" />
              Acknowledged by {alert.acknowledged_by}
            </span>
          )}
          {alert.owner_name && <span>Owner: {alert.owner_name}</span>}
        </p>
      )}

      {details && (
        <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-canvas px-3 py-2.5 font-mono text-xs">
          {labels.length === 0 && <dd className="col-span-2 font-sans text-muted">The app sent no labels with this alert.</dd>}
          {labels.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted">{name}</dt>
              <dd className="min-w-0 break-words">{String(value)}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {firing && !alert.acknowledged_by && props.onAcknowledge && (
          <button type="button" className={pillButton} onClick={props.onAcknowledge}>
            <Eye size={14} aria-hidden="true" />
            Acknowledge
          </button>
        )}
        {!props.compact && (
          <button type="button" className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium text-muted hover:bg-canvas hover:text-ink" aria-expanded={details} onClick={() => setDetails(!details)}>
            {details ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            {details ? "Hide details" : "Show details"}
          </button>
        )}
        {alert.source_url && (
          <a href={alert.source_url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium text-muted hover:bg-canvas hover:text-ink">
            <ExternalLink size={13} aria-hidden="true" />
            Open the source
          </a>
        )}
        {props.onOpen && (
          <button type="button" className="ml-auto inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium text-primary-ink hover:bg-primary-soft" onClick={props.onOpen}>
            Open alert
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
