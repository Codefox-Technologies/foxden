import { Badge } from "@/components/ui";
import type { NoteState } from "@/modules/mcp-events/insights";

/** Where the fix for one kind of failure stands, in the words every page uses. */
export const STATE_WORDS: Record<NoteState, { label: string; hint: string; tone: "warn" | "good" | "neutral" }> = {
  open: { label: "To look at", hint: "Nobody has noted it yet, or it failed again after a fix.", tone: "warn" },
  fixed: { label: "Fixed", hint: "A change shipped and the tool has been quiet since. If it fails again it moves back.", tone: "good" },
  expected: { label: "Expected", hint: "The system working as it should, such as a limit someone set.", tone: "neutral" },
};

export function StateBadge({ state }: { state: NoteState }) {
  return <Badge dot tone={STATE_WORDS[state].tone}>{STATE_WORDS[state].label}</Badge>;
}
