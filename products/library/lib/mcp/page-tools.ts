/**
 * A page's own buttons over MCP (product owner: everything a screen does, a tool does): duplicate it,
 * give it a fixed name, favourite it, let a flagged artifact run its scripts
 * again, restore or name a version, make it a template, and edit or delete a comment of yours. Each runs the
 * function the page's screen runs (lib/templates/copy.ts, lib/pages/write.ts, lib/pages/personal.ts,
 * lib/artifacts/frames.ts, lib/history/history.ts, lib/templates/mark.ts,
 * lib/comments/write.ts), as the caller, with the caller's own right, and is audited as the screen's action is.
 *
 * Two buttons of a page are a person's on purpose and have no tool: resolving a clash (a save that met unsaved live
 * edits waits for a person in the editor) and releasing a file a scan held for a credential (a manager looks first).
 *
 * A change to a page's text or place (duplicate, fixed name, template, restore, name) is an AI write, so it
 * lands only where the caller's saves land as versions (§8.3, `changesRefused`), as move_page's do: where AI only
 * proposes, a person does it on the page.
 */
import { getDb } from "@/lib/db/client";
import { clearSandboxFlag } from "@/lib/artifacts/frames";
import { deleteComment, editComment, type ChangeResult } from "@/lib/comments/write";
import { latestVersionName, MAX_VERSION_NAME, name as nameVersion, nameHolder, restore } from "@/lib/history/history";
import { setFavourite } from "@/lib/pages/personal";
import { getPage } from "@/lib/pages/queries";
import { setPageKey } from "@/lib/pages/write";
import { duplicatePage } from "@/lib/templates/copy";
import { setTemplateScope } from "@/lib/templates/mark";
import type { McpCtx } from "./auth";
import { actorOf, iso, json, keyOf, NOT_FOUND_PAGE, pageUrl, refuse, str, viewerOf, type Tool } from "./answer";
import { CHANGE, DESTROY, firstWrong, keyedTool, PERSON_ONLY, personalSpaceOf, want } from "./kit";
import { changesRefused } from "./reorganise";

const PAGE_ARG = { type: "string", description: "The page's id (pge_...), as list_pages, search or read_page give it." } as const;

/** The page, readable by the caller, as the receipt's place; a refusal when it is missing, or (with `write`) when AI may not change it there. */
async function pageWhere(ctx: McpCtx, args: Record<string, unknown>, opts: { write?: boolean } = {}) {
  const page = await getPage(getDb(), viewerOf(ctx), str(args.page_id));
  if (!page) return NOT_FOUND_PAGE();
  if (opts.write) {
    const refused = await changesRefused(page.space, ctx.user.id);
    if (refused) return refused;
  }
  return page.space.id;
}

const person = (ctx: McpCtx) => ({ ...viewerOf(ctx), kind: ctx.user.kind });

const duplicatePageTool = keyedTool({
  name: "duplicate_page",
  title: "Duplicate a page",
  description:
    "As a page's More actions, Duplicate: copy the page, with the pages inside it, to sit beside it in its space, its title ready to change (title names the copy). " +
    "Needs the page readable and the right to add pages to its space, and lands only where your saves land as versions. Answers the copy's page_id.",
  properties: { page_id: PAGE_ARG, title: { type: "string", description: "The copy's title; left out, the page's own title." } },
  required: ["page_id"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "page_id", true), want.str(a, "title")),
  where: (ctx, a) => pageWhere(ctx, a, { write: true }),
  run: async (ctx, a) => {
    const copied = await duplicatePage(viewerOf(ctx), { pageId: str(a.page_id), title: typeof a.title === "string" ? a.title : null, mcpSessionId: ctx.sessionId });
    if (!copied.ok) return refuse(copied.reason === "not-found" ? "not-found" : copied.reason === "over-quota" ? "over-quota" : "refused", copied.message);
    return { page_id: copied.pageId, pages_made: copied.pages, url: pageUrl(copied.pageId), message: "Duplicated beside the page." };
  },
  fallback: "Could not duplicate the page.",
});

const setPageKeyTool = keyedTool({
  name: "set_page_key",
  title: "Set or remove a page's fixed name",
  description:
    "As Page info's fixed name (its key, 0047): give the page a fixed name an app or agent saves to (save_page's key), change it, or, with key \"\", take it off. " +
    "A key is unique among the live pages of its space. Lands only where your saves land as versions. Answers the key it has now.",
  properties: { page_id: PAGE_ARG, key: { type: "string", description: 'Its fixed name, such as "pricing"; "" takes it off.' } },
  required: ["page_id", "key"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "page_id", true), typeof a.key === "string" ? null : "key is text; send \"\" to take the fixed name off."),
  where: (ctx, a) => pageWhere(ctx, a, { write: true }),
  run: async (ctx, a) => {
    const key = await setPageKey(getDb(), viewerOf(ctx), str(a.page_id), a.key as string);
    return { page_id: str(a.page_id), key, message: key ? `Its fixed name is “${key}”.` : "It has no fixed name now." };
  },
  fallback: "Could not change the fixed name.",
});

const setFavouriteTool = keyedTool({
  name: "set_favourite",
  title: "Favourite a page, or stop",
  description: "As the star on a page: add it to your favourites (on true), which the home page and the sidebar list first, or take it off (on false). Yours alone; nobody else sees it. read_home lists your favourites.",
  properties: { page_id: PAGE_ARG, on: { type: "boolean", description: "true adds it to your favourites; false takes it off." } },
  required: ["page_id", "on"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "page_id", true), want.bool(a, "on", true)),
  where: (ctx, a) => pageWhere(ctx, a),
  run: async (ctx, a) => {
    await setFavourite(getDb(), viewerOf(ctx), str(a.page_id), a.on as boolean);
    return { page_id: str(a.page_id), favourite: a.on as boolean };
  },
  fallback: "Could not change your favourites.",
});

const allowArtifactScriptsTool = keyedTool({
  name: "allow_artifact_scripts",
  title: "Let a flagged interactive page run its scripts",
  description:
    "As an interactive page's flag bar: a version whose frame tried to leave its sandbox is flagged and runs no scripts. An editor of the page lets that version run its scripts again, after checking it. Needs the edit right.",
  properties: { page_id: PAGE_ARG, version: { type: "number", description: "The flagged version's number." } },
  required: ["page_id", "version"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "page_id", true), want.int(a, "version", 1) ?? (a.version === undefined ? "Send version." : null)),
  where: (ctx, a) => pageWhere(ctx, a),
  run: async (ctx, a) => {
    await clearSandboxFlag(getDb(), viewerOf(ctx), str(a.page_id), a.version as number);
    return { page_id: str(a.page_id), version: a.version as number, message: "Its scripts run again." };
  },
  fallback: "Could not allow its scripts.",
});

const restoreVersionTool = keyedTool({
  name: "restore_version",
  title: "Restore an earlier version of a page",
  description:
    "As History's Restore (§6.4): a new version holding an earlier version's text (or file), through the write path, so nothing is rewritten and a live editor merges it. base_version is the newest version you read (page_history): a page that moved on since is refused. " +
    "Lands only where your saves land as versions. Answers the new version's number.",
  properties: {
    page_id: PAGE_ARG,
    version: { type: "number", description: "The version to bring back (page_history)." },
    base_version: { type: ["number", "null"], description: "The newest version you saw, so a newer one is never overwritten unseen." },
  },
  required: ["page_id", "version", "base_version"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "page_id", true), want.int(a, "version", 1) ?? (a.version === undefined ? "Send version." : null), want.int(a, "base_version", 1)),
  where: (ctx, a) => pageWhere(ctx, a, { write: true }),
  run: async (ctx, a) => {
    const version = await restore(getDb(), person(ctx), { pageId: str(a.page_id), version: a.version as number, baseVersion: (a.base_version as number | null | undefined) ?? null, idempotencyKey: `mcp:${keyOf(a)}` });
    return { page_id: str(a.page_id), version, url: pageUrl(str(a.page_id)), message: `Restored as version ${version}.` };
  },
  fallback: "Could not restore that version.",
});

const nameVersionTool = keyedTool({
  name: "name_version",
  title: "Name a version of a page",
  description:
    "As History's Name and Save a version: give one version a name (a name means one version of the page), or clear it with name \"\". Without version it names the latest, as Save a version does when nothing changed. " +
    `A name already on another version is refused, saying which. At most ${MAX_VERSION_NAME} characters. Lands only where your saves land as versions.`,
  properties: {
    page_id: PAGE_ARG,
    version: { type: "number", description: "The version to name; left out, the latest." },
    name: { type: "string", description: 'The name, such as "Sent to Northwind"; "" clears it.' },
  },
  required: ["page_id", "name"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "page_id", true), want.int(a, "version", 1), typeof a.name === "string" ? null : "name is text; \"\" clears it."),
  where: (ctx, a) => pageWhere(ctx, a, { write: true }),
  run: async (ctx, a) => {
    const db = getDb();
    const viewer = viewerOf(ctx);
    const pageId = str(a.page_id);
    const wanted = (a.name as string).replace(/\s+/g, " ").trim();
    let version = a.version as number | undefined;
    if (version === undefined) {
      const latest = await latestVersionName(db, viewer, pageId);
      if (!latest) return NOT_FOUND_PAGE();
      version = latest.number;
    }
    const holder = wanted ? await nameHolder(db, viewer, pageId, wanted) : null;
    if (holder !== null && holder !== version) return refuse("name-taken", `Version ${holder} of this page already has that name. A name means one version, so choose another.`);
    await nameVersion(db, person(ctx), { pageId, version, name: wanted });
    return { page_id: pageId, version, name: wanted || null, message: wanted ? `Version ${version} is named “${wanted}”.` : `Version ${version} has no name now.` };
  },
  fallback: "Could not name that version.",
});

const setTemplateScopeTool = keyedTool({
  name: "set_template_scope",
  title: "Make a page a template, or an ordinary page again",
  description:
    'As a page\'s More actions: make it a template for its space ("space": New page there offers it) or for the whole organisation ("organisation": a manager\'s), or an ordinary page again ("none"). ' +
    "Needs the edit right on a page not in the trash. Lands only where your saves land as versions.",
  properties: { page_id: PAGE_ARG, scope: { type: "string", enum: ["space", "organisation", "none"], description: "Whom it is a template for, or none." } },
  required: ["page_id", "scope"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "page_id", true), want.oneOf(a, "scope", ["space", "organisation", "none"], true)),
  where: (ctx, a) => pageWhere(ctx, a, { write: true }),
  run: async (ctx, a) => {
    const { from, to } = await setTemplateScope(getDb(), viewerOf(ctx), str(a.page_id), a.scope === "none" ? null : (a.scope as "space" | "organisation"));
    return { page_id: str(a.page_id), was: from ?? "none", scope: to ?? "none" };
  },
  fallback: "Could not change the template.",
});

const commentChanged = (r: ChangeResult, answer: Record<string, unknown>) => (r.ok ? answer : refuse(r.reason, r.message));

const editCommentTool = keyedTool({
  name: "edit_comment",
  title: "Edit a comment of yours",
  description: "Change the text of a comment you wrote on a page, as the comment's Edit does (read_page's include_comments gives each comment's id). Only your own comment, in a thread that is open.",
  properties: { comment_id: { type: "string", description: "The comment's id (cmt_...)." }, body: { type: "string", description: "Its new text, in markdown." } },
  required: ["comment_id", "body"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "comment_id", true), want.str(a, "body", true)),
  run: async (ctx, a) => commentChanged(await editComment({ actor: actorOf(ctx), organisationId: ctx.user.organisationId, commentId: str(a.comment_id), body: a.body as string }), { comment_id: str(a.comment_id), edited: true }),
  fallback: "Could not change the comment.",
});

const deleteCommentTool = keyedTool({
  name: "delete_comment",
  title: "Delete a comment of yours",
  description: "As a comment's Delete: take away a comment you wrote. It cannot be brought back. confirm repeats the comment's id.",
  properties: { comment_id: { type: "string", description: "The comment's id (cmt_...)." }, confirm: { type: "string", description: "The same comment id again, to confirm." } },
  required: ["comment_id", "confirm"],
  annotations: DESTROY,
  check: (a) => firstWrong(want.str(a, "comment_id", true)) ?? (a.confirm !== a.comment_id ? "confirm repeats comment_id, to say you mean to delete it." : null),
  run: async (ctx, a) => commentChanged(await deleteComment({ actor: actorOf(ctx), organisationId: ctx.user.organisationId, commentId: str(a.comment_id) }), { comment_id: str(a.comment_id), deleted: true }),
  fallback: "Could not delete the comment.",
});

export const pageTools: Tool[] = [
  duplicatePageTool,
  setPageKeyTool,
  setFavouriteTool,
  allowArtifactScriptsTool,
  restoreVersionTool,
  nameVersionTool,
  setTemplateScopeTool,
  editCommentTool,
  deleteCommentTool,
];
