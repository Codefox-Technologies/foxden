/** What "Design it with AI" has to work with, said before the person presses. */
export interface DesignOutlook {
  /** How many items the room lists for someone arriving: with none, the page can only greet. */
  items: number;
  /** A brand colour is set: only then is the page promised "in your colours". */
  colour: boolean;
  /** The room's space, where a page made for the room is saved: named, so nobody is surprised where it went. */
  space?: string | null;
}

/** Where a page made for the room is kept, in words: its space by name where it is known. */
export const savedWhere = (space?: string | null) => (space ? `in ${space} (this room's space)` : "in this room's space");

/** The AI way's line in the list of ways, and the sentences its own step opens with: never a promise the room cannot keep. */
export function designWords(outlook: DesignOutlook): { hint: string; lead: string; empty: string | null; plain: string | null } {
  const look = outlook.colour ? "in your colours" : "in a quiet, plain look";
  return {
    hint: outlook.items ? `A first design from what is in this room, ${look}. You edit it afterwards.` : `A welcome page for this room, ${look}. You edit it afterwards.`,
    lead: outlook.items
      ? `AI drafts a page from this room: its name, who it is for, your welcome message and the pages in it, ${look}. It is saved ${savedWhere(outlook.space)} as an interactive page you can edit, and nothing is sent to anyone.`
      : `AI drafts a welcome from this room's name, who it is for and your welcome message, ${look}. It is saved ${savedWhere(outlook.space)} as an interactive page you can edit, and nothing is sent to anyone.`,
    empty: outlook.items ? null : "This room has no pages yet, so the page will only greet people: it cannot introduce what is not there. Add pages first for a page that walks people through them.",
    plain: outlook.colour ? null : "No brand colour is set, so the page is drawn in neutral tones. Set one in the room's settings (Look) or in your brand settings and design it again to have it in your colour.",
  };
}
