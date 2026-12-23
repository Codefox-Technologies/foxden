import { ignoresBareKey, type KeyLike } from "@/packages/brand/react/keys";

/**
 * Nothing while the person types in a field, inside a menu or a list, with a modifier held, or when the
 * focus is outside the panel. `[` is the rail's and is never claimed. L acts only while Growth is linked
 * to Fennec.
 */
export type InboxKey = "next" | "previous" | "done" | "assign" | "lead" | "idea";

/**
 * Whether the focus sits in a dialog that is not the panel's own (a confirm opened inside the drawer):
 * its keys are that dialog's, never the queue's.
 */
export function inOtherDialog(focus: unknown, panel: unknown): boolean {
  const at = (focus as { closest?: (s: string) => unknown } | null)?.closest?.('dialog, [role="dialog"], [role="alertdialog"]') ?? null;
  const own = (panel as { closest?: (s: string) => unknown } | null)?.closest?.('dialog, [role="dialog"], [role="alertdialog"]') ?? null;
  return at !== null && at !== own;
}

export function inboxKey(event: KeyLike, opts: { inside: boolean; open: boolean; otherDialog?: boolean }): InboxKey | null {
  if (!opts.inside || opts.otherDialog || ignoresBareKey(event)) return null;
  const key = event.key;
  if (key === "j" || key === "J" || key === "ArrowDown") return "next";
  if (key === "k" || key === "K" || key === "ArrowUp") return "previous";
  if ((key === "d" || key === "D") && opts.open) return "done";
  if (key === "a" || key === "A") return "assign";
  if (key === "l" || key === "L") return "lead";
  if (key === "i" || key === "I") return "idea";
  return null;
}
