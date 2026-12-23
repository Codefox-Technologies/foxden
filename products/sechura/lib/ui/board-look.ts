/**
 * Chosen on the board and stored as `board.look`. Either half nobody chose is derived: the colour from the
 * board's id (stable whatever it is renamed to), the icon from its name, then its type's name. `faceOf` is
 * the one way to read a board's face.
 */

/** app/colours.css keys; grey is left out: it reads as "disabled". */
export const BOARD_COLOURS = ["sky", "plum", "moss", "clay", "indigo", "teal", "rose", "sand"] as const;
export type BoardColour = (typeof BOARD_COLOURS)[number];

/** FNV-1a: stable across runtimes, and well spread for uuids. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export const isBoardColour = (v: unknown): v is BoardColour => typeof v === "string" && (BOARD_COLOURS as readonly string[]).includes(v);

export function boardColour(id: string): BoardColour {
  return BOARD_COLOURS[hash(id) % BOARD_COLOURS.length]!;
}

/** Must be mapped in components/shell/BoardTile.tsx (lucide). */
export const BOARD_ICONS = [
  "wrench", "package", "box", "folder", "truck", "users", "receipt", "file", "clipboard",
  "alert", "calendar", "target", "layers", "home", "megaphone", "grid",
] as const;
export type BoardIcon = (typeof BOARD_ICONS)[number];

export const isBoardIcon = (v: unknown): v is BoardIcon => typeof v === "string" && (BOARD_ICONS as readonly string[]).includes(v);

/** Either half may be left to the derivation. */
export interface BoardLook { colour?: string; icon?: string }

/** A stored value no longer in the lists is ignored. */
export function faceOf(board: { id: string; name: string; look?: BoardLook | null }, typeName?: string | null): { colour: BoardColour; icon: BoardIcon } {
  const l = board.look ?? {};
  return {
    colour: isBoardColour(l.colour) ? l.colour : boardColour(board.id),
    icon: isBoardIcon(l.icon) ? l.icon : boardIcon(typeName, board.name),
  };
}

/** First match wins, so the more specific words come first. */
const RULES: Array<[RegExp, BoardIcon]> = [
  [/snag|issue|bug|defect|incident|fault|risk/, "alert"],
  [/request|approval|ticket|call.?out|support|enquir|desk/, "clipboard"],
  [/job|task|work.?order|repair|maintenance|service/, "wrench"],
  [/order|purchase|sale|shipment|parcel/, "package"],
  [/visit|fleet|vehicle|deliver|route|van|move|relocat/, "truck"],
  [/asset|equipment|component|part|tool|device/, "box"],
  [/project|refit|plan|programme|initiative|launch/, "folder"],
  [/client|customer|contact|account|people|person|staff|team|member|lead|supplier|contractor/, "users"],
  [/invoice|charge|payment|quote|cost|budget|expense|price|bill/, "receipt"],
  [/certificate|document|paper|contract|policy|report|file|form/, "file"],
  [/event|meeting|calendar|schedule|booking|shift|holiday|absence/, "calendar"],
  [/deal|opportunit|pipeline|goal|okr|target/, "target"],
  [/batch|bench|stock|inventory|material|bom/, "layers"],
  [/property|site|flat|building|room|location|premises/, "home"],
  [/campaign|content|post|marketing|social/, "megaphone"],
];

/** The board's own name first: several boards often share one type, and the name is what the person chose. */
export function boardIcon(typeName: string | null | undefined, boardName = ""): BoardIcon {
  for (const text of [boardName, typeName ?? ""]) {
    const t = text.toLowerCase();
    if (!t) continue;
    for (const [re, icon] of RULES) if (re.test(t)) return icon;
  }
  return "grid";
}
