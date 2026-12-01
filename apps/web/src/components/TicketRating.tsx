import { Angry, Frown, Laugh, Meh, Smile, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type RatingScore, type TicketRating } from "../lib/api.ts";
import { timeAgo } from "../lib/time.ts";

// The customer's rating of a request ("How did we do?"), on the desk.

export const RATING_FACE: Record<RatingScore, LucideIcon> = { 1: Angry, 2: Frown, 3: Meh, 4: Smile, 5: Laugh };
/** Good and Great read green, Okay neutral, Bad and Very bad red. */
export const RATING_TONE: Record<RatingScore, string> = {
  1: "bg-danger-soft text-danger",
  2: "bg-danger-soft text-danger",
  3: "bg-stage text-ink",
  4: "bg-verified-soft text-verified",
  5: "bg-verified-soft text-verified",
};

/** The request's rating, fetched again whenever the request is (so a new rating shows with the next refresh). */
export function useTicketRating(ticketId: string, refresh: unknown, resolved: boolean): TicketRating | null {
  const [rating, setRating] = useState<TicketRating | null>(null);
  useEffect(() => {
    if (!resolved) {
      setRating(null);
      return;
    }
    let live = true;
    api.ticketRating(ticketId).then((answer) => live && setRating(answer.rating), () => undefined);
    return () => {
      live = false;
    };
  }, [ticketId, refresh, resolved]);
  return rating;
}

/** For the details panel: the face, what they wrote, who it counts for, or that the customer has not answered. */
export function RatingDetails({ rating }: { rating: TicketRating }) {
  if (rating.score === null) {
    return (
      <p className="text-[13px] leading-relaxed text-muted">
        {rating.sent_at ? `Asked ${timeAgo(rating.sent_at)}. No answer yet.` : "The customer will be asked half an hour after the request was resolved, if it stays resolved."}
      </p>
    );
  }
  const Face = RATING_FACE[rating.score];
  return (
    <div>
      <div className={`flex items-center gap-3 rounded-2xl px-4 py-3 ${RATING_TONE[rating.score]}`}>
        <Face size={26} strokeWidth={1.75} aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-[15px] font-semibold leading-tight">{rating.label}</p>
          <p className="mt-0.5 text-xs opacity-80">{rating.score} of 5 · {rating.rated_at ? timeAgo(rating.rated_at) : ""}</p>
        </div>
      </div>
      {rating.comment && <p className="mt-3 whitespace-pre-wrap rounded-2xl bg-stage px-4 py-3 text-[13px] leading-relaxed">“{rating.comment}”</p>}
      {(rating.agent || rating.queue) && (
        <p className="mt-3 text-xs text-muted">
          Counts for {[rating.agent?.name, rating.queue?.name].filter(Boolean).join(" in ")}.
        </p>
      )}
    </div>
  );
}
