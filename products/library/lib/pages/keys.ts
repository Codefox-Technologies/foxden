import { and, eq, isNull, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";

/**
 * Unique among a space's live pages: a trashed page frees its key, and comes back without it when a live
 * page took it. A move to another space drops it. A mirrored page is never keyed: its path is its
 * identity.
 */

export const PAGE_KEY = /^[a-z0-9._:/-]{1,100}$/;
const MAX_PAGE_KEY = 100;

export function pageKeyProblem(key: unknown, noun = "A page's key"): string | null {
  if (typeof key === "string" && PAGE_KEY.test(key)) return null;
  const lower = typeof key === "string" ? key.trim().toLowerCase() : "";
  const hint = lower && lower !== key && PAGE_KEY.test(lower) ? ` Did you mean "${lower}"?` : "";
  return `${noun} is 1 to ${MAX_PAGE_KEY} characters of a to z, 0 to 9 and . _ : / -, in lower case, such as "deck" or "room-home".${hint}`;
}

/** Thrown by `insertPage` when the key a new page was to have is a live page's in its space already. */
export class KeyTakenError extends Error {
  constructor(
    readonly holderId: string,
    readonly key: string,
  ) {
    super(`Another page in this space has the key "${key}".`);
  }
}

/** The live page in the space with this key, but `except`; read it under the space's tree lock to rely on the answer. */
export async function keyHolder(db: DbOrTx, spaceId: string, key: string, except?: string): Promise<{ id: string; title: string; kind: string } | null> {
  const [row] = await db
    .select({ id: pages.id, title: pages.title, kind: pages.kind })
    .from(pages)
    .where(and(eq(pages.spaceId, spaceId), eq(pages.key, key), isNull(pages.trashedAt), except ? ne(pages.id, except) : undefined))
    .limit(1);
  return row ?? null;
}
