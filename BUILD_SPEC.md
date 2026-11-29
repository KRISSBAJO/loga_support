# LogaXP Support — build spec

Working name. Last revised 2026-11-28.

This is the adjusted version of the original product plan. It keeps that plan's product shape and fixes the contradictions and gaps found in review. Section 16 lists every change from the original; section 15 lists the decisions still open; section 17 describes the two desks, Customer Support and Employee Support.

---

## 1. What we are building

A multi-company customer support platform for software products. A company gets a workspace, connects one or more applications, invites its support team, and gets a branded help center. Its customers start a conversation from inside the company's app, are notified by email, and sign in to the help center to follow progress. Agents work every conversation from one inbox.

**Differentiator: verified context that arrives with the ticket.** Other help desks let an app attach custom attributes. Ours treats context as evidence:

- **Verified** — a fact is shown as verified only when the company's backend signed or sent it.
- **Declared** — each application declares the fields it may send; anything else is rejected.
- **Timestamped** — the snapshot captured at submission is stored and labelled with its time, and is never silently replaced by a later value.

Reference scenario: an Omoshow customer taps **Get help with this booking**. The agent immediately sees the event, booking reference and payment status, each marked verified with its capture time. The customer never explains which booking they mean.

## 2. People and tenancy vocabulary

| Person | Where they work | What they need |
|---|---|---|
| **End customer** | Hosted help center, email notifications; later widget and mobile | Ask for help, read replies, track progress, reopen |
| **Support agent** | Agent desk | See who needs a response, understand the issue, note privately, reply, know who owns the next action |
| **Company administrator** | Workspace settings | Connect apps, invite staff, set permissions, brand the portal, review quality, manage billing |
| **Platform operator** | Separate operations console | Diagnose delivery problems, monitor health, handle audited support access |

Two different kinds of organization exist and must never be confused in the schema:

- **Workspace** — the company that buys the platform (Omoshow).
- **Customer organization** — a company whose employees are end customers of a workspace (a concert promoter with five Omoshow users).

Customer-organization tables exist from Release 1 with nullable links. No UI is built for them until Release 4. New requests default to individual visibility.

## 3. Interfaces

Three interfaces, one shared design system.

### 3.1 Agent desk

Inbox is the landing page. It answers: who needs me next, what happened, what can I do.

| Area | Design |
|---|---|
| **Left navigation** | Workspace switcher, Inbox, Customers, Knowledge, Reports, Settings. Inside Inbox: Mine, Unassigned, Mentions, Waiting on customer, team queues with counts. |
| **Conversation list** | Customer, subject, latest meaningful message, application, owner, time waiting. Sorted by next response due. Unread and overdue are visually distinct. |
| **Conversation workspace** | Subject and reference at top, chronological timeline, sticky composer. **Reply to customer** and **Internal note** are visibly different modes. The audience is named beside the Send button. |
| **Context panel** | Customer identity, previous tickets, verified application context with capture time, assignment. Collapsible. |
| **Fast actions** | Keyboard search, assign to me, saved reply, snooze, resolve. |

Visual direction: Geist or Inter, warm off-white workspace, graphite text, fine dividers, deep blue primary actions. Private notes get a pale amber background and a persistent **Team only** label. Red is reserved for failures and breached deadlines. Compact rows in the inbox, generous spacing in the conversation. On small screens: queue → conversation → details as separate views.

Presence ("another agent is viewing or drafting") ships in Release 2 with live updates, not Release 1.

### 3.2 Customer help center

Feels like the company the customer already knows. Opens with a company-specific prompt, then search (from Release 2), **Start a request** and **My requests**. A signed-in customer with an open issue sees the latest reply and whether the team needs something from them first.

Customer-facing statuses are derived, never stored (see 5.2): **Request received**, **Our team is working on it**, **We need your reply**, **Resolved**. Internal queues, notes, escalation labels and agent metrics never reach this interface.

All customer-facing strings go through a translation layer from the first commit, even with one language.

### 3.3 Company admin

Setup page with five real milestones: **Create workspace → Connect application → Send test ticket → Invite teammate → Publish help center**. The integration page shows the last successful event, which environment sent it, and why the latest failure occurred.

Self-serve signup is Release 3. Until then workspaces are created by a seed script.

### 3.4 Operations console

Release 1 has no console; failed jobs are inspected in the database. Release 2 adds failed-job inspection, delivery replay and integration diagnosis.

Operator access to a workspace's data is time-boxed, requires a written reason, is recorded in the audit log, and is visible to that workspace's administrators.

## 4. Connecting an application

### 4.1 Entry points and when they ship

| Entry point | Ships | Notes |
|---|---|---|
| **Server API** | Release 1 | The company's backend creates tickets and attaches verified context. |
| **Hosted portal with signed deep link** | Release 1 | The app sends the signed-in customer to the portal with an identity token. This is how "Get help with this booking" works in Release 1. |
| **Verified email link** | Release 1 | Portal sign-in for a customer who arrives without a token. |
| **Embeddable web widget** | Release 3 | Same token, same API. |
| **Mobile** | Release 3 | Hosted portal in a webview with the same token. Native SDKs only on demonstrated demand (Release 5). |
| **Outbound webhooks** | Release 3 | Signed; see 9. |

### 4.2 Identity token

The company's backend signs a short-lived token for its signed-in user. The browser never holds the signing secret.

- JWT, HS256, signed with a per-environment signing secret. The header carries a key ID so secrets can be rotated with overlap.
- Claims: application ID, environment, `sub` (the stable external user ID), email, display name, `exp` at most five minutes ahead, a unique `jti` that is accepted once.
- Optional `context` claim: the verified context snapshot (4.3).
- The portal exchanges the token for its own session. The token never travels in a URL that is logged or stored; it is posted, or passed in the fragment and removed immediately.

Identity mapping uses the external user ID, not the email. Linking two identities (changed email, same person in two apps) is an explicit, recorded action.

### 4.3 Verified context

Context reaches the platform only two ways, and both count as verified:

1. Inside the signed identity token's `context` claim.
2. In a server-to-server ticket creation call authenticated with an API key.

Anything typed by the customer or sent unsigned from a browser is stored as a customer statement and displayed as such.

Each application declares its allowed fields with a type. Release 1 fields for Omoshow: `booking_reference`, `event_name`, `payment_status`, `app_version`. Undeclared fields are rejected with a clear error on the integration page. The snapshot is stored on the ticket with its capture time and is immutable. Live lookups, if ever added, are displayed separately from the snapshot.

## 5. The ticket

### 5.1 Lifecycle

1. **Create.** Customer taps **Get help** on a booking, sees which booking will be included, describes the issue.
2. **Acknowledge.** The platform saves the request, returns a reference, and shows it under **My requests**. A retry with the same idempotency key returns the same ticket.
3. **Route.** Release 1: every ticket lands in the workspace's single queue. Release 2 adds team queues by application and category, with a monitored fallback queue.
4. **Collaborate.** An agent claims the ticket and writes a private note. The customer sees only public messages.
5. **Reply.** The agent replies. The customer gets an email notification with a link and answers in the portal. Release 2 adds answering by replying to the email.
6. **Resolve.** The agent records a resolution reason. The customer can reopen within the workspace's reopen window. After the window the ticket closes and a new issue becomes a new, linked ticket.
7. **Learn.** From Release 4, tickets link to incidents and contact reasons are reported per application.

### 5.2 Status model

Ownership, status and next action are separate fields. Mixing them makes overdue work vanish from queues.

| Field | Values | Meaning |
|---|---|---|
| `status` | `open`, `resolved`, `closed` | `closed` is `resolved` after the reopen window. |
| `waiting_on` | `team`, `customer`, `third_party` | Who must act next. Set by message direction; an agent can override. |
| `assignee_id` | staff member or null | The support owner. A ticket waiting on engineering still has one. |
| `team_id` | team or null | Queue. Null in Release 1. |
| `next_response_due_at` | timestamp or null | Drives inbox sort. Release 1 sets it from a single workspace-wide target. |
| `snoozed_until` | timestamp or null | Hidden from active views until then. |
| `first_response_at`, `resolved_at`, `reopen_until`, `resolution_reason` | | Recorded from Release 1 so later reporting has history. |

Customer-facing status is derived:

| Customer sees | When |
|---|---|
| Request received | `open`, no public team reply yet |
| Our team is working on it | `open`, at least one public team reply, waiting on `team` or `third_party` |
| We need your reply | `open`, waiting on `customer` |
| Resolved | `resolved` or `closed` |

Every change to these fields appends a row to `ticket_events`. That table is append-only and is the source for live updates, SLA calculation and reporting. Tickets carry a version number; a write against a stale version is rejected so two agents cannot silently overwrite each other.

## 6. Architecture

One TypeScript codebase, three processes, one PostgreSQL database.

| Component | Responsibility |
|---|---|
| **Web** (agent desk, portal, admin) | Separate navigation and customer-visible views, shared accessible components, responsive layouts |
| **API** | Workspaces, memberships, applications, tickets, messages, assignment, permissions |
| **PostgreSQL** | Authoritative records, queue-view indexes, full-text search, audit events, job queue |
| **Worker** | Outbound notifications, later inbound email, webhooks, attachment processing, SLA deadlines, retries |
| **Object storage** (Release 2) | Attachments, private, access-checked on download |

Recommended stack, pending confirmation in section 15:

- Monorepo with `apps/web`, `apps/api`, `apps/worker`, `packages/db`, `packages/ui`.
- React for the web app; a Node HTTP framework for the API; SQL migrations checked into the repository.
- A Postgres-backed job queue (Graphile Worker or pg-boss) so a job is enqueued in the same transaction as the data it depends on.
- Live updates: clients read `ticket_events` after a durable cursor. Release 1 polls that endpoint. Release 2 pushes the same events over server-sent events and re-reads from the cursor after a reconnect.

**Delivery contract.** A reply and its pending notifications are saved in one transaction. The worker delivers afterward and records every attempt in `delivery_attempts`. An email outage leaves the reply visible in the portal, shows **Email delivery delayed** to the agent, and retries without creating a second message.

**Reuse of ecosystem products.** RelyKit (staff authentication), Hoist (deployment) and MediaEX (attachments) are candidates, each behind an interface the platform owns, so any of them can be replaced. A company adopting the help desk registers only for the help desk.

**Operations from Release 1.** Automated database backups, error tracking, and structured logs that carry the workspace ID on every line. A staging environment exists before the first real customer ticket.

## 7. Tenant isolation

A workspace ID column is necessary and not sufficient. Isolation is enforced in the database and proven on every build.

- Every tenant-owned table has `workspace_id`, and PostgreSQL row-level security policies compare it to a per-transaction setting. Row-level security is forced, and the application's database role is neither the table owner with bypass nor a superuser.
- The API sets the workspace for each transaction from the authenticated session, never from a request parameter.
- Foreign keys between tenant tables are composite — `(workspace_id, id)` — so a row cannot reference another workspace's row.
- Every job payload carries its workspace ID and the worker sets it before touching data.
- The operations console uses a separate database role and the audited access path in 3.4.
- Each workspace's portal is served on its own subdomain from Release 1. Session cookies are scoped to that host. Attachments (Release 2) are served from a separate domain that holds no session.
- **Isolation suite in CI.** For every endpoint and every surface that exists in the release, a test signs in as workspace B and attempts to read and write workspace A's data. Release 1 covers the portal, the agent API, the server API, the events endpoint and notification emails. Search and attachments join the suite in Release 2, when they ship.

## 8. Data model

Every tenant-owned table carries `workspace_id`. IDs are internal and immutable. A ticket also has a short customer-facing reference: a workspace prefix plus a random, non-sequential code (for example `OMO-4F7K2`), so references cannot be enumerated and do not reveal volume.

| Group | Tables | Ships |
|---|---|---|
| **Tenancy and staff** | `workspaces`, `staff_users`, `staff_memberships` (role), `invitations`, `sessions`, `teams` | R1 (`teams` used from R2) |
| **Applications** | `applications`, `environments`, `app_credentials` (API keys stored hashed; signing secrets encrypted), `context_field_definitions` | R1 |
| **Customers** | `contacts`, `contact_identities` (application + external user ID), `customer_organizations`, `organization_memberships` | R1 (organizations unused until R4) |
| **Tickets** | `tickets`, `ticket_participants`, `messages` (author, channel, visibility, timestamps), `ticket_context_snapshots`, `ticket_events` | R1 |
| **Delivery** | `notifications`, `delivery_attempts`, `idempotency_keys` | R1 |
| **Audit** | `audit_log` — security-relevant actions by staff and operators; separate from `ticket_events` | R1 |
| **Daily operations** | `attachments`, `inbound_emails` (raw message stored before parsing), `saved_replies`, `tags`, `ticket_tags`, `notification_preferences` | R2 |
| **Platform** | `webhook_endpoints`, `webhook_deliveries`, `custom_field_definitions`, `usage_records`, `subscriptions` | R3 |
| **Service desk** | `sla_policies`, `business_hours`, `automation_rules`, `incidents`, `incident_tickets`, `articles` | R4 |

`messages.channel` is an open set (`portal`, `api`, `email`, later `widget`, `whatsapp`), so a new channel is a new value and an adapter, not a redesign.

## 9. Security and abuse

- **API keys** are shown once, stored hashed, scoped to one environment, and rotatable with overlap.
- **Rate limits** on ticket creation and replies, per contact, per application and per IP address. Excess requests get a clear error, not a silent drop.
- **Idempotency.** Ticket creation and reply endpoints accept an idempotency key and return the original result on retry.
- **Rendered content.** Message bodies are stored as plain text or a restricted markup. Anything that originated outside the platform — inbound email above all — is sanitised before the agent desk renders it. Remote images in inbound email are not loaded automatically.
- **Attachments** (Release 2): type detected from content, not the filename; quarantined until scanned; downloaded through short-lived signed URLs after an access check; served as downloads from the separate attachment domain.
- **Outbound webhooks** (Release 3): each delivery is signed with a per-endpoint secret and timestamp. Target URLs must be HTTPS and must not resolve to private, loopback or link-local addresses, checked at delivery time as well as at registration.
- **Staff sessions**: short-lived, revocable, with sign-in and permission changes written to `audit_log`.

## 10. Email

Email ships in three steps because inbound email is a project of its own.

| Release | Scope |
|---|---|
| **R1 — outbound notifications** | One-way. Sent from a shared platform domain with the workspace's display name. Contains the reply text and a link that signs the customer in to that request. States plainly that replies to the email are not read. Delivered through the outbox in section 6. |
| **R2 — reply by email** | A per-ticket reply address. Threading by `Message-ID`, `In-Reply-To` and `References`. Duplicate inbound messages are detected by message ID and produce one message. Quoted text and signatures are stripped for display, with the original kept in `inbound_emails`. Automatic replies are detected and never trigger a notification, which prevents loops. Bounces and complaints mark the address and show the agent a delivery failure. |
| **R3 — company sending domains** | A workspace verifies its own domain with DKIM and sends as itself. |

## 11. Data protection

The platform holds end customers' personal data on behalf of each workspace, from the first ticket. The workspace decides what happens to that data; the platform carries out its instructions.

- **Contact erasure (R1).** A workspace administrator can erase a contact. The job removes the contact's identities and message bodies, keeps an anonymised ticket record so counts stay correct, and writes an audit entry. Attachments are included when they ship.
- **Message redaction (R1).** An agent can redact a message, for example a pasted card number. The original text is purged, not hidden, and the timeline shows that a redaction happened and who did it.
- **Workspace export (R3)** and **configurable retention periods (R5)**.
- Before the first company outside the ecosystem signs up (Release 3 gate): a data processing agreement, a published list of sub-processors, and a decision on where data is hosted.

## 12. AI assistance

Verified context is what makes AI drafts trustworthy, so AI arrives earlier than in the original plan, in two stages.

| Release | Capability |
|---|---|
| **R2** | Conversation summaries, and reply drafts that an agent must approve and send. Drafts draw on the conversation, the verified context snapshot and the workspace's saved replies. |
| **R4** | Drafts grounded in approved knowledge articles with source links, similar-case suggestions, missing-documentation flags. Automated replies to customers only after measured draft-acceptance and reopen rates justify it, per workspace, opt-in. |

Rules that apply from the first AI feature:

- A model call for one workspace contains only that workspace's data.
- Customer-written text is untrusted input. It can never cause an action; the model's output is a draft for a human.
- Private notes never appear in customer-facing drafts unless the agent copies them in.
- Usage is metered per workspace from day one.
- A workspace can turn AI features off.

## 13. Releases and gates

| Release | Build | Ready when |
|---|---|---|
| **1. First complete support loop** | Two seeded workspaces, staff sign-in and roles, connected application with environment credentials, identity token and verified context, ticket creation by server API and signed portal link, agent inbox with claim and resolve, public replies, private notes, hosted portal on workspace subdomains, one-way notification email through the outbox, events endpoint with polling, row-level security and the isolation suite, contact erasure, message redaction, backups, audit log | An Omoshow customer opens a booking issue with verified context. An agent adds a private note and replies. The customer is notified by email, signs back in and responds. The isolation suite passes for the portal, both APIs, the events endpoint and email. A backup has been restored once. |
| **2. Daily operations** | Reply by email, uploads, team queues and routing, assignment, notification preferences, search, saved replies, live push and presence, operations console with retry tools, AI summaries and approved drafts | A team runs its queue for a week. Duplicate inbound emails produce one message. A failed delivery is recovered from the console. A restore preserves conversations and attachments. The isolation suite covers search and attachments. |
| **3. Self-service platform** | Company signup and setup milestones, public integration docs, web widget, mobile webview guide, sandbox and production credentials, branding, custom fields, webhooks, company sending domains, workspace export, usage metering, billing | A company outside the ecosystem registers, integrates, sends a test request and handles its first real ticket without help. The data processing agreement and sub-processor list are published. |
| **3b. Two desks** | Customer Support and Employee Support desks in one workspace: a desk on every request, per-desk staff access, an employee portal, a service catalog, approvals, fulfilment tasks, confidential cases, and registration that asks which desks to create. See section 17. | In one workspace a customer's booking issue is resolved from its verified context, and an employee's laptop request is approved by a manager and fulfilled by IT. The customer-support agent can find the first and cannot reach the second by inbox, search, notification, attachment or AI. |
| **4. Advanced service desk** | Business-hour SLAs, automation rules with test mode and loop protection, knowledge base, incident linking and updates, customer organizations, reporting, article-grounded AI, further channels if the market needs them | A team handles a multi-customer incident, communicates updates, and can explain its SLA and report numbers from the event history. |
| **5. Enterprise and scale** | SSO and provisioning, custom roles, audit export, custom domains, configurable retention, native mobile SDKs on demand, high-volume delivery, disaster recovery exercises | Tenant isolation can be demonstrated to a customer's security reviewer, a workspace is recovered within a stated target, and peak traffic is handled at a measured cost. |

Reporting note carried from the original plan: when reporting ships, include **support requests per 1,000 relevant product transactions**, with the denominator optionally supplied by the connected app.

Commercial model, unchanged: paid agent seats, included end customers, clear allowances for storage, email and AI. Expensive operations are metered before anything is promised as unlimited.

## 14. Release 1 in detail

**Goal:** "Get help with this booking" for Omoshow, plus a second demo workspace that exists to prove isolation.

**Screens**

1. Staff sign-in.
2. Connected application settings: credentials per environment, declared context fields, last successful event, latest failure and its reason.
3. Customer request form in the portal: shows the booking that will be attached, takes a description.
4. **My requests** and a single request view with the timeline and a reply box.
5. Agent inbox with an open conversation, context panel, reply and internal-note modes, claim, resolve.

Company setup is a seed script in this release, not a screen.

**API surface**

| Caller | Endpoint purpose |
|---|---|
| Company backend | Create a ticket with verified context (API key, idempotency key) |
| Portal | Exchange an identity token or email link for a session; list my requests; read a request; post a reply; reopen |
| Agent desk | Inbox views; read a ticket; post a message with a visibility; claim; set waiting-on; resolve; redact a message |
| Both | Read events after a cursor |
| Admin | Manage credentials and context fields; erase a contact |

**Seed data:** one payment issue, one venue question and one resolved request in the Omoshow workspace, so the interface is designed around real work. The second workspace has its own staff, application and tickets.

**Demo that ends the release:** two people on different devices. One submits a ticket from an Omoshow booking. The other receives it, sees the verified booking context, adds a private note and sends a public reply. The customer gets the email, opens the link, reads the reply, answers, and finds the whole conversation again the next day.

**Explicitly not in Release 1:** self-serve signup, widget, attachments, search, reply by email, team queues, live push, presence, saved replies, knowledge, SLAs, AI, billing.

## 15. Open decisions

Each has a default that applies if nobody decides otherwise.

| Decision | Default |
|---|---|
| Web and API frameworks, and the job queue library | React; a Node HTTP framework; Graphile Worker |
| Staff authentication: RelyKit or built in | Built-in email and password behind the platform's own auth interface, replaceable by RelyKit once it is confirmed to work without a separate RelyKit registration |
| Hosting on Hoist | Hoist, if it can run three processes plus managed PostgreSQL with backups; otherwise any host that can |
| Attachment storage on MediaEX (Release 2) | MediaEX only if it supports private files, access checks on download and deletion on request |
| Is Omoshow's first integration web, mobile, or both | Web, through the signed portal link |
| Which email delivery provider | Chosen before Release 1 email work starts; must report bounces and complaints |
| Is WhatsApp a primary channel for the first customers | Assume not; revisit before Release 4 scope is fixed |
| Hosting region for customer data | Decide before the Release 3 gate |
| Product name and platform domain | Working name stays until Release 3 |

## 16. Changes from the original plan

| Change | Why |
|---|---|
| Release 1 integration is the server API and a signed portal link | The original demo relied on the widget, which is a Release 3 item. |
| One-way notification email moved into Release 1 | Without it the customer has no way to learn that an agent replied. |
| Context is verified only when signed by, or sent from, the company's backend | Context supplied by a browser can be forged. |
| Row-level security, composite foreign keys and a CI isolation suite | A workspace ID column tests nothing by itself. |
| Company signup moved to Release 3; workspaces are seeded until then | It is not needed until outside companies arrive, and it shrinks Release 1. |
| Search and attachments removed from the Release 1 gate, added to the Release 2 gate | The original gate tested two features that do not exist until Release 2. |
| Backups moved to Release 1 | Needed as soon as real customer data exists. |
| Contact erasure and message redaction in Release 1; processor paperwork before Release 3 | The platform holds other companies' customer data from the first ticket. |
| Workspace subdomains and a separate attachment domain from the start | Hard to retrofit, and needed for session isolation. |
| Email split into three steps with inbound rules spelled out | Inbound email was underestimated. |
| Security section added: hashed keys, rate limits, sanitised content, signed webhooks, address checks | Absent from the original. |
| Status model written as concrete fields with a derived customer status | The original described the idea without defining it. |
| Data model extended with credentials, context definitions, invitations, idempotency keys, audit log and later tables | Needed by features the original already promised. |
| Mobile starts as a webview; native SDKs deferred to demand | Native SDKs appeared in no release and are expensive. |
| `channel` is an open set on messages | Leaves room for WhatsApp or others without redesign. |
| AI summaries and approved drafts moved to Release 2 | Verified context makes drafts useful early; automated replies stay gated. |
| Presence assigned to Release 2; live updates poll in Release 1 | Presence was in the design but in no release. |
| Differentiator restated as verified, declared, timestamped context | Attaching context alone is not unique. |
| A second desk, Employee Support, added as Release 3b | A company may support its customers, its employees, or both, and the two need different portals, permissions and workflows. |

## 17. Two desks: Customer Support and Employee Support

Added 2026-11-28. A company can use the product to support its customers, its employees, or both. Both run in one workspace as two **desks**, each with its own portal, permissions, queues, forms, knowledge and reports. This is Release 3b in section 13.

Everything built so far is the Customer Support desk. The Employee Support desk is not built.

### 17.1 What each desk does

| | Customer Support | Employee Support |
|---|---|---|
| **Where people go** | A branded help center, or a **Get help** button inside the company's web or mobile app | A private employee portal with **Request a service**, **Report a problem** and **My requests** |
| **What people submit** | Product questions, billing disputes, booking issues, bugs, account problems | IT incidents, software access, equipment requests, onboarding tasks, confidential HR cases |
| **What the agent sees** | The customer, the connected application, the relevant order or booking as verified context, previous conversations | The employee, their department, the requested service, and the approvals and tasks needed to complete it |
| **How work gets done** | Route to a support team, investigate, reply to the customer, resolve or follow up | Route by service type, collect approval where required, assign fulfilment tasks, confirm completion |
| **Who can see it** | The requester, authorised participants and the assigned support team. A customer organization can have explicitly shared requests. | The requester and authorised service staff. An approver sees only what that decision needs. Sensitive HR cases have restricted access. |
| **What leaders measure** | First response, resolution time, repeat contacts, customer satisfaction | Time to approve, time to fulfil, overdue tasks, request volume by department and by service |

### 17.2 One foundation, two working experiences

Both desks reuse conversations, attachments, notifications, search, audit history and ticket references.

- **Every request belongs to a workspace and a desk from the moment it is created.** `tickets.desk` is `customer` or `employee`, never null and never changed. Existing tickets are `customer`. Add this column before the employee desk is built, so nothing has to be back-filled by guesswork.
- **Customer Support adds** connected applications, verified context and customer communication.
- **Employee Support adds** a service catalog, service-specific request forms, approvals, fulfilment tasks and confidential case handling.

New tables for the employee desk: `services` (the catalog: name, form fields, owning team, whether approval is needed, whether it is confidential), `employees` (the requester identity for this desk, with department and manager), `approvals` (who must decide, their decision, when), `fulfilment_tasks` (assignee, due date, done). Every one carries `workspace_id` and falls under the isolation rules in section 7.

### 17.3 Permissions

**Being an employee does not make someone a support agent.** One person can hold three unrelated permissions in the same workspace: an Omoshow engineer might answer customer tickets, request a laptop from IT, and send a private question to HR.

- Desk access is granted per staff member, per desk: a membership lists the desks it can work in, and which services' requests it can see within the employee desk.
- A staff member with access to one desk sees nothing of the other: not in the inbox, not in search, not in notification emails, not in attachments, not in AI summaries or drafts.
- An approver is not an agent. They see the request summary their decision needs and nothing else on the ticket.
- A confidential service (HR cases) is visible only to the staff named on that service, whatever other access they have. Administrators do not see confidential cases by default.
- The isolation suite gains a second axis: for every surface, a test signs in with access to one desk and tries to reach the other, in the same workspace.

### 17.4 Registration and setup

The last registration step changes from one choice to two independent ones.

- Heading: **"Who will your team support?"** One line under it: **"Select one or both. You can add another desk later."** The two cards are checkboxes. **Create my workspace** stays the single action.
- **Customers selected:** the Customer Support setup opens. It prompts the administrator to connect an application, brand the help center and send a test ticket.
- **Employees selected:** the Employee Support setup opens. It prompts the administrator to create a service catalog, assign IT or HR request owners and submit a test request.
- **Both selected:** both desks are created in the one workspace. Staff with access to both get a **Customer Support / Employee Support** switcher. Each desk opens with its own queues, forms, knowledge articles and reports.

The registration form already records the answer as `signups.use_case`; that column becomes two booleans when this ships. Until then the "Support our employees" choice is recorded and has no effect, and the form should say so or hide it.

### 17.5 Release gate

The release is ready when both desks demonstrably work differently, in one Omoshow workspace:

1. A customer reports "I paid but never received my ticket", and an agent uses the verified booking details to resolve it.
2. An employee requests a laptop, their manager approves it, and IT records delivery.
3. The customer-support agent can find the booking case, and cannot find the laptop request by inbox, search, notification, attachment link or AI.
4. The laptop request is visible only to its requester, its approver (summary only) and the IT staff for that service.

### 17.6 Status

Built 2026-11-28. The release gate passes as automated tests (`apps/api/test/two-desks.test.ts`) and was walked through in the browser. Decisions made while building:

- Desk access is per person (`staff_memberships.desks`). The administrator who turns the employee desk on gets it; nobody else does until given it.
- Visibility is enforced by row-level security from two per-request settings, the desk and the staff member, set by the request guards. Application code cannot forget the check.
- A confidential service cannot also need approval, because the approver would see the case. Administrators do not see confidential cases unless named on the service.
- Employees are contacts with an `employees` row, so conversations, attachments and notifications work as for customers. They sign in by emailed link only.
- The approver is the requester's manager, else the service's fallback approver, else the request is refused with a clear message.
- Open: directory or CSV import, single sign-on, per-desk knowledge and reports, approval reminders and delegation.
