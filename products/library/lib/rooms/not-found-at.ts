/**
 * Which "not found" a room address gets (app/(outside)/r/[token]/not-found.tsx). An address under `/doc/` names a
 * page of a room, so its page says the page is not here and gives the way to the room's front page; any other
 * says the link is not active. Read from the address alone, never from who asks or what exists: a page taken out,
 * another room's page, a mistyped name and a link that opens nothing all get the same answer, so the page is no way
 * to learn what is in a room, or whether there is one.
 */
const PAGE_ADDRESS = /^((?:\/[^/]+)*?\/r\/(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43}))\/doc\/[^/]+\/?$/;

/** The front page of the room a page address is under (with its closing slash), or null for any other address. */
export function frontPageOf(pathname: string | null | undefined): string | null {
  const m = PAGE_ADDRESS.exec(pathname ?? "");
  return m ? `${m[1]}/` : null;
}
