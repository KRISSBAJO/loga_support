import { CircleCheck } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ApiError, request } from "../lib/api.ts";

// The pieces every page of the console is made from.

/** Loads one console view, with a reload function and a place for failures to show. */
export function useOps<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await request<T>(path));
      setError(null);
    } catch (caught) {
      setError(caught instanceof ApiError && caught.status === 401 ? "Your operator session has ended. Reload to sign in again." : caught instanceof ApiError && caught.status === 403 ? "Your operator role does not include this page." : "Could not load this view.");
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, load, setError };
}

export function Problem({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="mb-5 rounded-xl bg-danger-soft px-4 py-3 text-danger">
      {text}
    </p>
  ) : null;
}

export function Stat(props: { label: string; value: number | string; bad?: boolean; onClick?: (() => void) | undefined }) {
  const alarm = props.bad === true && props.value !== 0;
  return (
    <button
      onClick={props.onClick}
      disabled={!props.onClick}
      className={`flex min-h-32 flex-col justify-between rounded-2xl border p-5 text-left transition-[border-color,box-shadow] ${
        alarm ? "border-danger/30 bg-danger-soft" : "border-line bg-surface"
      } ${props.onClick ? "hover:border-line-strong hover:shadow-card" : ""}`}
    >
      <span className={`leading-snug ${alarm ? "font-medium text-danger" : "text-muted"}`}>{props.label}</span>
      <span className={`mt-4 text-[2.5rem] font-medium leading-none tabular-nums tracking-[-0.04em] ${alarm ? "text-danger" : ""}`}>
        {typeof props.value === "number" ? props.value.toLocaleString() : props.value}
      </span>
    </button>
  );
}

export function Table({ head, children, empty }: { head: string[]; children: ReactNode; empty: string | false }) {
  if (empty) {
    return (
      <div className="rounded-2xl border border-dashed border-line-strong px-5 py-14 text-center">
        <CircleCheck size={22} className="mx-auto text-verified" aria-hidden="true" />
        <p className="mt-3 text-muted">{empty}</p>
      </div>
    );
  }
  return (
    <div className="quiet-scroll overflow-x-auto rounded-2xl border border-line">
      <table className="w-full text-left">
        <thead className="bg-canvas text-xs text-muted">
          <tr>
            {head.map((label, index) => (
              <th key={index} className="whitespace-nowrap px-5 py-3 font-medium">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
export const cell = "border-t border-line px-5 py-3.5 align-top";

