---
title: Alerts from your systems
nav: Alerts from your systems
description: Post monitoring alerts, your application's own events, or plain messages into team channels, where they become alert cards the team can act on.
group: Build
order: 4
readme: Connected apps, alerts and incident work
---

First connect the app under **Settings → Apps and alerts**: name it, choose the channels it may post to, and copy its secret. How the team then works its alerts is in [Alerts and incidents](/docs/guides/alerts-and-incidents).

## Sending

:::endpoint POST /v1/app-events

Send the app's secret in any one of these ways, whichever your sender supports:

- `Authorization: Bearer <secret>`
- as the password of Basic authentication
- `X-LogaSupport-Token: <secret>`

Four shapes of body are understood.

### Grafana and Alertmanager

Point a Grafana contact point or an Alertmanager webhook receiver at the address, with the secret. What they send (`{ "alerts": [ … ] }`) is read as it is: the title from the summary or alert name, severity from the `severity` or `priority` label, service from `service`, `job` or `app`, environment from `environment` or `env`, and a link from the generator or panel address.

### A plain alert

```bash title="Request"
curl {{origin}}/v1/app-events \
  -H "Authorization: Bearer $APP_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "firing",
    "key": "checkout-latency",
    "title": "Checkout is slow",
    "severity": "critical",
    "service": "checkout",
    "environment": "production",
    "occurred_at": "2026-11-30T09:12:00Z",
    "labels": { "region": "eu-west-1" },
    "url": "https://grafana.example.com/d/checkout"
  }'
```

```json title="Response · 202"
{
  "delivery_id": "…",
  "outcome": "accepted",
  "results": [{ "what": "firing: Checkout is slow", "outcome": "accepted", "alert_id": "…" }]
}
```

`key` names the alert, so a later event with the same key moves the same alert. `status` is `firing` or `resolved`. Send `resolved` with the same key when it is over.

### Your application's own events

```json title="Body"
{
  "event": "shipment.sync_failed",
  "id": "evt_8812",
  "occurred_at": "2026-11-30T09:12:00Z",
  "fields": { "warehouse": "LOS-2", "carrier": "gig" }
}
```

An event becomes an alert only through a **rule** set up in the desk: how many of which event, within how many minutes, counted separately for which fields. Without a matching rule it is recorded as `ignored`. Only the fields you listed for the app are kept.

### A plain message

```json title="Body"
{ "text": "Deploy 3.4.1 finished in production." }
```

## Outcomes

The answer is `202` with an `outcome` for the delivery and for each thing in it:

| Outcome | Meaning |
|---|---|
| `accepted` | Acted on. |
| `duplicate` | Already had. Each event is acted on once, so a retry changes nothing. |
| `late` | An event older than the last one that moved the alert, such as a `firing` that arrives after its own recovery. Written into the history, changes nothing. |
| `suppressed` | Kept, but nobody was told, because of planned work. |
| `ignored` | No rule turns this event into an alert. |

A body that cannot be read at all is `422 not_understood`. A wrong secret is `401`. Sending is limited to 300 a minute.

Every delivery is kept for thirty days under the app's **Delivery history**, where it can be read and sent again.
