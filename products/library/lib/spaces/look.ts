/**
 * What a space looks like in a row (0043): which mark it draws, and the one emoji a person may give it. Headless and
 * free of the database, so the rail, the lists and the server read it the same way.
 *
 * **Which mark a row draws:** the space's uploaded logo, else its emoji, else its icon, else its type's look. A face
 * is the linked record's logo (Fennec's brand kit, cached in `space_logos`), else initials on the space's hue. A
 * personal space with nothing of its own draws `person`, and a mirrored one `branch`.
 */
import { initialsOf } from "@codefox/shared/format";
import { hueFor, type PersonHue } from "@/packages/brand/react/person-hues";
import type { SpaceIconName } from "./icon-names";

/** The most an emoji may take in bytes once normalised (0043's CHECK holds the column to it). */
export const MAX_EMOJI_BYTES = 64;

// The `v` flag (Unicode sets) is what reads `RGI_Emoji`; written as a constructor so the compiler's target does not refuse it.
const ONE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

/**
 * One emoji, normalised, or null: exactly one grapheme (`Intl.Segmenter`), which is a recommended emoji as Unicode
 * lists them (a flag, a ZWJ sequence such as 👩‍💻, a keycap, a skin tone), in 64 bytes or fewer. Text, two emoji,
 * or an emoji with words beside it is not one.
 */
export function parseEmoji(text: string): string | null {
  const value = text.normalize("NFC").trim();
  if (!value || new TextEncoder().encode(value).length > MAX_EMOJI_BYTES) return null;
  const graphemes = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(value)];
  if (graphemes.length !== 1) return null;
  return ONE_EMOJI.test(value) ? value : null;
}

/** A space's own look, as `SpaceView.look` carries it: each a manager's, each optional. */
export interface SpaceLook {
  icon: string | null;
  emoji: string | null;
  hue: PersonHue | null;
  /** The SHA-256 of the logo a manager uploaded, or null. */
  logo: string | null;
  /** The SHA-256 of its linked record's logo (Fennec's brand kit), or null. */
  recordLogo: string | null;
}

/** What a type wears when its spaces wear nothing of their own. */
export interface TypeLook {
  look: "face" | "icon" | "emoji";
  icon: string | null;
  emoji: string | null;
}

export type SpaceMark =
  | { kind: "logo"; sha256: string; source: "upload" | "record" }
  | { kind: "emoji"; emoji: string }
  | { kind: "icon"; name: SpaceIconName | string }
  | { kind: "initials"; initials: string; hue: PersonHue };

/** The space's hue: its own, else what its linked record's id (else its own id) hashes to. */
export const hueOf = (space: { id: string; linkedRecordId: string | null; look: Pick<SpaceLook, "hue"> }): PersonHue => space.look.hue ?? hueFor(space.linkedRecordId ?? space.id);

/** The mark a row draws for this space (the rule above). */
export function markOf(space: { id: string; name: string; kind: string; linkedRecordId: string | null; look: SpaceLook; type: TypeLook | null }): SpaceMark {
  const { look } = space;
  if (look.logo) return { kind: "logo", sha256: look.logo, source: "upload" };
  if (look.emoji) return { kind: "emoji", emoji: look.emoji };
  if (look.icon) return { kind: "icon", name: look.icon };
  if (space.kind === "personal" || !space.type) return { kind: "icon", name: "person" };
  if (space.kind === "mirrored") return { kind: "icon", name: "branch" };
  const type = space.type;
  if (type.look === "emoji" && type.emoji) return { kind: "emoji", emoji: type.emoji };
  if (type.look === "icon" && type.icon) return { kind: "icon", name: type.icon };
  if (look.recordLogo) return { kind: "logo", sha256: look.recordLogo, source: "record" };
  return { kind: "initials", initials: initialsOf(space.name) || "?", hue: hueOf(space) };
}
