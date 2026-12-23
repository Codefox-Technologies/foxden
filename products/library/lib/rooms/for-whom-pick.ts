/**
 * The half of "For whom?" a browser may hold: the pick, its form value, and `resolveFor`, which is pure. The
 * dialog imports this file and not `for-whom.ts`, whose reads reach the database and everything a room touches,
 * none of which belongs in a page's script.
 */
import type { LookSource, RoomPreset } from "@/lib/db/schema";
import type { SpaceMark } from "@/lib/spaces/look";

export type ForWhom = { kind: "space"; spaceId: string } | { kind: "deal"; dealId: string } | { kind: "someone"; name: string };

const MAX_NAME = 120;

/** A pick as one form value: `space:<id>`, `deal:<id>` or `someone:<name>`. */
export const forWhomValue = (pick: ForWhom): string => (pick.kind === "space" ? `space:${pick.spaceId}` : pick.kind === "deal" ? `deal:${pick.dealId}` : `someone:${pick.name}`);

export function parseForWhom(raw: string): ForWhom | null {
  const at = raw.indexOf(":");
  if (at < 1) return null;
  const kind = raw.slice(0, at);
  const rest = raw.slice(at + 1).replace(/\s+/g, " ").trim();
  if (!rest || rest.length > MAX_NAME) return null;
  if (kind === "space") return { kind, spaceId: rest };
  if (kind === "deal") return { kind, dealId: rest };
  if (kind === "someone") return { kind, name: rest };
  return null;
}

/** A space a room can be made in, as the resolver needs it. */
export interface RoomSpace {
  id: string;
  name: string;
  /** Its type is for one party (a client): picking it means the room is for that party. */
  party: boolean;
  personal: boolean;
  /** The Fennec company it is for, when its type links Fennec companies. */
  fennecCompanyId: string | null;
}

/** A deal Vulpes knows, by what Fennec last told it. */
export interface KnownDeal {
  dealId: string;
  title: string;
  companyId: string | null;
  companyName: string | null;
  /** A space that is the deal's own (its type links Fennec deals). */
  spaceId: string | null;
}

export interface ForWhomContext {
  spaces: readonly RoomSpace[];
  deals: readonly KnownDeal[];
  /** Each kind's name as the organisation's room types call it ("Deal room"). */
  presetNames: Readonly<Record<RoomPreset, string>>;
  /** The type a new room starts from unless its maker picks another (0098); `custom` when not said. */
  usualKind?: RoomPreset;
  /** The type a room for a deal starts from: `deal` while it is offered, else the usual one. */
  dealKind?: RoomPreset;
  /** The space New room was opened from (a page's, `?space=`), when the viewer may make a room there. */
  fromSpaceId: string | null;
}

/** What a pick decides. */
export interface Resolved {
  /** Null for a deal whose client has no space this person can add to: they choose one, and are told why. */
  spaceId: string | null;
  preset: RoomPreset;
  name: string;
  preparedFor: string;
  lookSource: LookSource;
  fennecDealId: string | null;
}

const clip = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);

/**
 * The five things a pick decides, or null when it names nothing the viewer can make a room for (a space they
 * cannot edit, a deal Vulpes does not know, or nowhere to put it).
 * - **Space:** the party's own; for a deal, its own space, else its company's space by `fennecCompanyId`, else none:
 *   a room for a deal is never put anywhere else unasked, where the client's pages could not go in.
 *   Otherwise the space it was opened from, else the viewer's personal space.
 * - **Type:** the organisation's usual one (`custom` until a manager chooses); for a deal, `deal` while it is offered.
 * - **Name:** "<party> <preset name>".
 * - **Prepared for:** the party.
 * - **Look:** the deal's company's brand (`fennec`) for a deal, otherwise the organisation's (`org`).
 */
export function resolveFor(pick: ForWhom, ctx: ForWhomContext): Resolved | null {
  const fallback = ctx.spaces.find((s) => s.id === ctx.fromSpaceId) ?? ctx.spaces.find((s) => s.personal);
  const named = (party: string, preset: RoomPreset) => clip(`${party} ${ctx.presetNames[preset]}`);
  const usual = ctx.usualKind ?? "custom";
  const forDeal = ctx.dealKind ?? "deal";
  if (pick.kind === "space") {
    // Any space a room can be made in (a room is for anything, a client being one use). Only a space
    // that is one party's own greets that party by name.
    const space = ctx.spaces.find((s) => s.id === pick.spaceId);
    if (!space) return null;
    return { spaceId: space.id, preset: usual, name: named(space.name, usual), preparedFor: space.party ? clip(space.name) : "", lookSource: "org", fennecDealId: null };
  }
  if (pick.kind === "deal") {
    const deal = ctx.deals.find((d) => d.dealId === pick.dealId);
    if (!deal) return null;
    const space = ctx.spaces.find((s) => s.id === deal.spaceId) ?? (deal.companyId ? ctx.spaces.find((s) => s.fennecCompanyId === deal.companyId) : undefined) ?? null;
    const party = deal.companyName ?? deal.title;
    return { spaceId: space?.id ?? null, preset: forDeal, name: named(party, forDeal), preparedFor: clip(party), lookSource: "fennec", fennecDealId: deal.dealId };
  }
  if (!fallback) return null;
  return { spaceId: fallback.id, preset: usual, name: named(pick.name, usual), preparedFor: clip(pick.name), lookSource: "org", fennecDealId: null };
}

/**
 * The space New room starts on when it was not opened from one (it was the first in the list, so a room
 * made from the Rooms list landed in whichever space sorted first, and so did the page made for it). In order: the
 * space the person was last in, where a room can be made there; else the shared space they used most recently that
 * can hold one; else the first shared space; else their own. `visited` is every space they opened a page of, the
 * most recent first. Never an arbitrary first while they have been anywhere.
 */
export function usualSpaceFor(spaces: ReadonlyArray<{ id: string; personal: boolean }>, visited: readonly string[]): string | null {
  const offered = new Map(spaces.map((s) => [s.id, s]));
  if (visited[0] && offered.has(visited[0])) return visited[0];
  const shared = visited.find((id) => offered.get(id)?.personal === false);
  return shared ?? spaces.find((s) => !s.personal)?.id ?? spaces[0]?.id ?? null;
}

/** A choice in the dialog's search: the party's face, its name, and what it is. */
export interface ForWhomChoice {
  value: string;
  label: string;
  detail: string;
  face: { name: string; hueKey: string; mark: SpaceMark | null; slug: string | null };
}

export interface ForWhomChoices {
  context: ForWhomContext;
  choices: ForWhomChoice[];
  /** Every space a room can be made in, by the group it is listed under, for "Change". */
  spaces: Array<{ id: string; name: string; group: string }>;
  /** The space the dialog starts on when it was not opened from one (`usualSpaceFor`); null when there is none to make a room in. */
  usualSpaceId?: string | null;
  /** The room types a new room may start from, the usual one first, each with what it does in a sentence (`roomTypeSays`). */
  presets: Array<{ kind: RoomPreset; name: string; description: string | null; says: string }>;
  /** The pick to start on: the deal New room was opened for, else nothing. */
  start: string | null;
  /** Why the deal's room has no space of its own to go to, and the client's space when they can open it and not add to it; null when it has one. */
  noPlace?: { says: string; ask: string | null } | null;
  /** Fennec did not say what the deal is: its room gets no made-up name. */
  dealUnread?: boolean;
  /** What the search finds, in the organisation's own words ("one of your clients, a deal, or anyone else"). */
  hint: string;
}
