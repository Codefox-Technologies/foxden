import type { Db } from "@/lib/db/client";
import type { RoomPreset } from "@/lib/db/schema";
import { readRoomDeal } from "@/lib/integrations/fennec/rooms";
import type { Viewer } from "@/lib/spaces/access";
import { forWhomChoices, noPlaceFor, parseForWhom, resolveFor } from "./for-whom";
import { openedDeal } from "./for-whom-deal";
import { addItems } from "./items";
import { createRoom, RoomRefusal, roomById } from "./rooms";

/**
 * New room (the Rooms list's dialog, and its MCP tool `create_room`): its name, the space its pages come from (`for`,
 * as `space:<id>`, `deal:<id>` or `someone:<name>`, or the deal it was opened for) and, where the organisation offers
 * more than one, its type (`preset`; the one the pick decides when not sent). Whom a room in that space greets and its
 * look are decided by `resolveFor`, never asked. A deal room reads its deal and its company's brand kit now, so its look
 * and page never wait on Fennec. Opened from a page, that page goes in at its latest named version. Answers the room's id.
 */
export async function createRoomFor(
  db: Db,
  viewer: Viewer,
  input: { for: string; fennecDeal?: string | null; preset?: string | null; name?: string | null; /** Left out: whom the pick decides. */ preparedFor?: string | null; spaceId?: string | null; pageId?: string | null },
): Promise<string> {
  const pick = parseForWhom(input.for);
  if (!pick) throw new RoomRefusal("Choose the space its pages come from.");
  const dealParam = input.fennecDeal?.slice(0, 200) || null;
  const deal = dealParam && pick.kind === "deal" && pick.dealId === dealParam ? await openedDeal(viewer.organisationId, dealParam) : null;
  const choices = await forWhomChoices(db, viewer, { deal });
  const resolved = resolveFor(pick, choices.context);
  if (!resolved) throw new RoomRefusal("You cannot make a room in that space. Choose another.");
  const spaceId = input.spaceId || resolved.spaceId;
  if (!spaceId) {
    const known = choices.context.deals.find((d) => pick.kind === "deal" && d.dealId === pick.dealId);
    const why = await noPlaceFor(db, viewer, { companyId: known?.companyId ?? null, companyName: known?.companyName ?? null, unread: choices.dealUnread });
    throw new RoomRefusal(`${why.says} Choose the space it goes in.`);
  }
  // The type its maker picked, else the one the pick decides; `createRoom` refuses one that is unknown or hidden.
  const preset = (input.preset?.slice(0, 40) || resolved.preset) as RoomPreset;
  const id = await createRoom(db, viewer, {
    spaceId,
    preset,
    name: input.name || resolved.name,
    preparedFor: input.preparedFor !== undefined ? input.preparedFor || null : resolved.preparedFor || null,
    fennecDealId: resolved.fennecDealId,
    lookSource: resolved.lookSource,
  });
  // Fennec not answering leaves Library's own look until its settings read it again.
  if (resolved.fennecDealId) {
    const room = await roomById(db, id);
    if (room) await readRoomDeal(db, room);
  }
  if (input.pageId) await addItems(db, viewer, id, [{ pageId: input.pageId, version: "named" }]).catch(() => null);
  return id;
}
