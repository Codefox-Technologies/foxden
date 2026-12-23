import type { GrowthState } from "@/components/moments/StateMark";
import { POST_STATE_COPY, type PostState } from "@/lib/blog/words";
import { TAKEN_DOWN } from "@/lib/pages/words";
import { waitingWords } from "@/lib/outward/words";

/**
 * A draft that was live and was taken down says so, with when (`takenDownAt`): it is never read as a
 * post that never went out.
 */
export function postStateMark(state: PostState, decide: boolean, takenDownAt: Date | string | null = null): { state: GrowthState; label: string; since: Date | string | null } {
  if (state === "draft" && takenDownAt) return { state: "paused", label: TAKEN_DOWN, since: takenDownAt };
  const shape: Record<PostState, GrowthState> = { draft: "draft", scheduled: "scheduled", live: "published", changed: "published", waiting: "waiting", archived: "paused" };
  return { state: shape[state], label: state === "waiting" ? waitingWords(decide) : POST_STATE_COPY[state].label, since: null };
}
