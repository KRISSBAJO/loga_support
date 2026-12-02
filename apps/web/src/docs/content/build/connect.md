---
title: Connect an application
nav: Connect an application
description: Send requests from your product with the facts your backend already knows, so an agent sees which order, which payment and which version before asking a single question.
group: Build
order: 1
readme: Built so far | Reports
---

## Three ways in

There are three ways a customer's request reaches your team. Use any of them, or all three.

| | How | Best for |
|---|---|---|
| **Server API** | Your backend creates the request and attaches the facts it knows. | A "Get help with this order" button. |
| **Help center link** | Your backend signs a short-lived token and sends the customer to your help center, already signed in. | Letting customers write in their own words, with their account attached. |
| **Web widget** | One script tag puts the help center inside your own pages. | Help without leaving your site. |

> [!NOTE]
> A fact is shown to an agent as **verified** only when your backend sent it, through the server API or inside a signed token. Nothing a browser sends on its own is ever marked verified.

This page covers the server API. The other two are in [Help center and widget](/docs/build/help-center).

## Credentials

An administrator creates credentials under **Settings → Applications**. Each belongs to one environment, **sandbox** or **production**, and is shown once.

| Credential | Looks like | Used for |
|---|---|---|
| API key | `lxp_sk_sandbox_…` | Calling the server API from your backend. |
| Signing secret | `sig_sandbox_…` | Signing [identity tokens](/docs/build/help-center#identity-tokens). |
| Webhook secret | `whsec_…` | Checking that a [webhook](/docs/build/webhooks) delivery came from us. |

> [!WARNING]
> Keep all three on your server. None of them belongs in a web page or a mobile app.

Every other kind of credential is listed in [Authentication](/docs/build/authentication).

## Create a request

:::endpoint POST /v1/tickets

Creates a request on behalf of one of your users. Send your API key as a Bearer token, and an `Idempotency-Key` so that a retry returns the same request instead of creating a second one.

```bash title="Request"
curl {{origin}}/v1/tickets \
  -H "Authorization: Bearer $LOGARELAY_API_KEY" \
  -H "Idempotency-Key: order-48213-help-1" \
  -H "Content-Type: application/json" \
  -d '{
    "customer": {
      "external_user_id": "user_1001",
      "email": "amara@example.com",
      "name": "Amara Obi"
    },
    "subject": "Charged twice for my order",
    "body": "My bank shows the payment twice.",
    "category": "payment",
    "context": {
      "booking_reference": "OMS-48213",
      "payment_status": "captured"
    }
  }'
```

```json title="Response · 201"
{
  "id": "0b6f1c7e-3a52-4d0e-9f1a-6f1f6d1b2c3d",
  "reference": "OMO-4F7K2",
  "status": "open",
  "customer_status": "request_received",
  "created_at": "2026-11-28T18:16:04.512Z"
}
```

```js title="Node.js"
const response = await fetch("{{origin}}/v1/tickets", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.LOGARELAY_API_KEY}`,
    "Idempotency-Key": `order-${order.id}-help-1`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    customer: { external_user_id: user.id, email: user.email, name: user.name },
    subject: "Charged twice for my order",
    body: message,
    category: "payment",
    context: { booking_reference: order.reference, payment_status: order.paymentStatus },
  }),
});
const ticket = await response.json();
```

### Fields

| Field | Required | Notes |
|---|---|---|
| `customer.external_user_id` | Yes | Your own stable ID for the user. This, not the email, is who they are. |
| `customer.email` | No | Where reply notifications go. |
| `customer.name` | No | Shown to agents. |
| `customer.organization` | No | The company this user belongs to, as `{ "external_id": "cust_77", "name": "Initech" }`. Their requests are filed under it in Customers. |
| `subject` | Yes | Up to 300 characters. |
| `body` | Yes | The customer's own words. Plain text, up to 20,000 characters. |
| `category` | No | A topic such as `payment`. Decides the queue. Lowercase letters, digits and underscores. |
| `priority` | No | `low`, `normal`, `high` or `urgent`. Normal when left out. Decides which service target applies, where the workspace has set one for it. |
| `context` | No | Facts your backend vouches for. Only fields you have declared are accepted. |
| `fields` | No | Values for the custom fields set up under Settings → Fields, by their API name. Not shown as verified. |

### Retries are safe

A retry with the same `Idempotency-Key` and the same body gets the same answer again, with the header `Idempotent-Replayed: true`, and no second request is created. The same key with a different body is refused with `422`. If the first call with that key has not finished yet, you get `409`: try again shortly.

## Send a customer reply

If customers follow requests in your application, send their replies to `POST /v1/tickets/{id}/customer-replies`. Use the ticket ID from the create response and the same application, environment and `external_user_id` used to open the request.

```http
POST /v1/tickets/{id}/customer-replies
Authorization: Bearer lxp_sk_sandbox_…
Content-Type: application/json
Idempotency-Key: customer-reply-782

{"external_user_id":"user-34","body":"Here are the details you asked for."}
```

A successful reply returns `201` with the saved message. Use the same idempotency key and body when retrying. A reply to a resolved request reopens it during the workspace's reopen window. A closed request returns `409 request_closed` and needs a new request.

## Verified context

Context is a flat set of facts, each a text, number or yes/no value. Declare each field once under **Settings → Applications → Verified context fields**, with its type.

- **Undeclared fields are rejected.** A request containing a field you have not declared fails with `422`, and the reason appears on the settings screen. Nothing unexpected reaches an agent.
- **A snapshot, not a live link.** The values are stored with the request and stamped with the time they were captured. Agents are told they may have changed since.
- **Text values** are up to 2,000 characters.

## Topics and queues

The `category` you send decides which queue a request lands in. An administrator lists the topics for each queue under **Settings → Queues**; a topic no queue lists goes to the catch-all queue. See [Queues and colours](/docs/guides/queues#topics-route-requests).

## Transaction counts

Optional. Tell {{brand}} how many transactions your product handled each day, and [Reports](/docs/guides/reports#requests-per-1000-transactions) shows support requests per 1,000 transactions.

:::endpoint PUT /v1/transactions

```bash title="Request"
curl -X PUT {{origin}}/v1/transactions \
  -H "Authorization: Bearer $LOGARELAY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "day": "2026-11-29", "count": 18240 }'
```

```text title="Response"
204 No Content
```

- **One number for each day.** Sending a day again replaces its number, so a nightly job can safely resend.
- **Days are your workspace's days.** Use the date in the time zone set under Settings → Service targets, which is how reports count days.
- **Kept apart by environment.** A sandbox key reports sandbox volume and a production key production volume. They are never added together.

## Seeing what went wrong

The latest failure from each environment, with its reason, is shown under **Settings → Applications**, so you can see why a call was refused without reading logs. Every error has the same shape; see [Errors and limits](/docs/build/errors).
