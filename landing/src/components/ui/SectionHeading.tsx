import { cn } from '../../lib/cn';
import { Reveal } from './Reveal';

interface SectionHeadingProps {
  /** id for the <h2>, referenced by the section's aria-labelledby. */
  id: string;
  eyebrow?: string;
  title: string;
  /** At most one sentence. */
  lede?: string;
  className?: string;
}

/** Every section opens the same way: centred eyebrow, a short heading, one sentence. */
export function SectionHeading({ id, eyebrow, title, lede, className }: SectionHeadingProps) {
  return (
    <Reveal className={cn('mx-auto max-w-2xl text-center', className)}>
      {eyebrow && <p className="mb-3 text-sm font-medium text-ink-2">{eyebrow}</p>}
      <h2 id={id} className="landing-heading">
        {title}
      </h2>
      {lede ? <p className="mt-4 text-base leading-relaxed text-ink-2 sm:text-lg">{lede}</p> : null}
    </Reveal>
  );
}
