/**
 * Publishing a room an MCP caller prepared (release 7, item 6; ruling D8; ./prepare.ts): the door out. It is a
 * person's, on the room's page, and (product owner) an MCP caller's too, but only in a space whose
 * type lets AI write directly: where prepare_room makes a draft, never where it makes a suggestion or where AI only
 * reads (`aiPublishesIn`, the same reach `preparedAsIn` decides). In one step and one transaction, whoever publishes:
 *
 * - checks every item again as themselves (a page since marked internal or confidential, taken from a source space,
 *   or a version that may no longer leave, stops it; so does an item locked for everyone);
 * - becomes its owner, so the invitation and the visitor's card are theirs: sent means signed off;
 * - publishes every item (its `added` publication and sent record, Fennec told), as adding it on screen does;
 * - turns each planned person into an invitation of their own, and, with `send`, mails it and says so in the bell;
 *   without, each link is there to copy from People;
 * - sets who can open it as its preparer said (0092; named people where unsaid), making the room's link then.
 *
 * Nothing reaches anyone before this. Over MCP it is `publish_room` (lib/mcp/room-publish.ts).
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { spaceRightIncludes } from "@codefox/shared/access";
import { email as mailConfig } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { invitees, roomItems, roomPlannedPeople, rooms, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { notify } from "@/lib/notifications/notify";
import { canEditPages, NotFoundError, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { tokenHash } from "./aliases";
import { roomFacts } from "./builder";
import { isBlocked } from "./domains";
import { mailInvitation, mintRoomToken } from "./invitees";
import { checkCut, published } from "./items";
import { sealLink } from "./link-box";
import { AiReadsOnlyRefusal, preparedAsIn } from "./prepare";
import { MAIL_FIRST } from "./ready";
import { recordRoom, roomFor, RoomRefusal, writeAccessIn, type RoomAccessMode } from "./rooms";

export const PUBLISH_IS_A_PERSONS =
  "Publishing a room, unpublishing it and changing who can open it are a person's here: AI does these only in a space where it writes directly. Leave the room as it is: a person who manages it does this on its page.";

/** The space lets AI only suggest, or only read, so the room's door out stays a person's. */
export class PublishIsAPersons extends RoomRefusal {}

/**
 * Whether an MCP caller may publish a room in this space, unpublish it or change who can open it: only where its
 * type lets AI write directly and the caller may edit its pages, which is where `preparedAsIn` makes a room a draft.
 * Refuses (`PublishIsAPersons`) where it makes a suggestion, where AI only reads, and where the space holds no rooms.
 */
export async function aiPublishesIn(db: DbOrTx, actor: Viewer, space: SpaceView): Promise<void> {
  let as: Awaited<ReturnType<typeof preparedAsIn>>;
  try {
    as = await preparedAsIn(db, { ...actor, kind: actor.kind === "agent" ? "agent" : "person" }, space);
  } catch (e) {
    if (e instanceof AiReadsOnlyRefusal) throw new PublishIsAPersons(`AI only reads in ${space.type?.plural ?? "this space"}. ${PUBLISH_IS_A_PERSONS}`);
    throw e;
  }
  if (as !== "draft") throw new PublishIsAPersons(`AI only suggests in ${space.type?.plural ?? "this space"}, or you may not edit its pages. ${PUBLISH_IS_A_PERSONS}`);
}

export interface PublishedPrepared {
  invited: number;
  sent: number;
  /** Who was mailed their invitation, by name and address: nobody without `send`. */
  sentTo: Array<{ name: string; email: string }>;
  /** Who can open it now, and the room's link where that is by a link (null for named people). */
  access: RoomAccessMode;
  link: string | null;
}

/**
 * Publishes a held room as `person`. Answers how many people were invited, who was sent their invitation, who can
 * open it and the room's link. Refuses a room no longer held, anyone who does not manage it, and an MCP caller (an
 * agent identity, or anyone with `ai`: a person's own Claude) where AI does not write directly. `access` says who can
 * open it, over what its preparer said.
 */
export async function publishPreparedRoom(db: Db, person: Viewer, roomId: string, opts: { send: boolean; ai?: boolean; access?: RoomAccessMode }, now = new Date()): Promise<PublishedPrepared> {
  const access = await roomFor(db, person, roomId);
  if (!access) throw new NotFoundError("page");
  const { room, space } = access;
  if (person.kind === "agent" || opts.ai) await aiPublishesIn(db, person, space);
  if (!room.held) throw new RoomRefusal("This room is already published.");
  // Its owner (a person's own Claude prepared it for them) or its space's managers, who may make a room there.
  if (!access.manage || !(canEditPages(space) || spaceRightIncludes(space.right, "manage"))) throw new RoomRefusal("Only the people managing this room's space publish it.");
  if (opts.send && !mailConfig()) throw new RoomRefusal("This Vulpes is not set up to send email. Publish it without sending, then copy each person's link.");
  const facts = await roomFacts(db, room, now);
  if (!facts.items) throw new RoomRefusal("Add what the room shows before publishing it.");
  if (facts.lockedForEveryone) throw new RoomRefusal("An item is locked for everyone: say when it opens before publishing the room.");
  if (facts.needsMail) throw new RoomRefusal(MAIL_FIRST);

  const items = await db.select().from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt))).orderBy(asc(roomItems.position));
  // Every item checked again as the person publishing it: their sign-off is on what the room shows now.
  const cuts: Array<{ item: (typeof items)[number]; open: Awaited<ReturnType<typeof checkCut>>; locked: Awaited<ReturnType<typeof checkCut>> | null }> = [];
  for (const item of items) {
    if (!item.pageId || !item.versionId) throw new RoomRefusal(`${item.title} has no version to show: take it out, or choose a version.`);
    const number = await versionNumber(db, item.versionId);
    const open = await checkCut(db, person, room, item.pageId, number);
    const locked = item.lockedPageId && item.lockedVersionId ? await checkCut(db, person, room, item.lockedPageId, await versionNumber(db, item.lockedVersionId)) : null;
    cuts.push({ item, open, locked });
  }
  const people = await db.select().from(roomPlannedPeople).where(eq(roomPlannedPeople.roomId, room.id)).orderBy(asc(roomPlannedPeople.position));
  const blocked = people.find((p) => isBlocked(room, p.email));
  if (blocked) throw new RoomRefusal(`${blocked.email.split("@")[1]} is on this room's blocked domains: take ${blocked.name} off its people first.`);

  let opens: RoomAccessMode = opts.access ?? room.preparedAccess ?? "named";
  const sent: Array<{ name: string; email: string }> = [];
  const link = await db.transaction(async (tx) => {
    // The room as it stands with its row held, not as it was read above: its domains, its address check and the way
    // in prepared for it may have changed since, and they decide what is written here.
    const [held] = await tx.select().from(rooms).where(eq(rooms.id, room.id)).for("update");
    if (!held?.held) throw new RoomRefusal("This room is already published.");
    opens = opts.access ?? held.preparedAccess ?? "named";
    const live = { ...held, held: null, ownerId: person.id, preparedAccess: null, publishedAt: now, publishedBy: person.id };
    await tx.update(rooms).set({ held: null, ownerId: person.id, preparedAccess: null, publishedAt: now, publishedBy: person.id, updatedAt: now }).where(eq(rooms.id, room.id));
    for (const { item, open, locked } of cuts)
      await published(tx, person, live, { itemId: item.id, pageId: open.pageId, versionId: open.versionId, version: open.number, lockedPageId: locked?.pageId ?? null, lockedVersion: locked?.number ?? null });
    for (const p of people) {
      const token = mintRoomToken();
      const id = newId("inv");
      await tx.insert(invitees).values({ id, organisationId: room.organisationId, roomId: room.id, tokenHash: tokenHash(token), tokenSealed: sealLink(token), name: p.name, email: p.email, company: p.company, role: p.role, invitedBy: person.id, sentAt: opts.send ? now : null });
      if (opts.send) {
        await mailInvitation(tx, room, id, token);
        sent.push({ name: p.name, email: p.email });
      }
      await recordRoom(tx, person, "room.invited", room.id, { inviteeId: id, email: p.email, sent: opts.send, prepared: true });
    }
    await tx.delete(roomPlannedPeople).where(eq(roomPlannedPeople.roomId, room.id));
    await recordRoom(tx, person, "room.published_prepared", room.id, { preparedBy: room.preparedBy, as: room.preparedAs, items: cuts.length, people: people.length, sent: sent.length, access: opens, ...(person.kind === "agent" || opts.ai ? { ai: true } : {}) });
    if (sent.length)
      await notify(tx, [
        {
          organisationId: room.organisationId,
          userId: person.id,
          kind: "room.invitations-sent",
          title: sent.length === 1 ? `${sent[0]!.name}'s invitation to ${room.name} is on its way` : `Invitations to ${room.name} are on their way to ${sent.length} people`,
          body: sent.map((p) => p.name).join(", "),
          href: `/rooms/${room.id}#people`,
          roomId: room.id,
          context: room.name,
          at: now,
        },
      ]);
    // Who can open it, as prepared: the room's link is made here, in the step that publishes, and never before.
    return writeAccessIn(tx, person, live, opens, now);
  });
  return { invited: people.length, sent: sent.length, sentTo: sent, access: opens, link };
}

async function versionNumber(db: Db, versionId: string): Promise<number> {
  const [v] = await db.select({ number: versions.number }).from(versions).where(eq(versions.id, versionId));
  if (!v) throw new RoomRefusal("A version this room pins is gone: choose another version of it.");
  return v.number;
}
