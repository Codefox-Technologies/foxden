"use client";

import type { Confirm } from "@/packages/brand/react/Dialog";
import type { SaveResult } from "@/lib/collab/protocol";

/**
 * Duplicate and the Markdown download read the page's latest version, and words typed since are only in
 * the live page. So the live page registers its save while it can be edited, and the head asks for it
 * first. Module-level: one page at a time is open.
 */
let save: (() => Promise<SaveResult>) | null = null;

export function setTypedSave(fn: () => Promise<SaveResult>): () => void {
  save = fn;
  return () => {
    if (save === fn) save = null;
  };
}

const WAIT_MS = 4000;

const warning = {
  clash: "Resolve the conflicting edits to save a new version.",
  offline: "Reconnect to save a new version.",
  failed: "The page could not be saved.",
  timeout: "The save has not been confirmed yet.",
};

/** A new version, the latest saved one, or null to stop the action and leave the editor open. */
export async function saveTyped(confirm: Confirm): Promise<number | "latest" | null> {
  const request = save;
  if (!request) return "latest";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    Promise.resolve().then(request).catch(() => ({ ok: false, reason: "failed" } as const)),
    new Promise<{ ok: false; reason: "timeout" }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), WAIT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
  if (save !== request) return null;
  if (result.ok) return result.version;
  if (result.reason === "unchanged") return "latest";
  const proceed = await confirm({
    title: "Use the saved content?",
    message: `${warning[result.reason]} Continuing uses saved versions only. Your recent edits may be missing.`,
    confirmLabel: "Use saved content",
    cancelLabel: "Stay on page",
    tone: "primary",
  });
  return proceed && save === request ? "latest" : null;
}
