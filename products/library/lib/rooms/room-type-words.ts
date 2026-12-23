/**
 * What a room type does, in a sentence a person reads (New room; list_room_types). Pure, and
 * the half of room types a browser may hold: it imports nothing that reaches the database.
 */
import type { RoomPreset } from "@/lib/db/schema";

/** A type's settings, as a new room and its pages take them. */
export interface RoomTypeSettings {
  verifyEveryVisit: boolean;
  downloads: boolean;
  watermark: boolean;
  print: boolean;
  /** Days after it is made that a room closes; null stays open. */
  expiryDays: number | null;
  /** Days a visit's record is kept; null for the life of the room. */
  retentionDays: number | null;
}

/** A type as a screen lists it. */
export interface RoomTypeView extends RoomTypeSettings {
  kind: RoomPreset;
  name: string;
  description: string | null;
  /** New rooms start from it unless their maker picks another. */
  usual: boolean;
  /** Not offered to new rooms. */
  hidden: boolean;
  /** One of the organisation's own, which can be deleted; the four it was given can only be hidden. */
  own: boolean;
  /** It has an NDA of its own, for "opens after the NDA". */
  ownNda: boolean;
  /** How many rooms were made from it. */
  rooms: number;
}

/** What a new type starts with: the same as the four did. */
export const NEW_ROOM_TYPE: RoomTypeSettings = { verifyEveryVisit: false, downloads: true, watermark: false, print: true, expiryDays: null, retentionDays: null };

/** The longest a room stays open, or a visit's record is kept, when a number of days is set. */
export const MAX_DAYS = 3650;

/** The most of its own types an organisation keeps: enough for any process, few enough to choose from. */
export const MAX_OWN_ROOM_TYPES = 40;

const OWN_KIND = /^own-[a-z0-9]{6,32}$/;
/** Whether a kind is one of an organisation's own (0098), not one of the four. */
export const isOwnKind = (kind: string): kind is `own-${string}` => OWN_KIND.test(kind);

/** "1 day", "30 days". */
const daysWords = (n: number): string => (n === 1 ? "1 day" : `${n} days`);

/** What people may do with a page of such a room. */
function pagesWords(t: Pick<RoomTypeSettings, "downloads" | "print">): string {
  if (t.downloads && t.print) return "People can download and print its pages.";
  if (t.downloads) return "People can download its pages, not print them.";
  if (t.print) return "People can print its pages, not download them.";
  return "People can read its pages, not download or print them.";
}

/**
 * The type in sentences, most telling first: what people may do with its pages, what marks or checks them, and when
 * the room closes. "People can download and print its pages. It stays open until you close it."
 */
export function roomTypeSays(t: RoomTypeSettings): string {
  return [
    pagesWords(t),
    t.watermark ? "Each PDF is stamped with its reader's address." : null,
    t.verifyEveryVisit ? "Their address is checked on every visit." : null,
    t.expiryDays ? `It closes ${daysWords(t.expiryDays)} after it is made.` : "It stays open until you close it.",
    t.retentionDays ? `Visit records are kept for ${daysWords(t.retentionDays)}.` : null,
  ]
    .filter(Boolean)
    .join(" ");
}
