# LogaXP Support

A multi-company customer support platform whose tickets arrive with verified context. The product and release plan are in [BUILD_SPEC.md](BUILD_SPEC.md).

## Layout

| Path | What it is |
|---|---|
| `packages/db` | SQL migrations, the workspace-scoped transaction helper, job enqueueing |
| `apps/api` | HTTP API: server API for connected apps, agent desk API, seed script, isolation tests |
| `apps/worker` | Background worker: delivers notifications from the queue |
| `apps/web` | Agent desk and customer help center (React, Tailwind). The hostname decides which one loads |
| `landing` | Marketing site. A separate npm project, not part of the pnpm workspace |

## Run it locally

Needs Node 22+, pnpm and Docker.

```sh
cp .env.example .env
pnpm install
pnpm db:up        # PostgreSQL 16 on 127.0.0.1:54360
pnpm db:migrate
pnpm db:seed      # two workspaces: omoshow and demo-co
```

Then, in three terminals:

```sh
pnpm dev:api      # http://127.0.0.1:4300
pnpm dev:worker   # prints notification emails to its log
pnpm dev:web      # http://localhost:4301
```

Sign in at http://localhost:4301 with email `agent@omoshow.test` and the `SEED_STAFF_PASSWORD` value from `.env`. Nobody types a workspace name: someone in one workspace goes straight in, and someone in several picks from a list after their password checks out. "Email me a sign-in link" signs in without a password; with `pnpm dev:worker` running, the link is printed to the worker's log. Sign in as `admin@omoshow.test` to see Settings and the erase control.

Sign-in and registration use the home page's look (white, lime, Geist) through the `.auth-theme` class in `apps/web/src/index.css`, and its name and mark through `apps/web/src/lib/brand.tsx`. The agent desk and help center keep their own palette.

Create a ticket the way a connected app's backend would:

```sh
curl -X POST http://127.0.0.1:4300/v1/tickets \
  -H "Authorization: Bearer $SEED_OMOSHOW_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{
    "customer": { "external_user_id": "omo-user-2001", "email": "kofi@example.com", "name": "Kofi" },
    "subject": "Cannot download my ticket",
    "body": "The download button does nothing.",
    "context": { "booking_reference": "OMS-50001", "event_name": "Harbour Jazz Night", "payment_status": "captured", "app_version": "3.4.1" }
  }'
```

## Register a new company

Go to http://localhost:4301/signup and answer the six questions. With `pnpm dev:worker` running, the verification email is printed to the worker's log; open its link to choose the workspace address and password. You land in the new workspace, signed in as its administrator.

Set `TERMS_URL` and `PRIVACY_URL` in `.env` once those documents exist, and the form will ask for agreement and record it. While they are empty, no agreement is claimed.

## Try the customer side

Each workspace's help center lives on its own hostname: `http://omoshow.help.localhost:4301`.

```sh
pnpm portal:link
```

This plays the part of Omoshow's backend. It signs a five-minute identity token for a customer, with a verified booking attached, and prints the link Omoshow's "Get help with this booking" button would open. Open it, send a request, then answer it from the agent desk. With `pnpm dev:worker` running, the notification email is printed to the worker's log and contains a one-time link that signs the customer back in to that request.

A customer without a link can go to the help center, enter their email, and get a sign-in link the same way.

To reply by email the way a customer would, play the part of the email provider:

```sh
pnpm email:reply -- --ref OMO-AB123 --text "Thanks, that worked."
```

Attachments need `pnpm dev:worker` running, because a file cannot be opened until the worker has scanned it.

## Try the employee desk

Release 3b (BUILD_SPEC.md section 17). One workspace, two desks: Customer Support and Employee Support, each with its own portal, queues and requests.

1. Sign in as an administrator, open Settings, Services, and turn the employee desk on. It starts with three services: one that needs approval, one problem report and one confidential.
2. Under Employees, add a manager and then someone who reports to them. Under People, give the employee desk to the staff who will work it, and name them on services.
3. The employee portal is at `http://<workspace>.team.localhost:4301`. Employees sign in with a link sent to their work email. With no worker running, print one: `pnpm --filter @logaxp/db exec tsx src/devPortalLink.ts omoshow tunde@omoshow.test`.
4. Ask for a laptop as the employee, approve it as the manager, then switch to Employees in the desk's sidebar and tick off the steps.

Who sees what is decided by the database, not by each query (`packages/db/migrations/0016_two_desks.sql`): every request carries its desk and, for staff, the person asking, and row-level security hides the rest. A customer-desk agent cannot reach an employee request by inbox, search, link, attachment, notification or AI. An employee request is seen by the staff named on its service and by administrators who have the employee desk; a confidential one only by the named staff, administrators included. The approver sees who is asking, for what, and the form's answers: not the conversation. Webhooks and the server API are customer desk only, and a workspace export leaves confidential cases out. `apps/api/test/two-desks.test.ts` is the release gate.

Three things keep the employee desk moving (`apps/api/test/employee-extras.test.ts`):

- **Importing a list.** Settings, Employees, "Import a list": paste rows from a spreadsheet or choose a CSV file with name, work email, department and the manager's email. The page shows what it understood first. The server takes the whole list or none of it, naming each wrong line; someone already listed is brought up to date, matched by email. Up to 5,000 at a time, in a couple of seconds, and nobody is emailed.
- **Handing approvals to a colleague.** In the employee portal, "Going away?" sends a person's approvals to a colleague until the end of a day they choose; an administrator can set the same from the employee's details. What is already waiting moves too, the colleague is told whose decision it is, and nobody approves their own request through a stand-in. Taking it back moves nothing that has already been handed over.
- **Reminders.** An approval nobody has answered is chased by email once a day, three times, each noted in the request's history. After that it is left for the team to follow up.

Not built yet for the employee desk: importing from a directory, single sign-on for employees, and per-desk knowledge and reports.

## Antivirus scanning

Every uploaded file is scanned by ClamAV before anyone can download it. `pnpm scanner:up` starts ClamAV locally (`docker-compose.yml`): the image runs `clamd`, which the worker sends files to, and `freshclam`, which fetches new virus signatures by itself, 24 times a day, into a volume that survives restarts. The worker's first log line names the engine and signature version it is using.

The rule is in `apps/worker/src/clamav.ts` and `scanAttachment.ts`: a file is released only when ClamAV itself answered that it is clean. While a scan is pending, and whenever the scanner or the file store cannot be reached, times out, or answers with an error, the file stays `pending`, which nothing can download, and the queue tries again with a growing wait (up to 25 times over about three days). An infected file is marked `quarantined`, refused for download, and its bytes are deleted from storage; if the worker stops between those two steps, the retry finishes the deletion.

Settings: `CLAMAV_HOST`, `CLAMAV_PORT`, `CLAMAV_TIMEOUT_SECONDS`. `ATTACHMENT_SCANNER=standin` skips ClamAV for local development only and is refused when `NODE_ENV=production`. ClamAV must accept streams at least as large as the biggest upload (10 MB; its default is 100 MB).

The worker also runs as a container, as it would when deployed: `docker compose --profile worker up -d --build worker` (`docker/worker.Dockerfile`; no `.env` or secret is copied into the image). Run that or `pnpm --filter @logaxp/worker start`, not both. On a Windows machine with desktop antivirus, use the container: the desktop product blocks the worker from fetching an infected file to scan it, so such a file stays pending instead of being quarantined. It is never released either way.

`apps/api/test/clamav.test.ts` covers the protocol, the blocked-until-verdict rule and retries, and, when a ClamAV is running, a clean file and the EICAR test file against the real engine.

## Service targets (SLAs)

Release 4, part one. A workspace says when it works (Settings, Service targets: a time zone, hours for each weekday, holidays) and what it holds itself to: a reply target and, optionally, a resolution target. Targets count only working time, so a request sent on Friday night is due on Monday morning, not already late. With no hours set, every hour counts, which is how every workspace behaved before.

- The reply clock starts when the customer writes and starts again each time they write.
- The resolution clock runs from arrival to resolved. It stops while the team is waiting for the customer and carries on, with the working time that was left, when they answer. A reopened request gets a fresh target.
- The worker checks every minute for a missed target, stamps the request with when it was due, and writes `sla.response_breached` or `sla.resolution_breached` into the request's history, once. Reports will be built from those events, so a number can be traced to the requests behind it.
- Changing the settings applies to requests from then on. A due time already set is not moved.

The arithmetic is two database functions, `add_business_minutes` and `business_minutes_between` (`packages/db/migrations/0017_business_hours_sla.sql`), used by every path that sets a due time. `apps/api/test/sla.test.ts` covers weekends, holidays, a lunch break, a clock change, pausing and resuming, and breach recording.

**By queue and by priority.** A request has a priority (low, normal, high, urgent; normal unless the connected application sends `priority` or an agent changes it in the conversation). Under Settings, Service targets, "Targets of their own" gives one priority or one queue its own reply and resolution targets. A request follows its priority's target if there is one, then its queue's, then the workspace's (`sla_target_for`). Raising a priority or moving to a quicker queue brings the due times forward from that moment, by a trigger on `tickets`, so every path that changes either is covered; nothing pushes a due time back. A rule with no resolution target means none for those requests when they arrive.

**Warning before a reply is due.** A workspace can ask to be warned 15 minutes to 2 hours ahead. The worker notes it in the request's history once for each due time and emails the request's owner, unless they turned that off under Preferences or have answered by then. A request nobody owns is only noted. The warning counts clock time, not working time.

Tested in `apps/api/test/sla-rules.test.ts`. Not built: one target for a queue and a priority together, setting priority from an automation rule, and priority in webhook payloads.

## Reports

Release 4, part two. Everyone on a desk has **Reports** in the sidebar, for the last 7, 30 or 90 days, in whole days in the workspace's time zone. A report covers the desk its reader is working in and only the requests they could open.

- Counts (received, resolved, reopened, missed targets) are counted from `ticket_events`, the append-only history. Each one opens to the list of requests behind it.
- Times (first reply, resolution) are medians in working time, by the same functions that set the due times. A first reply is on time unless the history holds a missed first-reply target for that request.
- Breakdowns: by application (or service, on the employee desk), topic, queue, resolution reason and person.
- **Requests per 1,000 transactions.** A connected application can say how busy it was with `PUT /v1/transactions` and a body of `{ "day": "2026-11-29", "count": 18240 }`, using its API key. Sending a day again replaces it. Only days it reported are counted, on both sides, and sandbox and production are kept apart.

- **Customer ratings.** Half an hour after a request is resolved (if it still is), its customer gets one email: *How did we do?*, with a link for each of Very bad, Bad, Okay, Good and Great. One click records the answer on a help center page that needs no sign-in, which then offers a comment box. A signed-in customer can also rate from the request itself, and can change their answer for 30 days. The rating shows on the request ("Counts for Tunde in Payments": whoever had it, in its queue, when it was resolved). In Reports, the score is the share of answers that were Good or Great, with the spread of answers, results by person and queue, and what customers wrote. Settings, **Customer ratings**, turns the emails off. Only a hash of each link's token is kept. Retention and erasure remove the comment and keep the score. Migration `0058_customer_ratings.sql`.

API: `GET /v1/agent/reports?days=30` (or `from` and `to` dates, at most a year) and `GET /v1/agent/reports/requests?metric=received`. Missed targets are recorded from the day service targets shipped; earlier requests have none in their history.

## AI agent

Settings, **AI agent**. When it is on, a customer's new message (help center, widget, email or API) is answered a few seconds later, from the workspace's **published articles** only. It **answers** with an article behind it (an answer with no real source becomes a hand-over), **resolves** when the customer says it is sorted, or **hands over**: it tells the customer a person will reply and leaves the team a note with the reason and a summary. Refunds, changes to accounts, complaints and anything unclear always go to a person. It steps back for good once someone on the team replies, takes the request, or it has handed over, and it sends at most a set number of replies on one request. Each reply carries its name and a line saying it is an AI assistant. Questions no article answers go into Knowledge as articles to write, and Reports shows how many requests it resolved on its own and how those were rated.

It runs in the **API** process: a database trigger queues a turn when a customer writes, `pg_notify('ai_agent')` wakes the loop, and a 15-second timer catches anything missed. Turns survive a restart, and a failed AI call is tried again twice before the request is handed over quietly. The server needs an AI provider key in the API's environment (`ANTHROPIC_API_KEY`, or `OPENAI_API_KEY` with `OPENAI_MODEL`); the workspace's own AI assistance switch must be on. Settings has **Try a question** to see what it would say, with nothing sent. Migration `0059_ai_agent.sql`.

## WhatsApp with customers

Settings, **WhatsApp**. The company connects its own WhatsApp Business number from Meta's WhatsApp Cloud API: the phone number ID, a permanent access token (a system user's) and the app secret. These are checked with WhatsApp before they are saved, and kept encrypted. Settings then shows the callback URL and verify token to enter in the Meta app, which is subscribed to the `messages` field.

A message from a number not seen before makes a customer with that number and their WhatsApp name. Each message joins the customer's latest WhatsApp request while it can still be answered, or the request they swiped to reply to; otherwise it starts a new request. Photos and PDFs come in as files. Replies from the desk, the AI agent and automations go back on WhatsApp (in the worker, with the same notification as an email). For 24 hours after the customer last wrote, a reply goes as written. After that WhatsApp accepts only a template Meta has approved; the workspace names one with a single variable, which carries the reply. With no template, the reply is emailed if there is an address, and otherwise marked as not delivered on the request. On a request, the **WhatsApp** panel shows the number, how long replies can go as written, and whether the latest reply was delivered or read. Migration `0060_whatsapp_customers.sql`.

## One customer across channels

On a request, the **Customer** panel shows every channel the customer has written from, their other requests, and anyone who may be the same person (the same email address, or the same name). People who manage customers can **Link email or WhatsApp** to give the customer their other address, or merge two customers who are the same person. A merge moves every request, message, file, rating, WhatsApp record and help-center sign-in to the customer kept. The other is left only as a pointer to it, with no address of its own. After that, a WhatsApp message from the number and a help-center sign-in with the email both reach the one customer. Migration `0063_linked_customers.sql`.

A customer with both an email address and a WhatsApp number can be answered on either. A request is answered where it came from, and the reply box offers **Reply by email** or **Reply on WhatsApp** to change that for the request. Beside Send it says where the reply will actually go, including when WhatsApp's 24-hour rule sends it as the template or by email instead. Migration `0064_reply_channel.sql`.

## Messenger, Instagram and Telegram with customers

Settings, **Messenger, Instagram, Telegram**.
- **Messenger and Instagram:** the company connects its Facebook Page in its own Meta app, with the Page ID, a long-lived page access token and the app secret. The Instagram professional account linked to the page comes with it, and either channel can be switched off. Settings shows the callback URL and verify token to enter under Webhooks for the Page and Instagram objects.
- **Telegram:** the company connects its own bot with the token from @BotFather, and we register our webhook with Telegram, with a secret.

Each customer message becomes a request, or joins the customer's latest request on that channel. The customer is known by the channel's own ID (kept in `channel_identities`, carried along by a merge). Replies go back on the same channel from the worker. Telegram takes them at any time. Messenger and Instagram take them for 24 hours after the customer last wrote, then for up to seven days as a person's reply (Meta's human agent tag), and after that the reply is emailed where possible. **Reply by** offers every channel the customer can be reached on. Migration `0065_social_channels.sql`.

**SMS** is in the same settings page. The company connects its own Twilio number that can receive texts (account SID, auth token, number). We check the number with Twilio and point its incoming texts at `/v1/sms/<workspace>/inbound`; Twilio signs each request with the auth token. A texter is known by their phone number, the same field WhatsApp uses, so one number is one customer on both. Replies go back by text at any time. Twilio's delivery reports mark a failed text on the request; the worker needs `PUBLIC_API_URL` to ask for them. Migration `0066_sms_customers.sql`.

**Phone calls** use the same Twilio number (**Set up calls** under SMS).
- **Incoming:** a call plays the greeting and rings whoever is on call now on the chosen rotas, at the numbers they have confirmed. The person who answers hears who is calling.
- **Voicemail:** if nobody answers, the caller can leave a voicemail. It plays from the request; the sound stays in Twilio and is fetched when played.
- **On the request:** every call is written on the caller's open request, or a new one, as a message on the `phone` channel. Written replies go by text where possible, and the AI agent stays out.
- **Calling back:** **Call the customer** on a request rings the team member's own phone first, then connects them, and leaves a team-only note.

Migration `0067_phone_calls.sql`.

## Knowledge base

Release 4, part three. Everyone on a desk has **Knowledge** in the sidebar: write an article, preview it, publish it. Each desk has its own articles, kept apart by the same row rule as its requests, so customers never see what was written for employees.

- An article is a draft, seen only by the team, until it is published. Anyone on the desk can write, publish and unpublish; only an administrator can delete. Its address is set when it is created and survives a rename.
- Articles are plain text with a little structure (`## heading`, `- point`, `1. step`, `**bold**`, links). They are shown as elements, never as HTML.
- In the help center and the employee portal, a signed-in reader gets **Find an answer** (browse and search), and in the help center matching articles are suggested while they type what a request is about. An article ends with "Did this help?"; reads and answers show beside each article for the team.
- In a reply, **Link an article** adds a published article's title and address.

API: `/v1/agent/articles` (list with `?q=`, create, `PATCH`, `DELETE`) and `/v1/portal/articles` (list or search, read by slug, `POST .../feedback`). Articles are not public: reading one takes a portal sign-in.

## AI drafts grounded in articles

Release 4, part four. When an agent asks for an AI draft, the three published articles of that desk closest to what the customer asked go into the prompt, each with its address in the portal. Drafts and other workspaces' or the other desk's articles never do.

- The model is told to answer from an article when one covers the question, not to contradict one, and not to stretch one over a question it does not address.
- It ends its answer with two lines, `SOURCES:` and `GAP:`. The server reads them and takes them out before the agent sees the draft, so they cannot be sent. Under the draft the agent sees **Based on** with links to the articles used.
- A question no article answers is saved as a **Question without an article** and listed at the top of Knowledge, with the request it came from, **Write it** and **Dismiss**. One entry for each request.
- As before, a draft is only text in the reply box. Nothing is sent until the agent presses Send, and the agent should check any claim the draft makes.

## Incidents

Release 4, part five. When one fault reaches many people, the team opens an incident (**Incidents** in the sidebar), links each request about it from the request's **Incident** panel, and writes an update once.

- An update **to customers** is posted to every linked request that is still open, as an ordinary reply with its usual email, all in one transaction: everyone is told or nobody is. A **team only** update stays on the incident.
- An update can change the incident's status: investigating, cause found, fix in place, resolved. Resolving can also resolve the linked requests that are still open, with the reason "Incident resolved: <title>".
- A request is linked to one incident at a time, and each link and unlink is written to its history (`incident.linked`, `incident.unlinked`). A resolved incident takes no new requests.
- In the help center and the employee portal, a linked request shows "Part of a known issue" with the incident's title and where it stands. The team's summary is never shown.
- An incident belongs to one desk, and a link is seen only by someone who can see the request.

API: `/v1/agent/incidents` (list, create), `/v1/agent/incidents/:id`, `POST .../updates`, and `PUT`/`DELETE .../tickets/:ticketId`.

## Customer organizations

Release 4, part six. **Customers** in the sidebar (customer desk only) lists the companies your customers belong to, each with its people, its requests and team-only notes.

- A person is in at most one organization. A new request is filed under its sender's: first the company the connected application names (`customer.organization: { "external_id": "cust_77", "name": "Initech" }` on `POST /v1/tickets`), then the one they are already in, then the one that lists their email domain.
- Listing a domain also places people who wrote in before it was listed, and their requests. Domains anyone can have an address at (gmail.com and the like) are refused, and a domain stands for one organization.
- On a request, the **Organization** panel shows the company, how many other requests it has open and the team's notes, and lets an agent set or change it. Moving a person moves all their requests.
- Reports gain **By organization**. Deleting an organization (administrators only) keeps its people and requests.

API: `/v1/agent/organizations` (list with `?q=`, create, `PATCH`, `DELETE`) and `PUT /v1/agent/contacts/:id/organization`.

The help center's home no longer holds an open form: **Start a request** is a button that opens the form on its own page (`/new`), with a way back. A customer sent from your application with request details lands on that page directly.

## Automation rules

Release 4, part seven. Under Settings, **Automation**, an administrator writes rules for the desk they are working in: "when this happens, if these are true, do that".

- **When:** a request arrives, the customer replies, or the team has waited a number of hours for the customer.
- **Only if** (all that are filled in must hold): the topic, the application, the organization, the queue, or words in the subject or the customer's latest message.
- **Then** (up to five steps, in order): move to a queue, assign to a person, add a team-only note, send a reply, resolve.
- **Test mode.** A new rule starts in testing: it records each request it would have acted on and changes nothing. Its page lists them.
- **Loop protection, always on.** A rule acts on the same request at most once an hour, and a request is acted on by rules at most ten times a day. A run stopped for either reason is recorded and counted on the rule. So an automatic reply answered by a customer's auto-responder stops after one exchange.
- What a rule does is the system's doing: its messages are signed "Automation", its events carry the actor `system`, and each run is written to the request's history (`automation.applied`). An automatic reply does not count as the team's reply: the request still waits on the team and its reply clock keeps running.
- A step that can no longer be done (a deleted queue, a person who left) is skipped and the reason recorded; the other steps still happen.

The engine is in `packages/db/src/automation.ts` because two processes run it: the API, in the same transaction as the event, and the worker, every five minutes, for the waiting rules. A waiting rule acts once on each wait.

## Audit log

Release 5, part one. Under Settings, **Audit log**, an administrator reads who changed what in the workspace and when: sign-ins, people and roles, credentials, data exports and erasures, and every setting. It covers the whole workspace, whichever desk they are working in.

- It can be narrowed by period, kind of change and person, and downloaded as CSV (`GET /v1/admin/audit/export`, oldest first, times in UTC, at most 100,000 entries a file). Downloading it is itself recorded, as `audit.exported`.
- Nobody can edit it. The application's database role may add entries and nothing else; the tests try to update, delete and truncate it and are refused.
- In the CSV, a value that a spreadsheet would run as a formula is written as text.

## Retention

Release 5, part two. Under Settings, **Retention**, an administrator says how long closed requests are kept: always (the default), or from six months to seven years. It is one setting for the whole workspace.

- Once a request has been closed, and untouched, for longer than the period, its content is removed for good: every message, every file (from storage too), the verified details, the original of any email, and the subject line. The request's row and history stay, so counts and reports remain correct, exactly as when one customer is erased. Open requests are never touched, however old.
- A customer whose every request has been removed is forgotten too: name, email address and sign-ins. Employees are not.
- Before saving, the page says how many requests the period would remove. A saved period waits 24 hours before it removes anything, so a mistake can be put right. Saving the same period again does not restart the wait.
- The worker checks every hour (`apply_retention`), in batches. Each change of the setting (`retention.updated`) and each removal (`retention.applied`, with counts and no names) is written to the audit log, which is itself kept.

## Roles and permissions

Release 5, part three. What a person may do is a list of named permissions (`apps/api/src/lib/permissions.ts`), and every route that changes something names the one it needs.

- **Administrator** holds all of them. **Agent** holds the everyday ones: work on requests, write articles, manage incidents, manage organizations, see reports. Both behave exactly as before.
- Under Settings, **Roles**, an administrator adds custom roles and gives them to agents under **People**. A custom role holds exactly what is ticked, so it can be less than an agent (read-only) or more (an agent who also manages desk settings, integrations, billing, data, or reads the audit log).
- Everyone can read the requests, articles, incidents and organizations of the desks they work, whatever their role. Which desks a person works is separate from their role.
- Managing people and roles is for administrators only and is not a permission, so nobody can give themselves more than they were given.
- Permissions are read on every request: a changed role applies at once. Each change to a role, and each time a person is given one, is written to the audit log.
- The desk hides or disables what a role does not allow; the server refuses it either way, with `403 permission_required`.

Not yet: choosing a custom role when inviting someone (give it after they join).

## Single sign-on

Release 5, part four. Under Settings, **Single sign-on**, an administrator connects the workspace to its own identity provider by OpenID Connect (Google Workspace, Microsoft Entra, Okta and others): the issuer address, a client ID and secret, and the email domains whose people may sign in. Saving asks the provider to answer first.

- **Signing in.** "Use single sign-on" on the sign-in page, or the workspace's own address (`/v1/staff/sso/start?workspace=<slug>`), sends the browser to the provider and back to `/v1/staff/sso/callback`. It is the authorization-code flow with PKCE; the client secret never passes through the browser and is stored encrypted and never returned by the API.
- **What is checked.** The ID token must be signed by a key the provider publishes, name this issuer and this client, be unexpired and carry the nonce this sign-in started with. The email must be verified and at one of the connection's domains, which the database checks again. A sign-in can come back once, within ten minutes.
- **Adding people.** Someone the provider vouches for who is not on the team yet is added as an agent when they first sign in, with the role the connection names, or turned away if that is switched off. Someone removed from the team stays removed.
- **Requiring it.** Agents then cannot use a password or an emailed link. Administrators still can, so a problem at the provider cannot lock a workspace out of its own settings.
- The provider's addresses must be public https, by the same rule as webhooks. `WEB_ORIGIN` must be the address people reach the desk at, since the redirect address is built from it.
- **From the native app.** The app opens the same sign-in in the phone's browser with `app_return=logarelay://…` and the hash of a secret it keeps (PKCE). It is sent back with a one-time code, good for two minutes and once, which it trades with its secret for a token (`POST /v1/staff/app-sessions/sso`). A session token never travels in an address. Only the app's own `logarelay://` addresses are accepted (and Expo's `exp://` outside production). Migration `0056_app_sign_in.sql`.
- **Tokens for the app.** The app signs in with `POST /v1/staff/app-sessions` (password), `/link` (emailed link) or `/sso`, and gets a token to send as `Authorization: Bearer lxp_st_…` instead of a cookie. It lasts thirty days; `DELETE /v1/staff/app-sessions` ends it.

Tested against a stand-in provider (`apps/api/test/sso.test.ts`); not yet tried against a real one.

**SAML 2.0.** A connection is OpenID Connect or SAML, chosen on the same settings page; everything else about it (domains, adding people, requiring it) is the same. For SAML the administrator gives the provider this workspace's reply address (`/v1/staff/sso/saml/<slug>/acs`) and name (entity ID, `/v1/staff/sso/saml/<slug>`, which also serves the metadata), and pastes back the provider's sign-in address, its own name and its signing certificate. Nothing secret is stored.

- Checking the signed XML is done by `@node-saml/node-saml`, not by code written here. What this application asks of it is in `apps/api/src/services/saml.ts`: the assertion must be signed with the certificate given, come from the provider named, be addressed to this workspace, be in date, answer a request this server made in the last ten minutes, and be used once.
- A sign-in started at the provider (with no request from here) is refused. People start from the sign-in page or the workspace's sign-in address.
- What a sign-in must remember between the request and the answer is kept in the database (`saml_cache`), so it survives a restart and works across more than one server.
- The settings page shows when the provider's certificate runs out, in red in its last thirty days.

Tested in `apps/api/test/saml.test.ts` with a stand-in provider that signs real assertions: a good one signs in; one signed by another key, unsigned, altered, wrapped around a second assertion, from another provider, for another workspace, out of date, unsolicited or replayed does not. Not yet tried against a real provider. Not built: encrypted assertions, signed requests, single logout, and a second certificate held ready for a provider's key change.

## Directory sync (SCIM)

Under Settings, **Directory sync**, an administrator turns it on and is shown a token once. The company's identity provider is given that token and the SCIM address (`<WEB_ORIGIN>/v1/scim/v2`), and from then on keeps the team in step with its directory.

- **What it does.** `POST /Users` adds someone as an agent (with the role single sign-on gives newcomers, if one is set). `PATCH` or `PUT` with `active: false`, or `DELETE`, removes them: they are signed out at once and taken off their queues, and what they wrote is kept. `active: true` restores them. It can rename people and find them by `userName eq "…"` or `externalId eq "…"`. Both the Okta and the Microsoft Entra ways of writing a patch are read.
- **What it cannot do.** Make an administrator, remove the workspace's last one, change an email address, or see anything of another workspace: the token alone says which workspace a call is for, and only its hash is stored. Roles, desks and queues are still set in the workspace; there are no SCIM groups.
- Making a new token stops the old one at once. Turning it off leaves everyone on the team. Every change is in the audit log as made by "directory sync".

Tested in `apps/api/test/scim.test.ts` by calling the endpoints as a provider would; not yet connected to a real provider. Not built: groups, and syncing employees of the employee desk.

## Custom domains

Release 5, part seven. Under Settings, **Custom domain**, a workspace can serve its customer help center on a name of its own, such as `help.acme.com`, beside the address it was given. Open to anyone whose role may manage settings.

- **A name is only a claim until it is proven.** Saving a name gives the workspace a value to publish as a TXT record at `_logasupport.<name>`. "Check now" reads that record over DNS, and nothing is served on the name until the exact value is found. The page says what the last check found.
- **One name, one workspace.** Two workspaces may claim the same name; only the first to prove it holds it, and the second is refused. Changing the name starts again unproven; removing it gives the name up at once.
- **Once proven**, the API treats a request arriving on that host as that workspace's customer help center (`resolve_workspace_by_domain`), and links to the help center use it: sign-in and notification emails, article links in AI drafts, and the links in the desk. The session cookie is host-only, so someone signed in at the given address signs in again on the new one. The employee portal keeps its own address.
- **The web app** cannot tell a workspace's own domain from any other address, so on a name that is not plainly one of ours it asks the API once per tab (`apps/web/src/surface.ts`). Set `VITE_APP_HOST` to the desk's own hostname when building for production to spare the desk that question.
- Names that belong to this service (anything under `PORTAL_BASE_DOMAIN`, `EMPLOYEE_PORTAL_BASE_DOMAIN`, the desk's and the file server's hosts) are refused. Adding, proving and removing a domain are in the audit log.

**What is left for the host.** This application proves who owns a name and answers for it. Getting the name's traffic here over https is the host's work and is not built: the CNAME the page asks for must point at something that accepts the name, and a certificate has to be issued for each one (for example on-demand TLS at the proxy, asking this API whether a name is known before issuing). The proxy must pass the original `Host` header through. Until that exists, a proven domain works only where traffic already arrives, as it does on one machine in development.

Tested in `apps/api/test/domains.test.ts` with a stand-in for DNS. The check has been run against real DNS only for a name with no record. The worker reads each proven domain's TXT record again every day (05:13). A missing record is a warning on the settings page first; after three days of it the domain stops serving, the audit log records it and the name is free for whoever does control it. DNS not answering changes nothing (`apps/api/test/upkeep.test.ts`). Not built: a custom domain for the employee portal.

## Company sending domains

The last piece of Release 3. Under Settings, **Email sending**, a workspace can have the email its customers and employees receive come from an address at its own domain, such as `support@acme.com`, instead of the address every workspace shares. Open to anyone whose role may manage settings.

- **A key for each workspace.** Saving an address makes a 2048-bit signing key (DKIM) for that workspace. The private half is stored encrypted with `SECRETS_KEY` and never leaves the server; the page shows the public half as one TXT record to publish at `<selector>._domainkey.<domain>`.
- **Used only once proven.** "Check now" reads that record over DNS. Until this workspace's own key is found there, email goes out as before. Two workspaces of one company can share a domain: each has its own key and record, so neither can sign as the other.
- **What changes when it is.** Replies to requests, sign-in links and approval requests go out with the company's address in From, signed by the worker with its key, which is what lets a receiving server accept the mail as the domain's own (DMARC passes on the signature). The envelope sender stays `MAIL_FROM`, so bounces still come back here, and Reply-To is still the request's own reply address, so replying by email works as before. The address needs no mailbox. Emails to the team (invitations, staff sign-in links, registration) keep the shared address.
- **Looked at again every day.** The worker re-reads each proven record at 04:43. If the key has gone, the address stops being used, the page says why, the audit log records it, and mail drops back to the shared address rather than go out with a signature that fails. DNS not answering changes nothing.
- Changing only the name before the `@` keeps the proof; a different domain starts again with a new key. If the address cannot be read when an email is due, the email still goes, from the shared address.

Tested in `apps/api/test/sending-domain.test.ts` with a stand-in for DNS: the message as it would go on the wire carries the company's From and a `DKIM-Signature` naming its domain and selector, and the signing key matches the published one. Not yet proven: delivery through a real email provider and a real receiving server's verdict on the signature, and a real DNS record being found. Some providers refuse a From address at a domain they have not themselves verified, which would need that provider's own domain setup as well. Not built: rotating a key without a gap, and receiving mail at the company's address.

## Channels, threads, mentions and Activity

Collaboration, phase 1. Staff can talk to each other outside a single request, and each person has one place for what needs them. The API contract for other clients (the mobile app in `apps/mobile`) is `docs/api/agent-api.md`, kept in step with the routes.

- **Channels** (Team, **Channels** in the desk). A channel is open to the whole team or private to its members. It has an owner, a topic, pins, unread counts and can be archived. Posts have threads one level deep. Its owner or an administrator can remove any post; the words are deleted, not hidden.
- **Threads on team-only notes.** A note on a request can answer another note. Customer replies and team notes stay visibly apart, and a note can never hang from a customer's message or the other way round.
- **Mentions.** Typing `@` in a note or a channel offers people and queues. A mention is stored as `@[Name](member:<id>)` or `@[Team](team:<id>)`, so a name that merely follows an `@` is never one. A queue can be mentioned as a whole unless it has more than fifty members. In a reply to a customer the markup is stripped and nobody is told.
- **Activity** (Team, **Activity**). Mentions, answers in conversations a person is part of, requests handed to them, and replies about to be late. A busy thread is one line that counts, not one line per reply. Read state is kept on the server, so it follows the person across devices. A mention on a request also sends an email unless turned off under Preferences.
- **Sharing a request in a channel.** From a request's details, "Discuss in a channel". The request shows where it is being discussed. Sharing never changes its owner or queue.
- **Global search.** Ctrl+K (⌘K on a Mac), or the search button in any sidebar or the phone's top bar, opens one search box over the page you are on. As you type it finds requests and what was said on them, channels, incidents, alerts, articles and files, and also teammates (opening a direct message), customers (at their newest request), organizations, and every page and settings section by name. Before you type it shows what you opened last. Only what you can open is found (`GET /v1/agent/quick-find`).
- **Directory** (Team, **Directory**). Who is on the team, what each person looks after, who works each queue, and each queue's escalation contact. Names and responsibilities, never email addresses.

**Access is decided at the record, not at the link.** A post holds only a pointer to a request. What a reader sees of it is worked out for that reader each time: someone who may not see the request gets a closed door, with no title, reference or customer. The same holds for Activity: a line stores no text, and if the person later loses access to the channel or the request, the line says so and shows nothing of it. A private channel does not exist for non-members at the database level (`0037_channels_activity.sql`).

**Asking for help does not move the request.** Mentioning a colleague, being answered, or sharing in a channel leaves the owner and queue as they were. Tests assert it.

- **Reactions.** Anyone who can read a post can react with an emoji: one of each per person, with who reacted shown on hover. Open desks see them as they happen.
- **Direct messages.** A private conversation between two people, or up to eight, outside any channel (`POST /v1/agent/direct`). The same people always come back to the same conversation; it is shown by the other people's names; nobody else can read it, administrators included. Everyone else in it is told of each message, as one Activity line that counts them ("Tunde sent you 3 messages"). It keeps its people: start a new one to include someone else, and mute it rather than leave.
- **Changing what a post points to.** Its author can point a post at another request or incident, or take the link away.
- **Calls, through Patvero.** Once Patvero is connected (Settings, **Video calls**, with a Patvero API key; it is checked with Patvero before it is kept, encrypted), **Start a call** in a channel, a direct message, an incident or a request asks Patvero for a room that starts now and invites everyone in the conversation by email. A card with **Join call** is left in the conversation (a team-only note on a request). A request's room is named by its reference only, so no customer's words leave. The call itself stays in Patvero. Migration `0057_video_calls.sql`.

Open desks hear of new posts, reactions and Activity over one server-sent event stream (`GET /v1/agent/stream`); there is no WebSocket. A mention in a channel also sends an email, unless the person has turned mention emails off, muted the channel, or has no address on file. Tested in `apps/api/test/collaboration.test.ts`.

## Connected apps, alerts and incident work

Collaboration, phase 2. A workspace can connect an application (Grafana, a warehouse system, its own backend) that posts into channels and raises alerts. All of it works inside LogaSupport; Slack is an optional extra destination.

- **Apps that post** (Settings, **Apps and alerts**). An administrator names the app, picks its picture and the channels it may post to, and is shown its secret once. Wherever the app speaks it carries its own name and an **App** badge. It can post to no channel it was not given.
- **Sending to it.** `POST /v1/app-events` with the secret as a Bearer token (or as the password of Basic authentication, or in `X-LogaSupport-Token`). Three shapes are understood: what Grafana and Alertmanager send (`{"alerts":[…]}`), a plain alert (`{"status":"firing","key":"…","title":"…"}`), and an application's own events (`{"event":"shipment.sync_failed","id":"…","fields":{…}}`). `{"text":"…"}` is a plain message.
- **Alert cards.** A monitoring alert is one conversation in its channel: a card with Firing or Resolved, title, severity, service, environment and time; the technical labels behind **Show details**; a link to the source. Teammates acknowledge it, discuss it in its thread, take it, or make an incident of it.
- **One event, one action.** An event is known by its key and acted on once, so a retry changes nothing. An alert is moved only by an event newer than the last one that moved it, so a firing event that arrives after its own recovery is written into the history as late and changes nothing. When trouble comes back it is the same alert, reopened, in the same conversation.
- **Rules** turn an application's own events into alerts: how many of which event, within how many minutes, counted separately for which fields, how serious, and what says it is over (an event, or a quiet time). The workspace sets all of it; nothing about a business is in the code. Examples (Grafana, retail fulfilment, software releases, internal IT, Omoshow) are optional templates.
- **Only what was asked for is kept.** An app can be limited to named events, and only the listed fields of an event are stored.
- **Alerts** (Team, **Alerts**). Firing, nobody on it, mine, resolved, silenced. Each alert shows what triggered it and its whole history. Giving it to someone puts a line in their Activity that leads to the same alert.
- **Escalation and planned work.** An alert nobody acknowledges in the set time is escalated, once, to a named person or the channel's queue escalation contact. During planned work alerts are kept and nobody is told; one still firing when the work ends is announced then.
- **Delivery history.** Every request an app sends is recorded with what became of it: accepted, already had, arrived late, ignored, silenced, rejected. What was sent is kept thirty days and can be looked at and sent again; sending again never repeats what was done. The secret can be rotated, the old one working for a day, or ended at once.
- **Incidents worked together.** An alert can be made an incident: a named lead, a channel of its own, a timeline of updates, decisions and what happened. Requests are linked as before and see the incident. Where an incident has a lead, only the lead (or an administrator) publishes to customers, and that is always its own explicit action.
- **Slack, optional** (Settings, **Slack**). The company makes its own Slack app and gives its bot token and signing secret, both kept encrypted. Routes say which alerts and incidents go to which Slack channel. An alert is sent once, with later changes as replies under it. The Acknowledge button and replies in the Slack thread come back as that staff member (matched by email address) and stay internal. Nothing that came from Slack is sent back, bots are not read, and requests, customers and notes are never sent.

Set `PUBLIC_API_URL` to the address the API is reached at from outside, so the settings pages show the right addresses to paste into Grafana and Slack. Migrations `0041_integrations_alerts.sql` and `0042_alert_upkeep.sql`. Tested in `apps/api/test/alerts.test.ts`, including the "Hoist Operator Alerts" scenario with Slack disconnected.

**Checked against a stand-in, not the real service:** Slack (sending, the button, thread replies) and Grafana's own sender. The Grafana payload format is the documented one; a real Grafana contact point has not been pointed at it yet.

## Search, views, reminders and explainable automation

Collaboration, phase 3. Finding things, keeping hold of them, and being able to trust what the rules did.

- **Search everything** (Team, **Search everything**). One box over requests, the replies and notes on them, channels, incidents, alerts, articles and file names. It matches inside words, shows the words around the match, and opens the exact note or post. It can be narrowed by kind, queue, author, state, connected app and date. Every query runs as the person searching, so what they cannot open they do not find: not as a result, not as a snippet, not in a count.
- **Saved views** (Team, **Views**). A filter over requests, alerts or incidents, kept for oneself or shared with the team, with chosen columns and order. A view holds no copy: opening it asks again, so a change made anywhere shows at once, and a shared view shows each person only what is theirs to see. "Whoever is looking" makes one shared view of "mine" each person's own.
- **Reminders** ("Remind me" on a request, a thread, an incident; "Later" on a line in Activity). One person's own, with a time or without. When it comes due it appears in their Activity. It never moves a request, changes its owner or touches when the team's reply is due; a test asserts the request is byte-for-byte unchanged.
- **Automation that can be explained** (Settings, **Automation**).
  - *Try it first*: a rule being written is held against the desk's last 300 requests. It says how many it would have acted on, shows some with the reason, and shows the nearest misses with what they lacked. Nothing is changed.
  - *Versions*: every save keeps the earlier rule. Going back makes an earlier version the newest; nothing is lost. Each run records which version ran.
  - *Why is this here?* (on any request): where it started, every move since and who or what made it, and for each rule that acted, the version that ran and each condition it met, in plain sentences.
- **Knowledge from discussions.** "Draft an article" on a thread, or on a request (the team's words only, never the customer's). The draft records where it came from and cannot be published until someone other than its drafter has reviewed it; changing the words after a review means it is read again. Every article now keeps what it said before each change.
- **AI catch-up** ("Catch me up" on a thread or an incident). The discussion is read as the person asking and sent to the model as that one discussion and nothing else. Every point must name the messages it rests on; the names are checked against what was sent, and a point that names none is shown as not backed by a message. A discussion that is not theirs to read is not sent anywhere.

Migration `0043_discovery_automation.sql`. Tested in `apps/api/test/discovery.test.ts`, including the internal IT scenario (a rule routes an access request to Identity; the decision is previewed, explained, and the request found by search and a shared view).

**Limits worth knowing.** Search is a substring match with trigram indexes on notes and channel posts, not a ranked full-text engine, and the contents of attached files are not searched (their names are). The dry run judges requests as they stand now, not as they stood when they arrived. AI catch-up has been tested against a stand-in model, not a real one. Automation still acts on requests only: rules triggered by alerts or incidents are not built.

**One loading sign.** `components/Loading.tsx` is used everywhere something is being fetched: the mark's three pieces light in turn. Three sizes (`page`, `block`, `inline`); still for anyone who asks for reduced motion.

## Notifications that reach people

Phase 1 of two. One thing that happens to a person is one line in their Activity, one notification, and one recorded outcome for each way it was sent or held back.

- **Push to a browser and to the mobile app.** A browser is reached through its maker's push service (the Web Push standard, encrypted here so only that browser can read it, with no third-party library); the mobile app through Expo. A person turns it on under **Notification preferences** in the desk, sees every device they can be reached on, removes any of them, and can send themselves a test.
- **No content leaves.** A notification says what happened and where ("Tunde mentioned you in #payments-help") and nothing of what was written, because it passes through Apple's, Google's or Mozilla's servers. Tests assert the words are in none of the push, the phone payload or the email.
- **Quiet when asked.** A pause for a while, quiet hours every day by the workspace's clock (past midnight too), and a choice of which kinds are worth a notification. An escalation still gets through unless the person says it should not. A channel can be set to everything, mentions only, or muted, from the channel's own header.
- **A record of every decision.** Sent, failed, held for quiet, or skipped and why, per route. `GET /v1/staff/notifications` is the person's own; nobody reads another's.
- **Opened is not delivered.** Opening a notification on any device marks the line in Activity read everywhere.
- **The badge, Acknowledge and Reply.** Every push carries the person's unread count, for the app icon's badge. A page about an alert nobody is on yet has an **Acknowledge** button that stops the escalation without opening anything. A teammate's words (a mention, a reply in a thread, a direct message, a mention in a team-only note) have a **Reply** box: the answer goes to the thread, the conversation or a team-only note, and never to a customer (`POST /v1/agent/activity/:id/reply`). In the browser where it offers a text box (Chrome), and on the phone once the app registers the categories.
- **One email per conversation.** A channel mention or direct message is emailed once while it is unread; more messages in the same conversation update the notification, not the inbox.
- **A digest by email**: counts of what is still unread and a link, at eight each morning or each Monday, never when nothing is waiting.
- **The open desk is told at once.** The server signals the desk when a person's Activity, a channel or an alert changes, over the one connection the inbox already held, so those screens no longer ask every few seconds. A signal carries no content; each desk then reads what it may see. Slow timers remain for a connection that has quietly gone.

Set up: `pnpm push:keys` prints `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`; put them in the environment of **both** the API and the worker, one pair per environment. Without them browser push is simply off and everything else works. `EXPO_ACCESS_TOKEN` is needed only if the Expo project has enhanced push security on.

Migration `0047_notifications.sql`. Code in `packages/db/src/push.ts` and `notify.ts`, `apps/api/src/routes/notifications.ts`, the worker's `notify_person` and `send_digests` jobs, and `apps/web/public/sw.js`. Tested in `apps/api/test/notifications.test.ts`. The contract for the mobile app is section 14 of `docs/api/agent-api.md`.

**Limits worth knowing.** Push has been tested against stand-ins for the push services, not delivered to a real browser or phone. Only what reaches Activity is pushed. A notification held for quiet is not sent later: it waits in Activity and in the digest. Email for a mention is not held by a pause.

## On call, paging and more ways to reach people

Phase 2 of two.

- **Rotas** (Settings, **On call**). People in an order, each on for so many days. Who is on call follows from that, so there is no table of shifts to go stale. Someone can cover for a while; afterwards the rota carries on. Anyone on the team can see who is on call (`GET /v1/agent/oncall`).
- **Chains.** "Page whoever is on call at once; if nobody has acknowledged in ten minutes, page the next person; then the next." A connected app is given a chain under Apps and alerts, in place of its single "escalate to". Each step pages once per firing, acknowledging stops it, an alert that comes back starts again, and a step with nobody on call says so in the alert instead of failing quietly. The worker takes steps once a minute, so "at once" means within a minute.
- **Text messages**, by SMS or WhatsApp, to a number its owner has proved is theirs with a code. A person chooses which kinds are texted (by default only pages). Nigerian numbers (+234) go by Termii when it is set up and the rest by Twilio; either stands in for the other. WhatsApp goes through Meta's Cloud API with a template Meta has approved.
- **Microsoft Teams** (Settings, **Notifications**). A Teams channel hears every page about an alert, with a link back. The webhook address is stored encrypted, never shown again and never written to the audit log.
- **What the workspace insists on.** Kinds nobody can turn off; escalations that always get through a pause or quiet hours; whether texts may be sent at all. Each person is shown what has been decided for them.
- **The record, for an administrator.** Every notification to every person, by each way it went or was held back, with the reason, and seven-day totals. It shows what happened and where, never what was written, and only to an administrator of that workspace.

Set up, all optional, the same values for the API and the worker:

| For | Variables |
|---|---|
| SMS by Twilio | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` or `TWILIO_MESSAGING_SERVICE_SID` |
| SMS by Termii | `TERMII_API_KEY`, `TERMII_SENDER_ID`; optionally `TERMII_BASE_URL`, `TERMII_CHANNEL` (`dnd` by default) |
| WhatsApp by Meta | `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`; optionally `WHATSAPP_TEMPLATE_LANGUAGE` (`en`) |

The WhatsApp template's body needs two blanks: `{{1}}` for what happened and `{{2}}` for the link, for example `{{1}} Open it: {{2}}`. Teams needs nothing on the server: an administrator pastes the webhook address.

Migration `0048_oncall_reach.sql`. Code in `packages/db/src/text.ts`, the paging block of `tendAlerts` in `packages/db/src/alerts.ts`, `apps/api/src/routes/oncall.ts`. Tested in `apps/api/test/oncall.test.ts`.

**Limits worth knowing.** Twilio, Termii, Meta and Teams have been tested against stand-ins, not the real services: send yourself a code and a test page before relying on them. Rotas turn at a fixed number of days; there are no weekday-and-weekend or follow-the-sun patterns. A chain does not repeat once its last step has paged. Only alerts from connected apps follow a chain; requests about to miss their target still escalate the old way. There is no voice call.

## Mobile home

The mobile app's first screen is the day at a glance, from one call (`GET /v1/agent/home`, `apps/api/src/routes/home.ts`, tested in `apps/api/test/home.test.ts`):

- a greeting with the date and how many things need the person;
- **On call**: "You're on call for Production until Monday 09:00", or who is;
- **Alerts on fire**: shown only when something is firing with nobody on it, with one-tap **Acknowledge**;
- **Three numbers**: assigned to me, due within the hour, waiting for an owner, each opening that list;
- **Needs you**: the most pressing request of mine, with how soon it is due, and a way to step through the rest;
- **For you**: the newest unread mentions, replies and handovers, each opening the exact thread;
- **Channels** with something unread, busiest first;
- **Up next** and **Needs an owner** (with **Take**), each row carrying a due chip coloured by urgency;
- a line saying why the phone is quiet, with **Resume**.

It refreshes on every live signal and on pull to refresh, shows the page's own shape while loading, and has a caught-up state. The screen is `apps/mobile/src/HomeScreen.tsx`.

**Limits worth knowing.** It has been checked in a browser preview with sample data and through the app's live test, not on a phone. No new native modules were added, so it can go out as an over-the-air update to the current build; that is also why there are no haptics, no swipe gestures and no icon library yet (each needs a new store build). The app is light only (`userInterfaceStyle: light`), so there is no dark mode.

## Calendar

Team, **Calendar**: the desk's own time in one place, and a place to act on it.

- **What it shows**, all from data the desk already has: replies and resolutions coming due (late ones in red, coloured by queue), your reminders, who is on call each day and who covers, who is away, closed hours and holidays, planned work from connected apps, incidents and alerts.
- **Views**: Week (the default), Day, Month and Agenda, in the workspace's time zone, weeks starting Monday. Filters by kind and by queue, and Only mine.
- **My day**: whether you are on call and until when, what is due on you today (late first), your reminders, and your next handover.
- **Acting from it**: open anything in a side sheet; hand a request to someone; move a reminder (In 1 hour, Tomorrow 09:00, Next Monday 09:00 or any time); add or remove cover on a rota. The same by dragging: a reminder onto another time, a request onto a person, a person onto a day's on-call lane.
- **Pressure line**: how many replies fall due each hour of the week, with the busiest hour named and closed hours shaded, so a crunch is seen before it happens.
- **Month heatmap**: past days tinted by volume and missed targets, coming days by what is already due.
- **Subscribe**: a private address for Google Calendar, Outlook or Apple Calendar with your own on-call turns and reminders, named by reference, never with what customers wrote. Replacing it stops the old one.

`GET /v1/agent/calendar`, `/v1/agent/calendar/history` and the feed are in `apps/api/src/routes/calendar.ts`, tested in `apps/api/test/calendar.test.ts`; the page is `apps/web/src/pages/Calendar.tsx` with its parts in `apps/web/src/components/calendar/`. Migration `0051_calendar_feed.sql`. The contract for the mobile app is section 18 of `docs/api/agent-api.md`.

**Limits worth knowing.** Away has an end date but no start, so someone away shows from today. The feed is read every few hours by the calendar apps, not instantly. Planned work has no page of its own to open. Meetings and team events are deliberately not part of it.

## Time zones for a spread-out team

The workspace keeps one clock for its work (Settings, **Service targets**): it decides working hours and when replies are due. Each person can keep their own under **Notification preferences, Your time zone**, or with **Show my time instead** on the calendar. Set, it is the clock their calendar is shown on (with **Your time / Desk time** to switch, and the desk's time beside each item), and the one their quiet hours and morning summary follow. The desk's working hours are moved across correctly: a Lagos desk open 09:00–17:00 shows as open until 10:00 in the morning for someone in Chicago. Migration `0052_personal_time_zone.sql`.

**Follow the sun** (Settings, **On call**). A rota can cover only certain hours of each day, on its own clock: a Lagos rota 08:00–20:00 Lagos time, a US rota 08:00–20:00 Chicago time. Outside those hours nobody on it is paged; cover still counts whenever it is set. A chain step can then page "whoever is on call now" across several rotas, trying them in order, so one chain reaches whichever team is awake. The rota list says when a rota is off hours and when it is back; the calendar shows each day's hours. Migration `0053_follow_the_sun.sql`.

## Site admin

For the people who run the platform, at `/ops`. It is switched on by setting `OPERATOR_ACCESS_KEY` (32 characters or more).

- **Operators are named people with roles.** Owner (everything), admin (workspaces, people, trials, money), support (look, un-stick, end sessions, support access), finance (money and trials), read-only. Each signs in with their own email and password, and everything they do is recorded under their name. The shared key still opens the console, as nobody in particular with every right: it is how the first operator is made and the way back in if every account is lost. Sign in with it once, add yourself under **Operators**, then use your own account.
- **Workspaces.** Every workspace with its plan, people, how busy it is and what it has set up. An operator can move the end of a trial, flag a workspace, keep a note about it, and suspend or reinstate it. Anything consequential asks for a reason, which is kept with the operator's name; trial changes and suspensions also appear in the workspace's own audit log.
- **Suspension.** A suspended workspace's team is signed out at once and cannot use the desk, and nothing new is accepted from its API keys or connected apps. Nothing is deleted. The demo cannot be suspended.
- **People.** Find anyone who works in a workspace by part of their email or name, see their workspaces, and end all their sessions (a lost laptop). It does not lock the account.
- **Money, growth, usage.** Monthly value by currency (never added across currencies), where every workspace stands, payments that need attention, registrations and new workspaces by day, what became of trials, the busiest and the quiet workspaces, and AI, connected apps, Slack and storage by workspace.
- **What an operator cannot see.** The console shows plans, counts and the names and emails of staff. It never shows a request, a customer or a note. Tests assert it.
- **Support access.** Looking inside a workspace needs that workspace's permission: one of its administrators turns it on under Settings, **Support access**, for one hour to three days, and can withdraw it at any moment. An operator then gives a reason and gets a read-only look of up to two hours, never past what was allowed. They see what an administrator sees, but not private channels or confidential employee requests, and can change nothing. The membership used is never a member of the team: it is in no list, takes no seat and cannot be signed in to. The workspace sees every look, with who and why, on that settings page and in its audit log.

Tested in `apps/api/test/site-admin.test.ts`.

- **Two-step sign-in for operators.** Each operator can add an authenticator app (any that makes six-digit time-based codes). Signing in then needs the password and a code; a code works once. Eight recovery codes are given when it is turned on, each good once, and an owner can reset an operator who has lost phone and codes. The secret is kept encrypted and the recovery codes as hashes. The platform key has no second step, so keep it somewhere only owners can reach.
- **Deleting a workspace.** An owner only, and only a workspace that is already suspended and is not paying. Its address must be typed to confirm, a reason is kept, and nothing happens for seven days; until then anyone who manages workspaces can call it off, and reinstating the workspace calls it off too. After the wait the worker removes every row and stored file of that workspace in one transaction, and the accounts of people who belonged only to it. The record of who asked and why stays.
- **Paying workspaces.** The workspace page links straight to the customer at Stripe or Paystack. Changing a paid plan or refunding a charge is done there, because the provider holds the card; the console does not move money.
- **Registrations turned away.** Scripts that fill the hidden field or send the form too fast are counted on the Growth page, by reason and by email domain. No name or address is kept.
- **A chart on Growth.** Workspaces created, or registrations started or finished, by day. The table under it holds every number.

Migrations `0044_site_admin.sql` and `0046_admin_extras.sql`.

**Not built.** Moving money from the console (plan changes and refunds are done at the payment provider), a QR code for two-step setup (the key is typed or pasted into the app), and requiring two-step sign-in of every operator.

## Public demo

"View demo" on the landing page opens `/demo` there: one question (customers, employees or both), then a list of things to look at beside a live view of each. The view is the product itself, not a recording, signed in to one demo workspace that anyone may walk round. On a small screen each topic opens in its own tab instead.

- **Setting it up.** `pnpm demo:setup` creates the demo workspace once: a made-up ferry company with nine customer requests, four published articles, an incident, an organization, and an employee desk with three staff requests. `DEMO_WORKSPACE_SLUG` (default `demo`) is its address. Nobody has a usable password there; set `DEMO_ADMIN_EMAIL` to a real address before running it to have an administrator who can sign in by emailed link and edit the content.
- **Walking in.** The product's `/demo?topic=<inbox|request|reports|knowledge|incidents|customers|employee>` asks `POST /v1/demo/session`, which signs the browser in as the demo's visitor for two hours and goes to that page. The help center's `/?demo` does the same as the demo's sample customer (`POST /v1/portal/demo-session`). With no demo workspace both say there is none, and the landing page offers sign-up instead.
- **Nothing a visitor does is saved.** The visitor is a member of staff flagged `demo_visitor`. Every staff route passes through `requireStaff`, which refuses anything but a read from them (403 `demo_read_only`), whatever their role allows. `requireCustomer` does the same for everyone in the demo workspace's help center. The desk shows a bar saying so, with a way to start a workspace of one's own. The demo's own staff are not restricted, which is how its content is looked after.
- **Nobody is emailed.** The demo's people are made up: its sample replies are recorded as delivered, and a sign-in link asked for in its help center is not sent.
- **It does not grow old.** The worker moves the demo's dates forward a whole number of days each day (`refresh_demo_workspace`), so what was due in two hours yesterday is due in two hours today.
- There is one demo workspace. The live view on the landing page is a frame, which needs the landing page and the product to share a site (`www.example.com` and `app.example.com` do); "Open in a new tab" works regardless. Set `VITE_AGENT_DESK_URL` when building the landing page.

**The landing header knows who is signed in.** It asks `GET /v1/session`, which says only whether this browser is signed in to a workspace of its own and that workspace's name; then "Sign in" becomes "Open your desk". Only the origins in `LANDING_ORIGINS` may read the answer, and a demo visitor counts as not signed in. Like the live view, it needs the landing page and the product to share a site.

Tested in `apps/api/test/demo.test.ts`. Not built: an employee-portal side for visitors, and a way to reset the demo if its own staff change it.

## Backups and recovery

Release 5, part five. Two commands, and a target.

```sh
pnpm backup          # .backups/<time>/: the database, every attachment file, and a manifest of what both hold
pnpm backup:verify   # the restore drill, on the newest backup
```

**What a backup holds.** A `pg_dump` of the whole database; every attachment file, fetched through the application's own store (local disk or object storage) and checked against the hash recorded at upload; and a manifest, read from the same snapshot as the dump: the row count of every table, each workspace's rows table by table with a checksum of its message text, how many tables are protected by forced row-level security, and the schema's latest migration. The manifest is read from the database's catalogue, so a table added by a later migration is covered the day it exists.

**What it does not hold.** `SECRETS_KEY` and the rest of the environment. Without that key the stored signing secrets, webhook secrets and identity-provider secrets cannot be opened. Keep it somewhere of its own; the drill checks that the key in use opens the secrets in the backup.

**The drill** restores the dump into a scratch database and checks, in order: every table and every workspace against the manifest; that isolation survived, by connecting as the application's own database role and confirming it sees one workspace at a time and nothing with none chosen; that the secrets open; every file byte for byte; and the time taken against `RECOVERY_TARGET_MINUTES` (30 unless set). It writes `drill-report.json` beside the backup, drops the scratch database and never touches the live one. Any difference, or a missed target, exits non-zero.

**The targets.** Recovery time: restored and verified within 30 minutes. On the development database (62 tables, 13 MB) the drill takes about 26 seconds, nearly all of it `pg_restore`. Recovery point: a recovery loses whatever was written after the backup it uses, so it is as good as the schedule. Nothing schedules backups yet, and nothing copies them off the machine: both belong to wherever this is hosted. A nightly `pnpm backup` gives a 24-hour recovery point; a host's continuous archiving gives minutes.

**Recovering for real.** Create an empty database and the application role (`docker/initdb`), `pg_restore --no-owner --dbname=<url> .backups/<time>/db.dump`, put the files in `attachments/` back in the store under the same keys, point `DATABASE_OWNER_URL` and `DATABASE_APP_URL` at it with the same `SECRETS_KEY`, and run `pnpm db:migrate` (it applies only what the backup predates). Recovering one workspace out of a backup, leaving the others as they are, is not built: a restore brings back all of them.

`apps/api/test/backup.test.ts` damages a measured database (lost rows, a lost table, one company's requests counted under another, one altered message, one table left unprotected) and checks the drill would report each.

## Load and what a request costs

Release 5, part six. `pnpm load:test` builds a scratch database, starts the real API in a process of its own, drives it over HTTP as a connected application and an agent would, and removes the database afterwards. It never touches the development or test data and sends no email. `-- --requests 20000 --concurrency 64` makes it bigger; `-- --keep` leaves the database so its query plans can be read. A run that is interrupted leaves its scratch database (`logaxp_load_…`) behind; the next run names it so it can be dropped.

Measured on one laptop (16 logical CPUs, Postgres in Docker on the same machine), 3,000 requests, 32 at a time, one API process:

| What | A second | Median | 95th | 99th | API CPU each |
|---|---|---|---|---|---|
| A connected application opens a request | 110 | 279 ms | 382 ms | 480 ms | 8.1 ms |
| An agent's inbox list | 158 | 195 ms | 278 ms | 310 ms | 6.6 ms |
| The sidebar's counts | 252 | 121 ms | 170 ms | 204 ms | 3.4 ms |
| An agent opens a request | 162 | 192 ms | 257 ms | 276 ms | 5.8 ms |
| An agent replies | 113 | 202 ms | 314 ms | 2.3 s | 5.8 ms |
| Search | 89 | 176 ms | 217 ms | 235 ms | 6.5 ms |
| The 30-day report | 34 | 117 ms | 136 ms | 137 ms | 4.7 ms |
| The worker prepares one notification email | 340 | 14 ms | 20 ms | 32 ms | 2.2 ms |

The latencies are with 32 requests waiting on one process, so they are queueing time as much as work: one at a time, the same requests take 25 to 45 ms.

**What it found, and what was fixed** (migration `0028`):

- For a signed-in agent, every read of messages, events, files or notifications checked visibility by reading all of the workspace's requests first. The row rule said `ticket_id IN (SELECT id FROM tickets)`; it now asks about the one request each row belongs to. Inbox list: 81 ms to 2 ms in the database, with 2,700 requests, and it no longer grows with the workspace.
- Who may see a request was asked of a function once for every request read. On the customer desk the answer is the same for all of them, so it is now worked out once a query. Counting open requests: 33 ms to 3 ms.
- Together: the inbox list went from 47 to 158 a second, replies from 29 to 113, search from 5 to 89. Who can see what is unchanged; the whole suite, isolation tests included, passes on the new rules.
- A connected application's key had its "last used" time rewritten on every request. It is now refreshed at most once a minute. This made no measurable difference here; it removes one write to a shared row from every request.

**What limits it now.** The API process: each request needs 3 to 8 ms of its CPU, so one process, which uses one core, tops out at roughly 120 to 250 requests a second depending on the mix. More capacity is more API processes behind a load balancer; nothing in a request is kept in the process. The database was not the limit in this test.

**For a bill.** A request created costs about 8 ms of API CPU and 5 KB of database, before attachments. A million requests created a day is 12 a second on average, a few percent of one core, and 5 GB of database a day. These two numbers carry to any host; this laptop's requests-per-second do not. The cost of a particular host has not been measured, because none has been chosen.

**Not covered.** Real email sending (the provider's speed and price), attachment uploads and scanning, the portals, live updates to open desks, many workspaces at once, and a database with millions of rows.

## Checks

```sh
pnpm typecheck
pnpm test         # needs `pnpm db:up`; uses its own test database
pnpm db:reset     # wipe the dev database, migrate and seed again
pnpm ai:check     # one real call to each AI provider that has a key in .env
pnpm backup && pnpm backup:verify   # back up, then the restore drill (see Backups and recovery)
pnpm load:test    # throughput and cost of each kind of request, on a scratch database
```

`pnpm test` uses its own database, `logaxp_support_test`, which it creates and migrates. It never touches development data, so it is safe to run while the dev servers and worker are running.

## Rules the code depends on

- **All tenant data access goes through `withWorkspace`.** It sets the workspace for one transaction, and row-level security does the filtering. The workspace ID comes from the session or API key, never from request input.
- **Two database roles.** `logaxp_owner` runs migrations and the queue. `logaxp_app` serves requests, owns nothing and cannot bypass row-level security.
- **Every new endpoint adds a cross-workspace test** to `apps/api/test/isolation.test.ts`.
- **A reply and its notification are one transaction.** `postStaffMessage` writes the message, the pending notification and the delivery job together.
- **Context is verified or it is not context.** Only an authenticated server call or a signed identity token may populate `verifiedContext`.
- **Files inherit their message's audience.** `authorizeCustomerDownload` in `services/attachments.ts` is the only path by which a customer reaches a file, and it requires a public message on their own request.
- **Erasure and redaction purge.** They set the text to NULL; nothing is kept behind a flag. `eraseContact` in `services/admin.ts` is the list of everywhere a customer's data lives, so a new table holding customer data must be added to it.
- **A workspace comes from a request in one way only.** `create_workspace_for_signup` in the database works only for a registration whose email has been verified, and consumes it. The application role cannot create workspaces or staff accounts any other way.
- **The portal's workspace comes from the hostname.** Customer queries go through `services/portal.ts`, which only ever returns the customer's own requests and public messages.

## Built so far

**Release 1.** Done: schema with row-level security, server API ticket creation with idempotency and declared context fields, staff sign-in, agent inbox with claim, reply, internal note and resolve, event cursor, notification outbox and worker, isolation suite. The customer help center: sign-in by signed identity token or emailed one-time link, verified context carried from the token to the request, My requests, replies, and reopening a resolved request by replying.

Workspace administration (administrators only, under Settings in the agent desk): create and revoke API keys and signing secrets, each given a name in a dialog before it is created and shown once; declare and remove verified context fields; see each environment's last successful event and the reason for its latest failure. An administrator can erase a customer, which purges their name, email, sign-ins and the text of their requests, and closes those requests. Any agent can redact a single message. The worker closes resolved requests every ten minutes once their reopen window has passed.

The help center refreshes an open request every ten seconds instead of using live push.

**Release 3, in progress.** Done: a six-step registration form, email verification by one-time link, a workspace address with live availability check, and a workspace created with a default application, sandbox and production environments, signing secrets and a fallback team. A first-run welcome offers a sample request.

People (Settings, administrators only): invite a teammate by email as an agent or administrator, send the invitation again, withdraw it, change a teammate's role, remove them (they are signed out at once) and restore them. The invited person opens `/invite`, chooses a name and, if they have no account yet, a password. Invitation emails are sent by the worker, so `pnpm dev:worker` must be running; with no email provider it prints the link.

**Inviting a whole team** (People, **Invite a list**). Paste cells from Excel or Google Sheets, choose a CSV, TSV or text file, type one person per line, or paste addresses copied from an email's To line ("Ada Brooks <ada@company.com>; sam@company.com"). Columns are email, name, role and queue in any order; headings are recognised, and several queues go in one cell as "Billing; Support". As the list changes the server checks every line and says who will be invited, who is already on the team or waiting, and what needs fixing, before anything is sent. Up to 2,000 people at a time. Each invitation can carry the person's name (filled in for them when they join) and their queues (they are in them the moment they accept). The emails go out steadily, two a second, so a list of 500 takes about four minutes and is not treated as a flood. **Send again to everyone** gives everyone still waiting a fresh link. For a company on Okta or Microsoft Entra, Directory sync keeps the team in step instead. `POST /v1/admin/invitations/bulk` (with `dry_run` to check only) and `POST /v1/admin/invitations/resend-waiting`; migration `0054_bulk_invite.sql`.

Queues (Settings, administrators only): create, rename and remove team queues, choose who works each one, list the topics that route to it, and choose the one queue that catches everything else. A topic is stored as the key a connected application sends as a request's `category`; removing a queue moves its requests to the catch-all queue.

Outbound webhooks (Settings, administrators only): register up to ten https addresses, choose which of six ticket events each hears about, send a test delivery, and see the last ten deliveries with a way to send one again. Each delivery is signed (`LogaSupport-Signature: t=<time>,v1=<HMAC-SHA256>`), sent by the worker, and retried eight times. An address must be public https: private, loopback and link-local targets are refused when it is registered and again at every delivery, and the connection is pinned to the address that was checked. A delivery holds no customer text; its body is built from the ticket when it is sent, so erased or redacted text is never sent. To try it against a server on your own machine, start the API and the worker with `WEBHOOKS_ALLOW_PRIVATE_TARGETS=true`.

Web widget: `apps/web/public/widget.js`, loaded from a workspace's help center address, puts the help center in a panel on any page. Inside another site's page a cookie does not work, so the embedded help center keeps a session token and sends it in a header; that session lasts twelve hours and what the customer writes is recorded with the channel `widget`. Try it at `http://localhost:4301/widget-demo.html?workspace=omoshow`.

Docs: a public site at `/docs` ("Developers" in the home page header), with guides to using the desk, running a workspace, building against the API, and the agent API reference. The guides are Markdown in `apps/web/src/docs/content/`; the agent API reference is `docs/api/agent-api.md` itself, cut into one page per section, so it never needs copying. Each guide names the README sections it covers (`readme:` in its front matter), and `pnpm --filter @logaxp/web docs:check` fails when one of those sections is renamed or removed, a README section that describes the product is in no guide, a guide mentions an endpoint the API does not have, or a link between pages is broken. Change a guide in the same commit as the feature or route it describes. Links to the old one-page guide (`/docs#webhooks`) still land on the right page.

Branding (Settings, administrators only): an accent colour, an opening line and a logo for the workspace's help center and widget. Text on the colour is set dark or white automatically (`apps/web/src/lib/brandColor.ts`). A logo is a PNG, JPEG or WebP of up to 512 KB, judged by its bytes; SVG is refused because it can carry script. The desk itself keeps the product's own look.

Custom fields (Settings, administrators only): text, choice, number, yes/no and date fields that appear on every request in the desk. Agents fill them in; the server API can set them with `fields`; webhooks carry them. A field's API name and kind are fixed once created, and archiving hides a field without losing recorded values. They are not verified context, and erasing a customer clears them.

Toasts: `apps/web/src/lib/toast.tsx`. Call `toast.success`, `toast.error`, `toast.info` or `toast.promise` from anywhere; one `<Toaster />` is mounted in `main.tsx`. The app's accent colour is set in `apps/web/src/index.css` and matches `landing/src/index.css`; change both together.

Usage (Settings, administrators only): seats in use, requests this month against last, six months of requests, messages by kind and by where customers wrote from, notification emails, AI calls and tokens, webhook deliveries and file storage. Every figure is a count of the workspace's own rows for the calendar month in UTC; nothing is estimated and nothing is stored separately.

Export (Settings → Your data, administrators only): the worker builds one zip of everything the workspace holds, as JSON files plus the attached files (up to 200 MB of them; beyond that they are listed but not copied in). It is kept for seven days, each download is recorded, and API keys, signing secrets, webhook secrets and passwords are never in it. The archive is built in memory, which is fine for a workspace of ordinary size and needs to become a stream before very large ones. It needs `pnpm dev:worker` running.

Billing (Settings, administrators only): every workspace starts on a free trial. To pay, an administrator says where the company is based; Nigeria is charged through Paystack in naira, everywhere else through Stripe in dollars (`providerForCountry` in `packages/db/src/billing.ts`). The plan is per seat, per month, and the seats follow the size of the team. Card details are typed on the provider's own page and never reach this system. Stripe runs its own subscription; Paystack has no per-seat subscriptions, so the worker charges the saved card each month (`apps/worker/src/renewPaystack.ts`), tries a declined card once a day and ends the plan after three declines. A payment is believed only after the provider confirms it, both when the administrator returns and by signed webhook (`/v1/billing/webhooks/stripe`, `/v1/billing/webhooks/paystack`). Set the providers' test keys and the seat prices in `.env` (see `.env.example`); the prices there are placeholders.

What a workspace without a plan can do is decided in one place, `apps/api/src/lib/plan.ts`. On trial, paid up, or with a payment being retried, everything works: a declined card is not a reason to stop a team answering its customers. Once a trial is over with no plan, or a plan has ended, the desk is paused: the team can still sign in and read everything, an administrator can still choose a plan, export the data and change the team, and customers' requests are still accepted and kept. What stops is the team's own work (replying, notes, assigning, resolving, AI, settings), refused with 402 `plan_required`. Nothing is ever deleted for non-payment. To see it locally: `pnpm --filter @logaxp/db exec tsx src/shiftTrial.ts omoshow -15`, and `15` to put it back. No real payment has been made through this code: it is tested against stand-ins for both providers.

Widget sites (Settings, **Widget**): a list of up to twenty sites that may show the help center inside their pages; with no list, any site may. The help center asks the browser which site its frame is in and refuses to draw itself, or use a sign-in token, anywhere not listed. The check runs inside the frame, where the surrounding page cannot interfere. It is not a response header: when hosting, also send `Content-Security-Policy: frame-ancestors` for the help center's pages if the host allows a per-workspace value.

Registration keeps scripts out without asking people to prove anything. The form is handed a signed, timed token (`/v1/signup/options`) and a registration without a valid one under two hours old is refused. One sent within `SIGNUP_MIN_SECONDS` (3) of the form being fetched, or with the field no person can see filled in, is answered as if it worked and creates nothing. This stops simple scripts, not a determined one driving a real browser; the rate limits and the email confirmation remain. Not built: a CAPTCHA, which would need an outside service.

Not built: invoices and tax handling of our own.

**Release 2.** Done: team queues with routing by category and a fallback queue, assignment to a teammate or team, inbox counts, search across subjects, references, customers and messages, saved replies, live push over server-sent events, and presence (who else is viewing or replying).

Attachments: images, PDFs and plain text up to 10 MB, on agent replies, notes and customer messages. The type is detected from the file's bytes, a file takes its message's audience, nothing opens until it is scanned, and downloads go through five-minute signed links to a separate hostname. Reply by email: each notification carries the ticket's own reply address; an inbound reply is accepted only from the ticket's customer, deduplicated by Message-ID, stripped of quoted text, and stored in original form. Bounces and complaints mark the address and show the agent that the email failed.

Three stand-ins must be replaced before real customers use these:

- **Storage** is `LocalDiskStore` (files under `.data/attachments`). Implement `ObjectStore` in `packages/db/src/objectStore.ts` for the real store.
- **Scanning** is `standInScanner` in `apps/worker/src/scanAttachment.ts`. It flags only a test marker and is not a malware scanner.
- **Email** is sent over SMTP when `EMAIL_PROVIDER` is not `console` and `SMTP_HOST` is set (see `.env.example`); otherwise the worker prints each message and warns. There is no provider-specific API adapter yet. Inbound mail and bounce reports arrive at `/v1/inbound/email` and `/v1/inbound/email-events` in a provider-neutral shape; a real provider needs a small adapter that posts that shape, plus DNS for the inbound domain.

AI assistance: an agent can ask for a summary of a ticket or a draft reply. Providers are tried in the order Anthropic, OpenAI, DeepSeek, using whichever have a key in `.env`; with no key the buttons are hidden. Drafts never see team-only notes, summaries do, and nothing is sent to a customer without an agent pressing Send. An administrator turns it on or off per workspace under Settings, where use is metered. The API process needs outbound internet access for this.

Notification preferences: each agent chooses which emails they get (bell icon in the sidebar), and each customer can turn off reply emails in the help center.

Operations console at `/ops`, for whoever runs the platform: workspaces, background jobs with retry, and notification emails. Sign in with `OPERATOR_ACCESS_KEY` from `.env`; every action is written to an audit table.

Backups: `pnpm backup` and the restore drill `pnpm backup:verify` (see Checks).

The look of the desk, settings, operations console and help center follows the home page in `landing/`: Geist and Geist Mono, the same colour tokens in `apps/web/src/index.css`, and shared pieces in `apps/web/src/lib/ui.tsx`. The desk sidebar collapses to icons.

A file uploaded to a reply box and never sent is removed after 24 hours, record first and stored file after; the worker looks every hour.

Presence and rate-limit counters are held in the API process's memory, which is correct for one API process only.
