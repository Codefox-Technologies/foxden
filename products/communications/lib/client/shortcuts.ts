import { ignoresBareKey, type KeyLike } from "@/packages/brand/react/keys";
import type { ShortcutSection } from "@/packages/brand/react/shortcuts";

export { step } from "@/packages/brand/react/keys";

type ShortcutAction = "next" | "previous" | "resolve" | "reply" | "note";

const KEYS: Record<string, ShortcutAction> = {
  j: "next",
  ArrowDown: "next",
  k: "previous",
  ArrowUp: "previous",
  e: "resolve",
  r: "reply",
  n: "note",
};

// The sheet's own section, after the suite's "Everywhere".
export const INBOX_SHORTCUTS: ShortcutSection = {
  title: "Inbox",
  rows: [
    { keys: ["j", "↓"], label: "Next conversation" },
    { keys: ["k", "↑"], label: "Previous conversation" },
    { keys: ["↵"], label: "Open the focused conversation" },
    { keys: ["e"], label: "Resolve" },
    { keys: ["r"], label: "Write a reply" },
    { keys: ["n"], label: "Write an internal note" },
  ],
};

export function matchShortcut(event: KeyLike): ShortcutAction | null {
  if (ignoresBareKey(event)) return null;
  return KEYS[event.key] ?? null;
}
