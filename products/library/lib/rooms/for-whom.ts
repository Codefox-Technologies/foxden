/**
 * "For whom?" (rooms redesign §1): a new room asks one thing, who it is for, and works out the rest.
 *
 * The answer is one of three:
 * - **A party's space**: a space whose type is for one party and holds rooms (Clients, by default; whatever the
 *   organisation calls them), that the viewer may edit. Never a hard-coded "client": the type says so.
 * - **A deal Vulpes already knows**: the deal a Fennec deal card opened New room with (`?fennec_deal=`), a deal a
 *   room here is already linked to (`fennec_rooms`), or a space of a type that links to Fennec deals. Searching
 *   every Fennec deal would need a new lookup, which the owner deferred.
 * - **Someone else**: a name typed in.
 *
 * `resolveFor` is pure: from the pick it decides the room's space, kind, name, who it is prepared for and its
 * look, which the dialog states in one line (and lets a person change) and `createRoomAction` decides again on
 * the server from the same pick, so a posted choice is never trusted for what it implies.
 */
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { fennecRooms, type RoomPreset } from "@/lib/db/schema";
import { markOf } from "@/lib/spaces/look";
import { archivedRefusal, canEditPages, getSpace, type SpaceView, type Viewer } from "@/lib/spaces/access";
import type { OpenedDeal } from "./for-whom-deal";
import { spaceRecency } from "@/lib/spaces/pins";
import { forOneParty } from "@/lib/spaces/types";
import { readableClientSpace } from "@/lib/integrations/fennec/client-spaces";
import { roomTypeSays } from "./room-type-words";
import { listRooms, presetsOf, spacesForRooms } from "./rooms";

import { forWhomValue, resolveFor, usualSpaceFor, type ForWhomChoice, type ForWhomChoices, type ForWhomContext, type KnownDeal, type RoomSpace } from "./for-whom-pick";

export * from "./for-whom-pick";

/** The group a space is listed under: its type's plural, or Personal. */
const groupOf = (s: SpaceView) => (s.kind === "personal" || !s.type ? "Personal" : s.type.plural);

/**
 * What the dialog offers this viewer: the party spaces they may make a room in, grouped under their types'
 * own plurals, then the deals Vulpes knows (from rooms they can see, or spaces of a deal type), then the deal
 * it was opened for. `deal` is that deal as Fennec answered for it, or null when it was not asked or did not say.
 */
export async function forWhomChoices(
  db: DbOrTx,
  viewer: Viewer,
  opts: { deal?: OpenedDeal | null; fromSlug?: string | null } = {},
): Promise<ForWhomChoices> {
  const spaces = await spacesForRooms(db, viewer);
  const presets = await presetsOf(db, viewer.organisationId);
  const presetNames = Object.fromEntries(presets.map((p) => [p.kind, p.name])) as Record<RoomPreset, string>;
  const roomSpaces: RoomSpace[] = spaces.map((s) => ({ id: s.id, name: s.name, party: forOneParty(s), personal: s.kind === "personal" && s.ownerId === viewer.id, fennecCompanyId: s.fennecCompanyId }));

  const deals = new Map<string, KnownDeal>();
  // A space of a type that links Fennec deals is that deal's own space.
  for (const s of spaces)
    if (s.type?.link?.app === "fennec" && s.type.link.recordType === "deal" && s.linkedRecordId) deals.set(s.linkedRecordId, { dealId: s.linkedRecordId, title: s.name, companyId: null, companyName: null, spaceId: s.id });
  // A deal a room the viewer can see is already linked to, as Fennec last named it.
  const seen = new Set((await listRooms(db, viewer)).map((r) => r.id));
  const linked = await db.select().from(fennecRooms).where(and(eq(fennecRooms.organisationId, viewer.organisationId)));
  for (const r of linked)
    if (seen.has(r.roomId) && r.dealTitle && !deals.has(r.dealId)) deals.set(r.dealId, { dealId: r.dealId, title: r.dealTitle, companyId: r.companyId, companyName: r.companyName, spaceId: null });
  // One Fennec does not answer for now keeps what a room linked to it says.
  if (opts.deal && !(opts.deal.unread && deals.has(opts.deal.dealId))) deals.set(opts.deal.dealId, { dealId: opts.deal.dealId, title: opts.deal.title ?? "The deal from Fennec", companyId: opts.deal.companyId, companyName: opts.deal.companyName, spaceId: deals.get(opts.deal.dealId)?.spaceId ?? null });

  const from = opts.fromSlug ? spaces.find((s) => s.slug === opts.fromSlug) : undefined;
  // Where the person has been, the most recent first: what the dialog starts on when it was not opened from a space.
  const visited = [...(await spaceRecency(db, viewer)).entries()].filter(([, f]) => f.visitedAt).sort(([, a], [, b]) => b.visitedAt!.getTime() - a.visitedAt!.getTime()).map(([id]) => id);
  const usual = presets.find((p) => p.isDefault)!.kind;
  const context: ForWhomContext = { spaces: roomSpaces, deals: [...deals.values()], presetNames, usualKind: usual, dealKind: presets.some((p) => p.kind === "deal" && !p.hidden) ? "deal" : usual, fromSpaceId: from?.id ?? null };
  const opened = opts.deal ? deals.get(opts.deal.dealId)! : null;
  const dealUnread = Boolean(opts.deal?.unread && !opened?.companyId);
  const homeless = opts.deal && resolveFor({ kind: "deal", dealId: opts.deal.dealId }, context)?.spaceId === null;
  const bySpace = new Map(spaces.map((s) => [s.id, s]));
  const choices: ForWhomChoice[] = [
    ...spaces.filter(forOneParty).map((s) => ({ value: forWhomValue({ kind: "space", spaceId: s.id }), label: s.name, detail: groupOf(s), face: { name: s.name, hueKey: s.linkedRecordId ?? s.id, mark: markOf(s), slug: s.slug } })),
    ...context.deals.map((d) => {
      const own = d.spaceId ? bySpace.get(d.spaceId) : undefined;
      return {
        value: forWhomValue({ kind: "deal", dealId: d.dealId }),
        label: d.title,
        detail: d.companyName && d.companyName !== d.title ? `A deal in Customers, with ${d.companyName}` : "A deal in Customers",
        face: { name: d.companyName ?? d.title, hueKey: d.companyId ?? d.dealId, mark: own ? markOf(own) : null, slug: own?.slug ?? null },
      };
    }),
  ];
  return {
    context,
    choices,
    spaces: spaces.map((s) => ({ id: s.id, name: s.name, group: groupOf(s) })),
    usualSpaceId: usualSpaceFor(roomSpaces.map((s) => ({ id: s.id, personal: s.personal })), visited),
    presets: [...presets.filter((p) => p.isDefault), ...presets.filter((p) => !p.isDefault && !p.hidden)].map((p) => ({ kind: p.kind, name: p.name, description: p.description, says: roomTypeSays(p) })),
    start: opts.deal ? forWhomValue({ kind: "deal", dealId: opts.deal.dealId }) : null,
    noPlace: homeless ? await noPlaceFor(db, viewer, { ...opened!, unread: dealUnread }) : null,
    dealUnread,
    hint: hintFor([...new Set(spaces.filter(forOneParty).map((s) => s.type!.plural))], context.deals.length > 0),
  };
}

/** Why a deal's room cannot go to the client's space, before anything is made. A space they cannot open is no space (§7.5). */
export async function noPlaceFor(db: DbOrTx, viewer: Viewer, deal: { companyId: string | null; companyName: string | null; unread?: boolean }): Promise<{ says: string; ask: string | null }> {
  if (deal.unread) return { says: "Customers did not say whose deal this is just now, so the client's space is not known.", ask: null };
  if (!deal.companyId) return { says: "This deal names no client Documents knows, so its room has no client space to go to.", ask: null };
  const client = deal.companyName ?? "This client";
  const slug = await readableClientSpace(db, viewer, deal.companyId);
  const space = slug ? await getSpace(db, viewer, { slug }) : null;
  if (space?.archivedAt) return { says: archivedRefusal(space.name), ask: null };
  // They may add to it, and still no room goes there: its type keeps none.
  if (space && canEditPages(space)) return { says: `The space of ${client} is of a type that holds no rooms.`, ask: null };
  return slug
    ? { says: `You can read the space of ${client} but not add to it, so this room cannot go there or show its pages. Somebody who manages the space can let you.`, ask: `/s/${slug}` }
    : { says: `${client} has no space here that you can open.`, ask: null };
}

/** "One of your clients, a deal, or anyone else: type their name.", from the types' own plurals. */
function hintFor(plurals: readonly string[], deals: boolean): string {
  const parts = [...plurals.map((p) => `one of your ${p.toLocaleLowerCase("en-GB")}`), ...(deals ? ["a deal"] : []), "anyone else"];
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} or ${parts.at(-1)}` : parts[0]!;
  return `${list[0]!.toLocaleUpperCase("en-GB")}${list.slice(1)}: type their name.`;
}
