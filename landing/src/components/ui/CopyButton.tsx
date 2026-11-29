import { Check, Copy, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { integrate } from '../../content/site';

type CopyState = 'idle' | 'copied' | 'failed';

async function writeToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the selection-based fallback below.
  }

  // Fallback for contexts without the async clipboard API.
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  async function handleClick() {
    const ok = await writeToClipboard(text);
    setState(ok ? 'copied' : 'failed');
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2200);
  }

  const text_ = state === 'copied' ? integrate.copied : state === 'failed' ? integrate.copyFailed : integrate.copy;

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={`${integrate.copy} ${label}`}
      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-code-line bg-code-raised px-2.5 text-xs font-medium text-code-ink transition-colors hover:border-code-dim focus-visible:outline-primary"
    >
      {state === 'copied' ? (
        <Check className="size-3.5" aria-hidden="true" />
      ) : state === 'failed' ? (
        <X className="size-3.5" aria-hidden="true" />
      ) : (
        <Copy className="size-3.5" aria-hidden="true" />
      )}
      <span aria-live="polite">{text_}</span>
    </button>
  );
}
