/**
 * How many new people a room's open link lets in each hour (0099): the room's own number, set by whoever manages
 * it where "Anyone with the link" is chosen, and 100 when it has none. It stops someone flooding a room with made-up
 * names: when the hour's places are taken, newcomers are turned away until the hour has passed and the owner is told
 * (./invitees.ts `joinRoom`). People already in are never affected. Pure, so the screen, the MCP tool and the join
 * read one set of words and bounds.
 */

/** A room with no number of its own. */
export const OPEN_JOINS_DEFAULT = 100;
export const OPEN_JOINS_MIN = 1;
/** As many as an open link holds in all (./invitees.ts `OPEN_LINK_PEOPLE`): a larger number an hour could never be reached. */
export const OPEN_JOINS_MAX = 500;
/** The numbers offered by name; any other within the bounds is "Your own number". */
export const OPEN_JOINS_CHOICES = [25, 100, 500] as const;

export const OPEN_JOINS_WORDS = {
  label: "New people an hour",
  hint: `How many new people this link lets in each hour. It stops someone flooding your room with made-up names. When the hour's places are taken, newcomers are turned away until the hour has passed, and you are told. People already in are never affected. A link holds ${OPEN_JOINS_MAX} people in all.`,
  bounds: `Give a whole number from ${OPEN_JOINS_MIN} to ${OPEN_JOINS_MAX}: a link holds ${OPEN_JOINS_MAX} people in all, so more than that an hour could never come in.`,
  notOpen: "This number is for a room anyone with the link can open. Choose that under Who can open it first.",
} as const;

/** The room's number as it stands. */
export const openJoinsOf = (room: { openJoinsHourly: number | null }): number => room.openJoinsHourly ?? OPEN_JOINS_DEFAULT;

/** What was sent as a number within the bounds, or null: a whole number, as a number or its digits. */
export function parseOpenJoins(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\s*\d{1,4}\s*$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= OPEN_JOINS_MIN && n <= OPEN_JOINS_MAX ? n : null;
}

/** "100 new people an hour", for a sentence. */
export const openJoinsSaid = (n: number): string => `${n} new ${n === 1 ? "person" : "people"} an hour`;
