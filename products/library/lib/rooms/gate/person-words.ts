/**
 * Where one person stands at the gate, in a line on their row in People (critique round 3: one list of people,
 * each person's step on it): the first step they have not done, in that step's own words ("Hasn't accepted yet"),
 * or that they can read it all. Pure, so the page and its test read one answer.
 */
import type { StepState } from "./steps/step";

export type Standing = { words: string; tone: "success" | "quiet" | "attention" | "danger"; /** The kind of step they have still to take, when that is all there is to say of them. */ todo?: string };

const LOCKED: Record<string, string> = { "not-connected": "the step isn't connected", unavailable: "its source didn't answer", unconfirmed: "not confirmed yet", "unknown-kind": "a step this Vulpes doesn't know", "not-ready": "the step isn't set up" };

const TODO: Record<string, string> = {
  "accept-terms": "Hasn't accepted yet",
  "deal-document": "Hasn't signed yet",
  "corsac-sign": "Hasn't signed yet",
  "verify-email": "Hasn't confirmed their address yet",
  "answer-questions": "Hasn't answered yet",
  "owner-approval": "Hasn't asked to be let in yet",
};

/** Null while the room has no steps: nothing stands between anyone and the room. */
export function standing(steps: ReadonlyArray<{ id: string; kind: string }>, progress: { open: boolean; states: ReadonlyArray<{ stepId: string; state: StepState }> } | undefined): Standing | null {
  if (!steps.length || !progress) return null;
  if (progress.open) return { words: "Through every step", tone: "success" };
  const next = progress.states.find((s) => s.state.state !== "done");
  if (!next) return { words: "Through every step", tone: "success" };
  const kind = steps.find((s) => s.id === next.stepId)?.kind ?? "";
  const s = next.state;
  if (s.state === "todo") return { words: TODO[kind] ?? "Hasn't taken the next step yet", tone: "quiet", todo: kind || "step" };
  if (s.state === "waiting") return { words: kind === "owner-approval" ? (s.on ? `Waiting for ${s.on} to let them in` : "Waiting to be let in") : s.on ? `Waiting for ${s.on}` : "Waiting", tone: "attention" };
  if (s.state === "refused") return { words: kind === "owner-approval" ? "Not let in" : "Declined", tone: "danger" };
  if (s.state === "locked") return { words: `Locked: ${LOCKED[s.why] ?? s.why}`, tone: "quiet" };
  return null;
}

/** What several people have still to do, as one line's ending: "have not accepted the terms yet". */
const STILL: Record<string, [one: string, many: string]> = {
  "accept-terms": ["has not accepted the terms yet", "have not accepted the terms yet"],
  "deal-document": ["has not signed yet", "have not signed yet"],
  "corsac-sign": ["has not signed yet", "have not signed yet"],
  "verify-email": ["has not confirmed their address yet", "have not confirmed their address yet"],
  "answer-questions": ["has not answered the questions yet", "have not answered the questions yet"],
  "owner-approval": ["has not asked to be let in yet", "have not asked to be let in yet"],
};

/**
 * The people who have still to take a step, said once over the list instead of on every row (a room where nobody
 * has accepted yet read "Hasn't accepted yet" five times). One line per kind of step, most people first; the rows
 * then say only what is particular to a person: through every step, waiting on someone, declined.
 */
export function standingSummary(standings: ReadonlyArray<Standing | null>): string[] {
  const total = standings.length;
  const by = new Map<string, number>();
  for (const s of standings) if (s?.todo) by.set(s.todo, (by.get(s.todo) ?? 0) + 1);
  return [...by.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([kind, n]) => {
      const [one, many] = STILL[kind] ?? ["has a step still to take", "have a step still to take"];
      if (total === 1) return `They ${many.replace(/^have /, "have ")}.`;
      if (n === total) return `Nobody ${one.replace(/^has not /, "has ").replace(/ yet$/, "")} yet.`;
      return `${n} of ${total} ${n === 1 ? one : many}.`;
    });
}
