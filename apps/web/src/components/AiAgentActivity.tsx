import { useEffect, useState } from "react";
import { api, type AiAgentTurn } from "../lib/api.ts";
import { timeAgo } from "../lib/time.ts";

// What the AI agent did on a request, for the details panel: each time it
// answered, closed or handed over, why, and the articles it used.

const LABEL: Record<AiAgentTurn["status"], string> = {
  pending: "About to answer",
  working: "Answering",
  answered: "Answered",
  resolved: "Closed it as solved",
  handed_over: "Handed to the team",
  failed: "Could not answer",
};

export function useAiAgentActivity(ticketId: string, refresh: unknown, involved: boolean) {
  const [turns, setTurns] = useState<AiAgentTurn[] | null>(null);
  useEffect(() => {
    if (!involved) {
      setTurns(null);
      return;
    }
    let live = true;
    api.ticketAiAgent(ticketId).then((answer) => live && setTurns(answer.turns), () => undefined);
    return () => {
      live = false;
    };
  }, [ticketId, refresh, involved]);
  return turns;
}

export function AiAgentActivity({ turns }: { turns: AiAgentTurn[] }) {
  if (turns.length === 0) return <p className="text-[13px] text-muted">Nothing yet.</p>;
  return (
    <ol className="space-y-3">
      {turns.map((turn, index) => (
        <li key={index} className="text-[13px] leading-relaxed">
          <p className="flex items-baseline justify-between gap-2">
            <span className={`font-semibold ${turn.status === "handed_over" || turn.status === "failed" ? "text-note-ink" : "text-ink"}`}>{LABEL[turn.status]}</span>
            {turn.finished_at && <span className="shrink-0 text-xs text-muted">{timeAgo(turn.finished_at)}</span>}
          </p>
          {turn.status === "handed_over" && turn.reason && <p className="text-muted">{turn.reason}</p>}
          {turn.sources.length > 0 && (
            <p className="text-muted">
              Based on{" "}
              {turn.sources.map((source, at) => (
                <span key={source.url}>
                  {at > 0 && ", "}
                  <a href={source.url} target="_blank" rel="noreferrer" className="font-medium text-ink underline underline-offset-2">
                    {source.title}
                  </a>
                </span>
              ))}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}
