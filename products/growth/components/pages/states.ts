import type { GrowthState } from "@/components/moments/StateMark";
import { PAGE_STATE_COPY, TAKEN_DOWN, type PageState } from "@/lib/pages/words";
import { waitingWords } from "@/lib/outward/words";

/**
 * A draft that was live and was taken down says so, with when (`takenDownAt`): it is never read as a
 * page that never went out.
 */
export function pageStateMark(state: PageState, decide: boolean, takenDownAt: Date | string | null = null): { state: GrowthState; label: string; since: Date | string | null } {
  if (state === "draft" && takenDownAt) return { state: "paused", label: TAKEN_DOWN, since: takenDownAt };
  const shape: Record<PageState, GrowthState> = { draft: "draft", live: "published", changed: "published", waiting: "waiting", archived: "paused" };
  return { state: shape[state], label: state === "waiting" ? waitingWords(decide) : PAGE_STATE_COPY[state].label, since: null };
}

/** One that was live and was turned off says so, with when; one never live reads "Off". */
export function linkStateMark(
  state: "live" | "waiting" | "off",
  ended: boolean,
  decide: boolean,
  link: { turnedOnAt: Date | string | null; turnedOffAt: Date | string | null } | null = null,
): { state: GrowthState; label: string; since?: Date | string | null } {
  if (state === "live" && ended) return { state: "sent", label: "Ended" };
  if (state === "off" && link?.turnedOnAt && link.turnedOffAt) return { state: "paused", label: "Turned off", since: link.turnedOffAt };
  return state === "live" ? { state: "published", label: "Live" } : state === "waiting" ? { state: "waiting", label: waitingWords(decide) } : { state: "paused", label: "Off" };
}

export function formStateMark(form: { archivedAt: Date | null; switchedOffAt: Date | null; askedAt: Date | null; confirm: boolean }, decide: boolean): { state: GrowthState; label: string } {
  if (form.archivedAt) return { state: "paused", label: "Archived" };
  if (form.switchedOffAt) return form.askedAt ? { state: "waiting", label: waitingWords(decide) } : { state: "paused", label: "Switched off" };
  // Taking sign-ups either way; a form that confirms addresses says so.
  return { state: "published", label: form.confirm ? "Taking sign-ups, confirmed by email" : "Taking sign-ups" };
}
