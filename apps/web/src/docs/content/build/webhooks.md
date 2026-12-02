---
title: Webhooks
nav: Webhooks
description: Tell your own systems when something happens to a request. Every delivery is signed, retried, and built at the moment it is sent.
group: Build
order: 3
readme: Built so far
---

An administrator adds an address under **Settings → Webhooks** and chooses the events it should hear about. Up to ten addresses per workspace. Each can be sent a **test delivery**, and its last ten deliveries are shown with a way to send one again.

Choose an application and environment under **Send requests from** to keep its requests separate. Existing endpoints keep their current scope until you change it.

## Events

| Event | Sent when |
|---|---|
| `ticket.created` | A customer or your application opened a request. |
| `ticket.customer_replied` | The customer added a message, from the help center, the widget or by email. |
| `ticket.reply_sent` | An agent replied to the customer. Internal notes are never sent. |
| `ticket.assigned` | The request was given to a teammate or moved to another queue. |
| `ticket.resolved` | An agent marked the request resolved. |
| `ticket.reopened` | The customer replied to a resolved request. |

## The delivery

Each delivery is a `POST` with a JSON body. The request is described as it is at the moment of sending, so erased or redacted text is never sent; reply events also carry the message.

```json title="ticket.reply_sent"
{
  "id": "3d0f6a1e-8a7b-4c59-9f0e-2b1c7d5e4f6a",
  "type": "ticket.reply_sent",
  "created_at": "2026-11-28T18:16:42.120Z",
  "data": {
    "ticket": {
      "id": "0b6f1c7e-3a52-4d0e-9f1a-6f1f6d1b2c3d",
      "reference": "OMO-4F7K2",
      "subject": "Charged twice for my order",
      "status": "open",
      "waiting_on": "customer",
      "category": "payment",
      "queue": { "id": "…", "name": "Payments" },
      "assignee": { "id": "…", "name": "Tunde" },
      "customer": { "external_user_id": "user_1001", "name": "Amara Obi", "email": "amara@example.com" },
      "fields": { "priority": "High", "order_number": "OMS-48213" }
    },
    "message": { "id": "…", "from": "agent", "body": "I can see one completed payment…", "redacted": false }
  }
}
```

## Check the signature

Every delivery carries a `LogaSupport-Signature` header:

```text title="Header"
LogaSupport-Signature: t=1764353802,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd
```

The signature is the HMAC-SHA256, in hex, of the timestamp, a full stop and the exact body you received, keyed with your webhook secret. Reject a delivery whose timestamp is more than five minutes old.

```js title="Node.js"
import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody must be the bytes you received, before any JSON parsing.
export function isFromLogaRelay(rawBody, header, secret) {
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=")));
  const timestamp = Number(parts.t);
  if (!parts.v1 || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;

  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

## Answering a delivery

- **Answer quickly.** Reply with any 2xx status within 10 seconds. Do the real work afterwards.
- **Expect retries.** Anything else is tried again, eight times over about an hour and a half. Use the delivery's `id` to ignore one you have already handled.
- **Public https only.** The address must be https and reachable from the internet. Private, loopback and link-local addresses are refused, both when you add the address and at every delivery. Redirects are not followed.

> [!NOTE]
> Webhooks cover the customer desk. Employee-desk requests are never sent.
