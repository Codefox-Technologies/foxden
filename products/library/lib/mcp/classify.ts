/**
 * A page's classification over MCP (0059; build phase release 2, item 2; lib/pages/classification.ts): read on every
 * read and list (`classification`), and set by `classify_page`, as page info sets it. An agent may only make a page
 * more restricted. Nothing here reaches anyone outside: a mark only keeps a page out of rooms.
 */
import { spaceRightIncludes } from "@codefox/shared/access";
import { getDb } from "@/lib/db/client";
import { classificationsOf as readMarks, classifyPage, isAudience, LessRestrictedIsAPersonsError, NOT_MARKED, type Classification } from "@/lib/pages/classification";
import { getPage } from "@/lib/pages/queries";
import { MirroredError, NotFoundError } from "@/lib/spaces/access";
import { json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_PAGE, oncePerKey, refuse, str, viewerOf, WRITE, type Tool } from "./answer";

export { NOT_MARKED };

/** What every read and list says of a page's marks, once in each description. */
export const CLASSIFICATION_SAID =
  'classification is how the page is marked: audience "internal", "client" (for clients) or null (not marked), and confidential. ' +
  "A room refuses a page marked internal or confidential: keep such pages out of anything a client sees. classify_page marks one.";

/** The marks of pages the caller already reads (the caller passes only those), by id. */
export const classificationsOf = (organisationId: string, ids: string[]) => readMarks(getDb(), organisationId, ids);

export const classifyPageTool: Tool = {
  def: {
    name: "classify_page",
    title: "Mark a page internal, for clients or confidential",
    description:
      'How a page is marked, as its editors mark it in page info: audience "internal" (never for a client), "client" (for clients) or null (not marked), and confidential. ' +
      "A room refuses a page marked internal or confidential, and stops showing one marked so after it was added. Send only what changes. " +
      "An agent may only make a page more restricted (for clients, then not marked, then internal; and confidential), never less: the refusal names the people who can. Answers how it is marked now.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "The page's id." },
        audience: { type: ["string", "null"], enum: ["internal", "client", null], description: 'Who it is for: "internal", "client", or null for not marked.' },
        confidential: { type: "boolean", description: "Whether it is confidential." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["page_id", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (args.audience !== undefined && args.audience !== null && !isAudience(args.audience)) return refuse("invalid-argument", 'audience is "internal", "client" or null.');
    if (args.confidential !== undefined && typeof args.confidential !== "boolean") return refuse("invalid-argument", "confidential is true or false.");
    const viewer = viewerOf(ctx);
    const page = await getPage(getDb(), viewer, str(args.page_id));
    if (!page) return NOT_FOUND_PAGE();
    if (!spaceRightIncludes(page.space.right, "edit")) return refuse("forbidden", "You can read this page but not mark it: its space's editors can. A manager of the space can give you the edit right.");
    const change: Partial<Classification> = {
      ...(args.audience !== undefined ? { audience: args.audience as Classification["audience"] } : {}),
      ...(args.confidential !== undefined ? { confidential: args.confidential as boolean } : {}),
    };
    let changed = false;
    try {
      const done = await oncePerKey(viewer, key, page.spaceId, ["classify_page", page.id, "audience" in change ? change.audience : "kept", "confidential" in change ? change.confidential : "kept"], async (tx) => {
        changed = (await classifyPage(tx, { viewer, kind: ctx.user.kind }, page.id, change, "mcp")).changed;
      });
      if (!done.ok) return KEY_REUSED();
      const now = (await classificationsOf(viewer.organisationId, [page.id])).get(page.id) ?? NOT_MARKED;
      return json({ page_id: page.id, classification: now, changed, replayed: done.replayed });
    } catch (e) {
      if (e instanceof NotFoundError) return NOT_FOUND_PAGE();
      // Who can is the space's managers, named with their address (lib/mcp/refusals.ts); `managers` stays as it was answered.
      if (e instanceof LessRestrictedIsAPersonsError) return refuse("forbidden", e.message, { managers: e.people }, { fix: null, who: "space-managers", at: { pageId: page.id } });
      if (e instanceof MirroredError) return refuse("mirrored", e.message);
      if (e instanceof Error) return refuse("refused", e.message);
      throw e;
    }
  },
};
