import { initialsOf } from "@codefox/shared/format";
import { hueFor } from "@/packages/brand/react/person-hues";
import type { SpaceMark } from "@/lib/spaces/look";

export function typeMarkOf(type: { key: string; plural: string; look: "face" | "icon" | "emoji"; icon: string | null; emoji: string | null }): SpaceMark {
  if (type.look === "icon" && type.icon) return { kind: "icon", name: type.icon };
  if (type.look === "emoji" && type.emoji) return { kind: "emoji", emoji: type.emoji };
  return { kind: "initials", initials: initialsOf(type.plural) || "?", hue: hueFor(type.key || type.plural) };
}
