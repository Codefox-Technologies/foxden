/**
 * Shared by the picker, the server action and the tests. The server checks again (`defineSpaceType`,
 * `setSpaceLook`); this says what is wrong before anything is sent, in the words the server would use.
 */
import { isSpaceIconName } from "@/lib/spaces/icon-names";
import { parseEmoji, type SpaceMark } from "@/lib/spaces/look";

export type LookChoice = "face" | "icon" | "emoji" | "type" | "logo";

export interface LookDraft {
  look: LookChoice;
  icon: string;
  emoji: string;
  hasLogo?: boolean;
}

/** What is wrong with the draft, in a sentence, or null when it can be saved. */
export function lookProblem(draft: LookDraft): string | null {
  if (draft.look === "icon" && !isSpaceIconName(draft.icon)) return "Choose one of the icons.";
  if (draft.look === "emoji") {
    if (!draft.emoji.trim()) return "Type or paste one emoji.";
    if (!parseEmoji(draft.emoji)) return "That is not one emoji. Give it exactly one, with nothing beside it.";
  }
  if (draft.look === "logo" && !draft.hasLogo) return "Choose an image to upload: a PNG, JPEG or WebP.";
  return null;
}

/** A draft with a problem previews the fallback: its type's look, or for a face its initials. */
export function previewMark(draft: LookDraft, fallback: SpaceMark): SpaceMark {
  if (lookProblem(draft)) return fallback;
  if (draft.look === "icon") return { kind: "icon", name: draft.icon };
  if (draft.look === "emoji") return { kind: "emoji", emoji: parseEmoji(draft.emoji)! };
  return fallback;
}
