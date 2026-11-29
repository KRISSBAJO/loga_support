/** Partially typed text with an optional blinking caret. */
export function Typed({ text, caret }: { text: string; caret: boolean }) {
  return (
    <>
      {text}
      {caret ? <span className="ml-px inline-block h-[1.05em] w-px translate-y-[0.15em] animate-caret bg-current" /> : null}
    </>
  );
}
