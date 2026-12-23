import { SectionHead } from "@/packages/brand/react/Frame";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { contactTouches, visitsStopped } from "@/lib/revenue/people";
import { personTold, toldLine } from "@/lib/revenue/told";
import { iconOfTouch, networkOfTouch, type TouchLike } from "@/lib/revenue/touch-words";
import { TOLD_COPY, VISITS_COPY } from "@/lib/revenue/words";
import { stopContactVisitsAction } from "@/components/results/revenue/actions";
import { StopVisits } from "@/components/results/revenue/StopVisits";
import { serviceOfHost, TouchPath } from "./TouchPath";
import "@/components/results/revenue/revenue.css";
import "@/components/analytics/website/website.css";

/**
 * Their own answer stands apart from their touches. A manager may record a stop of their visits, on
 * their request.
 */
/** The address typed in or a bookmark, with no network, site or campaign to show. */
const isDirect = (t: TouchLike) => t.kind === "visit" && iconOfTouch(t) === "globe" && !networkOfTouch(t) && !serviceOfHost(t.referrerHost || t.source);

export async function HowTheyFound({ contactId, user }: { contactId: string; user: User }) {
  const db = getDb();
  const [{ touches, more }, stopped, told] = await Promise.all([contactTouches(db, contactId, { limit: 40 }), visitsStopped(db, contactId), personTold(db, contactId)]);
  if (!touches.length && !stopped && !told) return null;
  // What they said, never blended with their touches.
  const theirWords = told ? (
    <div className="growth-stack-tight">
      <h3 className="growth-web-parts-title">{TOLD_COPY.theirWords}</h3>
      <p>
        {toldLine(told)}
        <span className="growth-muted">, <LocalTime at={told.at.toISOString()} format="date" /></span>
      </p>
    </div>
  ) : null;
  // A direct visit has no mark to show, so it is counted in words.
  const inOrder = [...touches].reverse().filter((t) => !isDirect(t));
  const direct = touches.filter(isDirect).length;
  const count = `${touches.length}${more ? "+" : ""} ${touches.length === 1 ? "touch" : "touches"}`;
  const aside = !direct ? `${count}, from the first to the latest` : direct === touches.length ? `${count}, ${direct === 1 ? "a direct visit" : "all direct visits"}` : `${count}, ${direct === 1 ? "one of them a direct visit" : `${direct} of them direct visits`}`;
  return (
    <section className="growth-stack">
      <SectionHead
        title="How they found you"
        aside={stopped ? VISITS_COPY.notConnected : !touches.length ? TOLD_COPY.noTouch : aside}
        actions={canManage(user) && !stopped && user.kind !== "agent" ? <StopVisits stop={stopContactVisitsAction.bind(null, contactId)} /> : undefined}
      />
        {stopped ? (
          <div className="growth-stack">
            <p className="growth-muted">{stopped.how === "person" ? "They asked for their visits not to be connected to them, on their preferences page." : "A person who can manage it recorded their request for their visits not to be connected to them."} Only they can undo it.</p>
            {theirWords}
          </div>
        ) : (
          <div className="growth-stack">
            {theirWords}
            {inOrder.length ? <TouchPath size="lg" touches={inOrder.map((t) => ({ ...t }))} /> : null}
          </div>
        )}
    </section>
  );
}
