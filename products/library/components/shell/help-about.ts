/**
 * What Help says about the screen it is opened on (den canon v9, 7.8 and 10): what the screen shows, in
 * its own words and only from what it shows. One line per kind of screen, read off the path the shell is
 * on; null where there is nothing to say beyond the shortcuts.
 */

const SCREENS: Array<[RegExp, string]> = [
  [/^\/$/, "Home: the week in a sentence and a search over every page you can open. Under them what waits for your yes or no, decided right here, and the pages that changed this week; beside them the spaces you were last busy in, what you opened last and your favourites; then everything you can open as a graph. New page starts a page in one press."],
  [/^\/changes$/, "What changed: every page you can open that was written or edited in the period, newest first, with who wrote it last, whether that was an AI and whether the page is new. The tabs choose the period; the row over the list narrows it to one space, or to what people or an AI wrote."],
  [/^\/graph$/, "The graph: every page you can open as a point and its links as lines. Overview shows all of it, One page a page and what it links to, Connection how two pages are joined, Missing links the pages nothing links to yet, and Over time how it grew. Find a page or Filter narrows it; click a point to see its page."],
  [/^\/search$/, "Search: every page you can open whose title, headings, text or file text matches, title matches first, each with the words that matched, where it sits and who changed it last. The row under the search narrows the matches to one space; Filter narrows them by kind, author, when it changed and tag. Under the matches: ask it as a question, or write the page."],
  [/^\/shared$/, "Pages a colleague shared with you, one version each, to read, with who shared it and when. Search narrows them by title or by person."],
  [/^\/shared\/[^/]+$/, "A page a colleague shared with you: the one version they chose, to read, with who shared it and when. Nothing else in its space opens from here."],
  [/^\/inbox$/, "Your inbox: first what needs your yes or no (suggestions and suggested pages), each accepted or turned down right here; then your notifications, newest first, each with where it happened and when. Notification settings chooses what reaches you, and how."],
  [/^\/settings\/templates$/, "The organisation's templates: the pages any space can start a new page from, each with the space it lives in."],
  [/^\/settings\/brand$/, "Your organisation's brand: the name, logo, accent and paper its PDFs wear."],
  [/^\/settings\/notifications$/, "Your notifications: what reaches you by topic, in your inbox and by email, your digest, and everything you watch."],
  [/^\/settings\/organisation$/, "Company: your company's name, and what everyone is told, in the inbox and by email, until they choose for themselves."],
  [/^\/settings\/people$/, "People: everyone who can sign in and what each can do, the way to add someone or switch them off, and the company's agents."],
  [/^\/settings\/account$/, "Your account: your name, the address you sign in with, what you can do here, and your password."],
  [/^\/settings\/ai-sessions$/, "Your AI sessions: each sitting in which an AI wrote as you, when it last wrote and how many pages, with the way to its page, where it is undone."],
  [/^\/settings\/search$/, "Search and Ask: whether search also finds pages by meaning, and whether Ask writes answers from your pages."],
  [/^\/settings\/brain$/, "Brain: the work Vulpes does on its own, each kind switched on or off, with what it did lately."],
  [/^\/settings\/setup$/, "The setup file: everything chosen in Settings as one file, to copy to another Vulpes or to put back."],
  [/^\/settings\/email$/, "Email: whether Vulpes can send mail, and a test message to prove it."],
  [/^\/settings\/updates$/, "Updates: the version running, and moving to a newer one."],
  [/^\/settings\/connections$/, "Connections: the other Foxden apps Vulpes works with, and which products' records a page can link to."],
  [/^\/settings\/space-types$/, "Your organisation's space types: what it calls each kind of space, in the order the sidebar shows them, with how many spaces each holds. Open one to change its names, its look and what its spaces may do."],
  [/^\/settings\/space-types\/[^/]+$/, "One space type: its names, its place and cap in the sidebar, its look, the record its spaces stand for, what they may do, and its page's columns."],
  [/^\/settings$/, "Settings: every page of it you have, under You, Workspace and Server, each with what it is for and how it stands now. A row marked In Foxden Admin leads there."],
  [/^\/spaces$/, "All spaces: every shared space you can open, whatever its kind, to search, narrow and order. Archived and Deleted hold the ones put away, with the way to restore each for the people who manage it."],
  [/^\/rooms$/, "Rooms: each room you may see, where its pages come from, whether it is published and who can open it, how many people opened it, and what is waiting on you. Search finds one by name; Filter narrows them."],
  [/^\/rooms\/new$/, "A new room: its name, the space its pages come from, and its type where your company has more than one. Everything else is changed on the room itself."],
  [/^\/settings\/room-types$/, "Room types: what a new room starts with. Each type says what it does: whether people can download and print its pages, whether PDFs are stamped with the reader's address, and when the room closes. The one marked is what a new room starts from unless whoever makes it picks another. Open a type to change it, add your own, and hide the ones you do not use from its menu."],
  [/^\/rooms\/[^/]+\/activity$/, "A room's activity: who is reading now, who read which item and for how long, their questions, and everything that happened in it. Someone counts as reading while their page last checked in under 45 seconds ago. Each cell of Who read what is one person's reading time on one item over every visit, counted only while it was on their screen and they were active; a PDF is read by its pages, an interactive page or a doc by its sections. Questions reach you here and in your inbox, and you answer them here. Where the brain drafts replies, an answer starts its question's box and a follow-up waits under Follow-ups, each saying which pages it rests on; Vulpes never sends one, you do."],
  [/^\/rooms\/[^/]+$/, "A room, built where it is seen: this is the page people land on. Click its name or its message to write them, add pages where the list ends, and drag a page by its handle (or Alt with the arrow keys) to move it. Each page's menu says when it opens: straight away, or after a step such as an NDA. Publish is the one moment it goes out; after that the bar says who can open it. The panel beside it has Share (who can open it, and the people who have it), Activity (what waits on you, who opened it) and Settings. A stamp puts the visitor's address on every page of a PDF they view or download."],
  [/^\/clients\/[^/]+$/, "The space for a company in Fennec, opened from its record there."],
  [/^\/p\/[^/]+\/history\/compare$/, "Two versions of a page side by side: what the later one added and took away."],
  [/^\/p\/[^/]+\/history$/, "A page's history: its versions on a time line up to now, then each one newest first, with who or what wrote it and when. A version never changes once it is made, and any two compare."],
  [/^\/p\/[^/]+\/proposals/, "Suggestions on this page: each change someone suggested, waiting for review or decided."],
  [/^\/p\/[^/]+\/cited$/, "The version of this page an answer from Ask cited, with the passage it quoted marked."],
  [/^\/p\/[^/]+\/move$/, "Moving this page: the space and the place in its tree it goes to."],
  [/^\/p\/[^/]+$/, "A page: its text, which version it is and who made it, and the way to its history. Its bar holds Comments, Suggest, Save a version, its Markdown and its details (the outline, its properties and what links to it), with the tools for the text under it where you can edit. Its menu copies its link, downloads it, duplicates it, moves it and puts it in the trash."],
  [/^\/ai-sessions\/[^/]+$/, "An AI session: the pages one AI connection wrote in one sitting, and reverting what it wrote."],
];

/** A type's collection page (`/spaces/<key>`), in its own name. */
const collection = (plural: string) =>
  `All ${plural}: every one you can open, its mark and name first, then the columns its type shows, newest first. Search and Filter narrow them; a pin keeps one in the sidebar.`;

/** A space as Help names it: the shell's own row for it, its type's singular where it has one. */
export interface HelpSpace {
  name: string;
  /** "personal", "mirrored" (its pages come from git) or a team space's kind. */
  kind: string;
  /** Its type's singular ("Client"), or null for a personal space. */
  type: string | null;
}

/** A space's three screens, each in that space's own name, so no two spaces share one Help (den-library G3). */
function aboutSpace(rest: string, space: HelpSpace): string | null {
  const { name } = space;
  if (rest === "/trash") return `${name}'s trash: each trashed page, the day it goes for good and how many days are left. Whoever edits ${name} can restore it until then, with Restore at its row's end, or tick several and restore them together.`;
  if (rest.startsWith("/settings")) return `${name}'s people and settings, a tab each: People (who is in it and what each can do), Who can open it (and whether it is shared outside or shown in rooms), Name and look, How it works (its kind, and what AI, Ask, search, templates and files do in it) and, for the people managing it, Archive or delete.`;
  if (rest !== "") return null;
  const what =
    space.kind === "personal" ? `${name}, your own space: only you can open it` :
    space.kind === "mirrored" ? `${name}, pages from git (read only here): who can open it` :
    `${name}${space.type ? `, a ${space.type.charAt(0).toLowerCase()}${space.type.slice(1)}` : ""}: who can open it`;
  return (
    `${what}, its pages as one table whose folders unfold in place, with how many pages each holds and when it last changed, and ${name} as a graph under it. ` +
    `The count beside Filter is how many pages ${name} holds, or how many match what you type in its search; Enter searches the whole space. Where you can edit, the button at a row's end renames, moves or trashes that page, or starts a new one inside it.`
  );
}

export function aboutScreen(pathname: string, { typeName, space }: { typeName?: (key: string) => string | null; space?: (slug: string) => HelpSpace | null } = {}): string | null {
  const key = /^\/spaces\/([^/]+)$/.exec(pathname)?.[1];
  if (key) {
    const plural = typeName?.(decodeURIComponent(key));
    return plural ? collection(plural) : null;
  }
  const inSpace = /^\/s\/([^/]+)(\/trash|\/settings(?:\/(?:people|access|look|behaviour|closing))?)?$/.exec(pathname);
  if (inSpace) {
    const found = space?.(decodeURIComponent(inSpace[1]!));
    return found ? aboutSpace(inSpace[2] ?? "", found) : null;
  }
  return SCREENS.find(([path]) => path.test(pathname))?.[1] ?? null;
}

/**
 * The screen's own keys, for Help and the sheet: only the ones that work on the screen in front of the person, read
 * off the actions it registered (`PageKeys`, which offers a key only where its control is drawn and the person may use
 * it). A space offers N alone, and only to someone who can write in it; a page its S, E, A, H, N, R, M, D and L as they apply.
 */
export function screenShortcuts(pathname: string, commands: ReadonlyArray<{ label: string; keys?: readonly string[] }>): { title: string; rows: Array<{ keys: string[]; label: string }> } | null {
  const rows = commands.filter((c) => c.keys?.length).map((c) => ({ keys: [...c.keys!], label: c.label }));
  if (rows.length === 0) return null;
  return { title: pathname.startsWith("/s/") ? "In this space" : "On this page", rows };
}
