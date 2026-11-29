/**
 * The example scenario used by every mock-up on the page.
 * Omoshow is an illustrative event-booking app; the people, event and references are invented.
 */

export const scenario = {
  company: 'Omoshow',
  portalHost: 'omoshow.logasupport.example',
  customer: { name: 'Ada Obi', firstName: 'Ada', initials: 'AO', email: 'ada.obi@example.com' },
  agent: { name: 'Tunde Ade', firstName: 'Tunde', initials: 'TA' },
  event: {
    name: 'Lagos Jazz Night',
    when: 'Sat 12 Dec · 19:30',
    venue: 'Harbour Hall',
    seats: '2 tickets · Row F',
  },
  ticketReference: 'OMO-4F7K2',
  capturedAt: '14:02',
  subject: 'Paid, but my tickets never arrived',
  customerMessage: 'My tickets for Lagos Jazz Night are missing. Can you resend them?',
  note: 'Payment shows as paid in the verified context, so this is ticket delivery, not billing. Re-sending from Omoshow admin.',
  reply:
    'Hi Ada, your payment for Lagos Jazz Night went through and your seats are safe. I have sent both tickets again. Could you check your inbox and tell me if they arrived?',
  customerFollowUp: 'Got them both. Thank you!',
} as const;

export interface ContextField {
  /** Field name exactly as the application declares it. */
  key: string;
  label: string;
  value: string;
  type: string;
}

/** The four fields the example application declares (build spec, section 4.3). */
export const contextFields: readonly ContextField[] = [
  { key: 'booking_reference', label: 'Booking reference', value: 'BK-7Q2M9X', type: 'string' },
  { key: 'event_name', label: 'Event', value: 'Lagos Jazz Night', type: 'string' },
  { key: 'payment_status', label: 'Payment status', value: 'paid', type: 'enum' },
  { key: 'app_version', label: 'App version', value: '4.12.0', type: 'string' },
];

/** The customer-facing statuses. They are derived from ticket fields, never stored. */
export const customerStatuses = {
  received: 'Request received',
  working: 'Our team is working on it',
  needsReply: 'We need your reply',
  resolved: 'Resolved',
} as const;

export type CustomerStatusKey = keyof typeof customerStatuses;

/** Other rows in the mock inbox, so the new ticket lands among real-looking work. */
export const inboxRows = [
  {
    id: 'venue',
    customer: 'Kemi Bello',
    initials: 'KB',
    subject: 'Is there step-free access at the venue?',
    waiting: '38 min',
    owner: 'Unassigned',
  },
  {
    id: 'refund',
    customer: 'Chidi Eze',
    initials: 'CE',
    subject: 'Change the name on a booking',
    waiting: '1 h 12 min',
    owner: 'Tunde',
  },
] as const;

export interface DemoStep {
  id: string;
  /** Short label for the step control. */
  label: string;
  title: string;
  description: string;
  /** How long the step plays before the demo advances, in milliseconds. */
  duration: number;
  /** Which mock-up carries the action, used to pick what small screens show. */
  surface: 'phone' | 'desk';
}

export const demoSteps: readonly DemoStep[] = [
  {
    id: 'ask',
    label: 'Customer asks',
    title: 'The customer asks from the booking itself',
    description:
      'Ada taps “Get help with this booking”. The booking is attached for her.',
    duration: 6200,
    surface: 'phone',
  },
  {
    id: 'inbox',
    label: 'Ticket lands',
    title: 'The ticket lands in the shared inbox',
    description:
      'It lands in the shared inbox. Nobody has to ask “which booking?”.',
    duration: 4000,
    surface: 'desk',
  },
  {
    id: 'context',
    label: 'Verified context',
    title: 'Verified context is already there',
    description:
      'Booking, event and payment status arrive signed, each stamped with its capture time.',
    duration: 5600,
    surface: 'desk',
  },
  {
    id: 'note',
    label: 'Team only note',
    title: 'The agent leaves a Team only note',
    description:
      'Notes are amber, labelled Team only, and never shown to the customer.',
    duration: 6200,
    surface: 'desk',
  },
  {
    id: 'reply',
    label: 'Public reply',
    title: 'Then replies to the customer',
    description:
      'The audience is named beside Send. The reply and its email are saved together.',
    duration: 6800,
    surface: 'desk',
  },
  {
    id: 'status',
    label: 'Customer status',
    title: 'The customer sees plainly where things stand',
    description:
      '“We need your reply” tells Ada it is her turn. Her answer hands it back to the team.',
    duration: 6400,
    surface: 'phone',
  },
];
