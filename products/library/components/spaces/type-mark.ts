import { initialsOf } from "@codefox/shared/format";
import { hueFor } from "@/packages/brand/react/person-hues";
import type { SpaceMark } from "@/lib/spaces/look";

/**
 * What a type wears, as one of its spaces would show it with no look of its own (`markOf`): its icon or emoji, or
 * for a face a sample, the type's own initials on a hue its key gives. For Settings, Space types, where a type is
 * shown apart from any space.
 */
export function typeMarkOf(type: { key: string; plural: string; look: "face" | "icon" | "emoji"; icon: string | null; emoji: string | null }): SpaceMark {
  if (type.look === "icon" && type.icon) return { kind: "icon", name: type.icon };
  if (type.look === "emoji" && type.emoji) return { kind: "emoji", emoji: type.emoji };
  return { kind: "initials", initials: initialsOf(type.plural) || "?", hue: hueFor(type.key || type.plural) };
}
