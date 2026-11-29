import { contextFields, scenario, type CustomerStatusKey } from '../../content/scenario';

/**
 * Everything the two mock-ups show, derived from where the demo clock is.
 * `step` is the index into demoSteps and `t` is milliseconds into that step.
 */

export type PhoneScreen = 'booking' | 'form' | 'received' | 'request';
export type ComposerMode = 'reply' | 'note';
export type DeskPane = 'inbox' | 'conversation' | 'context';

export interface PhoneView {
  screen: PhoneScreen;
  tapping: boolean;
  messageDraft: string;
  typingMessage: boolean;
  sendPressed: boolean;
  notification: boolean;
  status: CustomerStatusKey;
  followUpDraft: string;
  typingFollowUp: boolean;
  followUpSent: boolean;
}

export interface DeskView {
  rowVisible: boolean;
  rowSelected: boolean;
  checkingContext: boolean;
  contextCount: number;
  signatureVisible: boolean;
  composerMode: ComposerMode;
  draft: string;
  typing: boolean;
  sendPressed: boolean;
  notePosted: boolean;
  replyPosted: boolean;
  emailQueued: boolean;
  customerReplied: boolean;
  waitingOn: 'team' | 'customer';
  /** Which single pane small screens show for this step. */
  focusPane: DeskPane;
}

export interface DemoView {
  phone: PhoneView;
  desk: DeskView;
}

function typed(text: string, t: number, start: number, msPerChar: number): string {
  if (t <= start) return '';
  return text.slice(0, Math.floor((t - start) / msPerChar));
}

function between(t: number, from: number, to: number): boolean {
  return t >= from && t < to;
}

export function deriveDemoView(step: number, t: number): DemoView {
  const after = (index: number) => step > index;
  const at = (index: number) => step === index;

  // Step 0: the customer asks from the booking.
  const messageDraft = at(0) ? typed(scenario.customerMessage, t, 2100, 36) : '';
  const formShown = at(0) && between(t, 1500, 5200);
  const submitted = after(0) || (at(0) && t >= 5200);

  // Step 5: the customer returns to the request.
  const followUpSent = at(5) && t >= 4300;
  const followUpDraft = at(5) && !followUpSent ? typed(scenario.customerFollowUp, t, 2500, 45) : '';

  let screen: PhoneScreen = 'booking';
  if (at(5)) screen = 'request';
  else if (submitted) screen = 'received';
  else if (formShown) screen = 'form';

  const phone: PhoneView = {
    screen,
    tapping: at(0) && between(t, 800, 1500),
    messageDraft,
    typingMessage: at(0) && between(t, 2100, 4400),
    sendPressed: at(0) && between(t, 4700, 5200),
    notification: at(5) && t < 1700,
    status: at(5) ? (followUpSent ? 'working' : 'needsReply') : 'received',
    followUpDraft,
    typingFollowUp: at(5) && between(t, 2500, 3700),
    followUpSent,
  };

  // Step 1: the ticket reaches the inbox and is opened.
  const rowVisible = after(1) || (at(1) && t >= 500);
  const rowSelected = after(1) || (at(1) && t >= 2000);

  // Step 2: verified fields fill in one at a time.
  const contextCount = after(2)
    ? contextFields.length
    : at(2) && t >= 500
      ? Math.min(contextFields.length, 1 + Math.floor((t - 500) / 800))
      : 0;
  const signatureVisible = after(2) || (at(2) && t >= 3700);

  // Step 3: the private note.
  const notePosted = after(3) || (at(3) && t >= 4700);
  const noteDraft = at(3) && !notePosted ? typed(scenario.note, t, 800, 26) : '';

  // Step 4: the public reply.
  const replyPosted = after(4) || (at(4) && t >= 4800);
  const replyDraft = at(4) && !replyPosted ? typed(scenario.reply, t, 500, 20) : '';

  const composingNote = at(3) && t >= 400 && !notePosted;

  let focusPane: DeskPane = 'conversation';
  if (step <= 1) focusPane = 'inbox';
  else if (at(2)) focusPane = 'context';

  const desk: DeskView = {
    rowVisible,
    rowSelected,
    checkingContext: rowSelected && contextCount === 0,
    contextCount,
    signatureVisible,
    composerMode: composingNote ? 'note' : 'reply',
    draft: composingNote ? noteDraft : replyDraft,
    typing: (at(3) && between(t, 800, 3900)) || (at(4) && between(t, 500, 3900)),
    sendPressed: (at(3) && between(t, 4300, 4700)) || (at(4) && between(t, 4400, 4800)),
    notePosted,
    replyPosted,
    emailQueued: after(4) || (at(4) && t >= 5500),
    customerReplied: followUpSent,
    waitingOn: replyPosted && !followUpSent ? 'customer' : 'team',
    focusPane,
  };

  return { phone, desk };
}
