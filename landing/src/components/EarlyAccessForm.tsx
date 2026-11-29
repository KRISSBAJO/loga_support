import { ArrowRight, CircleAlert, CircleCheck, Info, LoaderCircle } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { earlyAccess } from '../content/site';
import { cn } from '../lib/cn';
import { isValidEmail, submitEarlyAccess } from '../lib/submitEarlyAccess';

type FormState =
  | { kind: 'idle' }
  | { kind: 'invalid' }
  | { kind: 'submitting' }
  | { kind: 'success' }
  | { kind: 'not_configured' }
  | { kind: 'error'; message: string };

interface EarlyAccessFormProps {
  /** Must be unique on the page: the form appears in the hero and again near the footer. */
  id: string;
  className?: string;
  align?: 'left' | 'center';
}

export function EarlyAccessForm({ id, className, align = 'left' }: EarlyAccessFormProps) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<FormState>({ kind: 'idle' });

  const inputId = `${id}-email`;
  const messageId = `${id}-message`;
  const submitting = state.kind === 'submitting';

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    if (!isValidEmail(email)) {
      setState({ kind: 'invalid' });
      document.getElementById(inputId)?.focus();
      return;
    }

    setState({ kind: 'submitting' });
    const result = await submitEarlyAccess(email);

    if (result.status === 'success') {
      setState({ kind: 'success' });
      setEmail('');
    } else if (result.status === 'not_configured') {
      setState({ kind: 'not_configured' });
    } else {
      setState({ kind: 'error', message: result.message });
    }
  }

  const invalid = state.kind === 'invalid';

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      className={cn('w-full max-w-md', align === 'center' && 'mx-auto', className)}
      aria-label="Early access sign-up"
    >
      <label htmlFor={inputId} className="sr-only">
        {earlyAccess.label}
      </label>
      <div
        className={cn(
          'flex flex-col gap-2 rounded-xl border bg-surface p-1.5 shadow-card transition-colors sm:flex-row sm:items-center',
          invalid || state.kind === 'error' ? 'border-danger' : 'border-line-strong focus-within:border-primary',
        )}
      >
        <input
          id={inputId}
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          spellCheck={false}
          required
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (state.kind !== 'idle' && state.kind !== 'submitting') setState({ kind: 'idle' });
          }}
          placeholder={earlyAccess.placeholder}
          aria-invalid={invalid}
          aria-describedby={state.kind === 'idle' || submitting ? undefined : messageId}
          disabled={submitting}
          className="h-11 min-w-0 flex-1 rounded-lg bg-transparent px-3 text-[0.95rem] text-ink placeholder:text-ink-3 focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={submitting}
          className="group inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-progress disabled:opacity-80"
        >
          {submitting ? (
            <>
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              {earlyAccess.submitting}
            </>
          ) : (
            <>
              {earlyAccess.button}
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
            </>
          )}
        </button>
      </div>

      {/* One live region for every outcome, so screen readers hear the result. */}
      <div id={messageId} aria-live="polite" className={cn('min-h-6 pt-2 text-sm', align === 'center' && 'text-center')}>
        {state.kind === 'invalid' ? (
          <Message tone="danger" icon={<CircleAlert className="size-4" aria-hidden="true" />}>
            {earlyAccess.invalid}
          </Message>
        ) : null}
        {state.kind === 'error' ? (
          <Message tone="danger" icon={<CircleAlert className="size-4" aria-hidden="true" />}>
            {state.message}
          </Message>
        ) : null}
        {state.kind === 'not_configured' ? (
          <Message tone="neutral" icon={<Info className="size-4" aria-hidden="true" />}>
            {earlyAccess.notConfigured}
          </Message>
        ) : null}
        {state.kind === 'success' ? (
          <Message tone="ok" icon={<CircleCheck className="size-4" aria-hidden="true" />}>
            {earlyAccess.success}
          </Message>
        ) : null}
      </div>
    </form>
  );
}

function Message({
  tone,
  icon,
  children,
}: {
  tone: 'danger' | 'ok' | 'neutral';
  icon: ReactNode;
  children: ReactNode;
}) {
  const tones = { danger: 'text-danger', ok: 'text-ok', neutral: 'text-ink-2' } as const;
  return (
    <p className={cn('inline-flex items-start gap-1.5 text-left leading-snug', tones[tone])}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span>{children}</span>
    </p>
  );
}
