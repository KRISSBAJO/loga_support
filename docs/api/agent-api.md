# LogaRelay agent API: contract for clients

The contract the web desk and the mobile agent app (`apps/mobile`) both build against. It covers what an agent's client needs: signing in, working requests, and the collaboration features of phase 1 (channels, threads, mentions, Activity, directory).

It is updated in the same change as the routes it describes. If a route here behaves differently from what is written, the document is wrong: say so and it will be fixed.

**Status of this version:** everything below is built and covered by automated tests (`apps/api/test`). The web desk uses all of it. The parts for a native app (bearer tokens, single sign-on hand-back, the push badge and the alert category) are tested at the API; they have not yet been exercised from the app itself.

## Contents

1. [Conventions](#1-conventions)
2. [Signing in](#2-signing-in)
3. [Errors](#3-errors)
4. [Who am I](#4-who-am-i)
5. [Requests: list, read, note, reply](#5-requests)
6. [Mentions](#6-mentions)
7. [Activity inbox](#7-activity-inbox)
8. [Channels and threads](#8-channels-and-threads)
9. [Directory](#9-directory)
10. [Alerts](#10-alerts)
11. [Incidents: lead, channel, timeline](#11-incidents-lead-channel-timeline)
12. [Search, views, reminders, catch-up](#12-search-views-reminders-catch-up)
13. [Keeping up to date](#13-keeping-up-to-date)
14. [Notifications on a device](#14-notifications-on-a-device)
15. [Home summary](#15-home-summary)
16. [Choosing a new password](#16-choosing-a-new-password)
17. [Queue colours](#17-queue-colours)
18. [Calendar](#18-calendar)
19. [Each person's own time zone](#19-each-persons-own-time-zone)
20. [Follow the sun](#20-follow-the-sun)
21. [Administration](#21-administration)
22. [Calls](#22-calls)
23. [Customer ratings](#23-customer-ratings)
24. [The AI agent](#24-the-ai-agent)
25. [Not available yet](#25-not-available-yet)

## 1. Conventions

- **Base address:** the product's own origin, for example `https://app.example.com`. Every path below starts with `/v1`. In development the API listens on `http://localhost:4300` and the web app proxies `/v1` from `http://localhost:4301`.
- **Bodies** are JSON (`content-type: application/json`), except file uploads.
- **Times** are ISO 8601 strings in UTC. **Identifiers** are UUID strings, except channel posts and Activity items, whose ids are strings of digits (they are 64-bit numbers: keep them as strings).
- **A missing value is `null`**, not an absent key, unless a field is marked optional.
- **`204`** means done with nothing to return.
- **Desks.** A workspace has a customer desk and, if switched on, an employee desk. Requests belong to one desk. Send the header `x-desk: customer` or `x-desk: employee` on every agent request to say which desk the person is working in; without it the server picks the person's default. Asking for a desk the person has not been given is `403 desk_not_allowed`. Channels, Activity and the directory are workspace-wide and ignore the desk.

## 2. Signing in

A browser signs in to a session held in a cookie. **A native app signs in for a token** instead, and sends it as a bearer header: see [For a native app: a token](#for-a-native-app-a-token). Every staff route accepts either.

| | |
|---|---|
| Cookie | `lxp_staff`, `HttpOnly`, `SameSite=Lax`, `Secure` in production, path `/` |
| Lifetime | 12 hours from sign-in. There is no refresh: after that the next call is `401` and the person signs in again. |
| Sending it | Every `/v1/staff/*`, `/v1/agent/*` and `/v1/admin/*` call must carry the cookie. |

A request that changes something (anything but `GET`) is refused with `403 forbidden_origin` if it carries an `Origin` header that is not the product's own origin. A native request sends no `Origin`, which is accepted. Do not add one.

### For a native app: a token

| | |
|---|---|
| Sign in | `POST /v1/staff/app-sessions` with the same body as the password sign-in below; `POST /v1/staff/app-sessions/link` with the emailed link's token; `POST /v1/staff/app-sessions/sso` after single sign-on |
| Answer | `200 { "token": "lxp_st_…", "expires_at": "…", "token_type": "Bearer" }`, or `200 { "workspaces": [...] }` to choose from, as below |
| Sending it | `Authorization: Bearer lxp_st_…` on every `/v1/staff/*`, `/v1/agent/*` and `/v1/admin/*` call, the event stream (section 13) included |
| Lifetime | 30 days. After that, or if the person is removed from the team, the next call is `401` and the person signs in again. |
| Sign out | `DELETE /v1/staff/app-sessions` with the header: `204`, and the token stops working everywhere |

Keep the token in the platform's secure storage (Keychain, Keystore; `expo-secure-store`), never in plain app storage or logs. The errors are the password sign-in's: `401`, `403 sso_required`, `429`.

### Sign in with email and password

```http
POST /v1/staff/sessions
{ "email": "tunde@acme.example", "password": "…", "workspace": "acme" }
```

`workspace` (the workspace's address, such as `acme`) is optional. Leave it out first.

- `204` with `Set-Cookie: lxp_staff=…`: signed in.
- `200` with a list, when the person belongs to more than one workspace and none was named. Ask which, then send again with `workspace`:

```json
{ "workspaces": [{ "slug": "acme", "name": "Acme" }, { "slug": "acme-eu", "name": "Acme Europe" }] }
```

- `401 unauthorized`: wrong email or password. The same answer whichever was wrong.
- `403 sso_required`: this workspace makes agents sign in through its identity provider. See below.
- `429 rate_limited`: ten attempts a minute from one address.

### Sign in with an emailed link

```http
POST /v1/staff/sign-in-link
{ "email": "tunde@acme.example" }
```

Always `204`, whether or not the address has an account. The email holds a link to `<origin>/sign-in#token=<token>`, valid 15 minutes, usable once. To finish from the app, send the token:

```http
POST /v1/staff/sessions/link
{ "token": "<token>", "workspace": "acme" }
```

Same answers as the password sign-in (`204` with the cookie, or `200` with workspaces to choose from; choosing does not spend the link).

### Single sign-on

`GET /v1/staff/sso/start?workspace=<slug>` (or `?email=<address>`) redirects to the workspace's identity provider and comes back to the product's origin with the cookie set. That is the browser's flow.

**From a native app**, the sign-in runs in the phone's browser and comes back to the app with a one-time code, never a token:

1. Make a random secret of 43 to 128 characters (`A–Z a–z 0–9 - . _ ~`) and keep it in memory. Its challenge is `base64url(sha256(secret))`, 43 characters.
2. Open, in an authentication browser session (`expo-web-browser`'s `openAuthSessionAsync`, `ASWebAuthenticationSession`, Custom Tabs):
   `/v1/staff/sso/start?workspace=<slug>&app_return=logarelay%3A%2F%2Fsso&app_challenge=<challenge>`
   `app_return` must be one of the app's own `logarelay://` addresses (and, outside production, Expo's `exp://`); anything else is `400 bad_app_return`.
3. The person signs in at their provider. The browser is sent to `logarelay://sso?code=<code>`, or `logarelay://sso?error=<reason>` (the same reasons the sign-in page shows: `cancelled`, `expired`, `not_set_up`, `not_on_team`, …).
4. Trade the code and the secret for a token within two minutes:

```http
POST /v1/staff/app-sessions/sso
{ "code": "<code>", "verifier": "<the secret>" }
```

`200` with the token, as above. A code works once; tried with the wrong secret it is spent. `401 sso_code_expired` means start again. The app must declare the URL scheme `logarelay`.

### Sign out

```http
DELETE /v1/staff/sessions
```

`204`. The session is revoked on the server and the cookie cleared. An app signs out with `DELETE /v1/staff/app-sessions`.

## 3. Errors

Every error is JSON in one shape:

```json
{ "error": { "code": "permission_required", "message": "Your role does not allow this. Ask a workspace administrator.", "details": null } }
```

Decide on `code`, show `message`. `details` is present for some codes (a list of `{ "path", "message" }` for `invalid_request`).

| Status | `code` | Meaning |
|---|---|---|
| 400 | `invalid_request` | The body or query is malformed. `details` lists the fields. |
| 401 | `unauthorized` | No session, or it has ended. Sign in again. |
| 402 | `plan_required` | The workspace has no plan. Everything can be read; nothing can be changed. |
| 403 | `permission_required` | The person's role does not allow this. |
| 403 | `demo_read_only` | This is the public demo's visitor: reads only. |
| 403 | `desk_not_allowed` | The `x-desk` asked for is not one of theirs. |
| 403 | `not_allowed` | Not theirs to do (for example, only a channel's owner). |
| 404 | `not_found` | It does not exist, **or this person may not see it.** The two are deliberately the same answer. |
| 409 | various | A conflict: `ticket_closed`, `ticket_not_open`, `name_taken`, `archived`. |
| 422 | various | Understood and refused, with a reason in `message`. |
| 429 | `rate_limited` | Too many requests. |

**A suspended workspace.** Every staff call, `GET /v1/staff/me` included, answers `403 workspace_suspended` with a message to show in place of the app. Nothing has been deleted; offer only sign-out.

## 4. Who am I

```http
GET /v1/staff/me
```

```json
{
  "membership_id": "5f0c…",
  "display_name": "Tunde",
  "role": "agent",
  "role_name": "Agent",
  "permissions": ["requests.work", "knowledge.write", "incidents.manage", "customers.manage", "reports.view"],
  "demo": false,
  "desks": ["customer"],
  "desk": "customer",
  "ai": { "available": true, "enabled": true },
  "billing": { "state": "trialing", "trial_days_left": 9, "paused": false },
  "workspace": { "name": "Acme", "slug": "acme", "employee_desk": false },
  "help_center_url": "https://acme.help.example.com",
  "employee_portal_url": null
}
```

- `membership_id` is this person's id everywhere else in the API (owner of a request, author of a note, a mention).
- `permissions` decides what to offer. Writing a note or a reply, assigning, resolving, posting in a channel all need `requests.work`. Without it the person can read and nothing more.
- `billing.paused: true` means every change will be `402`.

`GET /v1/agent/members` lists the people on the current desk, for assignment and mentions: `{ "members": [{ "id", "display_name", "role" }] }`.

`GET /v1/agent/inbox-counts`: `{ "all_open": 12, "mine": 3, "unassigned": 5, "waiting_on_customer": 2, "teams": [{ "id", "name", "is_fallback", "open_count" }] }`.

## 5. Requests

### List

```http
GET /v1/agent/tickets?view=mine
```

`view` is `all` (default), `mine`, `unassigned`, `waiting_on_customer`, or `team` with `team_id=<uuid>`. Open requests are sorted by what is due next. `GET /v1/agent/search?q=<text>` returns the same shape.

```json
{
  "tickets": [
    {
      "id": "0b7e…",
      "reference": "ACM-K2E6Q",
      "subject": "Export fails on 4.2.1",
      "status": "open",
      "waiting_on": "team",
      "category": null,
      "priority": "normal",
      "assignee_id": "5f0c…",
      "assignee_name": "Tunde",
      "team_id": "91aa…",
      "team_name": "General",
      "next_response_due_at": "2026-12-01T14:30:00.000Z",
      "created_at": "2026-12-01T10:30:00.000Z",
      "updated_at": "2026-12-01T10:41:12.000Z",
      "customer_name": "Ada Customer",
      "customer_email": "ada@example.com",
      "application_name": "Acme app",
      "latest_message": "The export fails on release 4.2.1.",
      "latest_visibility": "public"
    }
  ]
}
```

- `status`: `open`, `resolved`, `closed`. `waiting_on`: `team`, `customer`, `third_party`. `priority`: `low`, `normal`, `high`, `urgent`.
- `latest_visibility: "internal"` means the latest message is a team-only note: label it so.
- `latest_message` can hold mention markup (section 6). Show it as plain names in a preview.

### Read one

```http
GET /v1/agent/tickets/0b7e…
```

Returns everything in the list entry, plus (the parts a first client needs):

```json
{
  "version": 7,
  "customer_status": "request_received",
  "first_response_at": null,
  "resolved_at": null,
  "resolution_reason": null,
  "environment_name": "production",
  "messages": [
    {
      "id": "c1d2…",
      "author_type": "contact",
      "author_id": null,
      "author_name": "Ada Customer",
      "channel": "api",
      "visibility": "public",
      "body": "The export fails on release 4.2.1.",
      "redacted": false,
      "reply_to_id": null,
      "created_at": "2026-12-01T10:30:00.000Z",
      "attachments": [],
      "delivery": null
    }
  ],
  "verified_context": { "source": "server_api", "captured_at": "…", "fields": [{ "key": "release", "label": "Release", "value": "4.2.1" }] },
  "fields": [],
  "sla": { "timezone": "UTC", "working_hours": false, "response_target_minutes": 240, "resolution_target_minutes": null },
  "organization": null,
  "incident": null,
  "employee": null
}
```

- `customer_status` is what the customer is shown: `request_received`, `team_working`, `needs_your_reply` or `resolved`.
- `messages` is the whole conversation, oldest first. `author_type` is `contact` (the customer or employee), `staff` or `system`.
- **`visibility` is the line between the customer and the team.** `public` messages are seen by the customer. `internal` ones never are. Show the two unmistakably differently.
- `reply_to_id` is set on a team-only note that answers another note: it names the first note of that thread. Threads are one level deep.
- `redacted: true` means the text was removed for good: `body` is `null`.
- `delivery` (public staff replies only) says whether the customer was emailed: `{ "status": "sent" | "pending" | "failed" | "suppressed", "error", "created_at" }`.
- `verified_context` is what the workspace's own application vouched for when the request was made. `null` when there is none.
- A request this person may not see is `404`, the same as one that does not exist.

### Add a team-only note, or reply to the customer

One endpoint; `visibility` decides who sees it.

```http
POST /v1/agent/tickets/0b7e…/messages
{ "body": "Is this the timeout from last week?", "visibility": "internal" }
```

```http
POST /v1/agent/tickets/0b7e…/messages
{ "body": "Please update to 4.2.2, which fixes this.", "visibility": "public" }
```

`201`: `{ "id": "e5f6…", "created_at": "2026-12-01T10:52:00.000Z" }`

| Field | |
|---|---|
| `body` | Required, 1 to 20,000 characters. |
| `visibility` | Required: `internal` (team only) or `public` (sent to the customer, who is emailed). |
| `reply_to_id` | Optional, `internal` only: the note being answered. `422 reply_is_internal` on a public reply; `404` if it is not a note on this request. |
| `attachment_ids` | Optional, up to five ids from `POST /v1/agent/attachments`. |

What the server does: a `public` reply sets `waiting_on` to `customer` and stops the response clock; an `internal` note changes neither. **Neither changes who owns the request.** A closed request is `409 ticket_closed`.

An optional `Idempotency-Key` header identifies one message send for the signed-in agent and ticket. Retry an interrupted send with the same key and payload to receive the original message ID. Reusing that key with a different body, audience, parent or attachments returns `422 idempotency_key_reused`.

Make the audience explicit before sending a public reply: the customer receives it by email at once and it cannot be unsent.

### Other actions

All need `requests.work`, all answer `204`.

| Call | Body | |
|---|---|---|
| `POST /v1/agent/tickets/:id/claim` | none | Makes the caller the owner. |
| `POST /v1/agent/tickets/:id/assign` | `{ "assignee_id": "<uuid or null>", "team_id": "<uuid or null>" }` (either or both) | Hands it to a teammate, moves it to a queue, or both. |
| `POST /v1/agent/tickets/:id/priority` | `{ "priority": "urgent" }` | Raising it can bring due times forward. |
| `POST /v1/agent/tickets/:id/resolve` | `{ "resolution_reason": "Fixed in 4.2.2" }` | Only an open request: `409 ticket_not_open` otherwise. |

## 6. Mentions

A mention is stored in the text itself:

```
@[Tunde](member:5f0c2a7e-…)     a person, by membership id
@[Engineering](team:91aa04c1-…) a queue, which tells every member of it
```

- **Writing:** send the markup in `body`. The names come from `GET /v1/agent/members` (people) and `inbox-counts.teams` (queues). A plain `@Tunde` with no markup is just text and tells nobody.
- **Showing:** replace `@\[([^\]\n]{1,80})\]\((member|team):([0-9a-f-]{36})\)` with `@$1`, styled as a mention. Highlight it when the id is the reader's own `membership_id`.
- Mentions work in team-only notes and in channel posts. In a `public` reply the server strips the markup to plain `@Name` before the customer sees it, and nobody is told.
- Someone mentioned on a request they may not see is not told, and learns nothing. Someone mentioned in a private channel they are not in is not told.

## 7. Activity inbox

What needs this person's attention: a mention, an answer in a conversation they are part of, a request or an alert handed to them, a reply about to be late. What connected systems are reporting is a separate thing: Alerts, section 10.

```http
GET /v1/agent/activity?filter=unread
```

`filter` is `all` (default), `unread`, `mentions`, or `assigned` (assignments and replies due soon). `before=<id>` and `limit` (up to 100) page backwards.

```json
{
  "items": [
    {
      "id": "481",
      "kind": "reply",
      "events": 3,
      "actors": ["Kemi", "Eng"],
      "read": false,
      "updated_at": "2026-12-01T11:04:00.000Z",
      "accessible": true,
      "where": { "type": "ticket", "ticket_id": "0b7e…", "reference": "ACM-K2E6Q", "subject": "Export fails on 4.2.1", "desk": "customer", "message_id": "e5f6…" },
      "excerpt": "Yes. Fixed in 4.2.2: ask them to update."
    },
    {
      "id": "479",
      "kind": "mention",
      "events": 1,
      "actors": ["Tunde"],
      "read": true,
      "updated_at": "2026-12-01T10:40:00.000Z",
      "accessible": true,
      "where": { "type": "channel", "channel_id": "77ab…", "channel_name": "fulfilment", "post_id": "1203", "thread_id": "1198" },
      "excerpt": "@Kemi can you look at the carrier portal?"
    }
  ],
  "next": null
}
```

- `kind`: `mention`, `reply`, `assigned`, `escalation` (a reply on their request is due soon).
- **One line per conversation.** A busy thread is one unread line whose `events` counts what happened and whose `actors` lists who, most recent first. It points at the newest thing. Render "Kemi and Eng added 3 replies", not three rows.
- `where` says where to go: a request (open it and scroll to `message_id` when present) or a channel thread (open `thread_id`).
- **`accessible: false`** means this person can no longer see what the line was about. `where` and `excerpt` are then `null`. Show that the item is no longer available; there is nothing else to show.
- `excerpt` has mention markup already turned into plain names.

```http
GET /v1/agent/activity/unread        →  { "unread": 4 }
POST /v1/agent/activity/read         →  { "changed": 2 }
```

The body of `read` is one of:

| Body | Marks read |
|---|---|
| `{ "ids": ["481", "479"] }` | Those lines. Add `"unread": true` to mark them unread instead. |
| `{ "all": true }` | Everything. |
| `{ "ticket_id": "0b7e…" }` | Everything about that request. **Send this when a request is opened.** |
| `{ "thread_id": "1198" }` | Everything about that channel thread. **Send this when a thread is opened.** |

Read state lives on the server: read on one device is read on all of them.

An item's `where` can also be an alert or an incident:

```json
"where": { "type": "alert", "alert_id": "c41d…", "title": "Hoist 7 load above safe limit", "status": "firing", "severity": "critical" }
"where": { "type": "incident", "incident_id": "3f2a…", "title": "Lagos shipments not synchronising", "status": "investigating", "desk": "customer" }
```

`kind: "reminder"` is a reminder the person set for themselves coming due; `note` holds what they wrote. `kind: "assigned"` with an alert means it was given to this person; `kind: "escalation"` with an alert means nobody acknowledged it in time and it was escalated to them. `kind: "assigned"` with an incident means they were made its lead. Open the alert (section 10) or the incident (section 11). `accessible: false` applies as for everything else.

## 8. Channels and threads

A channel is `workspace` (everyone on the team can read it and join) or `private` (only its members; for everyone else it is `404` and absent from lists).

```http
GET /v1/agent/channels
```

```json
{
  "channels": [
    { "id": "77ab…", "name": "fulfilment", "label": "fulfilment", "topic": "Orders that are stuck", "kind": "team", "visibility": "workspace",
      "team_id": null, "incident_id": null, "archived_at": null, "created_at": "…", "my_role": "member", "member_count": 6, "unread": 2,
      "direct_with": null }
  ]
}
```

`my_role` is `owner`, `member`, or `null` (readable, not joined). Channels the person is in come first. `unread` counts posts since they last read it. **Show `label`, not `name`:** for a channel they are the same; for a direct conversation (`"kind": "direct"`) `label` is the other people's names and `name` is an internal `dm-…`.

| Call | Body | Answer |
|---|---|---|
| `POST /v1/agent/channels` | `{ "name": "Fulfilment Help", "topic": "…", "visibility": "workspace" \| "private", "member_ids": ["…"] }` | `201`, the channel with `members`. The name is cleaned to `fulfilment-help`. `409 name_taken`. |
| `GET /v1/agent/channels/:id` | | The channel plus `"members": [{ "id", "display_name", "role", "active" }]`. |
| `PATCH /v1/agent/channels/:id` | any of `name`, `topic`, `visibility`, `archived` | Owner or administrator only (`403 not_allowed`). |
| `POST /v1/agent/channels/:id/join` | `{}` | `204`. Workspace channels only. |
| `POST /v1/agent/channels/:id/leave` | `{}` | `204`. If the owner leaves, the longest-standing member becomes owner. |
| `POST /v1/agent/channels/:id/members` | `{ "membership_id": "…" }`, or with `"role"`, or with `"remove": true` | The updated channel. |
| `POST /v1/agent/channels/:id/read` | `{}` or `{ "post_id": "1203" }` | `204`. Call when the channel is on screen. |

### Direct messages

A direct conversation is a private channel of `"kind": "direct"` between two people, or up to eight. Posts, threads, unread counts, pins, reading and muting work as in any channel.

```http
POST /v1/agent/direct
{ "member_ids": ["<the other person's membership id>"] }
```

`201` with the channel when it is new, `200` with the one there already is: the same people always come back to the same conversation, whoever starts it. `direct_with` lists the other people (`[{ "id", "name" }]`). `422 unknown_member` for someone not on the team, `422 direct_too_many` past eight.

- Nobody else can read it, administrators included: for them it is `404` and absent from lists.
- It keeps its people: adding or removing members, renaming and leaving are `409 direct_message`. Start a new one to include someone else; set `notify: "none"` (section 14) to mute it.
- Each message tells everyone else in it, as one Activity line per conversation that counts them (`"kind": "mention"`, `events` = how many). In Activity its `where` has `"direct": true` and `channel_name` is the sender's name; a push says "Tunde sent you a message" or "Tunde sent you 3 messages".

### Posts

```http
GET /v1/agent/channels/77ab…/posts?before=1198&limit=40
```

```json
{
  "posts": [
    {
      "id": "1198", "channel_id": "77ab…", "parent_id": null,
      "author_id": "5f0c…", "author_name": "Tunde",
      "body": "Can someone in finance look at this one?",
      "created_at": "…", "edited_at": null, "deleted": false, "pinned_at": null,
      "reply_count": 2, "last_reply_at": "…", "following": true,
      "reactions": [{ "emoji": "👍", "count": 2, "mine": true, "people": ["Kemi", "Tunde"] }],
      "record": { "type": "ticket", "id": "0b7e…", "visible": true, "reference": "ACM-K2E6Q", "subject": "Export fails on 4.2.1", "status": "open", "desk": "customer" }
    }
  ],
  "pinned": [],
  "next": null
}
```

- `posts` are the channel's top-level posts, **newest first**; `next` is the `before` value for the next page. Replies are read with their thread.
- `deleted: true` is a removed post that still has a thread hanging from it: `body` is `null`.
- **`record`** is a request or incident the post points at, as *this reader* may see it. For someone who may not see it:

```json
"record": { "type": "ticket", "id": "0b7e…", "visible": false }
```

Show a closed door ("a request you do not have access to"). Nothing else about the record is sent, by design. Do not cache a visible `record` across users or beyond the screen it was loaded for: access can be taken away.

```http
POST /v1/agent/channels/77ab…/posts
{ "body": "Chasing the carrier now.", "parent_id": "1198" }
```

`201 { "id": "1203" }`. Fields: `body` (required, up to 10,000 characters, may hold mentions), `parent_id` (optional: answers a post; an answer to an answer joins the same thread), `ticket_id` or `incident_id` (optional: points the post at a record the poster can see themselves, else `404`).

Posting in a workspace channel joins it. Posting in a private channel one is not in is `404`. An archived channel is `409 archived`.

**Sharing a request in a channel never changes the request**: its owner and queue stay as they are.

| Call | Body | |
|---|---|---|
| `GET /v1/agent/posts/:id` | | `{ "post": <the thread's first post>, "replies": [oldest first] }`. Works with the id of any post in the thread. |
| `PATCH /v1/agent/posts/:id` | any of `{ "body": "…" }`, `{ "ticket_id": "…" }`, `{ "incident_id": "…" }`, `{ "ticket_id": null }` | Its author only. Changes the words, points the post at another request or incident the author can see (`404` otherwise), or with `null` takes the link away. `204`. |
| `POST /v1/agent/posts/:id/reactions` | `{ "emoji": "👍" }`, or `{ "emoji": "👍", "on": false }` to take it back | Anyone who can read the post. One of each emoji per person; at most 20 different emoji on a post. Answers `{ "reactions": [...] }` as they now stand. `422 not_an_emoji`. |
| `DELETE /v1/agent/posts/:id` | | Its author, the channel's owner, or an administrator. The words are removed for good. |
| `POST /v1/agent/posts/:id/pin` | `{ "pinned": true }` | Any member. |
| `POST /v1/agent/posts/:id/follow` | `{ "following": false }` | Stop, or start, being told about replies. Taking part follows a thread automatically. |

### Where a request is being discussed

```http
GET /v1/agent/tickets/0b7e…/discussions
```

```json
{ "discussions": [{ "id": "1198", "thread_id": "1198", "channel_id": "77ab…", "channel_name": "fulfilment", "visibility": "workspace",
                    "author_name": "Tunde", "excerpt": "Can someone in finance look at this one?", "created_at": "…", "reply_count": 2 }] }
```

Only discussions in channels this person can read are listed. `GET /v1/agent/incidents/:id/discussions` is the same for an incident.

## 9. Directory

```http
GET /v1/agent/directory
```

```json
{
  "people": [
    { "id": "5f0c…", "display_name": "Tunde", "role": "agent", "role_name": "Agent", "desks": ["customer"],
      "responsibilities": "Refunds and chargebacks", "away_until": null,
      "queues": ["General", "Payments"], "services": [], "administers": [] }
  ],
  "teams": [
    { "id": "91aa…", "name": "Payments", "desk": "customer", "is_fallback": false, "description": null,
      "lead_id": "5f0c…", "lead_name": "Tunde",
      "members": [{ "id": "5f0c…", "name": "Tunde" }],
      "channel": { "id": "77ab…", "name": "payments-help" } }
  ]
}
```

No email addresses are included. `lead_*` is who to go to when a queue's work is stuck. `administers` lists what a person can be asked about beyond everyday work (`Integrations`, `Desk settings`, `Billing`).

`PUT /v1/staff/profile` with `{ "responsibilities": "…" | null, "away_until": "2026-12-20" | null }` sets the caller's own (`204`).

## 10. Alerts

What the company's connected systems report. Kept apart from Activity: Activity is what needs one person, Alerts is what needs the team until someone says "I am on it". Giving an alert to a person puts a line in *their* Activity that points at the same alert.

Reading needs only a signed-in member of staff. Acting (acknowledge, owner, close, incident) needs the `incidents.manage` permission, else `403 permission_required`.

An alert posted to a **private channel** exists only for that channel's members: for anyone else the calls below answer `404 alert_not_found`, lists leave it out, and the unacknowledged count does not include it.

```http
GET /v1/agent/alerts?state=open
```

`state` is `open` (firing, default), `unacknowledged` (firing with nobody on it), `mine` (firing and I am the owner), `resolved`, `suppressed` (firing during planned work: nobody was told), or `all`. Most serious first. Up to 100.

```json
{
  "alerts": [
    {
      "id": "c41d…",
      "status": "firing",
      "title": "Hoist 7 load above safe limit",
      "severity": "critical",
      "service": "hoist-7",
      "environment": "production",
      "labels": { "alertname": "HoistOverload", "site": "Quarry North", "description": "Load cell reads 112% for 5 minutes." },
      "source_url": "https://grafana.example.com/alerting/grafana/abc/view",
      "first_fired_at": "…", "fired_at": "…", "resolved_at": null,
      "acknowledged_at": null, "acknowledged_by": null,
      "owner_id": null, "owner_name": null,
      "suppressed": false, "escalated_at": null,
      "events": 1, "reopened": 0,
      "channel_id": "77ab…", "channel_name": "hoist-operators", "post_id": "1210",
      "incident_id": null, "replies": 1,
      "app": { "id": "9e2f…", "name": "Hoist Operator Alerts", "icon": "grafana" },
      "updated_at": "…"
    }
  ],
  "unacknowledged": 1
}
```

- `severity` is one of `critical`, `high`, `warning`, `info`.
- `labels` are the sender's technical labels as short text. Show them behind a "Show details" control, not in the card itself.
- `source_url`, when present, leads back to the sending system. Open it in the system browser.
- `post_id` is the first post of the alert's conversation in `channel_id` (read the thread with `GET /v1/agent/posts/:id`). Both are `null` for an alert posted nowhere.
- `app.icon` is one of a fixed set: `app`, `grafana`, `chart`, `bell`, `server`, `database`, `cart`, `truck`, `card`, `ticket`, `code`, `shield`, `cloud`, `bolt`. Draw your own picture for each; fall back to `app`.

`GET /v1/agent/alerts/unacknowledged` returns `{ "unacknowledged": 1 }` for a badge.

```http
GET /v1/agent/alerts/c41d…
```

The card above, plus:

```json
{
  "rule_name": null,
  "history": [
    { "id": "93", "kind": "late", "occurred_at": "…", "created_at": "…", "data": { "status": "firing" }, "actor": null },
    { "id": "92", "kind": "resolved", "occurred_at": "…", "created_at": "…", "data": {}, "actor": null },
    { "id": "91", "kind": "fired", "occurred_at": "…", "created_at": "…", "data": {}, "actor": null }
  ],
  "triggers": [ { "id": "410", "event": "shipment.sync_failed", "occurred_at": "…", "fields": { "warehouse": "Lagos", "order_id": "ORD-3" } } ],
  "incident": null
}
```

`history` is newest first. `kind` is one of `fired`, `refired`, `resolved`, `reopened`, `late` (an older event that arrived after a newer one and changed nothing), `acknowledged`, `unacknowledged`, `assigned` (`data.to` is the new owner's name, or null), `escalated` (`data.after_minutes`, `data.to`), `incident` (`data.title`), `announced` (planned work ended with it still firing), `closed` (by hand). `occurred_at` is the sender's clock, `created_at` ours. `triggers` are the application's own events an alert was made from, when a rule made it.

| Call | Body | |
|---|---|---|
| `POST /v1/agent/alerts/:id/acknowledge` | `{ "acknowledged": true }` (default true) | Says "I am on it", or takes it back. Doing it twice is doing it once. `409 alert_resolved` if it is already over. Answers with the alert. |
| `PUT /v1/agent/alerts/:id/owner` | `{ "membership_id": "5f0c…" }` or `null` | The owner is told in their Activity. `422 cannot_see_alert` if the alert is in a private channel they are not in. |
| `POST /v1/agent/alerts/:id/close` | | Closes it by hand. If the sender reports it again, it reopens. |
| `POST /v1/agent/alerts/:id/incident` | `{ "title": "…", "lead_id": "…" }` both optional, or `{ "incident_id": "…" }` | Makes an incident of it (a lead, a channel, the alert tied to it), `201` with the incident; or ties it to an open one, `200`. `409 already_linked` if it is already part of one. |

An alert that comes back after being resolved is **the same alert, reopened**: same id, same conversation, `reopened` goes up, and the acknowledgement is cleared.

### Alerts in channels

A post in a channel can be sent by a connected app instead of a person. The post object in section 8 gains four fields:

```json
{
  "id": "1210", "author_id": null, "author_name": null,
  "body": "Hoist 7 load above safe limit",
  "app": { "id": "9e2f…", "name": "Hoist Operator Alerts", "icon": "grafana" },
  "app_event": "fired",
  "via_slack": false,
  "alert": { "id": "c41d…", "status": "resolved", "title": "Hoist 7 load above safe limit", "severity": "critical", "…": "the card, as above" }
}
```

- **`app`** is set, and `author_id` is null, when an app sent it. Show the app's name and picture and an **App** badge, so it is never taken for a teammate.
- **`alert`** is set on the first post of an alert's conversation and holds the alert *as it stands now*. Draw the card from it, not from `body`. It is `null` on every other post.
- **`app_event`** says what a line written by the system is about: `fired`, `resolved`, `reopened`, `acknowledged`, `assigned`, `escalated`, `incident`, `message` (a plain message from an app), `test`. A reply with `app_event: "resolved"` is the visible recovery update. Replies with an `app_event` and an `author_id` were done by that person ("Tunde acknowledged").
- **`via_slack`** is true for a reply that came in from a Slack thread. Mark it.

People reply in the alert's thread exactly as in any other (`POST /v1/agent/channels/:id/posts` with `parent_id`).

## 11. Incidents: lead, channel, timeline

`GET /v1/agent/incidents` and `GET /v1/agent/incidents/:id` gain:

```json
{
  "lead_id": "5f0c…", "lead_name": "Amaka",
  "channel": { "id": "88cd…", "name": "inc-lagos-shipments-not-synchron-3f2a" },
  "alerts": 1,
  "linked_alerts": [ { "id": "c41d…", "title": "…", "status": "firing", "severity": "high", "fired_at": "…", "resolved_at": null, "app": "Warehouse" } ],
  "updates": [ { "id": "…", "audience": "team", "kind": "system", "body": "Amaka is leading this incident.", "status": "investigating", "sent_to": 0, "resolved": 0, "created_at": "…", "author": "Amaka" } ]
}
```

`linked_alerts` and `updates` are on the single-incident call only. An update's `kind` is `update` (something said), `decision` (something decided, always team-only), or `system` (something that happened: a lead named, a channel opened). Draw `system` entries as plain lines in the timeline.

| Call | Body | |
|---|---|---|
| `PUT /v1/agent/incidents/:id/lead` | `{ "membership_id": "…" }` or `null` | Names the lead, who is told in their Activity. `422 unknown_member` if they do not work that desk. |
| `POST /v1/agent/incidents/:id/channel` | | Opens a channel for the incident, or answers with the one it has. `{ "id", "name" }` |
| `POST /v1/agent/incidents/:id/updates` | `{ "body", "audience": "customers" \| "team", "kind": "update" \| "decision", "status", "resolve_requests" }` | **Publishing to customers is explicit**: `audience: "customers"` posts the body as a reply on every linked open request. Where the incident has a lead, only the lead or an administrator may: `403 lead_only`. Show the audience and how many requests it reaches (`open_requests`) before sending. |

## 12. Search, views, reminders, catch-up

### Search everything

```http
GET /v1/agent/workspace-search?q=export+fails&type=channels&team_id=…&author_id=…&status=open&app_id=…&from=2026-11-01&to=2026-12-01
```

`q` is required (2 to 200 characters) and matches inside words. Everything else is optional. `type` is one of `requests`, `conversations` (replies and team-only notes), `channels`, `incidents`, `alerts`, `articles`, `files`. Without `type` each kind returns its first six; with it, up to forty.

```json
{
  "results": [
    {
      "type": "conversations", "id": "e5f6…",
      "title": "ACM-K2E6Q · Export fails on 4.2.1",
      "snippet": "Engineering say «zephyr» is the timeout from last week.",
      "context": "Tunde · team-only note",
      "at": "2026-12-01T10:52:00.000Z",
      "open": { "kind": "request", "ticket_id": "0b7e…", "desk": "customer", "message_id": "e5f6…" }
    }
  ],
  "counts": { "requests": 1, "conversations": 1, "channels": 2, "incidents": 0, "alerts": 0, "articles": 1, "files": 0 },
  "total": 5
}
```

- In `snippet`, the matched words are between `«` and `»`. Draw them highlighted and remove the marks.
- `open` says what to open and where: `{ "kind": "request", ticket_id, desk, message_id? }`, `{ "kind": "thread", channel_id, thread_id, post_id }`, `{ "kind": "incident", incident_id }`, `{ "kind": "alert", alert_id }`, `{ "kind": "article", article_id }`.
- **Results, snippets and counts hold only what this person can open.** Requests, incidents and articles are searched on the desk being worked in (`X-Desk`); channels and alerts across the workspace. Never cache results across users.

### Quick find: people, customers, organizations

```http
GET /v1/agent/quick-find?q=zain
```

```json
{ "people": [{ "id": "…", "name": "Zainab", "you": false }],
  "customers": [{ "id": "…", "name": "Zainab Okafor", "email": "zainab@example.com", "ticket_id": "…", "desk": "customer", "reference": "ACM-K2E6Q" }],
  "organizations": [{ "id": "…", "name": "Okafor Logistics" }] }
```

What the desk's global search box (Ctrl+K or ⌘K, and a search button in every sidebar and phone bar) finds beside workspace search: teammates by name, customers by name or email, and organizations, matched as typed (`%` and `_` are not wildcards). A customer is listed only with a request this person can open, and `ticket_id` is the newest one. Open a teammate as a direct message (section 8), a customer at that request.

### Saved views

A view is a saved filter over `requests`, `alerts` or `incidents`. It holds no copy: opening it runs the filter again as the person opening it.

| Call | Body | |
|---|---|---|
| `GET /v1/agent/views` | | `{ "views": [...], "suggested": [...] }`. Mine first, then the team's shared ones. `suggested` are ready-made `ViewInput`s to offer. |
| `POST /v1/agent/views` | `ViewInput` | `201` with the view. |
| `PUT /v1/agent/views/:id` | `ViewInput` | Its owner or an administrator; otherwise `403 not_your_view`. |
| `DELETE /v1/agent/views/:id` | | Same rule. |
| `GET /v1/agent/views/:id/results` | | `{ "view", "rows": [...], "total" }`, up to 200 rows. `409 other_desk` if it is a view of the other desk. |
| `POST /v1/agent/views/preview` | `{ "record", "filters", "sort" }` | The rows a filter would match, without saving. |

```json
{
  "name": "Waiting on Engineering",
  "record": "requests",
  "shared": true,
  "filters": { "team_id": "…", "waiting_on": "team" },
  "columns": ["reference", "subject", "customer", "due"],
  "sort": "due"
}
```

Filters, all optional. Requests: `status` (`open` default, `resolved`, `closed`, `any`), `waiting_on` (`team`, `customer`, `third_party`), `team_id`, `assignee` (`"me"`, `"unassigned"`, or an id), `priority`, `topic`, `due` (`overdue`, `soon`), `in_incident` (boolean), `field` (`{ "key", "value" }`, a custom field), `text`. Alerts: `state` (as in section 10), `min_severity`, `integration_id`, `team_id`. Incidents: `status`, `lead` (`"me"` or an id). `"me"` means whoever is looking, so a shared view of "mine" is each person's own.

Request rows carry `id, reference, subject, status, waiting_on, priority, topic, desk, team, assignee, customer, due, updated, created, fields`. Columns are those names, or `field:<key>` for a custom field. Alert rows: `id, title, status, severity, service, environment, app, channel, owner, acknowledged_by, fired`. Incident rows: `id, title, status, lead, requests, updated, created`.

### Reminders

A reminder is the signed-in person's own. It changes nothing about what it is on: not the owner, not the queue, not when the team's reply is due.

| Call | Body | |
|---|---|---|
| `GET /v1/agent/reminders` | | Those not yet done, soonest first. `accessible: false` when what it was about can no longer be opened. |
| `POST /v1/agent/reminders` | exactly one of `ticket_id`, `post_id`, `alert_id`, `incident_id`; `due_at` (ISO time, or null to save with no time); `note` (up to 300 characters) | `201 { "id" }`. `404` if the thing is not theirs to see, `422 in_the_past`. |
| `PATCH /v1/agent/reminders/:id` | `{ "done": true }` or `{ "due_at": "…" }` | Done with it, or move it. |
| `POST /v1/agent/activity/:id/snooze` | `{ "until": "…" }` | "Not now" on an Activity line: it is marked read and comes back as a reminder. |

When a reminder comes due (checked every minute) it appears in Activity with `kind: "reminder"`, the usual `where`, and `note` holding what the person wrote to themselves.

### AI catch-up

```http
POST /v1/agent/posts/1198/catch-up
POST /v1/agent/incidents/3f2a…/catch-up
```

Needs `requests.work`. Summarises one thread or one incident for someone who was not there.

```json
{
  "title": "A thread in #payments-help",
  "sections": [
    { "heading": "FACTS", "points": [ { "text": "The export worker times out after 30 seconds.", "sources": [1, 2], "unverified": false } ] },
    { "heading": "NEXT ACTIONS", "points": [ { "text": "Someone should tell the customer.", "sources": [], "unverified": true } ] }
  ],
  "sources": [ { "n": 1, "kind": "post", "id": "1198", "author": "Tunde", "at": "…", "excerpt": "Exports are failing for Acme…" } ],
  "unverified": 1,
  "based_on": { "items": 4 }
}
```

- `heading` is `FACTS`, `DECISIONS`, `OPEN QUESTIONS` or `NEXT ACTIONS`; a heading with nothing under it is left out.
- Each point's `sources` are numbers into `sources`. `kind` is `post` (a channel post id), `update` (an incident update id) or `alert`. Let the reader open the message a point rests on.
- **`unverified: true` means the model named no message for the point, or one that was not in the discussion.** Show it as such. Do not present it as fact.
- Label the whole thing as written by AI. It is for reading; nothing in it is sent anywhere.
- Errors: `404` when the thread or incident is not theirs to read (nothing is sent to a model), `422 nothing_to_read` for fewer than two messages, `403 ai_disabled`, `503 ai_not_configured`, `502 ai_failed`.

### Why a request is where it is

```http
GET /v1/agent/tickets/0b7e…/why
```

```json
{
  "reference": "ACM-K2E6Q",
  "now": { "queue": "Identity", "owner": null },
  "steps": [
    { "at": "…", "by": null, "automatic": false, "what": "It arrived with the topic “access” and started in the General queue." },
    { "at": "…", "by": "Automation", "automatic": true, "what": "Automation moved it to the Identity queue." }
  ],
  "rules": [
    { "id": "88", "rule_id": "…", "name": "Access requests go to Identity", "version": 1, "at": "…", "outcome": "applied",
       "because": ["Its topic is “access”."],
       "did": [ { "says": "Move it to the Identity queue.", "done": true, "why_not": null } ] }
  ]
}
```

Every sentence is ready to show as it is. `outcome` is `applied`, `would_apply` (the rule was in test mode) or `skipped_loop`.

### Articles from discussions

`POST /v1/agent/posts/:id/article` and `POST /v1/agent/tickets/:id/article` (both need `knowledge.write`, optional `{ "title" }`) start a **draft** article from a thread, or from what the team wrote on a request. Articles gain `needs_review`, `reviewed_at`, `reviewed_by`, `drafted_by`, `source_post_id`, `source_ticket_id`, `source_channel_id`. A draft with `needs_review: true` cannot be published (`422 review_needed`) until `POST /v1/agent/articles/:id/review` is called by someone other than its drafter (`403 second_reader_needed`). `GET /v1/agent/articles/:id/revisions` lists what it said before each change.

## 13. Keeping up to date

The server now says when something changes, so an open app does not have to keep asking.

Hold `GET /v1/agent/stream?desk=<desk>` open (server-sent events, same cookie). Each event has a name and no content worth trusting: it says *that* something of a kind changed, and the app then reads what it is allowed to see with the ordinary calls.

| Event | Means | Then ask |
|---|---|---|
| `changed` | A request in this workspace changed | `GET /v1/agent/events?after=<cursor>`, or the list again |
| `activity` | Something new is in **my** Activity. Sent only to me | `GET /v1/agent/activity/unread`, and the list if it is on screen |
| `channels` | Someone posted in a channel somewhere in the workspace | The channel list, and the open channel or thread |
| `alerts` | An alert was raised or changed | `GET /v1/agent/alerts/unacknowledged`, and the list or open alert |
| `presence` | Who is looking at a request (`ticket_id`, `viewers`) | Nothing: the event carries it |

Several events can arrive together; wait a quarter of a second and refresh once. The stream ends after a while and on any network change: reconnect, and refresh once on reconnecting. Keep a slow timer as well (the web desk uses 60 seconds for Activity, 45 for alerts, 30 for an open channel), because a connection can go quiet without closing. Close the stream in the background; push covers that.

## 14. Notifications on a device

One thing that happens to a person is one line in Activity (section 7), one notification, and one recorded outcome for each way it was sent or held back. The server decides whether to interrupt: the channel's setting, the kinds the person chose, do not disturb, quiet hours. The app only registers the device, shows what arrives, and says when it was opened.

### Registering the phone

After the person allows notifications, get the Expo push token and send it. Sending the same token again is harmless; do it on every sign-in and whenever the token changes.

```
POST /v1/staff/devices
{ "kind": "expo", "token": "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]", "label": "Pixel 9" }
-> 201 { "id": "<device uuid>" }
```

`422 not_a_push_token` if it is not an Expo token. `422 too_many_devices` at twenty. Keep the returned `id`: on sign-out, call `DELETE /v1/staff/devices/<id>` (204) **before** ending the session, or the phone goes on being notified for an account that is no longer signed in on it. A device belongs to one person in one workspace; someone in two workspaces registers in each.

A token Expo reports as no longer registered is removed by the server on the next send. The app need do nothing.

### What arrives

The server sends this to Expo for each notification:

```json
{
  "to": "ExponentPushToken[...]",
  "title": "Tunde mentioned you in #payments-help",
  "data": { "url": "https://desk.example.com/?channel=<uuid>&thread=<post id>", "tag": "activity-128" },
  "sound": "default",
  "priority": "default",
  "channelId": "default",
  "badge": 4
}
```

- **`badge`** is the person's unread count in Activity, this line included: iOS sets the app icon's badge from it; on Android set it yourself from the same number.
- **An alert nobody is on yet** (an escalation, or an alert handed to the person) also carries `"categoryId": "alert"` and `data.alert_id`. Register a notification category named `alert` with an action `acknowledge` (title "Acknowledge"; on iOS it need not open the app). When it is chosen, call `POST /v1/agent/alerts/<data.alert_id>/acknowledge` with the token, and do not open the alert. Without the category registered the button simply does not appear. The browser desk shows the same button.
- **A teammate's words that can be answered** (a mention, a reply in a thread you follow, a direct message, a mention in a team-only note) carry `"categoryId": "reply"` and `data.activity_id`. Register a category named `reply` with an action `reply` that takes text (`textInput: { submitButtonTitle: "Send", placeholder: "Reply…" }`; it need not open the app). When it is used, send what was typed:

```http
POST /v1/agent/activity/<data.activity_id>/reply
{ "body": "On it" }
```

`201 { "type": "post" | "note", "id": "…" }`. The server knows where the line points and answers there: in the post's thread, in a direct conversation as a message of its own, or as a team-only note answering the note on the request. The line is then read, on every device. Never to a customer: lines about a customer, or something handed over, are `409 reply_in_desk`; open those in the app. Someone else's line is `404`. The notification shows only its title, by design, so this is for short answers.

- **`title` is all there is to show.** There is no body, on purpose: a notification says what happened and where, never what someone wrote, because it passes through Apple's or Google's servers. Do not fetch the message to fill in a preview on the lock screen.
- **`data.tag`** is `activity-<id>` for anything from Activity, `test` for a test. Use it as the notification's identifier so that a second push about the same thing (three more replies in the same thread) replaces the first instead of stacking.
- **`data.url`** says where it leads. Read the query string, not the host:

  | Query | Open |
  |---|---|
  | `channel=<uuid>&thread=<post id>` | That thread in that channel (`thread` may be absent: the channel) |
  | `ticket=<uuid>` and optionally `desk=employee` | That request, on that desk |
  | `alert=<uuid>` | That alert |
  | `incident=<uuid>` | That incident |
  | `screen=activity` | Activity |

- **Escalations** arrive with `"priority": "high"` and `"channelId": "urgent"`. Create two Android notification channels, `default` and `urgent`, so a person can give escalations their own sound. Nothing else uses `urgent`.

### Opened

When the person taps a notification, say so, then navigate:

```
POST /v1/staff/notifications/opened
{ "activity_id": "128" }        (the number from data.tag)
-> 204
```

That marks the line in Activity read, so it is read on the web and on every other device too, and records that the notification was seen. Being delivered to the phone is not being seen; only this call is. It is safe to send twice, and safe to send for something already read. Reading the thing some other way (section 7's `POST /v1/agent/activity/read`) does the same for Activity.

After it, refresh the unread count and set the app's badge from `GET /v1/agent/activity/unread`: the push's `badge` was right when it was sent, and reading anything anywhere lowers it.

### The person's own settings

```
GET /v1/staff/notifications/settings
{
  "dnd_until": "2026-11-30T15:00:00.000Z" | null,  "dnd_now": false,
  "quiet_from": "22:00" | null,  "quiet_to": "07:00" | null,  "quiet_now": false,
  "urgent_breaks_quiet": true,
  "push_kinds": ["mention", "reply", "assigned", "escalation", "reminder"],
  "digest": "off" | "daily" | "weekly",
  "timezone": "Africa/Lagos",
  "devices": [{ "id": "...", "kind": "expo" | "web", "label": "Pixel 9", "created_at": "...", "last_sent_at": "..." | null }],
  "push": { "web_public_key": "..." | null }
}
```

`PUT /v1/staff/notifications/settings` takes any of these and returns the same shape. Send only what changed.

| Field | Meaning |
|---|---|
| `dnd_minutes` | Pause for this many minutes from now (up to seven days). `0` resumes |
| `quiet_from`, `quiet_to` | Quiet hours every day, `"HH:MM"` by the **workspace's** clock (`timezone`), and may run past midnight. Send both, or both `null` to have none. `422 quiet_hours_incomplete`, `422 quiet_hours_empty` |
| `urgent_breaks_quiet` | Whether an escalation still notifies during a pause or quiet hours |
| `push_kinds` | Which kinds are pushed. The whole list each time |
| `digest` | A summary of what is unread, by email, at eight each morning or each Monday |

These are the same settings the web desk shows, so a change on the phone shows there. Do not keep a second copy of quiet hours on the device and filter locally: the server has already decided, and a held notification is not sent later, it waits in Activity.

`web_public_key` is for browsers. The mobile app ignores it.

### One channel

`PUT /v1/agent/channels/<id>/notify` with `{ "notify": "all" | "mentions" | "none" }` (204; `404 not_a_member` if they have not joined). Each channel in section 8 now carries `my_notify` with the current value, or `null` when the person is not a member. Muting stops the interruption, not the record: a mention in a muted channel is still in Activity.

### A test, and the record

`POST /v1/staff/notifications/test` sends "This is a test" to every device the person has, whatever quiet they have asked for, and answers with how each went:

```json
{ "sent": 1, "deliveries": [{ "route": "push_mobile", "status": "sent", "reason": null, "device_label": "Pixel 9" }] }
```

`GET /v1/staff/notifications` (optionally `?before=<id>`, fifty at a time, newest first) is the person's own record, good for a "why was I not told?" screen:

```json
{ "notifications": [{
  "id": "341", "kind": "mention", "title": "Tunde mentioned you in #payments-help", "url": "...", "urgent": false,
  "created_at": "...", "opened_at": null,
  "deliveries": [
    { "route": "push_mobile", "status": "held", "reason": "It is within your quiet hours.", "device": null },
    { "route": "email", "status": "sent", "reason": null, "device": null }
  ]
}] }
```

`route` is `push_web`, `push_mobile`, `email`, `sms`, `whatsapp` or `teams`. For a text, `device` names the service that carried it. `status` is `sent` (handed to the provider), `failed`, `held` (the person asked for quiet) or `skipped` (a setting, or nowhere to send it); `reason` is a sentence that can be shown as it is.

### A phone number, and being texted

A person can also be texted, by SMS or WhatsApp, about the kinds they choose (by default only escalations). Nothing is texted to a number until its owner has typed back a code sent to it.

```
POST /v1/staff/notifications/phone          { "phone": "+234 801 234 5678" }
-> 200 { "phone": "+2348012345678", "sent_by": "sms" | "whatsapp" }

POST /v1/staff/notifications/phone/verify   { "code": "482913" }
-> 200 (the settings, as below)

DELETE /v1/staff/notifications/phone        -> 200 (the settings)
```

`422 not_a_phone_number` unless it has a country code. `429 code_just_sent` within a minute of the last code. `422 text_not_set_up` when the server has no text service, `422 text_turned_off` when the workspace has turned texts off, `502 code_not_sent` with the service's reason when the text could not be sent. Verifying: `422 wrong_code`, `422 code_expired` after ten minutes, `429 too_many_tries` after five wrong codes (ask for a new one).

The settings in `GET /v1/staff/notifications/settings` now also carry:

```
"phone": "+2348012345678" | null,  "phone_verified": true,
"text_route": "off" | "sms" | "whatsapp",
"text_kinds": ["escalation"],
"text_available": { "sms": true, "whatsapp": false },
"workspace": { "mandatory_kinds": ["escalation"], "urgent_always_breaks": true, "text_allowed": true }
```

`PUT` takes `text_route` and `text_kinds` (`422 phone_not_confirmed` if the number is not confirmed). Offer only the routes `text_available` says exist, and hide the whole section when `workspace.text_allowed` is false.

`workspace` is what an administrator has decided for everyone. Show a kind in `mandatory_kinds` as on and not changeable, and "escalations get through" as on and not changeable when `urgent_always_breaks` is true. The server applies these whatever the person's own settings say.

### Who is on call

`GET /v1/agent/oncall` (anyone on the team):

```json
{ "schedules": [{
  "id": "...", "name": "Production", "shift_days": 7, "starts_at": "...",
  "hours": { "from": "08:00", "to": "20:00", "timezone": "Africa/Lagos" } | null,
  "in_hours": true, "opens_at": "..." | null, "back_on": { "id": "...", "name": "Kemi" } | null,
  "on_call": { "id": "...", "name": "Kemi" } | null,
  "until": "2026-12-07T00:00:00.000Z",
  "next": { "id": "...", "name": "Tunde" } | null,
  "members": [{ "id": "...", "name": "Tunde", "active": true }],
  "overrides": [{ "id": "...", "membership_id": "...", "name": "Tunde", "starts_at": "...", "ends_at": "...", "reason": "Kemi is away" | null }]
}] }
```

Good for a "you are on call until Monday" line. Keeping rotas and chains is administration, done in the web desk. A rota with `hours` covers only those hours of each day (section 20): outside them `on_call` is `null`, `in_hours` is `false`, and `opens_at` and `back_on` say when they begin again and who will be on. `next` is whose turn comes after this one in the rotation.

A page is an ordinary notification of kind `escalation` (section above: `priority: high`, `channelId: urgent`) that opens an alert. Acknowledging the alert (section 10) stops the chain, so make that one tap from the alert.

### What is pushed today

Mentions, replies in a conversation the person is in, things handed to them, escalations (an alert nobody acknowledged, a reply about to be late) and reminders they set: everything that makes a line in Activity. A new alert in a channel the person merely belongs to is not pushed unless it mentions or is handed to them.

## 15. Home summary

`GET /v1/agent/home` is one call for a home screen. It is a convenience over calls described above, read as the person asking on the desk in `x-desk`, by the same rules: what they cannot open is not counted and not shown.

```json
{
  "me": { "membership_id": "...", "display_name": "Tunde Bello", "first_name": "Tunde" },
  "workspace": { "name": "Omoshow", "timezone": "Africa/Lagos" },
  "counts": { "mine": 7, "waiting": 3, "unassigned": 4, "due_soon": 2, "unread": 5, "alerts": 1 },
  "next": [{ "id": "...", "reference": "OMO-1042", "subject": "...", "desk": "customer", "priority": "normal", "assignee_id": "...",
             "customer_name": "Maya Brooks", "team_name": "Payments", "next_response_due_at": "..." , "due": "overdue", "updated_at": "..." }],
  "unassigned": [ ...the same shape, up to 3... ],
  "alerts": [{ "id": "...", "title": "API is down", "severity": "critical", "service": "api", "fired_at": "...", "escalated": false, "app_name": "Grafana" }],
  "on_call": { "me": [{ "schedule_id": "...", "schedule_name": "Production", "until": "..." }],
               "others": [{ "schedule_id": "...", "schedule_name": "Secondary", "name": "Kemi", "until": "..." }] },
  "activity": [ ...up to 3 unread lines, the shape of section 7... ],
  "channels": [{ "id": "...", "name": "payments-help", "visibility": "workspace", "unread": 3 }],
  "quiet": { "dnd_now": true, "dnd_until": "...", "quiet_now": false, "quiet_to": null }
}
```

- **`counts`**: `mine` is every open request assigned to me; `waiting` is those where it is the team's turn to speak; `due_soon` is those due within the hour or already late; `unassigned` is open requests with no owner; `unread` is Activity; `alerts` is alerts firing with nobody on them.
- **`next`**: mine and waiting on the team, most pressing first, up to six. `due` is `overdue`, `soon` (within the hour), `later`, or `null` when the request has no target.
- **`alerts`**: firing and unacknowledged, worst first, up to three. `counts.alerts` may be larger. Acknowledge with section 10's call.
- **`on_call.me`** is empty when I am not on call for any rota.
- **`channels`**: channels with something unread, busiest first, up to eight. A channel I have muted is left out.
- **`quiet`**: `dnd_until` is set only while a pause is on; `quiet_to` (`"07:00"`, workspace time) only while it is within quiet hours. Resume a pause with `PUT /v1/staff/notifications/settings` `{ "dnd_minutes": 0 }`.

Refresh it on any stream event (section 13) and on pull to refresh.

## 16. Choosing a new password

```
GET /v1/staff/password   -> { "needs_current": true, "link_proof_minutes": 30 }
PUT /v1/staff/password   { "new_password": "at least ten characters", "current_password": "..." }   -> 204
```

`current_password` is required unless `needs_current` is false, which it is for half an hour after signing in with an emailed link: that is how someone who forgot their password sets a new one. `422 current_password_needed`, `422 wrong_current_password`, `400` when the new one is shorter than ten characters. On success every other session of that person is ended (a phone signed in elsewhere gets `401` on its next call and should show sign-in); the session that made the change stays in.

## 17. Queue colours

Every queue has a colour, so a mixed list of requests can be told apart at a glance. Wherever a request carries `team_name` it now also carries `team_color`: in `GET /v1/agent/tickets`, in a single request, and in `next` and `unassigned` of the home summary (section 15). `GET /v1/agent/inbox-counts` gives each queue's `color` too.

The value is one of eight names. Draw the queue's name on the soft colour in the ink colour, with the dot beside it; never the colour alone.

| Name | Soft | Ink | Dot |
|---|---|---|---|
| `plum` | `#F1E8F7` | `#5B3A78` | `#8B5FB0` |
| `blue` | `#E4EEFB` | `#1F4E8C` | `#3B7BD4` |
| `teal` | `#DDF3F1` | `#0F5E59` | `#1E9C93` |
| `green` | `#E3F4E6` | `#22613A` | `#3C9A5C` |
| `amber` | `#FBEFD2` | `#7A5306` | `#C98A0B` |
| `orange` | `#FCE7DA` | `#8A3F12` | `#D9702B` |
| `rose` | `#FBE3EA` | `#8E2548` | `#D2527E` |
| `slate` | `#ECEEF1` | `#414956` | `#7A8494` |

A new queue takes the colour its workspace has used least; the catch-all queue is `slate`. An administrator can change it in the web desk. Treat an unknown name as `slate`.

## 18. Calendar

The desk's own time in one call: replies and resolutions coming due, the person's reminders, who is on call and who is away, closed days, planned work, incidents and alerts. Read as the person asking, on the desk in `x-desk`, by the same rules as the lists it comes from.

```
GET /v1/agent/calendar?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z     (at most 62 days)
```

```json
{
  "from": "...", "to": "...", "timezone": "Africa/Lagos",
  "working_hours": { "mon": [["09:00","17:00"]], "tue": [["09:00","17:00"]] },
  "holidays": [{ "day": "2026-12-25", "name": "Christmas Day" }],
  "items": [
    { "kind": "reply_due", "id": "reply:<ticket id>", "at": "...", "late": false,
      "ticket": { "id": "...", "reference": "OMO-1042", "subject": "...", "desk": "customer", "priority": "high", "waiting_on": "team",
                  "customer_name": "Maya Brooks", "queue": { "id": "...", "name": "Payments", "color": "blue" },
                  "assignee": { "id": "...", "name": "Tunde" }, "mine": true } },
    { "kind": "resolution_due", "...": "same shape" },
    { "kind": "reminder", "id": "reminder:41", "reminder_id": "41", "at": "...", "note": "Chase finance", "accessible": true, "title": "OMO-1042",
      "target": { "type": "ticket", "id": "...", "desk": "customer" } },
    { "kind": "planned_work", "id": "planned:...", "from": "...", "to": "...", "title": "Grafana: planned work", "reason": "Database upgrade", "service": null, "app": { "id": "...", "name": "Grafana" } },
    { "kind": "incident", "id": "incident:...", "incident_id": "...", "from": "...", "to": null, "title": "Exports failing", "status": "investigating", "desk": "customer", "lead_name": "Ngozi" },
    { "kind": "alert", "id": "alert:...", "alert_id": "...", "at": "...", "title": "API is down", "severity": "critical", "status": "firing", "acknowledged": false, "app_name": "Grafana" },
    { "kind": "away", "id": "away:<person id>", "person": { "id": "...", "name": "Kemi" }, "until": "2026-12-04" }
  ],
  "on_call": [{ "schedule_id": "...", "schedule_name": "Primary", "membership_id": "...", "name": "Tunde", "from": "...", "to": "...", "cover": false }],
  "people": [{ "id": "...", "name": "Tunde" }],
  "queues": [{ "id": "...", "name": "Payments", "color": "blue" }],
  "me": { "id": "...", "name": "Tunde" }
}
```

- A **reply** is listed only while it is the team's turn to speak; a **resolution** only while its clock is running. `late` means its time has passed.
- **Reminders** are only the person's own. `accessible: false` means it is about something they can no longer open: show the title as given, and nothing else.
- **On call** has one entry per turn of each rota in the window, and one per cover (`cover: true`), which takes precedence over the turn it overlaps.
- **Away** says until when; the start is not recorded.
- Times are ISO 8601 in UTC. Draw them in `timezone`.

`GET /v1/agent/calendar/history?from=&to=` gives `{ "days": [{ "day": "2026-11-30", "received": 7, "resolved": 3, "missed": 1 }] }`, by the workspace's clock: requests in, resolved, and reply targets missed.

To act from the calendar, use the calls already described: move a reminder with `PATCH /v1/agent/reminders/:id` `{ "due_at": "..." }`, hand a request over with `POST /v1/agent/tickets/:id/assign`, open what an item points at with its id.

**A feed for calendar apps.** `POST /v1/staff/calendar-feed` → `201 { "url": "https://…/v1/calendar/feed/cal_….ics" }`, shown once. Google Calendar, Outlook and Apple Calendar can subscribe to it: it holds the person's own on-call turns and reminders for the last week and the next eight, named by reference, never with a customer's words. Asking again makes a new address and the old one stops; `DELETE /v1/staff/calendar-feed` turns it off; `GET` says whether one is on. On a phone, offer the address to the system calendar rather than drawing it yourself.

## 19. Each person's own time zone

A team spread across countries keeps one clock for its work, the workspace's (`timezone`), which decides working hours and reply targets. Each person may also keep their own:

- `GET /v1/staff/notifications/settings` carries `my_timezone` (an IANA name such as `America/Chicago`, or `null` to follow the workspace's) and `clock`, the one in use.
- `PUT` the same with `{ "my_timezone": "America/Chicago" }`, or `null`. An unknown name is a `400`.
- Quiet hours and the morning summary follow `clock`.
- The calendar (section 18) returns it as `me.timezone`: show times on it, and the desk's alongside where they differ. On a phone, offer to use the device's own zone.

## 20. Follow the sun

For a team spread across continents, so nobody is woken at 3 a.m. while a colleague on the other side of the world is at their desk.

- **A rota may cover only certain hours of each day**, on a clock of its own: `"hours": { "from": "08:00", "to": "20:00", "timezone": "Africa/Lagos" }`, or `null` for the whole day. Hours may run past midnight (`"from": "20:00", "to": "08:00"`). Outside them nobody on the rota is on call; cover counts whenever it is set.
- **A chain step may name several rotas** (`schedule_ids`, two to six, in order). It pages whoever is on call now in the first of them that has someone. So one chain reaches Lagos in Lagos's day and the US in the US's. The alert says which rota answered ("Paged Tunde, on call for Lagos").
- The calendar (section 18) returns one on-call stretch per day for such a rota, inside its hours, and the feed for calendar apps does the same. The home summary (section 15) gives `until` as the end of today's hours where that comes first.

Rotas and chains are kept in the web desk (Settings, **On call**). Migration `0053_follow_the_sun.sql`.

## 21. Administration

The calls behind the desk's Settings pages, for a client that offers administration. They need an administrator, or a custom role with the permission named; for anyone else they are `403`. Bodies are as the web desk sends them; the fields are checked by the server, and a wrong one is `400` with the field named.

**On call** (`developer.manage`): rotas, cover, chains, follow-the-sun hours (section 20).

| Call | |
|---|---|
| `GET /v1/agent/oncall` | Every rota with who is on now (anyone on the team). |
| `POST /v1/admin/oncall/schedules`, `PUT …/:id`, `DELETE …/:id` | `{ "name", "shift_days", "starts_at"?, "member_ids": [...], "hours"?: { "from", "to", "timezone" } \| null }`. A rota a chain uses cannot be removed (`409 in_use`). |
| `POST /v1/admin/oncall/schedules/:id/overrides`, `DELETE …/overrides/:override` | Cover: `{ "membership_id", "starts_at", "ends_at", "reason"? }`. |
| `GET /v1/admin/escalation-policies`, `POST`, `PUT …/:id`, `DELETE …/:id` | Chains: `{ "name", "steps": [{ "after_minutes", "schedule_id" \| "schedule_ids" \| "membership_id" }] }`, each step later than the one before. |
| `GET /v1/admin/notification-policy`, `PUT` | What the workspace insists on: `mandatory_kinds`, `urgent_always_breaks`, `text_allowed`, and the Microsoft Teams webhook (`teams_webhook_url`, write-only; `null` removes it). |
| `POST /v1/admin/notification-policy/teams-test` | Posts a test to Teams: `{ "ok", "error" }`. |
| `GET /v1/admin/notifications/deliveries` | The workspace's delivery record, filtered by `status`, `route`, `member_id`, a page at a time with `before`. |

**Connected apps, alert rules, planned work, Slack** (`developer.manage`):

| Call | |
|---|---|
| `GET /v1/admin/integrations`, `POST`, `GET …/:id`, `PATCH …/:id`, `DELETE …/:id` | Monitoring apps that send alerts: name, channels, chain (`escalation_policy_id`). The secret is shown once, on creation and on `POST …/:id/rotate`. |
| `POST /v1/admin/integrations/:id/test` | Sends a test alert. |
| `POST /v1/admin/integrations/:id/rules`, `PUT …/rules/:rule`, `DELETE …/rules/:rule` | Alert rules: what to silence, raise or route. |
| `POST /v1/admin/integrations/:id/maintenance`, `DELETE …/maintenance/:window` | Planned work: a window when alerts are held. |
| `GET /v1/admin/integrations/:id/deliveries`, `GET …/deliveries/:delivery`, `POST …/deliveries/:delivery/replay` | What arrived from the app, and sending one through again. |
| `GET /v1/admin/slack`, `PUT`, `DELETE` | The Slack connection. |
| `POST /v1/admin/slack/routes`, `PUT …/routes/:id`, `DELETE …/routes/:id`, `POST …/routes/:id/test` | Which alerts go to which Slack channel. |
| `POST /v1/admin/slack/messages/:id/retry` | Sends a failed Slack message again. |

**Automation** (`settings.manage`), for the desk the request is working in (`x-desk`):

| Call | |
|---|---|
| `GET /v1/admin/automations`, `POST`, `PUT …/:id`, `DELETE …/:id` | `{ "name", "enabled", "mode": "test" \| "live", "trigger", "wait_hours"?, "conditions", "actions" }`. Each save makes a new `version`. |
| `GET /v1/admin/automations/:id/runs` | What each rule did, or in `test` mode would have done, and with which version. `test` mode is the dry run: it records its decisions and changes nothing. |

## 22. Calls

Voice and video calls are hosted by **Patvero**. A workspace connects it once (Settings, **Video calls**, with a Patvero API key made with the scopes `meetings.write` and `workspace.read`); from then on anyone who works requests can start a call.

```http
GET /v1/agent/calls/available
```

`{ "enabled": true, "provider": "patvero" }`. Show a **Start a call** button only when `enabled`.

```http
POST /v1/agent/calls
{ "channel_id": "…" }      or { "incident_id": "…" } or { "ticket_id": "…" }
```

`201 { "id", "title", "join_url", "invited", "channel_id" }`. Patvero makes a room that starts now and emails an invitation to everyone it is for; open `join_url` (in the app, the system browser or Patvero's own app).

| Started from | Invited | Left behind |
|---|---|---|
| A channel or direct message | its members | a post in it, `"body": "Started a call."`, carrying `"call": { "id", "title", "join_url", "started_at", "invited" }`: draw it as a card with a **Join call** button |
| An incident | its lead and the members of its channel | the same card in the incident's channel, if it has one |
| A request | the person starting it and its owner | a team-only note with the link |

A request's room is named by its reference only: nothing a customer wrote is sent to Patvero. `409 video_not_connected` when calls are not set up; `409 video_refused` or `502` when Patvero says no, with its reason in the message. The call itself, and anything said in it, stays in Patvero.

Administration (`developer.manage`): `GET /v1/admin/video` (the connection, never the key), `PUT /v1/admin/video { "api_key", "api_url"? }` (Patvero is asked before it is saved; `422 video_key_refused` says why), `POST /v1/admin/video/test`, `DELETE /v1/admin/video`.

## 23. Customer ratings

After a request is resolved, its customer is asked once: **How did we do?** Half an hour after it is resolved (if it is still resolved then), they get an email with five links, one per score. They can also rate from the request in the help center. The customer can change their answer for 30 days. Nobody is asked about a demo request, nor when the workspace has rating emails switched off.

| `score` | `label` | Counts as |
|---|---|---|
| 5 | Great | good |
| 4 | Good | good |
| 3 | Okay | neither |
| 2 | Bad | bad |
| 1 | Very bad | bad |

The **score** a team is judged on is the share of answers that were Good or Great, as a whole percent.

### On a request

```http
GET /v1/agent/tickets/:id/rating
```

`{ "rating": null }` while the request has never been resolved (or the workspace does not ask). Otherwise:

```json
{
  "rating": {
    "score": 4, "label": "Good",
    "comment": "Quick answer, thank you.",
    "rated_at": "2026-12-01T18:40:00.000Z",
    "asked_at": "2026-12-01T17:55:00.000Z",
    "sent_at": "2026-12-01T18:25:00.000Z",
    "agent": { "id": "…", "name": "Tunde" },
    "queue": { "id": "…", "name": "Payments" }
  }
}
```

- `score`, `label`, `comment` and `rated_at` are `null` until the customer answers. `comment` may be `null` with a score.
- `sent_at` is `null` while the email waits, or when it could not be sent (no address, email turned off).
- `agent` and `queue` are who had the request, and in which queue, **when it was resolved**. The rating counts for them, whoever has the request later.
- Anyone who can open the request can read its rating. Staff cannot set or change one.
- When a rating is given or changed, the request's history gets a `ticket.rated` event (`data: { score, previous_score, has_comment }`), and the stream (section 13) tells open desks the request changed. Fetch the rating again then.

Show it on a resolved request: a face for the score, the label, the comment if there is one, and "Counts for Tunde in Payments".

### In reports

`GET /v1/agent/reports` (needs `reports.view`) now carries `satisfaction`, for the same period and within the reader's desk:

```json
"satisfaction": {
  "asked": 40, "answered": 26,
  "score": 81, "previous_score": 74,
  "response_rate": 65, "average": 4.2,
  "good": 21, "bad": 3,
  "by_score": [{ "score": 1, "label": "Very bad", "ratings": 1 }, "… one row for each score, 1 to 5"],
  "by_person": [{ "id": "…", "name": "Tunde", "ratings": 9, "good": 8, "score": 89 }],
  "by_queue": [{ "id": "…", "name": "Payments", "ratings": 12, "good": 10, "score": 83 }],
  "recent": [{ "ticket_id": "…", "reference": "TWF-KYUGV", "subject": "…", "score": 5, "label": "Great", "comment": "…", "rated_at": "…", "agent": "Kemi" }]
}
```

`score`, `previous_score`, `response_rate` and `average` are `null` when there is nothing to divide by. `recent` lists ratings with comments first. `answered` counts ratings given in the period; `asked` counts emails sent in it.

### Administration

`settings.manage`: `GET /v1/admin/ratings` returns `{ "ask_for_ratings": true }`; `PUT /v1/admin/ratings { "ask_for_ratings": false }` stops new emails. Ratings already given are kept.

### For the customer (help center only, not the agent apps)

- `GET /v1/portal/requests/:reference` includes `rating`: `{ reference, subject, score, comment, rated_at, open }`, or `null` while the request is open.
- `POST /v1/portal/requests/:reference/rating { "score": 1-5, "comment"?: string | null }` sets the score. Leave `comment` out to keep it, or send `null` or `""` to remove it.
- The email links open `https://<help center>/rate#rating=<token>&score=<n>`. That page calls `GET` / `POST /v1/portal/ratings/:token` with no sign-in. `409 rating_closed` after 30 days.

## 24. The AI agent

A workspace can switch on an AI agent (Settings, **AI agent**). It answers customers straight away from the workspace's **published help articles** and hands everything else to the team. It runs on the server; the apps only show what it did.

What it does with each new customer message (help center, widget, email, API), a few seconds after it arrives:

| Outcome | What happens |
|---|---|
| **Answered** | A public reply, grounded in at least one article. The request now waits on the customer, and the reply counts as the first response. |
| **Resolved** | The customer said it is sorted: a short closing reply, and the request is resolved with reason `Answered by the AI agent`. A reply reopens it as usual. |
| **Handed over** | A short public note telling the customer a person will reply, plus a **team-only note** with the reason and a summary. The request waits on the team and its targets still run. The agent never answers that request again. |

It stays out of a request when a person has replied publicly, someone has taken it (`assignee_id` set), it is outside the queues the agent is given, or it has already sent its maximum number of replies (then it hands over). It never acts on an account; refunds, changes and complaints are always handed over.

### Its messages

Its messages are in the request's `messages` like any other, with `"author_type": "system"` and **`"channel": "ai_agent"`**:

- a public one is a reply to the customer. Draw it as a reply, labelled **AI agent** (with an "AI" badge), not as a grey system line. Its body ends with a line such as `— Ada, AI assistant. Not what you needed? Reply and ask for a person.`
- an internal one is its hand-over note for the team.

`author_name` is `null`: show "AI agent". The history gets `message.created` (with `data.ai_agent: true`), `ai_agent.answered`, `ai_agent.handed_over` (`data.reason`) and, when it resolves, `ticket.resolved` with `actor_type: "system"` and `data.ai_agent: true`. The stream's `changed` event covers all of them.

```http
GET /v1/agent/tickets/:id/ai-agent
```

```json
{
  "handed_over_at": "2026-12-01T19:07:12.000Z",
  "turns": [
    { "status": "answered", "reason": "Article covers it", "sources": [{ "title": "How do I get my ticket email again?", "url": "https://…/articles/…" }], "finished_at": "…", "reply_message_id": "…" },
    { "status": "handed_over", "reason": "Refund needs a person", "sources": [], "finished_at": "…", "reply_message_id": "…" }
  ]
}
```

`status` is `pending`, `working`, `answered`, `resolved`, `handed_over` or `failed`. Show this on a request where the agent took part: what it did, why it handed over, and the articles it used.

### In reports

`GET /v1/agent/reports` carries `ai_agent` for the period: `{ requests, resolved, handed_over, answered_only, replies, rated, good, resolution_rate, rating_score }`. `resolution_rate` is the share of the requests it took part in that it resolved without a person. `rating_score` is the customer rating score (share Good or Great) on the requests it resolved. Both are `null` when there is nothing to divide by.

### Administration (web only)

`settings.manage`:

- `GET /v1/admin/ai-agent` returns `{ agent: { enabled, name, instructions, team_ids, max_replies }, ai_available, ai_enabled }`.
- `PUT /v1/admin/ai-agent` takes any of those fields.
- `POST /v1/admin/ai-agent/try { "question" }` returns what it would do (`action`, `reply`, `signature`, `sources`, `reason`, `summary`, `articles_found`), without a customer or a request.

`ai_available` is false when the server has no AI provider key. `ai_enabled` is the workspace's AI assistance switch; the agent needs both.

The server needs an AI provider key (`ANTHROPIC_API_KEY`, or `OPENAI_API_KEY` with `OPENAI_MODEL`) in the **API** service's environment. The worker does not need one.

For customers (help center): a message in `GET /v1/portal/requests/:reference` has `"ai": true` and `author_name` set to the agent's name when the agent wrote it.

## 25. WhatsApp with customers

A workspace connects its own WhatsApp Business number (Meta's WhatsApp Cloud API). A customer's WhatsApp message becomes a request, or joins their latest WhatsApp request while it can still be answered (open, or resolved and inside its reopen window). A swipe-reply to one of our messages joins that message's request. Replies written on the desk, by the AI agent or by an automation go back on WhatsApp. Nothing changes in how a reply is written: `POST /v1/agent/tickets/:id/messages` as for any request.

**Messages.** A customer's WhatsApp message has `channel: "whatsapp"` and `author_type: "contact"`. Show it with a WhatsApp label, as email messages show theirs. Photos, stickers and PDFs arrive as the message's attachments. Voice messages, videos, locations and contact cards arrive as a line of text that says what was sent. A customer who came by WhatsApp may have no email address; their number is in the panel below.

**On a request.** `GET /v1/agent/tickets/:id/whatsapp` (any member of staff who can see the request):

```json
{
  "whatsapp": true,
  "phone": "+2348012345678",
  "connected": true,
  "window_ends_at": "2026-12-02T14:32:00.000Z",
  "window_open": true,
  "template_set": false,
  "replies": [
    { "message_id": "uuid", "kind": "text", "status": "read", "error": null, "updated_at": "2026-12-01T15:01:00.000Z" }
  ]
}
```

`{ "whatsapp": false }` for a request that did not come by WhatsApp; 404 for a request the caller cannot see.

- `window_open`: WhatsApp accepts a reply as written until `window_ends_at`, 24 hours after the customer last wrote. After that it accepts only the workspace's approved template (`template_set`), which carries the reply on one line. With no template, the reply is emailed if the customer has an address, and otherwise it is not delivered. Tell the agent before they write, for example "Replies go as written until 14:32".
- `replies`: the latest 20 replies sent on WhatsApp, newest first. `status` is `sent`, `delivered`, `read` or `failed`, and `kind` is `text` or `template`. A reply that could not be delivered also shows on the message as a failed delivery, as for email.

**Settings** (`settings.manage`):

- `GET /v1/admin/whatsapp` returns `{ connection | null, applications, last_30_days: { received, sent, failed }, webhook_url }`. The connection includes `display_phone`, `verified_name`, `verify_token`, `application_id`, `template_name`, `template_language`, `last_inbound_at`, `last_ok_at` and `last_error`. It never includes the access token or the app secret.
- `PUT /v1/admin/whatsapp` connects a number or changes its setup. It takes any of `phone_number_id`, `access_token`, `app_secret`, `application_id`, `template_name` (`null` stops using a template) and `template_language`. A new number or token is tried against WhatsApp before it is saved; a refusal is `422 whatsapp_refused` with the reason in words. It returns the overview.
- `DELETE /v1/admin/whatsapp` disconnects it (204). Customers and requests are kept.

Meta calls `GET` and `POST /v1/whatsapp/:workspace/webhook` (the `webhook_url` above). The POST is signed with the app secret (`X-Hub-Signature-256`), and an unsigned one is refused.

## 26. One customer across channels

The same person may write by email, the help center, the widget, your apps and WhatsApp, and each may have made a separate customer. Someone on the team links them by giving a customer their other email address or WhatsApp number, or by merging two customers into one. After that, a WhatsApp message from that number and a help-center sign-in with that email reach the one customer. Employees are not merged here.

```http
GET /v1/agent/customers/:id
```

Any member of staff. `:id` is a request's `contact_id`.

```json
{
  "id": "uuid", "name": "Ngozi Eze", "email": "ngozi@example.com", "phone": "+2348012345678",
  "requests": 3, "channels": ["email", "portal", "whatsapp"],
  "employee": false,
  "recent_requests": [{ "id": "uuid", "reference": "OMO-K2H7Q", "subject": "…", "status": "open", "channel": "whatsapp", "created_at": "…" }],
  "possible_matches": [{ "id": "uuid", "name": "Ngozi", "email": null, "phone": "+2348099990000", "requests": 1, "channels": ["whatsapp"], "reason": "name" }]
}
```

- `channels` lists where they have written from: `portal` (help center), `widget`, `email`, `whatsapp`, `api`. `recent_requests` holds the latest 20, newest first; `channel` is where each one started.
- `possible_matches` lists up to five other customers who may be the same person. `reason` is `email` (the same email address: almost certainly them) or `name` (the same name: perhaps).
- For a customer merged into another, the answer is `{ "merged_into_id": "uuid" }`. Open that customer instead.

```http
PATCH /v1/agent/customers/:id   { "email"?: string | null, "phone"?: string | null }
```

Needs `customers.manage`. Gives the customer an email address or WhatsApp number; `null` removes one. A number must have its country code (`+234 801 234 5678`); without it the answer is `422 phone_needs_country_code`. When another customer already has that address or number, nothing changes and the answer is `409 customer_exists` with `error.details.other` (the same shape as a possible match, without `reason`), so the app can offer to merge them. It returns the profile.

```http
POST /v1/agent/customers/:id/merge   { "other_id": "uuid" }
```

Needs `customers.manage`. Merges `other_id` into `:id`. Every request, message, file, rating, WhatsApp record and help-center sign-in moves to `:id`. Its name, email and number are kept, and the other's fill in whatever is missing. It returns `{ moved_requests, customer }`, where `customer` is the profile. Each moved request gets a `customer.merged` event (`data: { from_contact_id, into_contact_id }`), so open desks refresh. There is no undo. Merging an employee is `422 employee`.

## 27. Reply by email or WhatsApp

A request is answered where it came from: on WhatsApp if it came by WhatsApp, by email otherwise. When the customer has both a usable email address and a WhatsApp number (linked as in section 26), someone on the team can choose the other channel for a request. Later replies on that request follow the choice. Writing the reply doesn't change: `POST /v1/agent/tickets/:id/messages`.

```http
GET /v1/agent/tickets/:id/reply-by
```

```json
{
  "reply_by": null, "automatic": true,
  "next": "whatsapp",
  "note": null,
  "email": "ngozi@example.com", "phone": "+2348012345678",
  "whatsapp_window_ends_at": "2026-12-04T09:12:00.000Z",
  "can_choose": true
}
```

- `next` is where the next reply will actually go: `email`, `whatsapp`, or `help_center` (it can't be sent to them, and they read it in the help center). Say it beside the Send button, for example "Sent to Ngozi on WhatsApp".
- `note` explains when the next reply doesn't go as chosen, or goes as the WhatsApp template (more than 24 hours since they last wrote there). Show it when it isn't `null`.
- `can_choose` is true only when both channels can be used. Offer the choice only then.

```http
PUT /v1/agent/tickets/:id/reply-by   { "reply_by": "email" | "whatsapp" | null }
```

Needs `requests.work`. `null` goes back to answering where the request came from. Choosing a channel the customer can't be reached on is `422 no_whatsapp` or `422 no_email`. It returns the same shape as the GET, and records a `ticket.reply_channel_changed` event (`data: { reply_by }`), so open desks refresh.

## 28. Messenger, Instagram and Telegram with customers

A workspace connects its Facebook Page (Messenger, plus the Instagram professional account linked to the page) and its own Telegram bot. A customer's message becomes a request, or joins their latest request on that channel while it can still be answered. A reply to one of our messages joins that message's request. Replies written on the desk, by the AI agent or by an automation go back on the same channel. Nothing changes in how a reply is written.

**Messages.** A customer's message has `channel` set to `messenger`, `instagram` or `telegram`. Show it with that label ("on Messenger"), as for WhatsApp. Photos and files arrive as attachments. Voice notes, videos and stickers arrive as a line of text that says what was sent.

**Customers.** These channels know a customer by an ID of their own, not an email or phone. `GET /v1/agent/customers/:id` (section 26) now includes `accounts: [{ channel, handle }]`, where `handle` is the Instagram or Telegram @username when there is one. Merging two customers carries their accounts along.

**Replying.** `GET /v1/agent/tickets/:id/reply-by` (section 27) now also has:

- `options`: every channel a reply could go on, such as `["email", "telegram"]`. Offer a choice when there are two or more.
- `accounts`: the customer's Messenger, Instagram and Telegram accounts.
- `next` and `reply_by` can also be `messenger`, `instagram` or `telegram`.

`PUT` takes any channel in `options`; any other is `422 no_<channel>`. Telegram takes a reply at any time. Messenger and Instagram take one freely for 24 hours after the customer last wrote. After that, for up to seven days, the reply goes as a person's reply (Meta's human agent tag, which the Meta app must be approved for), and `note` says so. Past seven days, the reply is emailed if there is an address; otherwise it isn't delivered.

**Settings** (`settings.manage`):

- `GET /v1/admin/social` returns `{ meta, telegram, applications, last_30_days: { messenger, instagram, telegram }, meta_webhook_url }`.
  - `meta` includes `page_id`, `page_name`, `instagram_id`, `instagram_username`, `messenger_enabled`, `instagram_enabled` and `verify_token`.
  - `telegram` includes `bot_id` and `bot_username`.
  - Neither ever includes a token or secret.
- `PUT /v1/admin/social/meta` takes any of `page_id`, `access_token` (a long-lived page token), `app_secret`, `application_id`, `messenger_enabled` and `instagram_enabled`. The page is checked with Meta and the app is subscribed to it; a refusal is `422 meta_refused`. `DELETE` disconnects it.
- `PUT /v1/admin/social/telegram` takes `bot_token` and `application_id`. The bot is checked with Telegram and our address is registered as its webhook; a refusal is `422 telegram_refused`. `DELETE` disconnects it and removes the webhook.

Meta calls `GET` and `POST /v1/meta/:workspace/webhook` for the Page and Instagram objects, signed with the app secret. Telegram calls `POST /v1/telegram/:workspace/webhook` with the secret registered for it. An unsigned call is refused.

## 29. SMS with customers

A workspace connects its own Twilio number that can receive texts. A customer's text becomes a request, or joins their latest request by text while it can still be answered. Replies go back by text from the worker (up to 1,600 characters a text; longer replies are split). A text can be sent at any time.

**Messages.** A customer's text has `channel: "sms"`. Show it with a label such as "by SMS". Pictures sent as MMS arrive as attachments where Twilio passes them on.

**Customers.** A texter is known by their phone number, the same field WhatsApp uses (`phone` in `GET /v1/agent/customers/:id`). So someone who texts and uses WhatsApp from one number is one customer, and giving a customer their number (section 26) lets them be texted.

**Replying.** `GET /v1/agent/tickets/:id/reply-by` (section 27) lists `sms` in `options` when SMS is connected and the customer has a phone number. `next` and `reply_by` can be `sms`. If Twilio later reports a text as failed or undelivered, the reply is marked as not delivered and the request gets a `notification.failed` event with the reason.

**Settings** (`settings.manage`):

- `GET /v1/admin/social` also returns `sms`: `{ account_sid, phone_number, application_id, application_name, connected_at, connected_by, last_inbound_at, last_ok_at, last_error, last_error_at }` or `null`. Only part of the account SID is shown, and the auth token never is.
- `PUT /v1/admin/social/sms` takes `account_sid`, `auth_token`, `phone_number` (with its country code) and `application_id`. The number must be in that Twilio account and able to receive texts. We set its incoming-message address to `/v1/sms/:workspace/inbound` ourselves, so nothing needs to be pasted into Twilio. A refusal is `422` with the reason in words.
- `DELETE /v1/admin/social/sms` disconnects it.

Twilio calls `POST /v1/sms/:workspace/inbound` and `POST /v1/sms/:workspace/status`, signed with the auth token (`X-Twilio-Signature`). An unsigned call is refused. The worker needs `PUBLIC_API_URL` to ask Twilio for delivery reports.

## 30. Phone calls with customers

Calls use the same Twilio number as texts (section 29). When calls are on, a call to the number plays the workspace's greeting and rings whoever is on call now on the chosen rotas, all at once, at the phone numbers they have confirmed. Whoever answers first hears who is calling. If nobody answers, the caller can leave a voicemail of up to three minutes. Every call is written on the caller's request: their open request if they have one, otherwise a new one.

**Messages.** A call is a message from the customer with `channel: "phone"`, for example "Phone call, answered by Tunde (2:05).", "Missed call. Left a voicemail (0:42)." or "Missed call. Nobody answered and no message was left." Show it with a "phone" label. The AI agent doesn't answer calls. Written replies on a request that started as a call go by text when SMS can reach the customer (section 27, `next: "sms"`), otherwise by email.

**On a request:**

```http
GET /v1/agent/tickets/:id/calls
```

```json
{
  "calls": [
    { "id": "uuid", "direction": "in", "status": "voicemail", "who": null, "duration_seconds": 42, "recording_seconds": 42, "has_recording": true, "created_at": "…" },
    { "id": "uuid", "direction": "out", "status": "answered", "who": "Tunde", "duration_seconds": 60, "recording_seconds": null, "has_recording": false, "created_at": "…" }
  ],
  "can_call": true,
  "why_not": null
}
```

- `status` is `ringing` (not over yet), `answered`, `voicemail`, `missed` or `failed` (calling back, and the team member's own phone wasn't answered).
- `GET /v1/agent/calls/:id/recording` returns a voicemail as `audio/mpeg` to anyone who can see the request. The sound stays in Twilio; we fetch it when it's played.
- `can_call` says whether you can call this customer back now. `why_not` explains when you can't: calls aren't on, the customer has no number, or your own confirmed phone number is missing.

```http
POST /v1/agent/tickets/:id/calls
```

Needs `requests.work`. Twilio rings **your own phone** first, then connects you to the customer, showing the workspace's number. It returns `{ call_id, ringing }`, where `ringing` is the number being rung. When it ends, a team-only note on the request says what happened, for example "Tunde called Ngozi back and spoke for 1:00."

**Settings** (`settings.manage`): `GET /v1/admin/voice` returns `{ available, enabled, greeting, schedule_ids, voicemail, schedules }`. `available` is false until SMS is connected. `PUT /v1/admin/voice` takes any of `enabled`, `greeting`, `schedule_ids` and `voicemail`. Switching calls on points the number's calls at `/v1/voice/:workspace/incoming` in Twilio for you. A setup with no rota and no voicemail is refused with `422 nobody_to_ring`.

Twilio calls `/v1/voice/:workspace/…` (`incoming`, `whisper`, `dialed`, `voicemail`, `status`, `bridge`, `bridged`), signed with the auth token. We answer with TwiML.

## 31. Not available yet

So nobody builds against something that is not there:

- **Calls with customers.** A call is for the team; a customer cannot be invited from a request yet.
