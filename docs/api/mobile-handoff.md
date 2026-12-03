# LogaRelay mobile: everything new to build

Everything below is live on staging. The full contracts are in `docs/api/agent-api.md`:

| Section | Topic |
|---|---|
| 23 | Customer ratings |
| 24 | The AI agent |
| 25 | WhatsApp |
| 26 | One customer across channels |
| 27 | Reply by |
| 28 | Messenger, Instagram and Telegram |
| 29 | SMS |
| 30 | Phone calls |

Nothing here needs a native module, except one optional extra in part 9 (opening the phone's dialer, which is built in). It's reading endpoints, drawing messages differently, and a few small actions.

**Not for the app** (web or customer help center only, don't build them):
- Settings endpoints: `/v1/admin/ratings`, `/v1/admin/ai-agent` (and `/try`), `/v1/admin/whatsapp`, `/v1/admin/social` (including `/meta`, `/telegram`, `/sms`), `/v1/admin/voice`.
- Every `/v1/portal/...` call.
- Every webhook: `/v1/whatsapp/...`, `/v1/meta/...`, `/v1/telegram/...`, `/v1/sms/...`, `/v1/voice/...`.

---

## 1. Messages: one rule for every channel

A message's `channel` now has many values. Draw each one like this:

| `channel` | Who | How to draw it |
|---|---|---|
| `portal`, `widget`, `api` | customer | as today |
| `email` | customer | as today, with the "by email" label |
| `whatsapp` | customer | label **"on WhatsApp"** |
| `messenger` | customer | label **"on Messenger"** |
| `instagram` | customer | label **"on Instagram"** |
| `telegram` | customer | label **"on Telegram"** |
| `sms` | customer | label **"by SMS"** |
| `phone` | customer (`author_type: "contact"`) | label **"phone"**. The body says what happened, e.g. "Missed call. Left a voicemail (0:42)." |
| `phone` | staff, internal | a team-only note about a call back, e.g. "Tunde called Ngozi back and spoke for 1:00." |
| `ai_agent` | system, public | a **reply**, not a grey system line. Name it "AI agent" (`author_name` is null) and add an "AI" badge. |
| `ai_agent` | system, internal | draw like any team-only note, authored "AI agent" |

- Photos and PDFs from any chat channel arrive as normal attachments.
- Voice notes, videos, stickers and locations arrive as a line of text that says what was sent. Just show the text.
- **Customers may have no email address** (WhatsApp, Telegram, SMS and phone customers). Make every customer name, email and phone field null-safe.
- Unknown `channel` values must not crash. Show the message with no label.

---

## 2. Customer ratings (section 23)

```http
GET /v1/agent/tickets/:id/rating
```

- Returns `{ rating: null }` or `{ rating: { score, label, comment, rated_at, asked_at, sent_at, agent: { id, name } | null, queue: { id, name } | null } }`.
- Labels: 5 Great, 4 Good, 3 Okay, 2 Bad, 1 Very bad.
- On a resolved request, show the score as a face or colour, the label, the comment, and "Counts for {agent} in {queue}". If the customer was asked but hasn't answered, show "Asked, no answer yet". Ratings are read-only.
- The `changed` stream event fires when the customer rates. Refetch then.
- **Reports** (`GET /v1/agent/reports`) now has `satisfaction`: `{ asked, answered, score, previous_score, response_rate, average, good, bad, by_score[], by_person[], by_queue[], recent[] }`.
  - `score` is the % of answers that were Good or Great; show it with its change against `previous_score`.
  - Any of these can be null: show "No ratings yet".
  - Tapping an entry in `recent` opens its request.

---

## 3. The AI agent (section 24)

- Its messages use channel `ai_agent` (see part 1).
- Only when a request has an `ai_agent` message, call:

```http
GET /v1/agent/tickets/:id/ai-agent
```

- Returns `{ handed_over_at, turns: [{ status, reason, sources: [{ title, url }], finished_at, reply_message_id }] }`.
- Labels for `status`: pending "About to answer", working "Answering", answered "Answered", resolved "Closed it as solved", handed_over "Handed to the team", failed "Could not answer".
- Show an "AI agent" section in the request details: each turn with its time, the reason when it handed over, and "Based on {article links}".
- A request it resolved has `resolution_reason` "Answered by the AI agent".
- **Reports** has `ai_agent`: `{ requests, resolved, handed_over, answered_only, replies, rated, good, resolution_rate, rating_score }`.
  - Show requests it took part in, % resolved without a person, how many it handed over, and its rating.
  - The two rates can be null: show "—".
  - Hide the card when `requests` is 0.

---

## 4. One customer across channels (section 26)

The same person can now be linked or merged into one customer.

```http
GET /v1/agent/customers/:id
```

- `:id` is the request's `contact_id`.
- Returns:
  - `{ id, name, email, phone, requests, channels[], employee, accounts: [{ channel, handle }], recent_requests[], possible_matches[] }`
  - or `{ merged_into_id }` when this customer was merged into another; open that one instead.
- `channels` lists where they've written from: portal, widget, email, whatsapp, messenger, instagram, telegram, sms, phone, api.
- `accounts` are their Messenger, Instagram and Telegram accounts; `handle` is an @username when there is one.
- `possible_matches[].reason` is `email` (same email address: almost certainly them) or `name` (same name: perhaps).

In the request's Customer section, show:
- their phone number, if any
- their accounts
- "Has written by" chips for `channels`
- their other requests (tap to open)
- "May be the same person" with the matches

**Actions** (only when the person has `customers.manage`):
- `PATCH /v1/agent/customers/:id { email?, phone? }` adds or changes an email or WhatsApp/phone number. `null` removes one.
  - A phone number must include its country code; without it the answer is `422 phone_needs_country_code`.
  - `409 customer_exists` means another customer already has it. `error.details.other` describes them: offer "Merge them".
- `POST /v1/agent/customers/:id/merge { other_id }` moves everything of `other_id` into `:id`.
  - There is no undo, so confirm first and show both customers side by side.
  - It returns `{ moved_requests, customer }`.
- Put these behind a button that opens a screen, not an open form.

---

## 5. Reply by (sections 27–30)

A reply is still written with `POST /v1/agent/tickets/:id/messages`. Where it goes depends on the request:

```http
GET /v1/agent/tickets/:id/reply-by
```

Returns:

```json
{ "reply_by": null, "automatic": true, "next": "whatsapp", "note": null, "email": "…", "phone": "+234…",
  "whatsapp_window_ends_at": "…", "options": ["email", "whatsapp", "sms"], "accounts": [], "can_choose": true }
```

- **`next` is where the next reply will actually go:** `email`, `whatsapp`, `messenger`, `instagram`, `telegram`, `sms`, or `help_center` (meaning it can't be sent to them).
- Show `next` beside Send, for example:
  - "Sent to Ngozi on WhatsApp"
  - "Visible to Ngozi, who is notified by email"
  - "Visible in the help center only"
- The Send button says "Send on WhatsApp", "Send reply and email", and so on.
- **`note`:** when it isn't null, show it under the reply box. It explains, for example, that WhatsApp's 24-hour rule sends the reply as the template or by email, or that Messenger now sends it as a person's reply.
- **`can_choose`** is true when `options` has two or more channels. Then offer a small picker labelled "Reply by email" or "Reply on {Channel}". Choosing calls `PUT /v1/agent/tickets/:id/reply-by { "reply_by": "<channel>" | null }`, where null means automatic. Needs `requests.work`.
- Refetch reply-by when the request changes, after linking or merging a customer, and when the reply box opens.

---

## 6. WhatsApp (section 25)

```http
GET /v1/agent/tickets/:id/whatsapp
```

- Only call it when the request has a `whatsapp` message.
- Returns `{ whatsapp: false }` or `{ whatsapp: true, phone, connected, window_ends_at, window_open, template_set, replies: [{ message_id, kind, status, error, updated_at }] }`.
- Show a WhatsApp section:
  - the number, tappable to `https://wa.me/<digits>`
  - the 24-hour rule: "Replies go as written until {time}", or the template / "won't take a reply" text
  - the latest reply's status: Sent, Delivered, Read or Not delivered (with `error`)
- Delivered and Read don't come through the stream. Refetch when the request is opened or pulled to refresh.

---

## 7. Messenger, Instagram, Telegram (section 28)

- Nothing new to call: messages carry the channel labels (part 1), and the customer's accounts come from part 4.
- Rules to know, which the app shows through `next` and `note` in part 5:
  - Telegram takes replies at any time.
  - Messenger and Instagram take replies for 24 hours after the customer last wrote, then for up to 7 days as a person's reply. After that, replies go by email if possible.

---

## 8. SMS (section 29)

- Messages carry `channel: "sms"`.
- A texter is known by phone number (the same `phone` WhatsApp uses), so one number is one customer on both.
- `sms` appears in Reply by `options` when SMS is connected and the customer has a phone number.
- A text that Twilio later reports as undelivered shows on the message as a failed delivery, as for email.

---

## 9. Phone calls (section 30)

```http
GET /v1/agent/tickets/:id/calls
```

- Fetch this for customer requests. Show a "Phone calls" section when `calls` isn't empty or `can_call` is true.
- Returns `{ calls: [{ id, direction, status, who, duration_seconds, recording_seconds, has_recording, created_at }], can_call, why_not }`.
- `direction`: `in` (they called) or `out` (we called back).
- `status` lines:

| `direction` | `status` | Line |
|---|---|---|
| in | answered | "Answered by {who} (m:ss)" |
| in | voicemail | "Missed call, voicemail (m:ss)" |
| in | missed | "Missed call, no message" |
| in | ringing | "Calling now" |
| out | answered | "{who} called them back (m:ss)" |
| out | missed | "{who} called back; no answer" |
| out | failed | "{who} tried to call back; their own phone wasn't answered" |

**Voicemail:** when `has_recording` is true, play `GET /v1/agent/calls/:id/recording` (`audio/mpeg`, needs the staff session) with a play/pause control. Use the app's existing audio support. If there's none, open it in the browser or skip the player for now; don't add a native module just for this.

**Call the customer back:** `POST /v1/agent/tickets/:id/calls` (needs `requests.work`, and `can_call` true).
- The server rings **the staff member's own phone** first, then connects them to the customer.
- It returns `{ call_id, ringing }`. Show "Your phone ({ringing}) is ringing. Answer it to be connected."
- When `can_call` is false, show `why_not`. It explains what's missing, e.g. "Add and confirm your own phone number…".
- A call back ends as a team-only note on the request (part 1).

Optional: the phone number shown on a request may open the phone's own dialer (`tel:`) as an extra. The server-side call back above is the main action, because it shows the company number and is written on the request.

A request that started as a call gets written replies by text (`next: "sms"`) when SMS can reach the customer.

---

## Checklist

**Messages**
- [ ] Channel labels for whatsapp, messenger, instagram, telegram, sms and phone.
- [ ] `ai_agent` replies drawn as AI replies.
- [ ] Null-safe customer email, name and phone.

**Request sections**
- [ ] Customer: phone, accounts, channels, other requests, possible matches.
- [ ] Link email or phone, and merge, behind a button (needs `customers.manage`).
- [ ] Reply by: `next` text beside Send, `note`, and the picker when `can_choose`.
- [ ] WhatsApp: number, 24-hour window, latest reply status.
- [ ] Phone calls: list, voicemail player, Call the customer, `why_not`.
- [ ] AI agent: turns, reasons, sources.
- [ ] Rating on resolved requests.

**Reports**
- [ ] Satisfaction card.
- [ ] AI agent card.

**Tests**
- [ ] Message drawing for each channel, and each new request section.
