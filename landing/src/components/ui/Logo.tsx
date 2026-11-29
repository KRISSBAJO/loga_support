import { site } from '../../content/site';
import { cn } from '../../lib/cn';

export function Logo({ className, footer = false }: { className?: string; footer?: boolean }) {
  return (
    <span className={cn('inline-flex items-center', footer ? 'gap-2 text-[#fafaf4]' : 'flex-col justify-center gap-1 text-ink', className)}>
      <svg viewBox="0 0 40 40" className={footer ? "size-9 text-primary" : "h-7 w-8 lg:h-9 lg:w-10"} aria-hidden="true">
        <path fill="currentColor" d="M5 3h12v17H5z M5 23h30l-8 9h-9l-9 7v-7H5z M20 3h14L20 17z" />
      </svg>
      <span className={cn("font-bold leading-none tracking-[-.055em]", footer ? "text-2xl" : "text-[.98rem] lg:text-lg lg:leading-none")}>{site.name}</span>
    </span>
  );
}