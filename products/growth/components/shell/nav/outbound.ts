import type { AreaNav, NavPage } from "./types";

/**
 * The outbound area's place in the shell (`./types.ts`): Outreach is a row of Make, after Journeys (`../rail.ts`; the
 * round plan's ruling, "Outreach later gets its own row", and B6's DESIGN 12.1), go-to key o, one page: the
 * sequences and what they ask of a person today. Replies live in the Inbox, not here. The area adds its two Workspace settings rows (Outreach,
 * Outreach rules) here, in the step that builds each page, and fills Help and the trails for its pages.
 */
const PAGES: NavPage[] = [
  { href: "/outreach", label: "Outreach", icon: "send" },
];

const ABOUT: Array<[RegExp, string]> = [
  [/^\/outreach$/, "Every outreach sequence: a few emails, a call and a LinkedIn note to one person at a time, from members' outreach mailboxes, stopped the moment they answer; and first, the calls, notes and tasks they ask of you today."],
  [/^\/outreach\/[^/]+\/edit$/, "The sequence's steps: choose one to change it, add steps between them, and read Before it starts. Save keeps the draft; starting it, or publishing a change, lets its mail go."],
  [/^\/outreach\/[^/]+\/add$/, "Add people to the sequence: pick them, check what the country's rule allows for each, then give each a first line of their own and read their first message as it would go."],
  [/^\/outreach\/[^/]+$/, "What the sequence is doing: its state, what it brought, its steps, and what waits for a person."],
];

/** A record page's own last word, from its path: "add" is "Add people". */
const LAST: Readonly<Record<string, string>> = { add: "Add people", edit: "Edit" };

export const outboundNav: AreaNav = {
  pages: PAGES,
  settings: [
    {
      id: "outreach",
      group: "workspace",
      href: "/settings/outreach",
      label: "Outreach",
      blurb: "The domains and mailboxes cold mail goes from, and the pace it keeps.",
      row: "Mailboxes, limits and country rules.",
      manage: false,
      icon: "send",
      crumb: "Outreach",
    },
  ],
  about: (pathname) => ABOUT.find(([re]) => re.test(pathname))?.[1] ?? null,
  crumbs: (pathname) => {
    if (pathname === "/outreach") return [{ label: "Outreach" }];
    if (pathname === "/settings/outreach") return [{ label: "Settings", href: "/settings/sending" }, { label: "Outreach" }];
    if (/^\/settings\/outreach\/mailboxes\/[^/]+$/.test(pathname)) return [{ label: "Settings", href: "/settings/sending" }, { label: "Outreach", href: "/settings/outreach" }, { label: "Mailbox" }];
    const m = /^\/outreach\/([^/]+)(?:\/(edit|add))?$/.exec(pathname);
    if (!m) return null;
    if (!m[2]) return [{ label: "Outreach", href: "/outreach" }, { label: "Sequence" }];
    return [{ label: "Outreach", href: "/outreach" }, { label: "Sequence", href: `/outreach/${m[1]}` }, { label: LAST[m[2]] ?? m[2] }];
  },
};
