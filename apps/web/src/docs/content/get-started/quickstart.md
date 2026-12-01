---
title: Quickstart
description: From a new workspace to your first answered request. Each step takes a few minutes, and you can stop after any of them.
group: Get started
order: 1
readme: Register a new company | Try the customer side
---

## 1. Register your company

Go to **Sign up** on the home page and answer six short questions about you and your company. We email you a link to confirm the address; open it, choose your **workspace address** (such as `acme`, which becomes `acme.help.…` for your customers) and a password.

You land in your new workspace, signed in as its administrator. It already has:

- a default **application** with a **sandbox** and a **production** environment, each with its own credentials;
- a catch-all **queue** that every request lands in until you add others;
- a free trial, so everything works while you set up.

A first-run welcome offers a **sample request**, so you can try the desk before anything real arrives.

## 2. Answer the sample request

Open **Inbox**, choose the sample request and press **Take** so it is yours. Write a reply and press **Send**, or write a **team-only note**, which the customer never sees. When you are done, **Resolve** it. That is the whole loop; [Inbox and requests](/docs/guides/inbox) covers the rest.

## 3. Bring in your team

Under **Settings → People**, invite colleagues one at a time, or choose **Invite a list** and paste a column of addresses straight from a spreadsheet. Each person gets an email with a button to join. See [Inviting your team](/docs/run/inviting-your-team).

## 4. Shape your queues

Under **Settings → Queues**, make a queue for each team (Payments, Bookings, Technical), choose who works it, and list the **topics** that should land there. Each queue gets its own colour, so a mixed list is easy to read. See [Queues and colours](/docs/guides/queues).

## 5. Say when you work

Under **Settings → Service targets**, set your time zone, your hours and holidays, and how quickly you aim to reply. Deadlines then count only working time, so a request sent on Friday night is due on Monday morning. See [Service targets](/docs/guides/service-targets).

## 6. Connect your product

This is what makes {{brand}} different: requests that arrive with the order, payment or version already attached, from your own backend.

1. Under **Settings → Applications**, create an **API key** for the sandbox environment. It is shown once.
2. Declare the facts you will send, such as `order_number` or `payment_status`, under **Verified context fields**.
3. From your server, create a request:

```bash title="Create a request"
curl {{origin}}/v1/tickets \
  -H "Authorization: Bearer $LOGARELAY_API_KEY" \
  -H "Idempotency-Key: order-48213-help-1" \
  -H "Content-Type: application/json" \
  -d '{
    "customer": { "external_user_id": "user_1001", "email": "amara@example.com", "name": "Amara Obi" },
    "subject": "Charged twice for my order",
    "body": "My bank shows the payment twice.",
    "category": "payment",
    "context": { "order_number": "OMS-48213", "payment_status": "captured" }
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

It appears in the inbox with the facts marked **verified**. The full walk-through is [Connect an application](/docs/build/connect).

## 7. Open your help center

Your customers' help center is at `{{help}}`. They can sign in with an emailed link, or arrive already signed in from your product with a signed token. Add your colour and logo under **Settings → Branding**, and put the help center on your own pages with the [web widget](/docs/build/help-center#web-widget).

> [!NOTE]
> Want to look around first? **View demo** on the home page opens a live workspace for a made-up ferry company, with requests, articles and an incident to explore. Nothing a visitor does there is saved.
