import { ArrowUp, ChevronDown, UserRound, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { usePrefersReducedMotion } from '../../hooks/useMediaQuery';
import { findAnswer, wantsPerson } from '../../lib/helpAnswers';

/**
 * Our own help center, run on LogaRelay itself. When it is set, "Talk to a person" opens the same
 * help widget our customers embed (apps/web/public/widget.js), so a real conversation lands in a real
 * queue. Without it, the bot says plainly that the team inbox is not open yet.
 */
const helpCenter = import.meta.env.VITE_HELP_CENTER_URL?.trim().replace(/\/+$/, '') || '';

declare global {
  interface Window {
    LogaSupport?: { loaded: boolean; open: () => void; close: () => void; toggle: () => void };
    logaSupportSettings?: Record<string, unknown>;
  }
}

type Draft =
  | { from: 'visitor'; text: string }
  | { from: 'bot'; text: string; more?: { label: string; href: string } };
type Message = Draft & { id: number };

const suggestions = [
  'How does verification work?',
  'Will AI answer my customers?',
  'Does it work in a mobile app?',
  'What will it cost?',
];

const greeting = 'Hi! I’m the LogaRelay assistant. Ask me how it works, or pick a question below. I’ll pass you to a person whenever you like.';

let widgetLoading: Promise<boolean> | null = null;

/** Loads the help widget once, without its own button, since this launcher is the button. */
function openHelpWidget(): Promise<boolean> {
  if (!helpCenter) return Promise.resolve(false);
  if (window.LogaSupport?.loaded) {
    window.LogaSupport.open();
    return Promise.resolve(true);
  }
  widgetLoading ??= new Promise<boolean>(resolve => {
    window.logaSupportSettings = { hideLauncher: true, label: 'LogaRelay help' };
    const script = document.createElement('script');
    script.src = helpCenter + '/widget.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.LogaSupport?.loaded));
    script.onerror = () => {
      widgetLoading = null;
      resolve(false);
    };
    document.body.appendChild(script);
  });
  return widgetLoading.then(loaded => {
    if (loaded) window.LogaSupport?.open();
    return loaded;
  });
}

export function HelpChat() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([{ id: 0, from: 'bot', text: greeting }]);
  const [draft, setDraft] = useState('');
  const [typing, setTyping] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const launcher = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);
  const titleId = useId();
  const panelId = useId();

  const refocus = useRef(false);
  const close = (returnFocus = true) => {
    refocus.current = returnFocus;
    setOpen(false);
  };

  // Focus goes back to the launcher once it is visible again (on phones it hides while the panel is open).
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    launcher.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    input.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: reducedMotion ? 'auto' : 'smooth' });
  }, [messages, typing, reducedMotion]);

  const add = (message: Draft) => setMessages(list => [...list, { ...message, id: nextId.current++ }]);

  /** The bot "thinks" for a beat, so its answer reads as a reply rather than a page change. */
  const reply = (message: Draft) => {
    if (reducedMotion) return add(message);
    setTyping(true);
    window.setTimeout(() => {
      setTyping(false);
      add(message);
    }, 650);
  };

  const askPerson = () => {
    add({ from: 'visitor', text: 'I’d like to talk to a person.' });
    if (!helpCenter) {
      reply({
        from: 'bot',
        text: 'Our team inbox opens with early access, so there’s nobody to hand you to just yet. Until then, the demo shows the whole desk, and the FAQ covers the details.',
        more: { label: 'Open the demo', href: '/demo' },
      });
      return;
    }
    reply({ from: 'bot', text: 'Opening our help center. Your message goes to the team’s queue, and a person replies there.' });
    window.setTimeout(() => {
      void openHelpWidget().then(opened => {
        if (opened) close(false);
        else add({ from: 'bot', text: 'The help center didn’t load. Please try again in a moment.' });
      });
    }, reducedMotion ? 0 : 900);
  };

  const ask = (text: string) => {
    const question = text.trim();
    if (!question) return;
    if (wantsPerson(question) && !findAnswer(question)) return askPerson();
    add({ from: 'visitor', text: question });
    const item = findAnswer(question);
    reply(item
      ? { from: 'bot', text: item.answer[0]!, more: { label: 'Read the full answer', href: '#faq' } }
      : { from: 'bot', text: 'I don’t have a good answer for that yet. Try one of the questions below, or ask a person on the team.' });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    ask(draft);
    setDraft('');
  };

  const asked = new Set(messages.filter(message => message.from === 'visitor').map(message => message.text));
  const offered = suggestions.filter(question => !asked.has(question));

  return (
    <>
      <div id={panelId} role="dialog" aria-labelledby={titleId} hidden={!open}
        className="help-chat fixed inset-0 z-[70] flex flex-col overflow-hidden bg-[#fbfaff] text-[#1d1724] sm:inset-auto sm:bottom-[5.75rem] sm:right-5 sm:h-[min(38rem,calc(100dvh-7.5rem))] sm:w-[23.5rem] sm:rounded-[1.5rem]">
        <header className="relative flex items-center gap-3 bg-[#1d1724] px-5 pb-5 pt-5 text-white">
          <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-[#1d1724]">
            <svg viewBox="0 0 40 40" className="size-5"><path fill="currentColor" d="M5 3h12v17H5z M5 23h30l-8 9h-9l-9 7v-7H5z M20 3h14L20 17z" /></svg>
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-base font-semibold tracking-tight">LogaRelay</h2>
            <p className="text-[.8125rem] text-white/70">Answers from our FAQ. A person when you need one.</p>
          </div>
          <button type="button" onClick={() => close()} aria-label="Close chat"
            className="grid size-9 shrink-0 place-items-center rounded-full text-white/80 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div ref={log} role="log" aria-live="polite" aria-label="Conversation" className="flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-5">
          {messages.map(message => message.from === 'bot' ? (
            <div key={message.id} className="help-chat-msg max-w-[88%]">
              <p className="rounded-2xl rounded-tl-md border border-[#ebe6f2] bg-white px-3.5 py-2.5 text-[.875rem] leading-relaxed shadow-[0_1px_2px_rgb(29_23_36/0.04)]">
                {message.text}
                {message.more && (
                  <a href={message.more.href} onClick={() => message.more!.href.startsWith('#') && close(false)}
                    className="mt-2 block font-semibold text-[#674394] underline-offset-2 hover:underline">{message.more.label} →</a>
                )}
              </p>
            </div>
          ) : (
            <p key={message.id} className="help-chat-msg ml-auto w-fit max-w-[80%] rounded-2xl rounded-tr-md bg-primary px-3.5 py-2.5 text-[.875rem] leading-relaxed text-on-primary">{message.text}</p>
          ))}
          {typing && (
            <p aria-label="Assistant is typing" className="flex w-fit gap-1 rounded-2xl rounded-tl-md border border-[#ebe6f2] bg-white px-3.5 py-3.5">
              {[0, 1, 2].map(dot => <span key={dot} aria-hidden="true" className="help-chat-dot size-1.5 rounded-full bg-[#9a91a4]" style={{ animationDelay: dot * 140 + 'ms' }} />)}
            </p>
          )}
          {!typing && (
            <div className="flex flex-wrap gap-2 pt-1">
              {offered.map(question => (
                <button key={question} type="button" onClick={() => ask(question)}
                  className="rounded-full border border-[#dcd0f2] bg-white px-3 py-1.5 text-left text-[.8125rem] font-medium text-[#4b2f73] hover:border-[#b393f2] hover:bg-[#f5efff] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#674394]">
                  {question}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-[#ebe6f2] bg-white px-4 pb-4 pt-3">
          <form onSubmit={submit} className="flex items-center gap-2 rounded-full border border-[#dcd5e6] bg-white py-1 pl-4 pr-1 focus-within:border-[#b393f2] focus-within:ring-2 focus-within:ring-[#c4a7ff]/40">
            <label htmlFor={panelId + '-input'} className="sr-only">Ask a question</label>
            <input ref={input} id={panelId + '-input'} value={draft} onChange={event => setDraft(event.target.value)} maxLength={500}
              placeholder="Ask about LogaRelay" autoComplete="off"
              className="min-w-0 flex-1 bg-transparent py-2 text-base text-[#1d1724] outline-none placeholder:text-[#8a8195] sm:text-sm" />
            <button type="submit" disabled={!draft.trim()} aria-label="Send"
              className="grid size-9 shrink-0 place-items-center rounded-full bg-[#1d1724] text-white transition-opacity disabled:opacity-30">
              <ArrowUp size={16} aria-hidden="true" />
            </button>
          </form>
          <button type="button" onClick={askPerson}
            className="mx-auto mt-2.5 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[.8125rem] font-semibold text-[#4b4256] hover:bg-[#f4f1f7] hover:text-[#1d1724]">
            <UserRound size={14} aria-hidden="true" /> Talk to a person
          </button>
        </div>
      </div>

      <button ref={launcher} type="button" onClick={() => (open ? close() : setOpen(true))}
        aria-expanded={open} aria-controls={panelId} aria-haspopup="dialog"
        aria-label={open ? 'Close chat' : 'Chat with LogaRelay'}
        className={'help-chat-launcher fixed bottom-5 right-5 z-[71] grid size-14 place-items-center rounded-full bg-primary text-[#1d1724] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#674394] ' + (open ? 'max-sm:hidden' : '')}>
        {open ? <ChevronDown size={24} aria-hidden="true" />
          : <svg viewBox="0 0 40 40" aria-hidden="true" className="size-6"><path fill="currentColor" d="M5 3h12v17H5z M5 23h30l-8 9h-9l-9 7v-7H5z M20 3h14L20 17z" /></svg>}
      </button>
    </>
  );
}
