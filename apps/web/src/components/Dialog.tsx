import { useEffect, type ReactNode } from "react";

/**
 * The frame for a deliberate act: a centred panel over a dimmed page, with an
 * icon, a title and a line under it. Escape or a click outside closes it,
 * unless `dismissable` is false.
 */
export function Dialog(props: {
  title: string;
  subtitle?: ReactNode;
  icon: ReactNode;
  onClose: () => void;
  dismissable?: boolean;
  children: ReactNode;
}) {
  const { onClose } = props;
  const dismissable = props.dismissable ?? true;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dismissable) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismissable, onClose]);

  return (
    <div
      className="fixed inset-0 z-30 flex justify-center overflow-y-auto bg-ink/40 p-4 backdrop-blur-[2px]"
      onClick={() => dismissable && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
        className="my-auto w-full max-w-lg rounded-3xl border border-line bg-surface p-7 text-sm shadow-lift sm:p-8"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-sunken text-ink">{props.icon}</span>
          <div className="min-w-0">
            <h2 id="dialog-title" className="text-xl font-medium tracking-tight">
              {props.title}
            </h2>
            {props.subtitle && <p className="mt-1 leading-relaxed text-muted">{props.subtitle}</p>}
          </div>
        </div>
        {props.children}
      </div>
    </div>
  );
}
