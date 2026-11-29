/**
 * Archiving, deleting and restoring a space over MCP (0094; the owner's rule: everything a person can do on screen an
 * agent can do over MCP): `space_holdings`, `archive_space`, `delete_space`, `restore_space` and `list_closed_spaces`.
 * Each runs the function the space's settings run (lib/spaces/lifecycle.ts), as the caller, with the caller's own
 * right (a manager of the space, by the right they hold), and is audited as the screen's action is.
 *
 * One rule more than a person on screen has, as for a room's door (lib/mcp/room-publish.ts): an MCP caller changes a
 * space's state only where its type lets AI write directly (`aiReachIn`, the managers' own switch counted where the
 * type says suggest). Where AI only suggests or only reads, the space stays as it is and the refusal says who does it
 * instead: a person, on the space's settings. An agent identity besides acts on its manage right only while a person
 * manages the space beside it (§5d), which the lifecycle functions check under the space's lock.
 */
import { and, eq } from "drizzle-orm";
import { getDb, type Tx } from "@/lib/db/client";
import { spaces, spaceTypes } from "@/lib/db/schema";
import { TRASH_DAYS } from "@/lib/pages/queries";
import { ArchivedError, getSpace, NotFoundError, type Viewer } from "@/lib/spaces/access";
import { archivedSpaces, archiveSpace, CLOSING_AT_ONCE, stoppedForAnother, deletedSpaces, deleteSpace, restoreDeletedSpace, SpaceClosingRefusal, spaceHoldings, unarchiveSpace, type DeletedSpace, type SpaceHoldings } from "@/lib/spaces/lifecycle";
import { spaceOfOldSlug } from "@/lib/spaces/slug";
import { agentsIn } from "@/lib/spaces/types";
import { aiReachIn } from "@/lib/write/access";
import { appUrl, findSpace, iso, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_SPACE, oncePerKey, refuse, refuseThrown, str, viewerOf, WRITE, type Tool } from "./answer";
import type { McpCtx } from "./auth";

const READ = { readOnlyHint: true, openWorldHint: false } as const;
/** Deleting takes a space, its rooms and its shares away from people: said to a client as destructive, and retried with its key. */
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

const SPACE_ARG = { type: "string", description: "The space's id or slug (list_spaces, or list_closed_spaces for one that is archived)." } as const;

/** What an MCP caller is told where the space's type does not let AI write directly. */
export const CLOSING_IS_A_PERSONS = "A person archives, deletes or restores it, on the space's settings in Vulpes (People and settings, Archive or delete).";

/**
 * Whether an MCP caller may change this space's state: its type lets AI write directly there, read from the row so a
 * space that is archived or deleted now is still answered by what its type says. Null when it may; else the refusal.
 */
async function reachRefusal(ctx: McpCtx, spaceId: string) {
  const [row] = await getDb()
    .select({ kind: spaces.kind, ownerId: spaces.ownerId, aiWritesDirectly: spaces.aiWritesDirectly, agents: spaceTypes.agents, plural: spaceTypes.plural })
    .from(spaces)
    .leftJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(and(eq(spaces.id, spaceId), eq(spaces.organisationId, ctx.user.organisationId)));
  if (!row) return NOT_FOUND_SPACE();
  const reach = aiReachIn({ kind: row.kind, ownerId: row.ownerId, aiWritesDirectly: row.aiWritesDirectly, agents: agentsIn({ type: row.agents ? { agents: row.agents } : null }) }, ctx.user.id);
  if (reach === "write") return null;
  return refuse("forbidden", `AI only ${reach === "read" ? "reads" : "suggests"} in ${row.plural ?? "this space"}. ${CLOSING_IS_A_PERSONS}`, {}, { fix: null, who: "a-person" });
}

const holdingsOut = (h: SpaceHoldings) => ({
  pages: h.pages,
  files: h.files,
  pages_in_trash: h.trashed,
  rooms: h.rooms,
  rooms_open_now: h.openRooms,
  people_with_a_room_link: h.roomPeople,
  shares: h.shares,
  members: h.members,
  watchers: h.watchers,
  shown_in_rooms_elsewhere: [...h.shownIn.map((r) => ({ room: r.room, space: r.space })), ...(h.shownInOthers ? [{ rooms_you_cannot_open: h.shownInOthers }] : [])],
  linked_record: h.linked,
  last_of_its_type: h.lastOfType,
  can_archive: h.cannotClose === null,
  can_delete: h.cannotDelete === null,
  ...(h.cannotDelete ? { why_not: h.cannotDelete } : {}),
  delete_needs_confirm_name: h.nameToDelete,
});

const thrown = (e: unknown, fallback: string) => {
  if (e instanceof NotFoundError) return NOT_FOUND_SPACE();
  if (e instanceof SpaceClosingRefusal || e instanceof ArchivedError) return refuse("forbidden", e.message, {}, { fix: null, who: "space-managers" });
  // Two calls closing one space at once: the database stopped this one, with nothing written and its key free. Said in words, to be tried again.
  if (stoppedForAnother(e)) return refuse("refused", CLOSING_AT_ONCE);
  return refuseThrown(e, fallback);
};

/**
 * One keyed change to a space's state. The change runs inside the receipt's own transaction (`oncePerKey`), so the two
 * commit together or not at all: a retry that arrives while the first call is still running waits for it, a crash
 * between them leaves neither, and a refusal rolls the receipt back and frees its key. `answer` is given what `apply`
 * returned, or null for a retry, which reads the space as it is now and never repeats what the first call said.
 */
async function keyed<T>(ctx: McpCtx, tool: string, args: Record<string, unknown>, spaceId: string, apply: (tx: Tx) => Promise<T>, answer: (done: { value: T } | null) => Promise<ReturnType<typeof json>>, fallback: string) {
  const viewer = viewerOf(ctx);
  let done: { value: T } | null = null;
  try {
    const receipt = await oncePerKey(viewer, keyOf(args)!, spaceId, [tool, args], async (tx) => {
      done = { value: await apply(tx) };
    });
    if (!receipt.ok) return KEY_REUSED();
    return await answer(receipt.replayed ? null : done);
  } catch (e) {
    return thrown(e, fallback);
  }
}

/** A deleted space the caller may restore, by its id, the address it had, or one it had before: what a retry of its delete names it by. */
async function deletedFor(viewer: Viewer, ref: string): Promise<DeletedSpace | null> {
  if (!ref) return null;
  const mine = await deletedSpaces(getDb(), viewer);
  const was = await spaceOfOldSlug(getDb(), viewer.organisationId, ref);
  return mine.find((d) => d.id === ref) ?? mine.find((d) => d.slug === ref) ?? mine.find((d) => d.id === was) ?? null;
}

const spaceHoldingsTool: Tool = {
  def: {
    name: "space_holdings",
    title: "What a space holds, before archiving or deleting it",
    description:
      "For a space's managers: what it holds and what archiving or deleting it would touch, as the confirm on its settings says it. pages, files and pages_in_trash; rooms made in it, how many are open now and how many people hold a link to one; " +
      "live shares of its pages; its members and watchers; shown_in_rooms_elsewhere (rooms in other spaces that show its pages: while there are any it cannot be deleted, only archived); linked_record; whether it is the last of its type. " +
      "can_archive and can_delete say whether each is possible, why_not why deleting is not, and delete_needs_confirm_name whether delete_space asks for its name. Changes nothing.",
    inputSchema: { type: "object", properties: { space: SPACE_ARG }, required: ["space"], additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    try {
      return json({ space: { id: space.id, slug: space.slug, name: space.name, archived: !!space.archivedAt }, holds: holdingsOut(await spaceHoldings(getDb(), viewerOf(ctx), space.id)) });
    } catch (e) {
      return thrown(e, "Could not read what the space holds.");
    }
  },
};

const archiveSpaceTool: Tool = {
  def: {
    name: "archive_space",
    title: "Archive a space",
    description:
      "For a space's managers: put away a space that is finished but worth keeping. It leaves everyone's sidebar, lists, search, graph and Ask, and becomes read only: no page, comment, suggestion, member or setting changes until it is restored. " +
      "Nothing is lost and nobody loses reading: its pages still open by their address and from list_closed_spaces. Its rooms and the pages shared from it stay open as they are; its mirror stops following git. restore_space brings it back. " +
      "Never a personal space, nor one a Codefox product files its documents into. Only where its type lets AI write directly; elsewhere a person does it on the space's settings. Its other members are told.",
    inputSchema: { type: "object", properties: { space: SPACE_ARG, idempotency_key: { type: "string", description: keyDescription } }, required: ["space", "idempotency_key"], additionalProperties: false },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const no = await reachRefusal(ctx, space.id);
    if (no) return no;
    const viewer = viewerOf(ctx);
    const out = (state: "archived" | "active" | "deleted", replayed: boolean, message: string) => json({ space: { id: space.id, slug: space.slug, name: space.name, url: appUrl(`/s/${space.slug}`) }, state, replayed, message });
    return keyed(
      ctx,
      "archive_space",
      args,
      space.id,
      (tx) => archiveSpace(tx, viewer, space.id),
      async (done) => {
        if (done) return out("archived", false, `${space.name} is archived: read only, and out of every list. restore_space brings it back.`);
        // A retry: this key archived it once, and the answer is the space as it stands now.
        const now = await getSpace(getDb(), viewer, { id: space.id });
        if (!now) return (await deletedFor(viewer, space.id)) ? out("deleted", true, `This key already ran. ${space.name} has been deleted since; restore_space brings it back.`) : NOT_FOUND_SPACE();
        return now.archivedAt
          ? out("archived", true, `${space.name} is archived: read only, and out of every list. restore_space brings it back.`)
          : out("active", true, `This key already ran, and ${space.name} has been restored since.`);
      },
      "The space was not archived.",
    );
  },
};

const deleteSpaceTool: Tool = {
  def: {
    name: "delete_space",
    title: "Delete a space",
    description:
      `For a space's managers: delete a space that should not exist. It is gone for everyone at once: its pages, files and rooms answer as if they never were, the rooms made in it close (every link of theirs stops) and every share of its pages stops. ` +
      `For ${TRASH_DAYS} days restore_space brings it back exactly as it was, rooms and shares included; after that its pages and files are removed for good. ` +
      "Read space_holdings first and tell the person what goes. A space that holds anything (delete_needs_confirm_name) is deleted only with confirm_name, its exact name. " +
      "Refused while a room in another space shows its pages (archive it instead), for a personal space, and for one a Codefox product files into. Only where its type lets AI write directly; elsewhere a person does it on the space's settings. Its other members are told.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_ARG,
        confirm_name: { type: "string", description: "The space's name, exactly, as list_spaces gives it: required when the space holds any page or room." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["space", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    if (args.confirm_name !== undefined && typeof args.confirm_name !== "string") return refuse("invalid-argument", "confirm_name is the space's name, as text.");
    const viewer = viewerOf(ctx);
    const space = await findSpace(ctx, str(args.space));
    // A retry after it went: the space is no longer found by the caller, and its receipt says this key did it.
    if (!space) {
      const gone = await deletedFor(viewer, str(args.space));
      if (!gone) return NOT_FOUND_SPACE();
      const receipt = await oncePerKey(viewer, keyOf(args)!, gone.id, ["delete_space", args], async () => {});
      if (!receipt.ok) return KEY_REUSED();
      return json({ space: { id: gone.id, name: gone.name }, state: "deleted", restorable_until: iso(gone.removedOn), replayed: true, message: `${gone.name} is deleted already. restore_space brings it back until then.` });
    }
    const no = await reachRefusal(ctx, space.id);
    if (no) return no;
    const until = () => iso(new Date(Date.now() + TRASH_DAYS * 86_400_000));
    return keyed(
      ctx,
      "delete_space",
      args,
      space.id,
      (tx) => deleteSpace(tx, viewer, space.id, typeof args.confirm_name === "string" ? args.confirm_name : null),
      async (done) => {
        if (done) {
          const { holdings } = done.value;
          return json({
            space: { id: space.id, name: space.name },
            state: "deleted",
            restorable_until: until(),
            went: { pages: holdings.pages, files: holdings.files, rooms_closed: holdings.rooms, shares_stopped: holdings.shares },
            replayed: false,
            message: `${space.name} is deleted. restore_space with its id (${space.id}) brings it back for ${TRASH_DAYS} days, exactly as it was.`,
          });
        }
        // A retry that still finds the space: this key deleted it once, and it has come back since. Said as it stands now.
        const now = await getSpace(getDb(), viewer, { id: space.id });
        if (!now) {
          const gone = await deletedFor(viewer, space.id);
          return gone ? json({ space: { id: gone.id, name: gone.name }, state: "deleted", restorable_until: iso(gone.removedOn), replayed: true, message: `${gone.name} is deleted already. restore_space brings it back until then.` }) : NOT_FOUND_SPACE();
        }
        return json({ space: { id: now.id, name: now.name }, state: now.archivedAt ? "archived" : "active", replayed: true, message: "This key already ran, and the space has been restored since." });
      },
      "The space was not deleted.",
    );
  },
};

const restoreSpaceTool: Tool = {
  def: {
    name: "restore_space",
    title: "Restore an archived or deleted space",
    description:
      "Bring back a space: an archived one returns to the sidebar and every list and takes edits again; a deleted one returns exactly as it was, with its pages, members, settings, address, the rooms that closed with it and the shares of its pages. " +
      `For its managers; a deleted space also for a manager of the organisation who could open it, and only within ${TRASH_DAYS} days of its deletion. Give a deleted space by its id (list_closed_spaces). ` +
      "Only where its type lets AI write directly; elsewhere a person does it, from Archived spaces or Deleted spaces in Vulpes. Its other members are told.",
    inputSchema: { type: "object", properties: { space: SPACE_ARG, idempotency_key: { type: "string", description: keyDescription } }, required: ["space", "idempotency_key"], additionalProperties: false },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const viewer = viewerOf(ctx);
    const ref = str(args.space);
    const space = await findSpace(ctx, ref);
    const deleted = space ? null : ((await deletedSpaces(getDb(), viewer)).find((d) => d.id === ref) ?? null);
    const id = space?.id ?? deleted?.id;
    if (!id) return NOT_FOUND_SPACE();
    const no = await reachRefusal(ctx, id);
    if (no) return no;
    const now = async (replayed: boolean, was: string) => {
      const s = await getSpace(getDb(), viewer, { id });
      // A retry after it was deleted again: said as it stands, to someone who may still restore it.
      if (!s) {
        const gone = replayed ? await deletedFor(viewer, id) : null;
        return gone ? json({ space: { id: gone.id, name: gone.name }, state: "deleted", was, replayed, message: `This key already ran. ${gone.name} has been deleted again since.` }) : NOT_FOUND_SPACE();
      }
      const back = `${s.name} is back${was === "deleted" ? " exactly as it was, with its rooms and shares" : " in the sidebar and takes edits again"}.`;
      return json({ space: { id: s.id, slug: s.slug, name: s.name, url: appUrl(`/s/${s.slug}`) }, state: s.archivedAt ? "archived" : "active", was, replayed, message: replayed && s.archivedAt && was !== "deleted" ? `This key already ran, and ${s.name} has been archived again since.` : back });
    };
    return keyed(
      ctx,
      "restore_space",
      args,
      id,
      async (tx) => {
        if (deleted) {
          await restoreDeletedSpace(tx, viewer, id);
          return "deleted";
        }
        return (await unarchiveSpace(tx, viewer, id)).changed ? "archived" : "active";
      },
      (done) => now(!done, done ? done.value : deleted ? "deleted" : "archived"),
      "The space was not restored.",
    );
  },
};

const listClosedSpacesTool: Tool = {
  def: {
    name: "list_closed_spaces",
    title: "List archived and deleted spaces",
    description:
      "The spaces list_spaces leaves out. archived: every archived space you can read (read only; its pages still open, and list_pages and read_page work on it), with when and by whom, and you_can_restore for its managers. " +
      `deleted: the deleted spaces you may restore (its managers, or a manager of the organisation who could open it), with what each held, when it was deleted and restorable_until, ${TRASH_DAYS} days later, when its pages are removed for good. restore_space brings either back.`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx) => {
    const viewer = viewerOf(ctx);
    const [archived, deleted] = await Promise.all([archivedSpaces(getDb(), viewer), deletedSpaces(getDb(), viewer)]);
    return json({
      archived: archived.map((a) => ({ id: a.space.id, slug: a.space.slug, name: a.space.name, type: a.space.type?.key ?? null, pages: a.pages, archived_at: iso(a.archivedAt), archived_by: a.archivedBy, you_can_restore: a.canRestore, url: appUrl(`/s/${a.space.slug}`) })),
      deleted: deleted.map((d) => ({ id: d.id, name: d.name, type_plural: d.typePlural, pages: d.pages, rooms_closed: d.rooms, deleted_at: iso(d.deletedAt), deleted_by: d.deletedBy, restorable_until: iso(d.removedOn) })),
    });
  },
};

export const spaceLifecycleTools: Tool[] = [spaceHoldingsTool, archiveSpaceTool, deleteSpaceTool, restoreSpaceTool, listClosedSpacesTool];
