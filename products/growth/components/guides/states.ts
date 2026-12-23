import type { GrowthState } from "@/components/moments/StateMark";
import type { GuideState } from "@/lib/guides/guides";
import { waitingWords } from "@/lib/outward/words";

/** A guide brought back from the archive took requests before, so switched off says when. */
export function guideStateMark(state: GuideState, decide: boolean, switchedOffAt: Date | string | null = null): { state: GrowthState; label: string; since?: Date | string | null } {
  switch (state) {
    case "live":
      return { state: "published", label: "Taking requests" };
    case "no_file":
      return { state: "draft", label: "No file yet" };
    case "waiting":
      return { state: "waiting", label: waitingWords(decide) };
    case "switched_off":
      return { state: "paused", label: "Switched off", since: switchedOffAt };
    case "archived":
      return { state: "paused", label: "Archived" };
  }
}
