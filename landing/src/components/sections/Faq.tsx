import { Minus, Plus, Search, X } from 'lucide-react';
import { useState } from 'react';
import { faq } from '../../content/site';
import { Container } from '../ui/Container';

export function Faq() {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const terms = query.toLowerCase().trim().split(/\s+/);
  const results = faq.items.filter(item => {
    const text = [item.question, ...item.answer].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });

  return (
    <section id={faq.id} aria-labelledby="faq-title" className="scroll-mt-24 border-t border-line bg-bg landing-space">
      <Container>
        <div className="grid items-start gap-10 lg:grid-cols-[0.8fr_1.4fr] lg:gap-20">
          <div className="lg:sticky lg:top-36">
            <h2 id="faq-title" className="max-w-[10ch] text-balance landing-heading">Frequently asked questions<span className="text-primary-ink">.</span></h2>
            <div className="mt-7 flex max-w-sm items-center gap-3 rounded-xl border border-line-strong bg-surface px-4 focus-within:ring-2 focus-within:ring-primary-ink">
              <Search size={18} aria-hidden="true" className="shrink-0 text-ink-2" />
              <input type="text" aria-label="Search questions and answers" placeholder="Search questions" value={query} onChange={event => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent py-3 text-base text-ink outline-none placeholder:text-ink-3" />
              {query && <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="rounded p-1 text-ink"><X size={16} /></button>}
            </div>
          </div>
          <div className="min-w-0 border-t border-line-strong">
            <p role="status" className="sr-only">{results.length} matching questions</p>
            {results.map(item => {
              const expanded = open === item.question;
              const id = 'faq-' + faq.items.indexOf(item);
              const Icon = expanded ? Minus : Plus;
              return (
                <div key={id} className="border-b border-line-strong">
                  <h3>
                    <button type="button" id={id + '-button'} aria-expanded={expanded} aria-controls={id + '-answer'}
                      onClick={() => setOpen(expanded ? null : item.question)}
                      className="group flex w-full items-center justify-between gap-5 py-5 text-left text-lg font-medium leading-snug tracking-tight text-ink sm:py-6 sm:text-xl">
                      {item.question}
                      <span className={'grid size-8 shrink-0 place-items-center rounded-full transition-colors ' + (expanded ? 'bg-primary text-on-primary' : 'bg-subtle text-ink group-hover:bg-primary-soft')}><Icon size={16} aria-hidden="true" /></span>
                    </button>
                  </h3>
                  <div id={id + '-answer'} role="region" aria-labelledby={id + '-button'} hidden={!expanded} className="max-w-[66ch] space-y-4 pb-7 text-base leading-7 text-ink-2">
                    {item.answer.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
                  </div>
                </div>
              );
            })}
            {results.length === 0 && <p className="py-6 text-ink-2">No matching questions. Try “email,” “mobile,” or “pricing.”</p>}
          </div>
        </div>
      </Container>
    </section>
  );
}
