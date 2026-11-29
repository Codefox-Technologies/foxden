import { and, eq, isNull, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";

/**
 * A page's key (0047; build phase release 1, item 1): a caller's own address for a page in its space, so a tool
 * that writes the same document every run finds it again wherever a person moved it in the space and whatever
 * they retitled it. MCP's `save_page` writes by it (lib/mcp/page-keys.ts); a page's editors see and change it in
 * page info (lib/pages/write.ts `setPageKey`).
 *
 * The lifecycle, in one place:
 * - unique among a space's live pages (0047's index): a trashed page keeps its key and frees it;
 * - a restore brings a page back without its key when a live page took it meanwhile, and says so (`restorePage`);
 * - a move inside the space keeps it; a move to another space drops it, which the move screen says first
 *   (lib/write/move.ts);
 * - a template copy carries each key the target space has free, and says which it left off (lib/templates/copy.ts);
 * - an archive carries keys, and its import keeps each one the space has free (lib/export, lib/import/archive.ts);
 * - a mirrored page is never keyed: its path is its identity, and nothing writes to it here.
 */

export const PAGE_KEY = /^[a-z0-9._:/-]{1,100}$/;
export const MAX_PAGE_KEY = 100;

/**
 * Why a key is not one, in a sentence for whoever sent it, or null for a good key. `noun` is what the sender calls it:
 * an MCP caller a page's key, a person on the page's screen its fixed name (lib/pages/write.ts `setPageKey`).
 */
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
