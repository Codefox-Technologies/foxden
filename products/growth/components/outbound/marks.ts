import type { GrowthState } from "@/components/moments/StateMark";
import type { SequenceState } from "@/lib/db/schema";
import { waitingWords } from "@/lib/outward/words";

/** Waiting over all, then its own state. `decide`: the viewer releases it. */
export function sequenceMark(state: SequenceState, waiting: boolean, decide: boolean, changed = false): { state: GrowthState; label: string } {
  if (waiting && state !== "archived") return { state: "waiting", label: waitingWords(decide) };
  if (state === "live") return { state: "sending", label: changed ? "Sending, a change drafted" : "Sending" };
  if (state === "paused") return { state: "paused", label: "Paused" };
  if (state === "archived") return { state: "archived", label: "Archived" };
  return { state: "draft", label: "Draft" };
}
