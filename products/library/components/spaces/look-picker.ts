/**
 * The look picker's rules (0043; the owner's ruling 8), headless, so the picker on screen, the server action
 * and Node's tests read them alike. A type looks like a face, a house icon or an emoji; a space looks like its type,
 * or wears its own icon, emoji or uploaded logo. The server checks again (`defineSpaceType`, `setSpaceLook`); this
 * is what lets the picker say what is wrong before anything is sent, in the words the server would use.
 */
import { isSpaceIconName } from "@/lib/spaces/icon-names";
import { parseEmoji, type SpaceMark } from "@/lib/spaces/look";

/** What a picker offers: a type's three, or a space's four (its type's, or its own icon, emoji or logo). */
export type LookChoice = "face" | "icon" | "emoji" | "type" | "logo";

export interface LookDraft {
  look: LookChoice;
  icon: string;
  emoji: string;
  /** A space's picker: whether an image is chosen to upload, or one is uploaded already. */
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

/**
 * The mark the preview draws for a draft: the icon or emoji chosen, else what the space or type draws without one
 * (`fallback`: its type's look, or for a face its initials). A draft with a problem previews the fallback.
 */
export function previewMark(draft: LookDraft, fallback: SpaceMark): SpaceMark {
  if (lookProblem(draft)) return fallback;
  if (draft.look === "icon") return { kind: "icon", name: draft.icon };
  if (draft.look === "emoji") return { kind: "emoji", emoji: parseEmoji(draft.emoji)! };
  return fallback;
}
