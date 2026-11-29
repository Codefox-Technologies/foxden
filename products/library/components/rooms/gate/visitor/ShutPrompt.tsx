import { and, desc, eq } from "drizzle-orm";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { gateAnswers } from "@/lib/db/schema";
import type { RoomItemRow } from "@/lib/rooms/deliver";
import type { GateView } from "@/lib/rooms/gate/engine";
import { gateHref } from "@/lib/rooms/gate/paths";
import type { Taker } from "@/lib/rooms/gate/visit";
import { itemStep, shutItem, waitingWords } from "@/lib/rooms/gate/visitor-words";
import v from "../../visitor.module.css";
import g from "../gate.module.css";
import { CurrentStep } from "./CurrentStep";
import { UnlockSheet } from "./UnlockSheet";
import { WaitingRefresh } from "./WaitingRefresh";

/**
 * What a shut item says under its title (the rooms redesign §2), from the reader's own gate: when it opens, in
 * the words of the step it opens after ("Opens after you accept the terms"), and the step they are on, taken
 * in a sheet over the item (UnlockSheet), the name filled in; or whom it waits on, the page asking again by
 * itself; or that it could not be checked just now. Nothing when the gate has no step (the item says it opens
 * later) or the item is open.
 */
export async function ShutPrompt({ token, at, gate, item, who, contact, sheet }: { token: string; at: string; gate: GateView | null; item: RoomItemRow; who: Taker; contact: string | null; sheet: boolean }) {
  if (!gate) return null;
  const s = shutItem(gate, item);
  if (s.kind === "nobody") return null;
  if (s.kind === "refused")
    return (
      <aside className={g.prompt} aria-label="When this opens">
        <p className={v.lede}>You were not let in to this part of the room.{contact ? ` Write to ${contact} if you think that is wrong.` : ""}</p>
      </aside>
    );
  if (s.kind === "waiting")
    return (
      <aside className={g.prompt} aria-label="When this opens">
        <p className={v.lede}>{s.words}.</p>
        <p className={v.lede} role="status">{waitingWords(s.current, mailConfig() !== null)}</p>
        <WaitingRefresh />
      </aside>
    );
  if (s.kind === "later") {
    const why = s.current.state.state === "locked" ? s.current.state.why : null;
    return (
      <aside className={g.prompt} aria-label="When this opens">
        <p className={v.lede} role="status">
          {why === "unconfirmed" ? "We could not confirm whether this is open to you just now. Try again." : why === "unavailable" ? "Whether this is open to you could not be checked just now. Try again in a few minutes." : `${s.words}. That step cannot be taken here yet.`}
        </p>
        {(why === "unconfirmed" || why === "unavailable") && <a className={v.secondary} href={at}>Try again</a>}
      </aside>
    );
  }
  const step = s.current;
  const n = gate.steps.indexOf(step);
  // Counted against the steps this item needs, not the room's (readiness L33): one that opens after the first step is
  // one step away, and while the step at hand is not its own, the line says how many are left rather than naming a
  // step other than the button's.
  const needs = gate.steps.indexOf(itemStep(gate, item)!) + 1;
  const left = needs - n;
  const words = s.opensWithThis || left < 2 ? s.words : `Opens after ${left} more steps`;
  const [last] =
    step.step.kind === "answer-questions"
      ? await getDb().select({ answers: gateAnswers.answers }).from(gateAnswers).where(and(eq(gateAnswers.stepId, step.step.id), eq(gateAnswers.inviteeId, who.invitee.id))).orderBy(desc(gateAnswers.answeredAt)).limit(1)
      : [];
  const given = Object.fromEntries((last?.answers ?? []).map((a) => [a.id, a.value]));
  const intro = typeof (step.config as { intro?: unknown } | null)?.intro === "string" ? (step.config as { intro: string }).intro : null;
  // The sheet's forms come back to this item, asking for the sheet again: the gate sends them on to the item once it opens.
  const then = `${at}${at.includes("?") ? "&" : "?"}sheet=1`;
  return (
    <aside className={`${g.prompt} ${g.shut}`} aria-label="When this opens">
      <p className={v.lede}>{words}.</p>
      <UnlockSheet className={v.primary} href={gateHref(token, at)} label={step.title} title={step.title} subtitle={gate.steps.length > 1 ? `Step ${n + 1} of ${gate.steps.length}` : undefined} defaultOpen={sheet}>
        {intro && <p className={v.lede}>{intro}</p>}
        <CurrentStep token={token} then={then} step={step} contact={contact} mail={mailConfig() !== null} inviteeName={who.invitee.name} inviteeEmail={who.invitee.email} given={given} who={who} opens={s.opensWithThis} />
      </UnlockSheet>
    </aside>
  );
}
