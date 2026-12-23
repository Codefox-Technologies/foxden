import { z } from "zod/v3";
import type { Id } from "@/lib/core/types";

/** Client-safe; lib/live/presence.ts is the server's half. */
export const PRESENCE_HEARTBEAT_MS = 20_000;
export const PRESENCE_EXPIRY_MS = 45_000;

const uuid = z.string().uuid();
/** Every part is optional; null (or absent) is "not". */
export const PresenceState = z.object({
  board: uuid.nullable().optional(),
  view: uuid.nullable().optional(),
  record: uuid.nullable().optional(),
  /** A cell or a card field open for editing: its record and its field's id (or "title"). */
  editing: z.object({ record: uuid, field: z.union([uuid, z.literal("title")]) }).strict().nullable().optional(),
  dragging: uuid.nullable().optional(),
  /** The record whose update composer holds words. */
  writing: uuid.nullable().optional(),
}).strict();
export type PresenceStateT = z.infer<typeof PresenceState>;

/** app/colours.css keys; grey reads as "off", so it is left out. */
export const PRESENCE_COLOURS = ["plum", "sky", "moss", "clay", "teal", "rose", "indigo", "sand"] as const;
export function presenceColour(principalId: string): (typeof PRESENCE_COLOURS)[number] {
  let h = 0;
  for (const ch of principalId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PRESENCE_COLOURS[h % PRESENCE_COLOURS.length]!;
}

/** Only the parts that apply are present. */
export interface PresencePerson {
  id: Id;
  name: string;
  colour: string;
  guest?: true;
  /** `view` is the shared view's name, or null for a view of their own. */
  onBoard?: true;
  view?: string | null;
  /** Has the viewer's open record open too. */
  here?: true;
  /** Writing an update on the viewer's open record. */
  writing?: true;
  /** Cells or fields they have open, on the viewer's board or record. */
  editing?: Array<{ record: Id; field: string }>;
  /** Cards they are dragging on the viewer's board. */
  dragging?: Id[];
}
export interface PresenceSnapshot { board: Id | null; record: Id | null; people: PresencePerson[] }
