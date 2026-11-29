import { useCallback, useEffect, useState } from 'react';

interface PlayerState {
  step: number;
  /** Milliseconds played within the current step. */
  elapsed: number;
}

interface DemoPlayerOptions {
  /** Start playing on mount. False under prefers-reduced-motion. */
  initialStep: number;
  autoPlay: boolean;
  /** The clock only runs while this is true (the demo is on screen and the tab is visible). */
  active: boolean;
}

export interface DemoPlayer {
  step: number;
  elapsed: number;
  duration: number;
  /** 0 to 1 within the current step. */
  progress: number;
  playing: boolean;
  toggle: () => void;
  goTo: (step: number) => void;
}

const TICK_MS = 60;

/**
 * A small clock for the hero demo: it advances through steps of fixed length, loops,
 * can be paused, and can jump to any step. Everything the demo shows is derived from
 * (step, elapsed), which keeps pause, resume and jump trivially correct.
 */
export function useDemoPlayer(durations: readonly number[], { initialStep, autoPlay, active }: DemoPlayerOptions): DemoPlayer {
  const durationOf = useCallback((step: number) => durations[step] ?? 0, [durations]);

  const [playing, setPlaying] = useState(autoPlay);
  const [state, setState] = useState<PlayerState>(() => ({
    step: initialStep,
    // When not auto-playing, show the first step already complete rather than a blank start.
    elapsed: autoPlay ? 0 : durationOf(initialStep),
  }));

  // If the visitor turns on reduced motion while the page is open, stop.
  useEffect(() => {
    if (!autoPlay) setPlaying(false);
  }, [autoPlay]);

  useEffect(() => {
    if (!playing || !active) return;

    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      // Clamp so a throttled background tab cannot skip several steps at once.
      const delta = Math.min(now - last, 250);
      last = now;

      setState((previous) => {
        const elapsed = previous.elapsed + delta;
        if (elapsed >= durationOf(previous.step)) {
          return { step: (previous.step + 1) % durations.length, elapsed: 0 };
        }
        return { step: previous.step, elapsed };
      });
    }, TICK_MS);

    return () => window.clearInterval(timer);
  }, [playing, active, durations.length, durationOf]);

  const toggle = useCallback(() => {
    if (!playing) {
      // Resuming from a finished step replays it instead of skipping straight past it.
      setState((previous) =>
        previous.elapsed >= durationOf(previous.step) ? { step: previous.step, elapsed: 0 } : previous,
      );
    }
    setPlaying(!playing);
  }, [playing, durationOf]);

  const goTo = useCallback(
    (step: number) => {
      // While paused, jump to the step's finished state so everything in it is readable.
      setState({ step, elapsed: playing ? 0 : durationOf(step) });
    },
    [playing, durationOf],
  );

  const duration = durationOf(state.step);
  return {
    step: state.step,
    elapsed: state.elapsed,
    duration,
    progress: duration > 0 ? Math.min(state.elapsed / duration, 1) : 1,
    playing,
    toggle,
    goTo,
  };
}
