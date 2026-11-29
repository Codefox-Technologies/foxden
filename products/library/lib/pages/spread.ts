/**
 * How many pages, and in how many spaces: the one count Home's band and the graph's scope line both say, so the two
 * never disagree. A space counts when it holds a page that is counted; a space with none (a personal space nobody has
 * written in yet, a new team space) holds none of those pages, so "18 pages in 5 spaces" does not count it. A personal
 * space with pages in it counts like any other.
 */
export function pageSpread(pagesPerSpace: Iterable<number>): { pages: number; spaces: number } {
  let pages = 0;
  let spaces = 0;
  for (const n of pagesPerSpace) {
    if (n <= 0) continue;
    pages += n;
    spaces++;
  }
  return { pages, spaces };
}

const n = (x: number) => x.toLocaleString("en-GB");

/** "in 5 spaces", "in 1 space": where the pages are, said the same way on Home and on the graph. */
export const inSpacesWords = (spaces: number) => `in ${n(spaces)} ${spaces === 1 ? "space" : "spaces"}`;

/** "18 pages in 5 spaces". */
export const spreadWords = ({ pages, spaces }: { pages: number; spaces: number }) => `${n(pages)} ${pages === 1 ? "page" : "pages"} ${inSpacesWords(spaces)}`;
