import { cta, earlyAccess } from '../../content/site';
import { EarlyAccessForm } from '../EarlyAccessForm';
import { Container } from '../ui/Container';
import { Reveal } from '../ui/Reveal';

export function EarlyAccess() {
  return (
    <section id={earlyAccess.sectionId} aria-labelledby="early-access-title" className="relative overflow-hidden border-t border-line py-24 lg:py-32">
      <div aria-hidden="true" className="hero-field pointer-events-none absolute inset-x-0 top-0 -z-10 h-full" />
      <Container>
        <Reveal className="mx-auto max-w-2xl text-center">
          <p className="text-[0.8125rem] font-medium text-primary-ink">{cta.eyebrow}</p>
          <h2
            id="early-access-title"
            className="mt-3 text-4xl font-semibold leading-[1.05] tracking-[-0.035em] text-ink sm:text-6xl"
          >
            {cta.title}
          </h2>
          <p className="mt-5 text-base leading-relaxed text-ink-2 sm:text-lg">{cta.lede}</p>
          <div className="mt-8">
            <EarlyAccessForm id="cta-form" align="center" />
          </div>
        </Reveal>
      </Container>
    </section>
  );
}
