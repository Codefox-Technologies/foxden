import { and, eq } from "drizzle-orm";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { getDb } from "@/lib/db/client";
import { writeReceipts } from "@/lib/db/schema";
import { keyHolder, KeyTakenError, pageKeyProblem } from "@/lib/pages/keys";
import { getPage } from "@/lib/pages/queries";
import { writePageKey } from "@/lib/pages/write";
import type { SpaceView } from "@/lib/spaces/access";
import { latestVersion } from "@/lib/write/versions";
import type { McpCtx } from "./auth";
import { findSpace, json, NOT_FOUND_PAGE, NOT_FOUND_SPACE, refuse, str, viewerOf } from "./answer";

/**
 * `save_page`'s `key` (0047; build phase release 1, item 1; lib/pages/keys.ts): the caller's own address for a page in
 * its space, resolved here before the save itself runs (`save`, which takes the key a page it makes is to have).
 *
 * - **By key** (`space` + `key`): the live page with that key gets the version, wherever a person moved it in the
 *   space and whatever they retitled it; `title` and `parent_id` apply only to a page this makes, and a found page
 *   keeps its own (the answer says so). A keyed save that finds a page and names no base is refused as stale, with that
 *   page's id and current version, so the caller reads it and retries; one that names a base and finds none is refused
 *   too, since what it read has gone (trashed, or moved to another space). Two callers making the same key at once
 *   meet at `insertPage`'s check under the space's tree lock: the second is answered as stale with the first's page.
 * - **Adopt** (`page_id` + `key`): keys an existing page once, when it has no key and the key is free in its space,
 *   then saves as usual. A page with another key, or a key another live page has, is refused. Where the caller's saves
 *   are proposals the key is not set (a person sets it in page info), and the answer says so.
 * - A retry (the same idempotency key) is answered from the first call's receipt, as every save's is.
 */

export type SaveOne = (ctx: McpCtx, args: Record<string, unknown>, newKey: string | null) => Promise<McpToolResult>;

/** What the payload makes a page: the kind it names, else an artifact's html or assets, a file's fields, or a doc. */
function sentKind(args: Record<string, unknown>): string {
  if (typeof args.kind === "string" && args.kind) return args.kind;
  if (args.html !== undefined || args.assets !== undefined) return "artifact";
  return ["file_name", "content_base64", "upload_size"].some((k) => args[k] !== undefined) ? "file" : "doc";
}

const kindWords: Record<string, string> = { doc: "a doc", file: "a file page", artifact: "an artifact" };

/** The answer as it was, with the page's key and a sentence more; a refusal passes through untouched. */
function withKey(result: McpToolResult, key: string | null, said: string | null = null): McpToolResult {
  if (result.isError) return result;
  const data = (result.structuredContent ?? {}) as Record<string, unknown>;
  const message = [data.message, said].filter((m): m is string => typeof m === "string" && !!m).join(" ");
  return json({ ...data, ...(key ? { key } : {}), ...(message ? { message } : {}) });
}

/** The page this caller's idempotency key already answered for, if any (a retry). */
async function receiptPage(ctx: McpCtx, idempotencyKey: unknown): Promise<string | null> {
  if (typeof idempotencyKey !== "string" || !idempotencyKey) return null;
  const [row] = await getDb()
    .select({ pageId: writeReceipts.pageId })
    .from(writeReceipts)
    .where(and(eq(writeReceipts.organisationId, ctx.user.organisationId), eq(writeReceipts.actorId, ctx.user.id), eq(writeReceipts.idempotencyKey, idempotencyKey)));
  return row?.pageId ?? null;
}

async function staleByKey(key: string, page: { id: string; title: string }): Promise<McpToolResult> {
  const current = (await latestVersion(getDb(), page.id))?.number ?? null;
  return refuse(
    "stale-base",
    `A page in this space already has the key "${key}": "${page.title}", at version ${current}. Read it, then save against that version (base_version ${current}); it keeps its own title and place.`,
    { page_id: page.id, current_version: current, key },
  );
}

export async function keyedSave(ctx: McpCtx, args: Record<string, unknown>, save: SaveOne, savesDirectly: (space: SpaceView, userId: string) => boolean): Promise<McpToolResult> {
  if (args.key === undefined) return save(ctx, args, null);
  const key = args.key;
  const problem = pageKeyProblem(key);
  if (problem || typeof key !== "string") return refuse("invalid-argument", problem ?? "key is a string.");
  if (args.from_template !== undefined) return refuse("invalid-argument", "from_template copies a template's pages with the keys they have where they are free: send it without key.");
  const { key: _, ...rest } = args;

  // Adopt: key a page that exists, once.
  const pageId = str(args.page_id);
  if (pageId) {
    const page = await getPage(getDb(), viewerOf(ctx), pageId);
    if (!page) return NOT_FOUND_PAGE();
    if (page.key === key) return withKey(await save(ctx, rest, null), key);
    if (page.key) return refuse("key-mismatch", `This page's key is "${page.key}", and a page has one key. Send that key, or change it in the page's info first.`, { key: page.key });
    if (page.trashedAt) return refuse("invalid-argument", "This page is in the trash: restore it before giving it a key.");
    if (page.space.kind === "mirrored" || !savesDirectly(page.space, ctx.user.id)) {
      // Not where this caller's saves land (proposals, or no right): the save goes as it would, and the key waits for a person.
      return withKey(await save(ctx, rest, null), null, `The key "${key}" was not set: in this space a person gives a page its key, in the page's info.`);
    }
    const set = await writePageKey(getDb(), page, key);
    if (!set.ok) return refuse("key-taken", `"${set.holder.title}" in this space has the key "${key}" already. Save to it by space and key, or choose another key.`, { key, page_id: set.holder.id });
    return withKey(await save(ctx, rest, null), key);
  }

  // By key, in a space.
  const space = await findSpace(ctx, str(args.space));
  if (!space) return NOT_FOUND_SPACE();
  const found = await keyHolder(getDb(), space.id, key);
  const base = args.base_version;
  if (found) {
    if (sentKind(args) !== found.kind) {
      return refuse("not-the-same-kind", `The page with the key "${key}" is ${kindWords[found.kind] ?? found.kind}, and this save is ${kindWords[sentKind(args)] ?? "something else"}. Send what it holds, or use another key.`, { page_id: found.id, key });
    }
    // The retry of a save that made this page: its receipt answers it.
    if (base === null && (await receiptPage(ctx, args.idempotency_key)) === found.id) return withKey(await save(ctx, rest, key), key);
    const current = (await latestVersion(getDb(), found.id))?.number ?? null;
    if (base === null && current !== null) return staleByKey(key, found);
    const { space: _s, parent_id: parent, title, ...update } = rest;
    const kept = parent !== undefined || title !== undefined ? "It was found by its key and keeps its own title and place, so title and parent_id were not used." : null;
    return withKey(await save(ctx, { ...update, page_id: found.id }, null), key, kept);
  }
  if (base !== null && base !== undefined) {
    return refuse("not-found", `No page in this space has the key "${key}" now (it may have been trashed or moved to another space). Send base_version null, with a title, to make it.`, { key });
  }
  try {
    return withKey(await save(ctx, rest, key), key);
  } catch (e) {
    if (!(e instanceof KeyTakenError)) throw e;
    // Another caller made the page with this key a moment ago.
    const holder = await keyHolder(getDb(), space.id, key);
    if (!holder) throw e;
    return staleByKey(key, holder);
  }
}
