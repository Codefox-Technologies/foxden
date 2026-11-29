import { cache } from "react";
import { email as mailConfig, fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { LOOKUP_WORDS, readDeal } from "@/lib/integrations/fennec/lookup";
import { contentsLine } from "@/lib/rooms/builder";
import { listInvitees } from "@/lib/rooms/invitees";
import { accessOf, organisationName, ownerOf, roomIsOut, type RoomRow } from "@/lib/rooms/rooms";
import { openJoinsOf } from "@/lib/rooms/open-link-limit";
import { roomClosed } from "@/lib/rooms/visitor";
import type { Viewer } from "@/lib/spaces/access";
import type { ShareData, SuggestedInvitee } from "@/components/rooms/editor/AddPeople";

/**
 * What the room's Share dialog and People card are drawn from, once per request: who has it, what an invitation
 * says and holds, the room link, and (a deal room) the deal's people Fennec holds an address for, until each is in.
 */
export const shareData = cache(async (room: RoomRow, viewer: Viewer): Promise<ShareData> => {
  const db = getDb();
  const [people, organisation, owner] = await Promise.all([listInvitees(db, viewer, room), organisationName(db, room.organisationId), ownerOf(db, room)]);
  const ownerName = owner?.name ?? organisation;
  const contents = await contentsLine(db, room, ownerName.split(/\s+/)[0] ?? ownerName, room.ownerId === viewer.id);

  let suggested: SuggestedInvitee[] = [];
  let dealNote: string | null = null;
  if (room.fennecDealId && fennecPeer()) {
    const read = await readDeal(room.organisationId, room.fennecDealId);
    if (!read.ok) dealNote = `${LOOKUP_WORDS[read.why]} The deal's people are offered here once it does.`;
    else if (!read.answer.found) dealNote = "Fennec has no such deal any more, so nobody is offered from it.";
    else {
      const company = read.answer.deal.company?.name ?? null;
      suggested = read.answer.deal.contacts.filter((c): c is typeof c & { email: string } => !!c.email).map((c) => ({ contactId: c.id, name: c.name, email: c.email, company, role: c.title }));
    }
  }

  return {
    roomId: room.id,
    roomName: room.name,
    organisation,
    owner: ownerName,
    replyTo: room.contactEmail ?? owner?.email ?? "the room's owner",
    preparedFor: room.preparedFor,
    mail: mailConfig() !== null,
    closed: roomClosed(room, new Date()),
    people,
    contents: contents.line,
    ownerContents: contents.owner,
    welcomeNote: room.welcomeNote,
    allowed: room.allowedDomains,
    openJoins: openJoinsOf(room),
    blocked: room.blockedDomains,
    suggested,
    dealNote,
    roomLink: { on: room.selfInvite, made: !!room.joinTokenHash, copyable: !!room.joinTokenSealed },
    access: accessOf(room),
    out: roomIsOut(room),
  };
});
