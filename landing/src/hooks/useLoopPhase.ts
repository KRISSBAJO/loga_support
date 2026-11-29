import { useEffect, useState } from 'react';
import { usePrefersReducedMotion } from './useMediaQuery';

/**
 * Steps through phases of the given lengths (milliseconds) in a loop while `active` is true,
 * which is how the small card animations play when they scroll into view.
 * Under prefers-reduced-motion nothing cycles: the caller's `restPhase` is shown instead.
 */
export function useLoopPhase(durations: readonly number[], active: boolean, restPhase: number): number {
  const reducedMotion = usePrefersReducedMotion();
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    if (!active || reducedMotion) return;
    const timer = window.setTimeout(
      () => setPhase((current) => (current + 1) % durations.length),
      durations[phase] ?? 2000,
    );
    return () => window.clearTimeout(timer);
  }, [active, reducedMotion, phase, durations]);

  return reducedMotion ? restPhase : phase;
}
