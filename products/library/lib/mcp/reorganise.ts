import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { actionError } from "@codefox/shared/http/action.ts";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { getDb, type Tx } from "@/lib/db/client";
import { changeBy } from "@/lib/changes/by";
import { audit, writeReceipts } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { rewriteLinksTo, rewriteLinksToMoved } from "@/lib/links/rename";
import { mirroredRefusal, spaceMirrorPlace } from "@/lib/mirror/source";
import { getPage, TRASH_DAYS } from "@/lib/pages/queries";
import { cleanTitle, movePage, renamePage, restorePage, trashPage } from "@/lib/pages/write";
import { canEditPages, type SpaceView } from "@/lib/spaces/access";
import { aiChangesLand, aiOnlyReads, mergePages } from "@/lib/write/merge-pages";
import { moveToSpace, planMove } from "@/lib/write/move";
import type { McpCtx } from "./auth";
import { AI_READ_ONLY_HELP, findSpace, int, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_PAGE, NOT_FOUND_SPACE, pageUrl, refuse, str, viewerOf, type Tool } from "./answer";

/**
 * Reorganising over MCP (design §7.3, release 3): `move_page` renames a page, moves it within its space or to another,
 * or puts it in the trash and back, and `merge_pages` folds one page into another. Two tools because they are two
 * questions: where a page lives and what it is called, which changes no text; and which of two pages holds what both
 * said, which changes the text and links of both and so names the versions read. Each is the screen's own code
 * (lib/pages/write.ts, lib/write/move.ts) with the screen's rules, or the merge's (lib/write/merge-pages.ts).
 *
 * Both are AI writes: they land only where the caller's saves land as versions (§8.3, `aiWritesDirectlyIn`). A rename,
 * a move or the trash changes no text, so unlike a save it cannot become a proposal; where AI only proposes, each is
 * refused `proposals-only` saying what would let it. Every change is kept once per idempotency key in
 * `write_receipts`, so a retry answers the first call's answer and applies nothing twice, and each is audited with
 * the session that made it.
 */

/** The words for a tree change where the caller's AI writes are proposals. */
export const TREE_PROPOSALS_ONLY =
  "This space takes AI edits as proposals for a person to review, and a rename, a move or the trash changes no text, so it cannot be one. " +
  'A person can do it on the page, or a manager of this space can switch on "AI edits save at once" in its settings.';

/** Why an AI may not change pages in this space, or null when it may. */
export async function changesRefused(space: SpaceView, userId: string): Promise<McpToolResult | null> {
  if (space.kind === "mirrored") return refuse("mirrored", mirroredRefusal(await spaceMirrorPlace(getDb(), space.id)));
  // Where its type lets AI only read, that is why, whatever the caller's right (as the write path says it, release 2).
  const readOnly = aiOnlyReads(space, userId);
  if (readOnly) return refuse(readOnly.reason, readOnly.message, {}, AI_READ_ONLY_HELP);
  if (!canEditPages(space)) return refuse("forbidden", `You can read ${space.name} but not change its pages. A manager of it can give you the edit right.`);
  if (!aiChangesLand(space, userId)) return refuse("proposals-only", TREE_PROPOSALS_ONLY);
  return null;
}

const hashOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** The answer an earlier call with this key gave, or a refusal for a key used on another request; null for a new key. */
async function replayed(ctx: McpCtx, key: string, request: string): Promise<McpToolResult | null> {
  const [receipt] = await getDb()
    .select({ requestHash: writeReceipts.requestHash, result: writeReceipts.result })
    .from(writeReceipts)
    .where(and(eq(writeReceipts.organisationId, ctx.user.organisationId), eq(writeReceipts.actorId, ctx.user.id), eq(writeReceipts.idempotencyKey, key)));
  if (!receipt) return null;
  return receipt.requestHash === request ? json({ ...receipt.result, replayed: true }) : KEY_REUSED();
}

/** Keeps the answer under the key; a concurrent call that kept one first is answered with its. */
async function kept(ctx: McpCtx, key: string, request: string, pageId: string, answer: Record<string, unknown>): Promise<McpToolResult> {
  const stored = await getDb()
    .insert(writeReceipts)
    .values({ organisationId: ctx.user.organisationId, actorId: ctx.user.id, idempotencyKey: key, pageId, requestHash: request, result: answer })
    .onConflictDoNothing()
    .returning({ key: writeReceipts.idempotencyKey });
  return stored.length ? json(answer) : ((await replayed(ctx, key, request)) ?? json(answer));
}

/** An AI's change to the tree, marked with its session as a version is (rule 2: every AI write is marked as one). */
const noteChange = (tx: Tx, ctx: McpCtx, action: string, pageId: string, detail: Record<string, unknown>) =>
  tx.insert(audit).values({ id: newId("aud"), organisationId: ctx.user.organisationId, actorId: ctx.user.id, action, subjectKind: "page", subjectId: pageId, detail: { ...detail, session: ctx.sessionId, how: "mcp" } });

/** Who a change over MCP is by, for the changes feed: the caller, over MCP, in its session (lib/changes/by.ts). */
export const mcpChange = (ctx: McpCtx) => ({ id: ctx.user.id, via: "mcp" as const, session: ctx.sessionId });

/**
 * A change in a transaction that says first who makes it, so the screen's function it wraps (which says the screen's
 * default) records it as the caller's, over MCP, in its session: a person's own Claude is never recorded as `editor`.
 */
const asMcp = <T>(ctx: McpCtx, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  getDb().transaction(async (tx) => {
    await changeBy(tx, mcpChange(ctx));
    return fn(tx);
  });

const bool = (v: unknown, name: string): boolean | undefined | string => (v === undefined ? undefined : typeof v === "boolean" ? v : `${name} is true or false.`);

export const movePageTool: Tool = {
  def: {
    name: "move_page",
    title: "Rename, move or trash a page",
    description:
      "Rename a page, move it (under another page, or to another space), or put it in the trash and back: one call, no copy and no stub. Send page_id and only what changes. " +
      "title renames it: the old title stays an alias, so every [[link]] to it still resolves, and links in pages where your saves land are rewritten to the new title. " +
      "parent_id moves it, with the pages under it, under another page (null: the top level), and after_id places it among its siblings (null: first). space moves it to another space, at the top level unless parent_id says where there: " +
      "only its latest version goes unless with_history is true, its shares are revoked and its key stays behind (keys_dropped). " +
      `trash true puts it, and the pages under it, in the trash (restorable for ${TRASH_DAYS} days); false brings it back. ` +
      "Where your saves are proposals this is refused: a rename or a move is no change to a page's text, so a person does it there. To fold one page into another, use merge_pages.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "The page (list_pages or search)." },
        title: { type: "string", description: "Its new title. The old one stays an alias." },
        parent_id: { type: ["string", "null"], description: "The page to move it under, in its space (or in space); null for the top level." },
        after_id: { type: ["string", "null"], description: "Within its space: the page it lands right after among its new siblings (null lands it first; left out, last), as the tree's drag places it." },
        space: { type: "string", description: "Another space's id or slug, to move it there with the pages under it." },
        with_history: { type: "boolean", description: "With space: bring every version, not only the latest." },
        trash: { type: "boolean", description: "true: to the trash, with the pages under it. false: back from the trash." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["page_id", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    let title: string | null = null;
    if (args.title !== undefined) {
      try {
        title = cleanTitle(str(args.title));
      } catch (e) {
        return refuse("invalid-argument", actionError(e, "Give the page a title.").error);
      }
    }
    if (args.parent_id !== undefined && args.parent_id !== null && (typeof args.parent_id !== "string" || !args.parent_id)) return refuse("invalid-argument", "parent_id is a page's id, or null for the top level.");
    const parentId = args.parent_id === undefined ? undefined : (args.parent_id as string | null);
    if (args.after_id !== undefined && args.after_id !== null && (typeof args.after_id !== "string" || !args.after_id)) return refuse("invalid-argument", "after_id is a sibling page's id, or null to land first.");
    const afterId = args.after_id === undefined ? undefined : (args.after_id as string | null);
    const spaceRef = args.space === undefined ? null : str(args.space);
    const withHistory = bool(args.with_history, "with_history");
    const trash = bool(args.trash, "trash");
    for (const bad of [withHistory, trash]) if (typeof bad === "string") return refuse("invalid-argument", bad);
    if (title === null && parentId === undefined && afterId === undefined && !spaceRef && trash === undefined) return refuse("invalid-argument", "Send what changes: title, parent_id, after_id, space or trash.");
    if (afterId !== undefined && spaceRef) return refuse("invalid-argument", "after_id places a page within its space: move it to the other space first, then place it.");
    if (trash !== undefined && (title !== null || parentId !== undefined || afterId !== undefined || spaceRef)) return refuse("invalid-argument", "trash goes on its own: bring a page back first, then rename or move it.");
    if (withHistory !== undefined && !spaceRef) return refuse("invalid-argument", "with_history is for a move to another space: send space too.");

    const pageId = str(args.page_id);
    const request = hashOf(["move_page", pageId, title, parentId === undefined ? "-" : parentId, spaceRef, withHistory ?? null, trash ?? null, ...(afterId === undefined ? [] : ["after", afterId])]);
    const earlier = await replayed(ctx, key, request);
    if (earlier) return earlier;

    const db = getDb();
    const viewer = viewerOf(ctx);
    const person = { ...viewer, kind: ctx.user.kind };
    const page = await getPage(db, viewer, pageId);
    if (!page) return NOT_FOUND_PAGE();
    const refused = await changesRefused(page.space, ctx.user.id);
    if (refused) return refused;
    if (page.trashedAt && trash === undefined) return refuse("in-trash", "That page is in the trash: bring it back first (trash false), then rename or move it.");

    const done: string[] = [];
    const said: string[] = [];
    const extra: Record<string, unknown> = {};
    try {
      if (trash === true && !page.trashedAt) {
        await asMcp(ctx, async (tx) => {
          await trashPage(tx, viewer, pageId);
          await noteChange(tx, ctx, "page.trashed", pageId, {});
        });
        done.push("trashed");
        said.push(`In the trash, with the pages under it: it can be brought back for ${TRASH_DAYS} days (move_page with trash false).`);
      } else if (trash === false && page.trashedAt) {
        const { keysLeftOff } = await asMcp(ctx, async (tx) => {
          const restored = await restorePage(tx, viewer, pageId);
          await noteChange(tx, ctx, "page.restored", pageId, {});
          return restored;
        });
        done.push("restored");
        if (keysLeftOff.length) {
          extra.keys_left_off = keysLeftOff.map((k) => ({ page_id: k.pageId, title: k.title, key: k.key }));
          said.push(`Back, without ${keysLeftOff.length === 1 ? "its key" : "the keys"} ${keysLeftOff.map((k) => `“${k.key}”`).join(", ")}: another live page here has ${keysLeftOff.length === 1 ? "it" : "them"} now.`);
        } else said.push("Back from the trash.");
      }

      if (spaceRef) {
        const destination = await findSpace(ctx, spaceRef);
        if (!destination) return NOT_FOUND_SPACE();
        if (destination.id !== page.spaceId) {
          const there = await changesRefused(destination, ctx.user.id);
          if (there) return there;
          const plan = await planMove(person, pageId);
          const moved = await moveToSpace({ person, pageId, spaceId: destination.id, withHistory: withHistory === true, by: mcpChange(ctx) });
          if (!moved.ok) return refuse(moved.reason === "not-found" ? "not-found" : moved.reason, moved.message);
          // The links to it by title that named the space it left now name its new one, as the AI's, as a rename's are.
          const relinked = moved.linksLeft
            ? (await rewriteLinksToMoved(db, viewer, { spaceId: destination.id, links: moved.linksLeft }, { actor: { id: ctx.user.id, kind: ctx.user.kind }, mcpSessionId: ctx.sessionId, keyPrefix: `move:${hashOf([key]).slice(0, 40)}` })).rewritten
            : 0;
          done.push("moved to another space");
          extra.moved_pages = moved.pages.length;
          extra.versions_dropped = moved.versionsDropped;
          extra.shares_revoked = plan?.shares.length ?? 0;
          if (moved.keysDropped) extra.keys_dropped = moved.keysDropped;
          said.push(
            `Moved to ${destination.name} with ${moved.pages.length - 1} ${moved.pages.length === 2 ? "page" : "pages"} under it` +
              (moved.versionsDropped ? `, keeping only each page's latest version (${moved.versionsDropped} earlier dropped)` : "") +
              (plan?.shares.length ? `; ${plan.shares.length} ${plan.shares.length === 1 ? "share was" : "shares were"} revoked` : "") +
              (moved.keysDropped ? `; ${moved.keysDropped.map((k) => `“${k}”`).join(", ")} stayed behind as ${moved.keysDropped.length === 1 ? "a key" : "keys"} of the old space` : "") +
              (relinked ? `; links in ${relinked} ${relinked === 1 ? "page" : "pages"} now name its new space` : "") +
              ".",
          );
        }
      }

      if (parentId !== undefined || afterId !== undefined) {
        const now = (await getPage(db, viewer, pageId))!;
        const toParent = parentId === undefined ? now.parentId : parentId;
        if (now.parentId !== toParent || afterId !== undefined) {
          await asMcp(ctx, async (tx) => {
            await movePage(tx, viewer, pageId, afterId === undefined ? { parentId: toParent } : { parentId: toParent, afterId });
            await noteChange(tx, ctx, "page.moved", pageId, { within: now.spaceId, fromParent: now.parentId, toParent, sortKey: now.sortKey, ...(afterId !== undefined ? { after: afterId } : {}) });
          });
          done.push("moved");
        }
      }

      if (title !== null && title !== page.title) {
        await asMcp(ctx, async (tx) => {
          await renamePage(tx, viewer, pageId, title);
          await noteChange(tx, ctx, "page.renamed", pageId, { from: page.title, to: title });
        });
        const { rewritten } = await rewriteLinksTo(db, viewer, pageId, { actor: { id: ctx.user.id, kind: ctx.user.kind }, mcpSessionId: ctx.sessionId, keyPrefix: `rename:${hashOf([key]).slice(0, 40)}` });
        done.push("renamed");
        extra.renamed_from = page.title;
        extra.links_rewritten = rewritten;
        said.push(`Renamed from “${page.title}”, which stays an alias, so links to it still resolve${rewritten ? `; links in ${rewritten} ${rewritten === 1 ? "page" : "pages"} now say the new title` : ""}.`);
      }
    } catch (e) {
      // A screen's own refusal (no such parent there, a move inside itself), said as it says it.
      return refuse(e instanceof Error && /does not exist/.test(e.message) ? "not-found" : "invalid-argument", actionError(e, "Could not change the page.").error);
    }

    const after = (await getPage(db, viewer, pageId))!;
    if (done.includes("moved")) said.unshift(after.parentId ? "Moved under its new parent, at the end." : "Moved to the top level of its space, at the end.");
    return kept(ctx, key, request, pageId, {
      page_id: pageId,
      title: after.title,
      space: { id: after.space.id, slug: after.space.slug, name: after.space.name },
      parent_id: after.parentId,
      trashed: after.trashedAt !== null,
      outcome: done.length ? "changed" : "unchanged",
      done,
      ...extra,
      url: pageUrl(pageId),
      session_id: ctx.sessionId,
      replayed: false,
      message: done.length ? said.join(" ") : "Nothing changed: it is already as you asked.",
    });
  },
};

export const mergePagesTool: Tool = {
  def: {
    name: "merge_pages",
    title: "Merge one page into another",
    description:
      "Fold one page (page_id) into another (into_page_id), both docs in one space, in one call: its text is appended to the other (or placed under heading: that heading's section, " +
      "or a new one at the end), its pages move under the other, it goes to the trash (never deleted), and its title becomes an alias of the other, so [[Old title]] still resolves. " +
      "Pages linking to it are rewritten to link to the other where your saves land, and the answer lists every one. " +
      "Send the versions you read of both (base_version, into_base_version): a stale one is refused with both current versions. " +
      "It is one AI session's work: revert_ai_session brings the page back and takes the merge out. Where your saves are proposals it is refused.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "The page folded in, which goes to the trash." },
        into_page_id: { type: "string", description: "The page it goes into, which keeps its title." },
        base_version: { type: "integer", minimum: 1, description: "The version of page_id you read (read_page's latest_version)." },
        into_base_version: { type: "integer", minimum: 1, description: "The version of into_page_id you read." },
        heading: { type: "string", description: "Place its text under this heading of into_page_id (an existing one's section, or a new one at the end). Omit to append." },
        note: { type: "string", description: "A short note on the version the merge makes." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["page_id", "into_page_id", "base_version", "into_base_version", "idempotency_key"],
      additionalProperties: false,
    },
    // Destructive (release 4): it puts the page folded in in the trash, as move_page's trash does; a revert brings it back.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const base = int(args.base_version, "base_version", { min: 1 });
    const intoBase = int(args.into_base_version, "into_base_version", { min: 1 });
    for (const [name, v] of [["base_version", base], ["into_base_version", intoBase]] as const) {
      if (typeof v === "string") return refuse("invalid-argument", v);
      if (v === undefined) return refuse("invalid-argument", `Send ${name}: the version you read.`);
    }
    const heading = args.heading === undefined ? null : str(args.heading).replace(/\s+/g, " ").trim();
    if (heading !== null && (!heading.replace(/^#+\s*/, "") || heading.length > 200)) return refuse("invalid-argument", "heading is a heading's words, 1 to 200 characters on one line.");
    const viewer = viewerOf(ctx);
    const result = await mergePages({
      person: { ...viewer, kind: ctx.user.kind },
      pageId: str(args.page_id),
      intoPageId: str(args.into_page_id),
      baseVersion: base as number,
      intoBaseVersion: intoBase as number,
      heading,
      note: str(args.note) || null,
      idempotencyKey: key,
      mcpSessionId: ctx.sessionId,
    });
    if (!result.ok) {
      const { ok: _, reason, message, currentVersion, intoCurrentVersion, who } = result;
      return refuse(reason, message, reason === "stale-base" ? { current_version: currentVersion ?? null, into_current_version: intoCurrentVersion ?? null } : {}, who === "admins" ? AI_READ_ONLY_HELP : undefined);
    }
    const said = [
      `“${result.mergedTitle}” is in it now${result.heading ? `, under “${result.heading}”` : ""}, and in the trash, where it can be restored for ${TRASH_DAYS} days.`,
      result.aliases.length ? `Its title is an alias of this page, so [[${result.mergedTitle}]] still resolves.` : null,
      result.pagesMoved ? `The ${result.pagesMoved} ${result.pagesMoved === 1 ? "page" : "pages"} under it moved under this one.` : null,
      result.redirected.length ? `Links in ${result.redirected.length} ${result.redirected.length === 1 ? "page" : "pages"} now lead here.` : null,
      result.byAlias ? `${result.byAlias} ${result.byAlias === 1 ? "page links" : "pages link"} to it by title and were left as written: they lead here through the alias.` : null,
      result.proposed.length ? `${result.proposed.length} ${result.proposed.length === 1 ? "page links" : "pages link"} to it by address where your saves are proposals: a person accepts each proposal.` : null,
      result.notRedirected.length ? `${result.notRedirected.map((p) => `“${p.title}”`).join(", ")} still ${result.notRedirected.length === 1 ? "links" : "link"} to it by address: ask someone who edits ${result.notRedirected.length === 1 ? "it" : "them"}.` : null,
      result.frontMatterLeftOut.length ? `Its front matter's ${result.frontMatterLeftOut.join(", ")} ${result.frontMatterLeftOut.length === 1 ? "was" : "were"} left out: this page has its own.` : null,
      result.keyLeft ? `Its key “${result.keyLeft}” stays with it in the trash: a save by that key makes a new page.` : null,
      "revert_ai_session undoes the merge as one.",
    ].filter(Boolean);
    return json({
      page_id: result.pageId,
      version: result.version,
      outcome: result.outcome,
      merged_page_id: result.mergedPageId,
      merged_trashed: true,
      aliases: result.aliases,
      heading: result.heading,
      pages_moved: result.pagesMoved,
      links_redirected: result.redirected.map((p) => ({ page_id: p.pageId, title: p.title, version: p.version })),
      proposed: result.proposed.map((p) => ({ page_id: p.pageId, title: p.title, proposal_id: p.proposalId })),
      resolved_by_alias: result.byAlias,
      not_redirected: result.notRedirected.map((p) => ({ page_id: p.pageId, title: p.title })),
      ...(result.frontMatterLeftOut.length ? { front_matter_left_out: result.frontMatterLeftOut } : {}),
      ...(result.keyLeft ? { key_left: result.keyLeft } : {}),
      credential_flagged: result.credentialFlagged,
      url: pageUrl(result.pageId),
      session_id: ctx.sessionId,
      replayed: result.replayed,
      message: said.join(" "),
    });
  },
};
