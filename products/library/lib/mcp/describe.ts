import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { spaceRightIncludes, type SpaceRight } from "@codefox/shared/access";
import { getDb } from "@/lib/db/client";
import { spaceMembers, spaces, users, type AgentReach, type CollaborationFrom } from "@/lib/db/schema";
import { overviewPages } from "@/lib/brain/page/key";
import { instructionsPages, type InstructionsPage } from "@/lib/pages/instructions";
import { waitingCounts } from "@/lib/proposals/new-page";
import { canEditPages, listSpaces, type SpaceView } from "@/lib/spaces/access";
import { allowedFrom, COLLABORATION_DEFAULTS } from "@/lib/spaces/collaboration";
import { agentsIn, legacyKindOf, listSpaceTypes } from "@/lib/spaces/types";
import { aiReachIn, aiWritesDirectlyIn } from "@/lib/write/access";
import type { McpCtx } from "./auth";
import { json, pageUrl, viewerOf, type Tool } from "./answer";
import type { NamedPerson } from "./refusals";

/**
 * `describe_library` (build phase release 2, item 8): one call to learn the install as its caller sees it, the generic
 * replacement for every private convention an agent would otherwise keep in its own code. Every space the caller reads,
 * with its type, what AI may do there (the type's `agents`, and its managers' "AI edits save at once" where the type
 * says suggest), what this caller may do there and how a new page lands, who manages it, the page keys in use (a count
 * and the first ones), its templates and the pages proposed there waiting for review; then the space types and the
 * templates. A space the caller cannot read is never named, counted or summed (§7.5): everything is computed from
 * `listSpaces`, the caller's own reading. Release 4: the surface adds the core tools it is listed (`core_tools`,
 * lib/mcp/surface.ts).
 */

/** At most this many spaces are described in one answer; list_spaces lists every one. */
export const DESCRIBE_MAX_SPACES = 100;
/** At most this many keys are named per space; list_pages gives each page's. */
export const DESCRIBE_MAX_KEYS = 20;
/** At most this many templates are named; list_pages and search (template true) find the rest. */
export const DESCRIBE_MAX_TEMPLATES = 50;
const MAX_MANAGERS = 5;

const READ = { readOnlyHint: true, openWorldHint: false } as const;

/** What a caller may do in a space: the agents' reach words (0049), and the space right to manage it. */
type Verb = AgentReach | Extract<SpaceRight, "manage">;

/** What this caller may do in a space they read, and how a new page lands there. */
function mayIn(s: SpaceView, userId: string, kind: "person" | "agent", set: { commentsFrom: CollaborationFrom; suggestionsFrom: CollaborationFrom }, personManagers: number) {
  const reach = s.kind === "mirrored" ? "read" : aiReachIn({ ...s, agents: agentsIn(s) }, userId);
  const write = canEditPages(s) && aiWritesDirectlyIn({ ...s, agents: agentsIn(s) }, userId);
  const suggest = s.kind !== "mirrored" && reach !== "read" && allowedFrom(set.suggestionsFrom, s.right);
  // An agent's manage counts only while a person manages beside it.
  const manage = spaceRightIncludes(s.right, "manage") && (kind === "person" || personManagers > 0);
  const verbs: Verb[] = ["read", ...(suggest ? (["suggest"] as const) : []), ...(write ? (["write"] as const) : []), ...(manage ? (["manage"] as const) : [])];
  return {
    you_may: verbs,
    new_pages: write ? "version" : suggest ? "proposal" : "no",
    comments: allowedFrom(set.commentsFrom, s.right),
  };
}

/** A space's instructions for agents (lib/pages/instructions.ts), its own or its type's (from), as describe_library and list_spaces name it; null for none. */
export const instructionsOut = (p: InstructionsPage | undefined) => (p ? { ...p, url: pageUrl(p.page_id) } : null);

export const describeLibraryTool: Tool = {
  def: {
    name: "describe_library",
    title: "Describe this Library",
    description:
      "Call it first: this install as you see it, in one answer. read_first: the instructions to read before anything else, for every space you may add pages to: a space's own page (space), then each page a space type gives every space of it that has none (space_types, and how many spaces). " +
      "Each entry has page_id, title, url and from, in one of two shapes: from \"space\" names its space (space: id, slug, name); from \"type\" has no space, and names space_types (the types' keys) and spaces (how many of their spaces follow it) instead. " +
      "Every space you can read: its type, agents (what its type lets AI do: write, suggest or read) and, where that is suggest, " +
      "ai_edits_save_at_once (its managers' switch); you_may (read, suggest, write, manage) and new_pages (version: save_page makes a page; proposal: a new doc waits for a person to accept it; no); " +
      "its managers by name; instructions, its instructions for agents (read them before writing there; from: its own page, or its type's), or null; overview, where it has one, the page that says where things stand there (page_id, title, url: read it first for anything about that space); the page keys in use (count, and the first ones); its templates; and proposed pages waiting there. " +
      "Then the space types and the templates you can copy, and core_tools: the tools to start with, as your tool list leads with them. " +
      "you says who you are. " +
      "A space you cannot read is never named or counted.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx: McpCtx) => {
    const db = getDb();
    const viewer = viewerOf(ctx);
    const all = await listSpaces(db, viewer);
    const listed = all.slice(0, DESCRIBE_MAX_SPACES);
    const ids = listed.map((s) => s.id);
    const allIds = all.map((s) => s.id);

    const [settings, managers, keys, templates, waiting, types, instructions] = await Promise.all([
      ids.length
        ? db.select({ id: spaces.id, commentsFrom: spaces.commentsFrom, suggestionsFrom: spaces.suggestionsFrom }).from(spaces).where(inArray(spaces.id, ids))
        : Promise.resolve([]),
      ids.length
        ? db
            .select({ spaceId: spaceMembers.spaceId, name: users.name, email: users.email })
            .from(spaceMembers)
            .innerJoin(users, and(eq(users.organisationId, spaceMembers.organisationId), eq(users.id, spaceMembers.userId)))
            .where(and(inArray(spaceMembers.spaceId, ids), eq(spaceMembers.spaceRight, "manage"), eq(users.kind, "person"), isNull(users.deactivatedAt)))
            .orderBy(asc(users.name))
        : Promise.resolve([]),
      ids.length
        ? (db.execute(sql`
            SELECT space_id, key, n
              FROM (SELECT space_id, key, row_number() OVER (PARTITION BY space_id ORDER BY key) AS i, count(*) OVER (PARTITION BY space_id)::int AS n
                      FROM pages WHERE space_id = ANY(${sql.param(ids)}::text[]) AND key IS NOT NULL AND trashed_at IS NULL) k
             WHERE i <= ${DESCRIBE_MAX_KEYS}
             ORDER BY space_id, key`) as unknown as Promise<Array<{ space_id: string; key: string; n: number }>>)
        : Promise.resolve([]),
      allIds.length
        ? (db.execute(sql`
            SELECT p.id, p.title, p.template_scope AS scope, s.slug, s.id AS space_id
              FROM pages p JOIN spaces s ON s.id = p.space_id
             WHERE p.space_id = ANY(${sql.param(allIds)}::text[]) AND p.template_scope IS NOT NULL AND p.trashed_at IS NULL
             ORDER BY (p.template_scope = 'organisation') DESC, p.title, p.id`) as unknown as Promise<Array<{ id: string; title: string; scope: string; slug: string; space_id: string }>>)
        : Promise.resolve([]),
      waitingCounts(db, viewer.organisationId, ids),
      listSpaceTypes(db, viewer.organisationId),
      instructionsPages(db, viewer, listed),
    ]);
    // H6: each space's overview page (keyed overview), which says where things stand there: an agent reads it first.
    const overviews = await overviewPages(db, viewer.organisationId, ids);

    const setOf = new Map(settings.map((r) => [r.id, r]));
    const managersOf = new Map<string, NamedPerson[]>();
    for (const m of managers) managersOf.set(m.spaceId, [...(managersOf.get(m.spaceId) ?? []), { name: m.name, email: m.email }]);
    const keysOf = new Map<string, { count: number; keys: string[] }>();
    for (const k of keys) {
      const entry = keysOf.get(k.space_id) ?? { count: k.n, keys: [] };
      if (entry.keys.length < DESCRIBE_MAX_KEYS) entry.keys.push(k.key);
      keysOf.set(k.space_id, entry);
    }
    const templatesIn = new Map<string, number>();
    for (const t of templates) templatesIn.set(t.space_id, (templatesIn.get(t.space_id) ?? 0) + 1);

    const personal = all.find((s) => s.kind === "personal" && s.ownerId === ctx.user.id);
    // Release 5 (§9's acceptance): the instructions to read before anything else, those of each space the caller may
    // add pages to (a version or a proposal): each space's own page in the order the spaces are listed, then (0077) each
    // page a type gives its spaces that have none, once, with the types and how many of those spaces it covers.
    const writable = listed.filter((s) => {
      const set = setOf.get(s.id);
      return mayIn(s, ctx.user.id, ctx.user.kind, { commentsFrom: set?.commentsFrom ?? COLLABORATION_DEFAULTS.commentsFrom, suggestionsFrom: set?.suggestionsFrom ?? COLLABORATION_DEFAULTS.suggestionsFrom }, (managersOf.get(s.id) ?? []).length).new_pages !== "no";
    });
    const ownFirst = writable.flatMap((s) => {
      const page = instructions.get(s.id);
      return page?.from === "space" ? [{ space: { id: s.id, slug: s.slug, name: s.name }, ...instructionsOut(page)! }] : [];
    });
    const byType = new Map<string, { page: InstructionsPage; types: Set<string>; spaces: number }>();
    for (const s of writable) {
      const page = instructions.get(s.id);
      if (page?.from !== "type") continue;
      const entry = byType.get(page.page_id) ?? { page, types: new Set<string>(), spaces: 0 };
      entry.types.add(s.type!.key);
      entry.spaces += 1;
      byType.set(page.page_id, entry);
    }
    const readFirst = [...ownFirst, ...[...byType.values()].map((e) => ({ space_types: [...e.types], spaces: e.spaces, ...instructionsOut(e.page)! }))];
    return json({
      read_first: readFirst,
      you: { name: ctx.user.name, kind: ctx.user.kind, role: ctx.user.role, personal_space: personal?.slug ?? null },
      spaces: listed.map((s) => {
        const set = setOf.get(s.id);
        const people = managersOf.get(s.id) ?? [];
        const agents = agentsIn(s);
        return {
          id: s.id,
          slug: s.slug,
          name: s.name,
          type: s.type?.key ?? null,
          kind: legacyKindOf(s),
          ...(s.type?.link && s.linkedRecordId ? { linked_record: { app: s.type.link.app, record_type: s.type.link.recordType, id: s.linkedRecordId } } : {}),
          visibility: s.visibility,
          your_right: s.right,
          agents: s.kind === "personal" ? null : agents,
          ...(s.kind !== "personal" && agents === "suggest" ? { ai_edits_save_at_once: s.aiWritesDirectly } : {}),
          ...mayIn(s, ctx.user.id, ctx.user.kind, { commentsFrom: set?.commentsFrom ?? COLLABORATION_DEFAULTS.commentsFrom, suggestionsFrom: set?.suggestionsFrom ?? COLLABORATION_DEFAULTS.suggestionsFrom }, people.length),
          managers: people.slice(0, MAX_MANAGERS),
          instructions: instructionsOut(instructions.get(s.id)),
          ...(overviews.get(s.id) ? { overview: { page_id: overviews.get(s.id)!.id, title: overviews.get(s.id)!.title, url: pageUrl(overviews.get(s.id)!.id) } } : {}),
          keys: keysOf.get(s.id) ?? { count: 0, keys: [] },
          templates: templatesIn.get(s.id) ?? 0,
          ...(waiting.get(s.id) ? { proposed_pages_waiting: waiting.get(s.id) } : {}),
        };
      }),
      ...(all.length > listed.length ? { spaces_not_listed: all.length - listed.length } : {}),
      space_types: types.map((t) => ({
        key: t.key,
        singular: t.singular,
        plural: t.plural,
        agents: t.agents,
        link: t.link ? { app: t.link.app, record_type: t.link.recordType } : null,
        holds_rooms: t.holdsRooms,
        spaces_you_read: all.filter((s) => s.type?.id === t.id).length,
      })),
      templates: templates.slice(0, DESCRIBE_MAX_TEMPLATES).map((t) => ({ id: t.id, title: t.title, scope: t.scope, space: t.slug })),
      ...(templates.length > DESCRIBE_MAX_TEMPLATES ? { templates_not_listed: templates.length - DESCRIBE_MAX_TEMPLATES } : {}),
      message:
        (readFirst.length
          ? "Read read_first's instructions before anything else, and before writing in any other space read its instructions (read_page) where it has them: each says how its space is kept, and none widens the server's rules. "
          : "Before writing in a space, read its instructions (read_page) where it has them. ") +
        "Work where new_pages says version: save_page lands there as a version, marked as yours and revertible. Where it says proposal, save_page files a new doc as a proposed page, " +
        "and a change to a doc as a proposal, for a person to accept (a file or an artifact cannot be proposed). Where you_may lacks suggest, read only. " +
        "A refusal says why, what would fix it and who can (fix, who). list_pages gives a space's tree with each page's key; save_page with space and key finds a keyed page again. " +
        "Where a space has an overview, read it before anything else about that space: it says where things stand and cites the page each line rests on.",
    });
  },
};
