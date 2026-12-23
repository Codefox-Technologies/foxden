const SCREENS: Array<[RegExp, string]> = [
  [/^\/$/, "Home: the week in a sentence and a search over every page you can open. Under them what waits for your yes or no, decided right here, and the pages that changed this week; beside them the spaces you were last busy in, what you opened last and your favourites. New page starts a page in one press."],
  [/^\/search$/, "Search: every page you can open whose title, headings, text or file text matches, title matches first, each with the words that matched, where it sits and who changed it last. The row under the search narrows the matches to one space; Filter narrows them by kind, author, when it changed and tag. Under the matches: ask it as a question, or write the page."],
  [/^\/shared$/, "Pages a colleague shared with you, one version each, to read, with who shared it and when. Search narrows them by title or by person."],
  [/^\/shared\/[^/]+$/, "A page a colleague shared with you: the one version they chose, to read, with who shared it and when. Nothing else in its space opens from here."],
  [/^\/spaces$/, "All spaces: every shared space you can open, with how many pages it holds and when it last changed. Search and the kinds over the list narrow it; Archived holds the ones put away."],
  [/^\/trash$/, "Trash: the pages and spaces deleted lately, the day each goes for good, and Restore for whoever may bring it back."],
  [/^\/settings\/account$/, "Your account: your name, the address you sign in with, what you can do here, and your password."],
  [/^\/settings\/notifications$/, "Notifications: how often you are told what waits for you, whether you follow what you write, and everything you watch. What each kind of news does is in the bell's own settings."],
  [/^\/settings\/people$/, "People: everyone who can sign in and what each can do, the way to add someone or switch them off, and the company's agents."],
  [/^\/settings\/organisation$/, "Your company's name, logo and colour, and the paper its PDFs are printed on."],
  [/^\/settings\/ai$/, "AI: whether Ask answers from your pages, whether search finds pages by meaning, and the work Vulpes does on its own, each kind switched on or off."],
  [/^\/settings\/space-types$/, "The kinds of space your company has. Open one to change what it is called, how its spaces look, what they may do and what a new one starts with."],
  [/^\/settings\/connections$/, "Connections: the other Foxden apps Vulpes works with, and which products' records a page can link to."],
  [/^\/settings\/updates$/, "Updates: the version running, and moving to a newer one."],
  [/^\/rooms$/, "Rooms: each room you may see, where its pages come from, whether it is published and who can open it, how many people opened it, and what is waiting on you. Search finds one by name; Filter narrows them."],
  [/^\/rooms\/new$/, "A new room: its name, the space its pages come from, and its type where your company has more than one. Everything else is changed on the room itself."],
  [/^\/rooms\/[^/]+\/activity$/, "A room's activity: who is reading now, who read which item and for how long, their questions, and everything that happened in it. Someone counts as reading while their page last checked in under 45 seconds ago. Each cell of Who read what is one person's reading time on one item over every visit, counted only while it was on their screen and they were active; a PDF is read by its pages, an interactive page or a doc by its sections. Questions reach you here and in your inbox, and you answer them here. Where the brain drafts replies, an answer starts its question's box and a follow-up waits under Follow-ups, each saying which pages it rests on; none is sent for you, you send it."],
  [/^\/rooms\/[^/]+$/, "A room, built where it is seen: this is the page people land on. Click its name or its message to write them, add pages where the list ends, and drag a page by its handle (or Alt with the arrow keys) to move it. Each page's menu says when it opens: straight away, or after a step such as an NDA. Publish is the one moment it goes out; after that the bar says who can open it. The panel beside it has Share (who can open it, and the people who have it), Activity (what waits on you, who opened it) and Settings. A stamp puts the visitor's address on every page of a PDF they view or download."],
  [/^\/p\/[^/]+\/history\/compare$/, "Two versions of a page side by side: what the later one added and took away."],
  [/^\/p\/[^/]+\/history$/, "A page's history: its versions, newest first, with who or what wrote each and when. A version never changes once it is made, and any two compare."],
  [/^\/p\/[^/]+\/proposals/, "A suggestion on this page: what it would change, beside the page as it reads now, for you to accept, turn down or talk about. The next one waiting is a link away."],
  [/^\/p\/[^/]+\/cited$/, "The version of this page an answer from Ask cited, with the passage it quoted marked."],
  [/^\/p\/[^/]+\/move$/, "Moving this page: the space and the place in its tree it goes to."],
  [/^\/p\/[^/]+$/, "Under the title you can see who edited the page, its version and its history. Choose a comment to jump to the passage it quotes. The bar holds Comments, Suggest, Save a version and page details, with formatting tools below where you can edit. On narrow pages, open More actions to find Show Markdown. The same menu lets you copy the link, download, duplicate, move or trash the page."],
  [/^\/ai-sessions\/[^/]+$/, "An AI session: the pages one AI connection wrote in one sitting, and reverting what it wrote."],
];

export interface HelpSpace {
  name: string;
  /** "personal", "mirrored" (its pages come from git) or a team space's kind. */
  kind: string;
  /** Its type's singular ("Client"), or null for a personal space. */
  type: string | null;
}

function aboutSpace(rest: string, space: HelpSpace): string | null {
  const { name } = space;
  if (rest === "/settings") return `${name}'s people and settings: who is in it and what each can do, who else can open it and what may leave the company, what AI may do in it, and its name and look.`;
  if (rest !== "") return null;
  const what =
    space.kind === "personal" ? `${name}, your own space: only you can open it` :
    space.kind === "mirrored" ? `${name}, pages from git (read only here): who can open it` :
    `${name}${space.type ? `, a ${space.type.charAt(0).toLowerCase()}${space.type.slice(1)}` : ""}: who can open it`;
  return (
    `${what}, its pages as one table whose folders unfold in place, with how many pages each holds and when it last changed. ` +
    `The count beside Filter is how many pages ${name} holds, or how many match what you type in its search; Enter searches the whole space. Where you can edit, the button at a row's end renames, moves or trashes that page, or starts a new one inside it.`
  );
}

export function aboutScreen(pathname: string, { space }: { space?: (slug: string) => HelpSpace | null } = {}): string | null {
  const inSpace = /^\/s\/([^/]+)(\/settings)?$/.exec(pathname);
  if (inSpace) {
    const found = space?.(decodeURIComponent(inSpace[1]!));
    return found ? aboutSpace(inSpace[2] ?? "", found) : null;
  }
  return SCREENS.find(([path]) => path.test(pathname))?.[1] ?? null;
}

/** Only the keys that work on this screen, read off the actions it registered (`PageKeys`). */
export function screenShortcuts(pathname: string, commands: ReadonlyArray<{ label: string; keys?: readonly string[] }>): { title: string; rows: Array<{ keys: string[]; label: string }> } | null {
  const rows = commands.filter((c) => c.keys?.length).map((c) => ({ keys: [...c.keys!], label: c.label }));
  if (rows.length === 0) return null;
  return { title: pathname.startsWith("/s/") ? "In this space" : "On this page", rows };
}
