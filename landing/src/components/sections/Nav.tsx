import { ChevronDown, Menu, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { navLinks, site } from '../../content/site';
import { useDeskSession } from '../../hooks/useDeskSession';
import { useScrollSpy } from '../../hooks/useScrollSpy';
import { docsUrl } from '../../lib/docsUrl';
import type { Theme } from '../../hooks/useTheme';
import { cn } from '../../lib/cn';
import { Container } from '../ui/Container';
import { Logo } from '../ui/Logo';
import { ThemeToggle } from '../ui/ThemeToggle';

interface NavProps {
  theme: Theme;
  onToggleTheme: () => void;
}

export function Nav({ theme, onToggleTheme }: NavProps) {
  const deskUrl = import.meta.env.VITE_AGENT_DESK_URL || (import.meta.env.DEV ? 'http://localhost:4301/' : '/desk/');
  // Someone already signed in is offered their desk, not the sign-in page.
  const session = useDeskSession();
  const enter = session ? 'Open your desk' : 'Sign in';
  // "Sign in" says so, so that a browser still holding a demo visit gets the sign-in page and not the demo again.
  const enterUrl = session ? deskUrl : `${deskUrl}?signin`;
  const actions = (
    <>
      <a className="rounded-full border border-line-strong px-4 py-2 text-sm font-semibold text-ink hover:bg-subtle" href={enterUrl}>{enter}</a>
      <a className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover" href="/demo">View demo</a>
    </>
  );
  const ids = useMemo(() => navLinks.map((link) => link.id), []);
  const activeId = useScrollSpy(ids);
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const menuButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Close the mobile menu on Escape, and when the layout grows past the mobile breakpoint.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        menuButton.current?.focus();
      }
    };
    const wide = window.matchMedia('(min-width: 1024px)');
    const onWide = () => {
      if (wide.matches) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    wide.addEventListener('change', onWide);
    return () => {
      window.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', onWide);
    };
  }, [open]);

  return (
    <header
      className={cn(
        'sticky top-0 z-50 border-b transition-[background-color,border-color,box-shadow] duration-300',
        scrolled || open ? 'border-line bg-bg/85 backdrop-blur-md' : 'border-line bg-bg',
      )}
    >
      <div className="landing-container">
        <div className="hidden h-9 items-center justify-end gap-5 text-xs font-medium text-ink-2 lg:flex">
          <a href={enterUrl} className={session ? 'font-semibold text-ink hover:underline' : 'hover:text-ink'} title={session ? `Signed in to ${session.workspace}` : undefined}>{enter}</a>
          <a href={docsUrl} className="hover:text-ink">Developers</a>
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
        </div>
        <div className="flex h-16 items-center justify-between gap-3 lg:h-[4.5rem]">
          <a href="#top" className="-ml-1 rounded-lg p-1" aria-label={`${site.name}, back to top`}>
            <Logo />
          </a>
          <nav aria-label="Main navigation" className="mx-auto hidden items-center gap-5 lg:flex">
            {[
              { title: 'Platform', links: navLinks.filter(link => ['audiences', 'features'].includes(link.id)) },
              { title: 'Resources', links: navLinks.filter(link => ['integrate', 'faq'].includes(link.id)) },
            ].map(group => (
              <details key={group.title} name="desktop-navigation" className="group relative"
                onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector('summary')?.focus();
                  }
                }}>
                <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-3 text-sm font-semibold text-ink hover:text-primary-ink">
                  {group.title}<ChevronDown size={14} className="transition-transform group-open:rotate-180" />
                </summary>
                <div className="absolute left-0 top-full z-10 w-52 rounded-xl border border-line bg-surface p-2 shadow-card">
                  {group.links.map(link => <a key={link.id} href={link.id === 'integrate' ? docsUrl : '#' + link.id}
                    onClick={event => { const menu = event.currentTarget.closest('details'); if (menu) menu.open = false; }}
                    className="block rounded-lg px-3 py-3 text-sm font-medium text-ink hover:bg-subtle">{link.label}</a>)}
                </div>
              </details>
            ))}
            <a href="#how" className="px-2 py-3 text-sm font-semibold text-ink hover:text-primary-ink">How it works</a>
          </nav>

          <div className="flex items-center gap-2">
            <div className="hidden items-center gap-2 lg:flex">
              <a href="/demo" className="rounded-2xl bg-primary px-5 py-3 text-sm font-semibold text-on-primary hover:bg-primary-hover">View demo</a>
            </div>
            <span className="lg:hidden"><ThemeToggle theme={theme} onToggle={onToggleTheme} /></span>
            <button
              ref={menuButton}
              type="button"
              onClick={() => setOpen((value) => !value)}
              aria-expanded={open}
              aria-controls="mobile-menu"
              aria-label={open ? 'Close menu' : 'Open menu'}
              className="inline-flex size-9 items-center justify-center rounded-lg border border-line bg-surface text-ink lg:hidden"
            >
              {open ? <X className="size-4" aria-hidden="true" /> : <Menu className="size-4" aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>

      <div id="mobile-menu" hidden={!open} className="absolute inset-x-0 top-full max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain border-y border-line bg-bg shadow-lg lg:hidden">
        <Container>
          <nav aria-label="Sections" className="py-3">
            <ul className="grid gap-0.5">
              {navLinks.map((link) => {
                const active = link.id === activeId;
                return (
                  <li key={link.id}>
                    <a
                      href={link.id === 'integrate' ? docsUrl : `#${link.id}`}
                      onClick={() => setOpen(false)}
                      aria-current={active ? 'location' : undefined}
                      className={cn(
                        'flex items-center justify-between rounded-lg px-3 py-3 text-base font-medium',
                        active ? 'bg-primary-soft text-primary-ink' : 'text-ink hover:bg-subtle',
                      )}
                    >
                      {link.label}
                    </a>
                  </li>
                );
              })}
            </ul>
            <div className="mt-2 flex items-center gap-2">{actions}</div>
          </nav>
        </Container>
      </div>
    </header>
  );
}
