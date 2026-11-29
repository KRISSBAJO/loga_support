import type { CustomerStatus } from "./portalApi.ts";
import { t } from "./strings.ts";

const STYLE: Record<CustomerStatus, { pill: string; dot: string }> = {
  request_received: { pill: "bg-sunken text-muted", dot: "bg-line-strong" },
  team_working: { pill: "bg-primary-soft text-primary-ink", dot: "bg-primary-ink" },
  // The one status that asks the customer to act gets the strongest treatment.
  needs_your_reply: { pill: "bg-ink text-white", dot: "bg-primary" },
  resolved: { pill: "bg-verified-soft text-verified", dot: "bg-verified" },
};

export function StatusPill({ status }: { status: CustomerStatus }) {
  const style = STYLE[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium leading-none ${style.pill}`}>
      <span className={`size-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {t(`status.${status}`)}
    </span>
  );
}
