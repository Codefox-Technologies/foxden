// The inbox's single-key shortcuts. The suite-wide grammar — ⌘K, ?, /, [ and
// the g jumps, and the rules for when a bare key counts — lives in
// packages/brand/react/keys.ts, and the palette and sheet in CommandPalette.tsx
// beside it; this file keeps only the keys that are Culpeo's own.
import { ignoresBareKey, type KeyLike } from "@/packages/brand/react/keys";
import type { ShortcutSection } from "@/packages/brand/react/shortcuts";

export { isMac, step } from "@/packages/brand/react/keys";

export type ShortcutAction = "next" | "previous" | "resolve" | "reply" | "note";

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
