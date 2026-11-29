import "@fontsource-variable/geist";
import type { ReactNode } from "react";
import { BrandLogo } from "../lib/brand.tsx";

// The frame for sign-in and registration: a plain white page, the logo at the
// top, and one thing to do in the middle. Nothing else competes for attention.

export const primaryButton =
  "inline-flex h-12 items-center justify-center rounded-2xl bg-primary px-6 text-[15px] font-semibold text-on-primary transition hover:bg-primary-hover disabled:opacity-50";
export const secondaryButton =
  "inline-flex h-12 items-center justify-center rounded-2xl border border-line bg-white px-5 text-[15px] font-semibold transition hover:bg-canvas";
export const fieldClass =
  "h-12 w-full rounded-2xl border border-line bg-white px-4 text-base outline-none transition placeholder:text-muted/50 focus:border-ink focus:ring-4 focus:ring-ink/5";
export const linkClass = "font-semibold text-ink underline decoration-line decoration-2 underline-offset-4 transition hover:decoration-ink";

interface Props {
  /** Shows "Step 2 of 6" as a row of segments. Omit on screens that are not a numbered step. */
  step?: { current: number; total: number };
  children: ReactNode;
  footer?: ReactNode;
}

export function Shell({ step, children, footer }: Props) {
  return (
    <div className="auth-theme flex min-h-full flex-col bg-white">
      <header className="flex justify-center pt-10">
        <BrandLogo />
      </header>

      {/* Anchored from the top, not centred vertically, so the question does not jump as steps change height. */}
      <main className="flex flex-1 justify-center px-6 pb-12 pt-[8vh]">
        <div className="w-full max-w-md">
          {step && (
            <div className="mb-8">
              <div
                role="progressbar"
                aria-label="Progress"
                aria-valuemin={1}
                aria-valuemax={step.total}
                aria-valuenow={step.current}
                className="flex gap-1.5"
              >
                {Array.from({ length: step.total }, (_, index) => (
                  <span
                    key={index}
                    className={`h-1 flex-1 rounded-full transition-colors duration-300 ${index < step.current ? "bg-ink" : "bg-line"}`}
                  />
                ))}
              </div>
              <p className="mt-3 text-xs font-medium text-muted">
                Step {step.current} of {step.total}
              </p>
            </div>
          )}
          {children}
        </div>
      </main>

      {footer && <footer className="px-6 pb-10 text-center text-sm text-muted">{footer}</footer>}
    </div>
  );
}

/** A big, single question with an optional line of help under it. */
export function Question(props: { title: string; hint?: string; children: ReactNode }) {
  return (
    <>
      <h1 className="text-balance text-[2rem] font-semibold leading-[1.15] tracking-tight">{props.title}</h1>
      {props.hint && <p className="mt-2.5 text-[15px] leading-relaxed text-muted">{props.hint}</p>}
      <div className="mt-8">{props.children}</div>
    </>
  );
}
