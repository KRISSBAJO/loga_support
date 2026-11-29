import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
}

interface TabListProps<T extends string> {
  /** Prefix for tab and panel ids; pair with tabId() and panelId(). */
  idBase: string;
  label: string;
  items: readonly TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  variant?: 'segmented' | 'code';
  className?: string;
}

export function tabId(idBase: string, id: string): string {
  return `${idBase}-tab-${id}`;
}

export function panelId(idBase: string, id: string): string {
  return `${idBase}-panel-${id}`;
}

/**
 * An accessible tab list: roving tabindex, arrow keys, Home and End.
 * The caller renders the panel with role="tabpanel", id={panelId()} and aria-labelledby={tabId()}.
 */
export function TabList<T extends string>({
  idBase,
  label,
  items,
  value,
  onChange,
  variant = 'segmented',
  className,
}: TabListProps<T>) {
  const list = useRef<HTMLDivElement | null>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = items.findIndex((item) => item.id === value);
    let next = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % items.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;

    event.preventDefault();
    const target = items[next];
    if (!target) return;
    onChange(target.id);
    list.current?.querySelector<HTMLElement>(`#${CSS.escape(tabId(idBase, target.id))}`)?.focus();
  }

  const segmented = variant === 'segmented';

  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cn(
        segmented
          ? 'no-scrollbar inline-flex max-w-full overflow-x-auto rounded-xl border border-line bg-subtle p-1'
          : 'no-scrollbar flex gap-1 overflow-x-auto',
        className,
      )}
    >
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            id={tabId(idBase, item.id)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={panelId(idBase, item.id)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.id)}
            className={cn(
              'shrink-0 whitespace-nowrap text-sm font-medium transition-colors',
              segmented
                ? cn(
                    'rounded-lg px-3 py-2 sm:px-4',
                    selected ? 'bg-surface text-ink shadow-card ring-1 ring-line' : 'text-ink-2 hover:text-ink',
                  )
                : cn(
                    'rounded-t-lg border-b-2 px-3 py-2.5 focus-visible:outline-primary',
                    selected
                      ? 'border-primary text-code-ink'
                      : 'border-transparent text-code-dim hover:text-code-ink',
                  ),
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
