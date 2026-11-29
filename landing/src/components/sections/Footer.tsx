import { ArrowRight, ArrowUp } from 'lucide-react';
import { footer, site } from '../../content/site';
import { Container } from '../ui/Container';
import { Logo } from '../ui/Logo';

export function Footer() {
  return (
    <footer id="footer" className="bg-[#252127] text-[#fafaf4]">
      <Container>
        <div className="grid gap-8 py-10 md:grid-cols-[minmax(18rem,0.85fr)_1.5fr] md:gap-12 md:py-12">
          <div>
            <a href="#top" aria-label="LogaSupport home" className="inline-flex rounded">
              <Logo footer />
            </a>
            <p className="mt-3 max-w-[34ch] text-base leading-relaxed text-[#d8d0d9]">{footer.blurb}</p>
            <a href="#ticket-demo" className="mt-4 inline-flex items-center gap-2 rounded text-sm font-semibold text-primary hover:underline">
              Explore the demo <ArrowRight size={15} aria-hidden="true" />
            </a>
          </div>
          <nav aria-label="Footer" className="grid max-w-xl grid-cols-2 gap-6 md:gap-12">
            {footer.groups.map(group => (
              <div key={group.title}>
                <h2 className="mb-2 text-base font-semibold">{group.title}</h2>
                <ul className="space-y-1">
                  {group.links.map(link => <li key={link.id}>
                    <a href={`#${link.id}`} className="inline-block rounded py-1.5 text-sm text-[#d8d0d9] transition-colors hover:text-primary hover:underline">{link.label}</a>
                  </li>)}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="flex items-center justify-between gap-4 border-t border-white/15 py-3 text-xs text-[#d8d0d9]">
          <span>&copy; {new Date().getFullYear()} {site.name}</span>
          <a href="#top" className="inline-flex items-center gap-2 rounded py-2 hover:text-white">
            Back to top <ArrowUp size={14} aria-hidden="true" />
          </a>
        </div>
      </Container>
    </footer>
  );
}
