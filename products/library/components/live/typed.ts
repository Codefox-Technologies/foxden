"use client";

import type { SaveResult } from "@/lib/collab/protocol";

/**
 * What is typed on the live page, made a version on request: a page's Duplicate and its Markdown download read the
 * page's latest version, and words typed since the last one are only in the live page until someone leaves it. The
 * live page registers its provider's save while it can be edited (`setTypedSave`); the page's head asks for it before
 * it copies or downloads (`saveTyped`). Module-level, like the page's commands: one page at a time is open.
 */
let save: (() => Promise<SaveResult>) | null = null;

export function setTypedSave(fn: () => Promise<SaveResult>): () => void {
  save = fn;
  return () => {
    if (save === fn) save = null;
  };
}

/** How long the head waits for the version before going on with the one it has. */
const WAIT_MS = 4000;

/**
 * The version that now holds what is typed, or null: nothing changed since the last version, no live page is open, or
 * it could not be saved just now (offline, a clash), in which case the caller goes on with the latest saved version.
 */
export async function saveTyped(): Promise<number | null> {
  if (!save) return null;
  const result = await Promise.race([save().catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), WAIT_MS))]);
  return result?.ok ? result.version : null;
}
