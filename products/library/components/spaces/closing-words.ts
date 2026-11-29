import type { SpaceHoldings } from "@/lib/spaces/lifecycle";

/**
 * What archiving or deleting a space does, in the lines its confirm shows (canon 10: a confirm names what goes), from
 * what the space holds (`spaceHoldings`). Headless, so the settings page, a list's row menu and a test read the same
 * words. Each line is said only where it is true of this space: an empty space gets a short confirm.
 */

const n = (count: number, one: string, many: string) => `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;

const elsewhere = (h: Pick<SpaceHoldings, "shownIn" | "shownInOthers">) => h.shownIn.length + h.shownInOthers;

/** The rooms in other spaces that show its pages, by name where the person can open them. */
export function shownInWords(h: Pick<SpaceHoldings, "shownIn" | "shownInOthers">): string {
  const named = h.shownIn.map((r) => `${r.room} (in ${r.space})`);
  const rest = h.shownInOthers ? [n(h.shownInOthers, "room you cannot open", "rooms you cannot open")] : [];
  return [...named, ...rest].join(", ");
}

/** What archiving does: nothing is lost, and what stays open is said. */
export function archiveLines(h: SpaceHoldings, typePlural: string | null): string[] {
  const lines = [
    h.pages
      ? `Its ${n(h.pages, "page stays", "pages stay")} exactly as ${h.pages === 1 ? "it is" : "they are"}, read only. Anyone who can open the space today still can, by a link or from Archived spaces.`
      : "It stays as it is, read only. Anyone who can open it today still can, from Archived spaces.",
    "It leaves everyone's sidebar, the lists of spaces, search, the graph and Ask.",
  ];
  if (h.rooms) {
    lines.push(
      h.openRooms
        ? `Its ${n(h.rooms, "room stays", "rooms stay")} open${h.roomPeople ? ` to the ${n(h.roomPeople, "person", "people")} who ${h.roomPeople === 1 ? "has" : "have"} a link` : ""}, showing what ${h.rooms === 1 ? "it shows" : "they show"} today. Close a room from Rooms if it should stop.`
        : `Its ${n(h.rooms, "room stays", "rooms stay")} as ${h.rooms === 1 ? "it is" : "they are"}.`,
    );
  }
  if (h.shares) lines.push(`The ${n(h.shares, "share", "shares")} of its pages ${h.shares === 1 ? "keeps" : "keep"} working.`);
  if (elsewhere(h)) lines.push(`Rooms in other spaces that show its pages keep showing them: ${shownInWords(h)}.`);
  if (h.mirrored) lines.push("It stops following git until it is restored.");
  if (h.linked) lines.push(`It stays linked to its ${h.linked}. Nothing is filed into it while it is archived.`);
  if (h.lastOfType && typePlural) lines.push(`It is the only space in ${typePlural}. The group stays in the sidebar, empty, and a new space can be made in it at any time.`);
  return lines;
}

/** What deleting takes away, most first. */
export function deleteLines(h: SpaceHoldings, typePlural: string | null): string[] {
  const lines: string[] = [];
  if (h.pages || h.trashed) {
    const files = h.files ? `, ${h.files === h.pages ? (h.files === 1 ? "a file" : "all of them files") : `${n(h.files, "of them a file", "of them files")}`}` : "";
    const trash = h.trashed ? `${h.pages ? ", and " : ""}${n(h.trashed, "page", "pages")} in its trash` : "";
    lines.push(`${h.pages ? `${n(h.pages, "page", "pages")}${files}` : ""}${trash}, with every version and comment.`);
  }
  if (h.rooms) {
    lines.push(
      `${n(h.rooms, "room closes", "rooms close")}${h.roomPeople ? `: the ${n(h.roomPeople, "person", "people")} who ${h.roomPeople === 1 ? "has" : "have"} a link can no longer open ${h.rooms === 1 ? "it" : "them"}` : ""}.`,
    );
  }
  if (h.shares) lines.push(`${n(h.shares, "share", "shares")} of its pages ${h.shares === 1 ? "stops" : "stop"} working.`);
  if (h.members > 1) lines.push(`It disappears for its ${n(h.members, "member", "members")}, who are told.`);
  if (h.linked) lines.push(`Its link to its ${h.linked} is kept until it is removed for good, so no second space is made for it meanwhile.`);
  if (h.lastOfType && typePlural) lines.push(`It is the only space in ${typePlural}. The group stays in the sidebar, empty.`);
  return lines;
}

/** How long a deleted space can come back, and what happens then. */
export const deleteAfterWords = (days: number) =>
  `For ${days} days the people managing it can restore it from Deleted spaces, exactly as it was, with its rooms and shares. After that its pages and files are removed for good.`;
