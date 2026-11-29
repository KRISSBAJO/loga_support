import type { CSSProperties, ReactNode } from 'react';
import { useInView } from '../../hooks/useInView';
import { cn } from '../../lib/cn';

interface RevealProps {
  children: ReactNode;
  className?: string;
  /** Stagger in milliseconds, for items revealed as a group. */
  delay?: number;
}

/**
 * Fades content up the first time it scrolls into view.
 * Under prefers-reduced-motion the CSS shows it immediately with no movement.
 */
export function Reveal({ children, className, delay = 0 }: RevealProps) {
  const [ref, inView] = useInView<HTMLDivElement>({ once: true, rootMargin: '0px 0px -8% 0px' });
  const style: CSSProperties | undefined = delay > 0 ? { transitionDelay: `${delay}ms` } : undefined;

  return (
    <div ref={ref} className={cn('reveal', className)} data-visible={inView} style={style}>
      {children}
    </div>
  );
}
