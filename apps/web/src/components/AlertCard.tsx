import {
  Bell,
  BellOff,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  CloudCog,
  Code2,
  CreditCard,
  Database,
  ExternalLink,
  Eye,
  Globe,
  Info,
  LineChart,
  PackageOpen,
  Server,
  ShieldCheck,
  ShoppingCart,
  Siren,
  Ticket,
  TriangleAlert,
  Truck,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import type { AlertCardData, AppIdentity } from "../lib/api.ts";
import { clockTime, hourTime, lasted, sameDay } from "../lib/time.ts";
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
  return <span className="rounded-full border border-line-strong bg-surface px-1.5 py-px text-[9.5px] font-bold uppercase tracking-[0.08em] text-muted">App</span>;
}

/** How serious, as a word and a colour. Critical is solid; the rest are soft. */
const SEVERITY: Record<AlertCardData["severity"], { pill: string; edge: string; tile: string; icon: LucideIcon }> = {
  critical: { pill: "bg-danger text-white", edge: "bg-danger", tile: "bg-danger text-white", icon: Siren },
  high: { pill: "bg-danger-soft text-danger", edge: "bg-danger/55", tile: "bg-danger-soft text-danger", icon: TriangleAlert },
  warning: { pill: "bg-note text-note-ink", edge: "bg-note-ink/45", tile: "bg-note text-note-ink", icon: TriangleAlert },
  info: { pill: "bg-primary-soft text-primary-ink", edge: "bg-primary", tile: "bg-primary-soft text-primary-ink", icon: Info },
};
const PILL = "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold";

export function SeverityTag({ severity }: { severity: AlertCardData["severity"] }) {
  return (
    <span className={`${PILL} capitalize ${SEVERITY[severity].pill}`}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {severity}
    </span>
  );
}

/** How serious, as a rounded square: the leading tile of a row in a list of alerts. Green once it is over. */
export function SeverityTile({ severity, resolved = false }: { severity: AlertCardData["severity"]; resolved?: boolean }) {
  const Icon = resolved ? CheckCircle2 : SEVERITY[severity].icon;
  return (
    <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${resolved ? "bg-verified-soft text-verified" : SEVERITY[severity].tile}`} aria-hidden="true">
      <Icon size={17} />
    </span>
  );
}

export function StatusTag({ alert }: { alert: Pick<AlertCardData, "status" | "suppressed"> }) {
  if (alert.status === "resolved") {
    return (
      <span className={`${PILL} bg-verified-soft text-verified`}>
        <CheckCircle2 size={12} aria-hidden="true" />
        Resolved
      </span>
    );
  }
  if (alert.suppressed) {
    return (
      <span className={`${PILL} bg-stage text-muted`}>
        <BellOff size={12} aria-hidden="true" />
        Firing, silenced
      </span>
    );
  }
  return (
    <span className={`${PILL} bg-danger-soft text-danger`}>
      {/* A live dot: this is happening now. Still for those who ask for less motion. */}
      <span className="relative grid size-2 place-items-center" aria-hidden="true">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-danger opacity-60 motion-reduce:hidden" />
        <span className="relative size-1.5 rounded-full bg-danger" />
      </span>
      Firing
    </span>
  );
}

/** Whether someone has said they are on a firing alert. Nothing for one that is over or silenced. */
export function AckTag({ alert }: { alert: Pick<AlertCardData, "status" | "suppressed" | "acknowledged_by"> }) {
  if (alert.status !== "firing") return null;
  if (alert.acknowledged_by) {
    return (
      <span className={`${PILL} bg-stage text-ink`}>
        <Eye size={12} className="text-muted" aria-hidden="true" />
        Acknowledged
      </span>
    );
  }
  if (alert.suppressed) return null;
  return <span className={`${PILL} border border-danger/30 text-danger`}>Nobody on it</span>;
}

/** A fact about the alert, as a small tablet: what it is, with a picture of the kind of thing. */
function Fact({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-stage px-2.5 py-1 text-xs">
      <Icon size={12} className="shrink-0 text-muted" aria-hidden="true" />
      <span className="sr-only">{label}:</span>
      <span className="truncate font-medium">{children}</span>
    </span>
  );
}

const when = (iso: string) => (sameDay(iso, new Date().toISOString()) ? hourTime(iso) : clockTime(iso));

/**
 * One alert as it stands now: whether it is firing, what it is, how serious,
 * what it affects and since when. A coloured edge says how serious at a
 * glance (green once it is over, grey while silenced). The technical labels
 * wait behind "Show details". The buttons are given by whoever draws it, for
 * those allowed. Compact enough to sit in a channel post.
 */
export function AlertCard(props: { alert: AlertCardData; onAcknowledge?: (() => void) | undefined; onOpen?: (() => void) | undefined; compact?: boolean }) {
  const { alert } = props;
  const [details, setDetails] = useState(false);
  const labels = Object.entries(alert.labels ?? {});
  const firing = alert.status === "firing";
  const live = firing && !alert.suppressed;
  const unwatched = live && !alert.acknowledged_by;
  const edge = !firing ? "bg-verified" : alert.suppressed ? "bg-line-strong" : SEVERITY[alert.severity].edge;
  const quiet = "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted transition-colors hover:bg-ink/5 hover:text-ink";
  return (
    <div className={`relative mt-1.5 max-w-2xl overflow-hidden rounded-2xl border bg-surface shadow-card ${unwatched ? "border-danger/25" : "border-line"}`}>
      <span className={`absolute inset-y-0 left-0 w-1 ${edge}`} aria-hidden="true" />
      <div className={`py-4 pl-5 pr-4 ${unwatched ? "bg-gradient-to-r from-danger-soft/45 to-transparent to-60%" : ""}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusTag alert={alert} />
          <SeverityTag severity={alert.severity} />
          {firing && alert.acknowledged_by && <AckTag alert={alert} />}
          {alert.reopened > 0 && <span className={`${PILL} bg-stage text-muted`}>came back {alert.reopened === 1 ? "once" : `${alert.reopened} times`}</span>}
          <span className="ml-auto inline-flex items-center gap-1 text-xs tabular-nums text-muted" title={clockTime(firing ? alert.fired_at : (alert.resolved_at ?? alert.fired_at))}>
            <Clock3 size={12} aria-hidden="true" />
            {firing ? `for ${lasted(alert.fired_at, new Date().toISOString())}` : `lasted ${lasted(alert.fired_at, alert.resolved_at ?? alert.fired_at)}`}
          </span>
        </div>
        <p className="mt-2.5 text-[15px] font-semibold leading-snug tracking-[-0.01em]">{alert.title}</p>
        {(alert.service || alert.environment) && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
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
        <p className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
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
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true">·</span>
              <span>
                <span className="font-medium text-ink">{alert.acknowledged_by}</span> is on it
              </span>
            </span>
          )}
          {alert.owner_name && alert.owner_name !== alert.acknowledged_by && (
            <span>
              <span aria-hidden="true">· </span>Owner <span className="font-medium text-ink">{alert.owner_name}</span>
            </span>
          )}
          {unwatched && (
            <span className="font-semibold text-danger">
              <span aria-hidden="true" className="font-normal text-muted">
                ·{" "}
              </span>
              Nobody on it yet
            </span>
          )}
        </p>

        {details && (
          <dl className="mt-3.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-xl bg-stage px-3.5 py-3 font-mono text-xs">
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

      <div className="flex flex-wrap items-center gap-1 border-t border-line bg-canvas/60 py-2 pl-4 pr-2">
        {firing && !alert.acknowledged_by && props.onAcknowledge && (
          <button type="button" className={`${darkPill} mr-1 h-8 px-4`} onClick={props.onAcknowledge}>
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
          <button type="button" className={`${quiet} ml-auto font-semibold text-primary-ink hover:bg-primary-soft hover:text-primary-ink`} onClick={props.onOpen}>
            Open alert
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
