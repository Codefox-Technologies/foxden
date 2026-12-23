import type { GrowthState } from "@/components/moments/StateMark";
import type { SiteState } from "@/lib/sites/sites";
import { waitingWords } from "@/lib/outward/words";

export function siteStateMark(state: SiteState, decide: boolean): { state: GrowthState; label: string } {
  switch (state) {
    case "live":
      return { state: "published", label: "On" };
    case "waiting":
      // Turning a site on is a manager's: whom it waits for depends on the viewer.
      return { state: "waiting", label: waitingWords(decide) };
    case "switched_off":
      return { state: "draft", label: "Switched off" };
    case "archived":
      return { state: "paused", label: "Archived" };
  }
}
