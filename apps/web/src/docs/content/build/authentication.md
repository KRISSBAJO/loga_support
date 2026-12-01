---
title: Authentication
nav: Authentication
description: Which credential goes with which part of the API, where each one is made, and how to keep it safe.
group: Build
order: 5
readme: Single sign-on | Directory sync (SCIM)
---

## At a glance

| Who is calling | Credential | Sent as | Made under |
|---|---|---|---|
| Your backend, creating requests | API key `lxp_sk_…` | `Authorization: Bearer …` | Settings → Applications |
| Your backend, vouching for a customer | Signing secret `sig_…` | Signs an [identity token](/docs/build/help-center#identity-tokens) (HS256 JWT) | Settings → Applications |
| Us, calling your webhook | Webhook secret `whsec_…` | `LogaSupport-Signature` header you check | Settings → Webhooks |
| A connected app or monitoring tool | App secret | Bearer, Basic password or `X-LogaSupport-Token` | Settings → Apps and alerts |
| Your identity provider | Directory sync token | `Authorization: Bearer …` | Settings → Directory sync |
| A person on your team | Session cookie | `lxp_staff` cookie | Signing in |

Every secret is shown once, when it is made. If one is lost, make another and revoke the old one.

## API keys and environments

An API key belongs to one environment of one application: **sandbox** or **production**. The environment is part of the key (`lxp_sk_sandbox_…`), and everything the key does stays in that environment: its requests, its declared facts and its transaction counts.

- Make as many keys as you need, each with a name, so you can tell them apart and revoke one without touching the rest.
- A revoked key stops working at once.
- The last time each key was used is shown beside it.

## Team sign-in

People on your team sign in with an email and password, an emailed link, or [single sign-on](/docs/run/security-and-data#single-sign-on). Each is a session held in a cookie for twelve hours. The mobile app signs in the same way; how a client does it is in [Signing in](/docs/reference/agent-api/signing-in) in the agent API.

> [!NOTE]
> There is no bearer token for people on the team. Anything acting for a person signs in as them; anything acting for your product uses an API key.

## Keeping credentials safe

- **Server only.** API keys, signing secrets and webhook secrets belong on your server, never in a web page or a mobile app.
- **One per purpose.** A key for each service that calls us means one can be revoked without stopping the others.
- **Rotate.** Make the new credential, deploy it, then revoke the old one. An app secret can be rotated with the old one still working for a day.
- **Watch the audit log.** Making and revoking credentials is recorded under **Settings → Audit log**.
