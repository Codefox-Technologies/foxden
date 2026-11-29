/**
 * One page per document over MCP (H8; lib/pages/renditions.ts): `suggest_renditions` reads which files of a space look
 * like another format of one of its docs, by the rule the importers pair by, and writes nothing; `mark_rendition` marks
 * one file as a rendition of one doc (or takes the mark off), with the edit right where AI changes land, as `move_page`
 * changes a page (`changesRefused`). Each mark is audited with the call's AI session, so `revert_ai_session` takes it
 * off again. `read_page` and `search` answer what a page is: a doc's `renditions`, a file's `rendition_of`.
 */
import { getDb } from "@/lib/db/client";
import { getPage } from "@/lib/pages/queries";
import { documentOf, isFolderPage, renditionIssue, renditionsOf, setRendition, suggestRenditions } from "@/lib/pages/renditions";
import type { McpCtx } from "./auth";
import { findSpace, int, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_PAGE, NOT_FOUND_SPACE, oncePerKey, refuse, str, viewerOf, WRITE, type Tool } from "./answer";
import { changesRefused } from "./reorganise";

/** What `read_page` says of a page's renditions: a doc's (`renditions`), or the doc a file is one of (`rendition_of`), as far as the caller reads them. */
export async function renditionFields(ctx: McpCtx, page: { id: string; kind: string }): Promise<Record<string, unknown>> {
  if (page.kind === "doc") {
    const of = (await renditionsOf(getDb(), viewerOf(ctx), [page.id], { withoutFlagged: ctx.user.kind === "agent" })).get(page.id);
    return of?.length ? { renditions: of.map((r) => ({ page_id: r.id, title: r.title, format: r.format })) } : {};
  }
  if (page.kind !== "file") return {};
  const doc = await documentOf(getDb(), viewerOf(ctx), page.id);
  return doc ? { rendition_of: { page_id: doc.id, title: doc.title } } : {};
}

/** Said once in each description that answers them. */
export const RENDITIONS_SAID =
  "A doc's renditions are the same document as a file in another format (its PDF, its Word copy): search answers the doc once, with renditions, whichever of them matched, and a file that is one says rendition_of.";

export const markRenditionTool: Tool = {
  def: {
    name: "mark_rendition",
    title: "Mark a file as another format of a doc",
    description:
      "Mark a file page (page_id) as a rendition of a doc (rendition_of): the same document as a PDF or a Word copy. The doc is then the page: search answers it once with its renditions, " +
      "and lint and the graph no longer count the file as an orphan or a duplicate name. rendition_of null takes the mark off. Both pages must be live and in one space (so whoever reads one reads the other), " +
      "and you need the edit right there, where AI changes land, as for move_page. suggest_renditions lists the pairs a space's import rule finds. Undone with revert_ai_session.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "The file page's id." },
        rendition_of: { type: ["string", "null"], description: "The doc it is another format of, by id; null takes the mark off." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["page_id", "rendition_of", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (args.rendition_of !== null && (typeof args.rendition_of !== "string" || !args.rendition_of)) return refuse("invalid-argument", "rendition_of is the doc's page id, or null to take the mark off.");
    const viewer = viewerOf(ctx);
    const file = await getPage(getDb(), viewer, str(args.page_id));
    if (!file) return NOT_FOUND_PAGE();
    const refused = await changesRefused(file.space, ctx.user.id);
    if (refused) return refused;
    let doc: Awaited<ReturnType<typeof getPage>> = null;
    if (args.rendition_of !== null) {
      doc = await getPage(getDb(), viewer, args.rendition_of as string);
      if (!doc) return refuse("not-found", "There is no doc with that id that you can open.");
      const issue = renditionIssue(file, doc, doc.kind === "doc" && (await isFolderPage(getDb(), doc.id)), doc.space.name);
      if (issue) return refuse(issue.code, issue.message);
    } else if (file.kind !== "file") return refuse("invalid-argument", `${file.title} is not a file page, so it is no rendition.`);
    let changed = false;
    const done = await oncePerKey(viewer, key, file.spaceId, ["mark_rendition", file.id, doc?.id ?? null], async (tx) => {
      changed = (await setRendition(tx, { organisationId: viewer.organisationId, actorId: ctx.user.id, pageId: file.id, to: doc?.id ?? null, session: ctx.sessionId, how: "mcp" })).changed;
    });
    if (!done.ok) return KEY_REUSED();
    return json({
      page_id: file.id,
      title: file.title,
      rendition_of: doc ? { page_id: doc.id, title: doc.title } : null,
      changed,
      replayed: done.replayed,
      session_id: ctx.sessionId,
      message: doc ? `${file.title} is a rendition of ${doc.title}.` : `${file.title} is a page of its own.`,
    });
  },
};

const SUGGEST_LIMIT = 50;
const SUGGEST_MAX = 200;

export const suggestRenditionsTool: Tool = {
  def: {
    name: "suggest_renditions",
    title: "Files that look like another format of a doc",
    description:
      "The file pages in a space that look like renditions of one of its docs and are not marked yet, by the rule the importers pair by: a PDF, Word, OpenDocument or rich text file " +
      "with the same name as a doc (any case, words only, extension gone), in the same folder, inside the doc, or in a folder named for its format (PDF, Word, Markdown) beside it; " +
      'and each pair a client import said is one document in two formats (rule "client-import"). unsure lists files two docs answer to. Read only: it changes nothing. ' +
      "Review each, then mark it with mark_rendition.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space's id or slug (list_spaces)." },
        limit: { type: "integer", minimum: 1, maximum: SUGGEST_MAX, description: `How many to list (default ${SUGGEST_LIMIT}).` },
      },
      required: ["space"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const limit = int(args.limit, "limit", { min: 1, max: SUGGEST_MAX, fallback: SUGGEST_LIMIT });
    if (typeof limit === "string") return refuse("invalid-argument", limit);
    const found = await suggestRenditions(getDb(), viewerOf(ctx), space.id);
    if (!found) return NOT_FOUND_SPACE();
    return json({
      space: { id: space.id, slug: space.slug, name: space.name },
      total: found.suggestions.length,
      suggestions: found.suggestions.slice(0, limit as number).map((s) => ({
        page_id: s.file.id,
        title: s.file.title,
        format: s.file.format,
        rendition_of: { page_id: s.doc.id, title: s.doc.title },
        rule: s.rule,
        place: s.place,
      })),
      unsure: found.unsure.slice(0, limit as number).map((u) => ({ page_id: u.file.id, title: u.file.title, format: u.file.format, docs: u.docs.map((d) => ({ page_id: d.id, title: d.title })) })),
      marked: found.marked,
      message: found.suggestions.length
        ? `${found.suggestions.length} file${found.suggestions.length === 1 ? "" : "s"} in ${space.name} look like another format of a doc. Mark each you agree with using mark_rendition.`
        : `No unmarked file in ${space.name} looks like another format of one of its docs.`,
    });
  },
};
