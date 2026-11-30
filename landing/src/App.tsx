import { useState, type ReactNode } from 'react';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useTheme } from './hooks/useTheme';
import { AiLoop } from './components/sections/AiLoop';
import { Audiences } from './components/sections/Audiences';
import { Faq } from './components/sections/Faq';
import { Features } from './components/sections/Features';
import { Footer } from './components/sections/Footer';
import { Hero } from './components/sections/Hero';
import { Integrate } from './components/sections/Integrate';
import { Nav } from './components/sections/Nav';
import { VerifiedVsClaimed } from './components/sections/VerifiedVsClaimed';

function MobileDetails({ label, children }: { label: string; children: ReactNode }) {
  const mobile = useMediaQuery('(max-width: 47.999rem)');
  if (!mobile) return <>{children}</>;
  return (
    <details className="border-t border-line bg-bg">
      <summary className="landing-container cursor-pointer py-4 text-sm font-semibold text-primary-ink">{label}</summary>
      {children}
    </details>
  );
}
export function App() {
  const [inboxVisit, setInboxVisit] = useState(0);
  const [demoVisit, setDemoVisit] = useState(window.location.hash === '#ticket-demo' ? 1 : 0);
  const { theme, toggle } = useTheme();

  return (
    <div id="top" className="min-h-screen">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-primary"
      >
        Skip to content
      </a>
      <Nav onInbox={() => setInboxVisit(count => count + 1)} onExplore={() => setDemoVisit(count => count + 1)} theme={theme} onToggleTheme={toggle} />
      <main id="main">
        <Hero key={demoVisit} demoVisit={demoVisit} />
        <Audiences key={inboxVisit} />
        <MobileDetails label="Compare verified and unverified tickets"><VerifiedVsClaimed /></MobileDetails>
        <MobileDetails label="Explore workspace tools"><Features /></MobileDetails>
        <AiLoop />
        <Integrate />

        <Faq />
      </main>
      <Footer />
    </div>
  );
}
