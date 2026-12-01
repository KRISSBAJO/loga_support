---
title: Help center and widget
nav: Help center and widget
description: Send customers to your hosted help center already signed in, put it inside your own pages, or open it from your mobile app. No SDK to install.
group: Build
order: 2
readme: Try the customer side | Built so far
---

## Identity tokens

An identity token tells the help center who the customer is, without them signing in again. Your backend signs a JWT with a [signing secret](/docs/build/connect#credentials), using `HS256`.

| Where | Value |
|---|---|
| `kid` header | The signing secret's identifier, for example `sig_sandbox_HxXelBhZ`. |
| `sub` | Your stable ID for the user. The same value as `customer.external_user_id`. |
| `jti` | A unique value per token. Each token works once. |
| `exp` | At most five minutes ahead. |
| `email`, `name` | Optional. |
| `context` | Optional. The same declared fields as the server API, carried to the request the customer writes. |

```js title="Node.js (jose)"
import { SignJWT } from "jose";
import { randomUUID } from "node:crypto";

export async function supportToken(user, order) {
  return new SignJWT({
    email: user.email,
    name: user.name,
    context: { booking_reference: order.reference, payment_status: order.paymentStatus },
  })
    .setProtectedHeader({ alg: "HS256", kid: process.env.LOGARELAY_SIGNING_KEY_ID })
    .setSubject(user.id)
    .setJti(randomUUID())
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(process.env.LOGARELAY_SIGNING_SECRET));
}
```

> [!WARNING]
> Make a new token each time. A token that is replayed, expired, or signed with a revoked secret is refused.

## Open the help center

Send the customer to your help center with the token in the address's fragment. The fragment is never sent to a server or written to a log, and the page removes it from the address bar at once.

```text title="Link"
{{help}}/start#identity=<token>
```

A customer who arrives without a token is asked for their email address and sent a one-time sign-in link instead. From the help center's home, **Start a request** opens the form on its own page; a customer sent from your application with request details lands there directly.

## Web widget

The widget is your help center in a panel on your own pages. Load the script from your help center's address. Give it an identity token and the customer opens it already signed in.

```html title="Your page"
<script>
  window.logaSupportSettings = {
    // Ask your own server for a token for the signed-in user.
    identityToken: () => fetch("/support-token").then((r) => r.text()),
    label: "Help",
  };
</script>
<script src="{{help}}/widget.js" async></script>
```

| Setting | Default | What it does |
|---|---|---|
| `identityToken` | none | A token, or a function returning one. Without it the customer signs in by email. |
| `label` | `Help` | The text on the button. |
| `color` | `#0b0d12` | The button's colour. |
| `position` | `right` | `right` or `left`. |
| `hideLauncher` | `false` | Set `true` to use your own button and call `LogaSupport.open()`. |

From your own code: `LogaSupport.open()`, `LogaSupport.close()` and `LogaSupport.toggle()`. Requests written in the widget are marked as coming through it.

Inside another site's page a cookie cannot be used, so the widget keeps its own session for twelve hours.

### Where the widget may appear

By default the widget opens on any site. Under **Settings → Widget**, list the sites it is allowed on; anywhere else it refuses to open. List each address it is on, such as `https://www.example.com`, including the one you test from.

## Mobile apps

There is no SDK to install. Open the help center link in an in-app browser or a web view, with a fresh identity token from your backend each time.

- **Get the token from your server.** Never sign tokens inside the app: the signing secret would ship with it.
- **Allow file choosing.** Customers can attach photos and PDFs, so the web view needs permission to open the file picker.
- **Let it keep its session.** The help center keeps the customer signed in with a cookie for 14 days. A web view that clears its storage asks for a new token on each open, which also works.

## What customers can do there

- See **My requests**, read replies and answer them.
- Reply by email: every notification carries the request's own reply address.
- **Find an answer** in your published articles.
- See **Part of a known issue** on requests linked to an incident.
- Turn off reply emails.
