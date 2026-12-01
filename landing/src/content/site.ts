/**
 * All page copy lives here so it can be edited without touching components.
 *
 * Writing rules: a short heading and at most one sentence under it. Longer explanations belong in the FAQ.
 *
 * Honesty rules: the product is pre-launch. Do not add customers, logos, testimonials, usage or
 * uptime numbers, certifications, awards or prices. Timing is explained once, in the Roadmap section.
 */

export const site = {
  name: 'LogaRelay',
  nameNote: 'Working name',
  stage: 'Pre-launch',
} as const;

export interface NavLink {
  id: string;
  label: string;
}

export const navLinks: readonly NavLink[] = [
  { id: 'audiences', label: 'Workspace' },
  { id: 'how', label: 'How it works' },
  { id: 'features', label: 'Features' },
  { id: 'ai', label: 'AI' },
  { id: 'integrate', label: 'Developers' },
  { id: 'faq', label: 'FAQ' },
];

export const earlyAccess = {
  sectionId: 'early-access',
  navCta: 'Join the waitlist',
  label: 'Work email',
  placeholder: 'you@company.com',
  button: 'Join the waitlist',
  submitting: 'Sending…',
  invalid: 'Enter a valid email address, for example you@company.com.',
  success: 'You are on the list. We will email you when early access opens.',
  notConfigured: 'Sign-up is not connected yet, so your email was not saved. Please check back soon.',
} as const;

export const hero = {
  /** The headline is split so one phrase can carry the accent colour. */
  titleLead: 'Get every request',
  titleAccent: 'to the right team.',
  lede: 'LogaRelay routes each ticket with the booking and payment details from your app, so agents can answer on the first reply.',
  demoHeading: 'Product demo: one ticket, start to finish',
  demoNote: 'Example scenario with an invented booking app.',
} as const;

export const verified = {
  id: 'verified',
  eyebrow: 'The difference',
  title: 'What your app can confirm',
  lede: 'See the customer message alongside the details captured by your app.',
  toggle: { ordinary: 'Ordinary help desk', product: 'With verified context' },
  ordinary: {
    caption: 'Two questions in, the agent still cannot tell which booking this is.',
    sidebarTitle: 'About this customer',
    sidebarEmpty: 'Nothing here is confirmed.',
    thread: [
      { from: 'customer', text: 'Hi, I paid for tickets to the jazz night but never got them. Please help.' },
      { from: 'agent', text: 'Sorry about that. Which event was it, and do you have your booking reference?' },
      { from: 'customer', text: 'Lagos Jazz Night, I think the 12th. No reference, the email never came.' },
      { from: 'agent', text: 'Could you send a screenshot of the charge from your banking app?' },
    ],
  },
  product: {
    caption: 'The agent starts with the booking and its payment status. The first reply solves the problem.',
    statementLabel: 'Customer statement',
    panelTitle: 'Application context',
    signedBy: 'Signed by Omoshow’s backend',
    snapshot: 'Stored with the ticket. Never replaced by a later value.',
    rejected: { key: 'seat_map_url', reason: 'Rejected: field not declared' },
    declaredTitle: 'Fields this application may send',
  },
  pillars: [
    { id: 'verified', title: 'Verified', body: 'Marked verified only when your backend signed or sent it.' },
    { id: 'declared', title: 'Declared', body: 'Each app declares the fields it may send. Anything else is rejected.' },
    { id: 'timestamped', title: 'Timestamped', body: 'Stored with its capture time, and never silently replaced.' },
  ],
} as const;

export type PillarId = (typeof verified.pillars)[number]['id'];

export const howItWorks = {
  id: 'how',
  eyebrow: 'How it works',
  title: 'From “Get help” to resolved',
  lede: 'One loop, the same for every ticket.',
  steps: [
    { title: 'Connect your app', body: 'Declare the fields it may send and get a key for each environment.' },
    { title: 'Customer asks in-app', body: 'A “Get help” button opens your help center, signed in, with the record attached.' },
    { title: 'Agent sees verified context', body: 'The ticket arrives with the signed facts beside the conversation.' },
    { title: 'Resolve and learn', body: 'Every change joins the ticket’s event history, ready for reporting.' },
  ],
} as const;

export type FeatureKey = 'inbox' | 'modes' | 'delivery' | 'statuses' | 'isolation' | 'redaction';

export interface Feature {
  key: FeatureKey;
  title: string;
  body: string;
}

export const features = {
  id: 'features',
  eyebrow: 'Features',
  title: 'Tools for the support team',
  lede: 'Built around the ways support work actually goes wrong.',
  items: [
    {
      key: 'inbox',
      title: 'One inbox. Three questions kept apart.',
      body: 'Owner, status and next action never share a field, so overdue work cannot hide.',
    },
    {
      key: 'modes',
      title: 'A note can never be mistaken for a reply.',
      body: 'Team notes turn amber, and the audience is named beside Send.',
    },
    {
      key: 'delivery',
      title: 'Delivery you can trust',
      body: 'A reply and its email are saved together. Retries never duplicate a message.',
    },
    {
      key: 'statuses',
      title: 'A help center customers recognise',
      body: 'Your name, your subdomain, four plain statuses.',
    },
    {
      key: 'isolation',
      title: 'Isolation enforced in the database',
      body: 'Row-level security, tested against cross-workspace access on every build.',
    },
    {
      key: 'redaction',
      title: 'Data protection from the first ticket',
      body: 'Redact a message or erase a contact. The original is purged, not hidden.',
    },
  ] as readonly Feature[],
  /** Captions for the animated inbox card, one per phase. */
  inboxCaptions: [
    'New ticket. Nobody owns it yet.',
    'Tunde claims it.',
    'Tunde replied. Now it is the customer’s move.',
    'Waiting on engineering. Still Tunde’s ticket.',
    'Resolved, with the reason recorded.',
  ],
} as const;

export const integrate = {
  id: 'integrate',
  eyebrow: 'For developers',
  title: 'Your backend stays in charge',
  lede: 'Context reaches us only from your server: in a token it signed, or in a call it made.',
  disclaimer: 'The example uses illustrative endpoint paths, hostnames and claim names.',
  docsLink: 'Read the developer docs',
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed',
} as const;

export type AudienceKey = 'customer' | 'agent' | 'admin';

export interface Audience {
  key: AudienceKey;
  tab: string;
  title: string;
  body: string;
  points: readonly string[];
}

export const audiences = {
  id: 'audiences',
  eyebrow: 'Three views',
  title: 'One workspace, three views',
  lede: 'Customers, agents and administrators each get their own interface.',
  items: [
    {
      key: 'customer',
      tab: 'Customer',
      title: 'Ask, follow, reopen',
      body: 'A help center that feels like your product, with statuses anyone can read.',
      points: ['Arrives signed in from your app', 'Always sees whose turn it is', 'Never sees notes, queues or metrics'],
    },
    {
      key: 'agent',
      tab: 'Agent',
      title: 'Know who needs you next',
      body: 'One inbox, sorted by the next response due.',
      points: ['Verified context beside every conversation', 'Notes and replies clearly apart', 'Claim, reply, resolve'],
    },
    {
      key: 'admin',
      tab: 'Admin',
      title: 'Connect, invite, publish',
      body: 'Five setup milestones, and an integration page that explains failures.',
      points: ['Keys and secrets per environment', 'Last event and latest failure, with the reason', 'Erase a contact on request'],
    },
  ] as readonly Audience[],
  setupMilestones: ['Create workspace', 'Connect application', 'Send test ticket', 'Invite teammate', 'Publish help center'],
} as const;

export interface Release {
  number: number;
  name: string;
  state: 'building' | 'planned';
  stateLabel: string;
  highlights: readonly string[];
  gate: string;
}

export const roadmap = {
  id: 'roadmap',
  eyebrow: 'Roadmap',
  title: 'What ships when',
  lede: 'Nothing here has launched. Each release ships when it passes its gate, not on a date.',
  gateLabel: 'Ready when',
  releases: [
    {
      number: 1,
      name: 'First complete support loop',
      state: 'building',
      stateLabel: 'In development',
      highlights: [
        'Identity token and verified context',
        'Tickets by server API and signed portal link',
        'Agent inbox with private notes and public replies',
        'Hosted help center on your subdomain',
        'One-way email notifications',
        'Row-level security, erasure, redaction, backups',
      ],
      gate: 'A customer opens an issue with verified context, an agent notes and replies, and the customer is emailed and answers. The isolation suite passes and a backup has been restored.',
    },
    {
      number: 2,
      name: 'Daily operations',
      state: 'planned',
      stateLabel: 'Planned',
      highlights: [
        'Reply by email',
        'Attachments',
        'Team queues, routing and assignment',
        'Search and saved replies',
        'Live updates and presence',
        'AI summaries and agent-approved drafts',
      ],
      gate: 'A team runs its queue for a week. Duplicate inbound emails produce one message, and a failed delivery is recovered from the console.',
    },
    {
      number: 3,
      name: 'Self-service platform',
      state: 'planned',
      stateLabel: 'Planned',
      highlights: [
        'Company signup and guided setup',
        'Public integration docs',
        'Web widget and mobile webview guide',
        'Branding, custom fields, webhooks',
        'Your own sending domain',
        'Workspace export and billing',
      ],
      gate: 'A company outside our ecosystem registers, integrates and handles its first real ticket without our help. The data processing agreement and sub-processor list are published.',
    },
    {
      number: 4,
      name: 'Advanced service desk',
      state: 'planned',
      stateLabel: 'Planned',
      highlights: [
        'Business-hour SLAs',
        'Automation rules with a test mode',
        'Knowledge base',
        'Incident linking and updates',
        'Customer organizations',
        'Reporting and article-grounded AI drafts',
      ],
      gate: 'A team handles an incident affecting many customers, keeps them updated, and can explain its SLA and report numbers from the event history.',
    },
    {
      number: 5,
      name: 'Enterprise and scale',
      state: 'planned',
      stateLabel: 'Planned',
      highlights: [
        'SSO and provisioning',
        'Custom roles and audit export',
        'Custom domains',
        'Configurable retention',
        'Native mobile SDKs, if there is demand',
        'Disaster recovery exercises',
      ],
      gate: 'Tenant isolation can be demonstrated to a customer’s security reviewer, and a workspace is recovered within a stated target.',
    },
  ] as readonly Release[],
} as const;

export interface FaqItem {
  question: string;
  answer: readonly string[];
}

export const faq = {
  id: 'faq',
  eyebrow: 'Questions',
  title: 'Straight answers',
  items: [
    {
      question: 'How do you keep one company’s data away from another’s?',
      answer: [
        'A workspace ID column alone proves nothing, so isolation is enforced by the database. Every tenant-owned table has PostgreSQL row-level security that compares the row’s workspace to a setting fixed per transaction, taken from the signed-in session and never from a request parameter. Foreign keys between tenant tables include the workspace ID, so a row cannot point at another workspace’s row.',
        'Each workspace’s help center is served on its own subdomain with cookies scoped to that host. On every build, a test suite signs in as one workspace and tries to read and write another’s data through every endpoint that exists in that release.',
        'Our own operators are held to the same standard: access to a workspace is time-boxed, needs a written reason, is recorded in the audit log and is visible to that workspace’s administrators.',
      ],
    },
    {
      question: 'How does verification work?',
      answer: [
        'Your backend signs a short-lived token for your signed-in user: a JWT signed with HS256 using a secret that belongs to one environment. It carries the user’s stable ID from your system, an expiry at most five minutes ahead, an ID that is accepted only once, and optionally the context snapshot. The help center exchanges it for its own session; the secret never reaches the browser.',
        'Context sent this way, or in a server-to-server call with your API key, is shown as verified. Anything typed by the customer or sent unsigned from a browser is stored as a customer statement and displayed as one.',
      ],
    },
    {
      question: 'How does email work?',
      answer: [
        'In three steps, because inbound email is a project of its own. Release 1 sends one-way notifications: the reply text plus a link that signs the customer in to that request, with a plain statement that replies to the email are not read.',
        'Release 2 adds replying by email, with duplicate detection and protection against auto-reply loops. Release 3 lets you verify your own domain and send as yourself.',
      ],
    },
    {
      question: 'Will AI answer my customers?',
      answer: [
        'Not on its own. The first AI features, planned for Release 2, are conversation summaries and reply drafts that an agent must approve and send. Drafts draw on the conversation, the verified context snapshot and your saved replies.',
        'A model call for your workspace contains only your workspace’s data. Customer-written text is treated as untrusted input and can never trigger an action. Private notes stay out of customer-facing drafts unless an agent copies them in. You can turn AI features off. Automated replies are only considered later, per workspace and opt-in, once measured results justify them.',
      ],
    },
    {
      question: 'Does it work in a mobile app?',
      answer: [
        'Yes, through a webview: your app opens the hosted help center with the same signed token, so mobile and web behave the same way. A guide for this is planned for Release 3.',
        'Native SDKs are not on the committed roadmap. We will build them if early customers show they are needed.',
      ],
    },
    {
      question: 'What will it cost?',
      answer: [
        'Pricing has not been announced. The model is paid agent seats, with your end customers included, and clear allowances for storage, email and AI use. We meter the expensive operations before promising that anything is unlimited.',
      ],
    },
    {
      question: 'Do you hold any security or compliance certifications?',
      answer: [
        'No, and we will not imply otherwise. Before the first company outside our own ecosystem signs up, we will publish a data processing agreement, a list of sub-processors and where data is hosted.',
        'What exists from the first release: contact erasure, message redaction, an audit log of security-relevant actions, and automated backups with a tested restore.',
      ],
    },
  ] as readonly FaqItem[],
} as const;

export const cta = {
  eyebrow: 'Early access',
  title: 'Be first to connect your app',
  lede: 'Leave your work email. We will write when early access opens.',
} as const;

export const footer = {
  blurb: 'Booking and payment details from your app, right beside the customer conversation.',
  groups: [
    { title: 'Product', links: [
      { id: 'how', label: 'How it works' },
      { id: 'features', label: 'Support tools' },
      { id: 'audiences', label: 'Workspace' },
      { id: 'ai', label: 'AI assistance' },
    ] },
    { title: 'Resources', links: [
      { id: 'verified', label: 'Verified context' },
      { id: 'integrate', label: 'Developer integration' },
      { id: 'faq', label: 'Common questions' },
    ] },
  ],
} as const;

/**
 * The AI section. AI assistance is planned, not built, so the section carries a "Coming soon" tag
 * and makes no claims about automation rates or results.
 */
export const ai = {
  id: 'ai',
  eyebrow: 'AI assistance',
  tag: 'Coming soon',
  titleLead: 'AI that starts with',
  titleAccent: 'the facts.',
  lede: 'It drafts from what your backend verified, an agent approves, and every resolved ticket sharpens the next draft.',
  steps: [
    {
      key: 'draft',
      label: 'Draft',
      title: 'It reads the verified facts before it writes a word',
      body: 'The draft is built from the booking, the payment and the conversation, with its sources shown.',
    },
    {
      key: 'approve',
      label: 'Approve',
      title: 'An agent decides what gets sent',
      body: 'Every draft waits for a person to edit or approve it. Nothing reaches a customer by itself.',
    },
    {
      key: 'learn',
      label: 'Learn',
      title: 'Each resolution teaches the next one',
      body: 'What solved a ticket becomes knowledge your team can review, so the next similar request starts further ahead.',
    },
  ],
  loopNote: 'Then the next ticket arrives, and the loop runs again.',
  principles: [
    { title: 'Grounded', body: 'Drafts cite the verified context and replies they were built from.' },
    { title: 'Agent-approved', body: 'A person approves every message before a customer sees it.' },
    { title: 'Yours alone', body: 'Each workspace’s AI sees only that workspace’s data, and can be switched off.' },
  ],
} as const;

export type AiStepKey = (typeof ai.steps)[number]['key'];
