"use client";

import { TopBar } from "@brand/react/Frame";
import { AREAS, CONSOLE_PAGES, pageOf } from "@/lib/console-navigation";
import { usePathname } from "next/navigation";
import { useRouter } from "next/navigation";
import { SuiteKeys, type Destination } from "@brand/react/CommandPalette";

/**
 * ⌘K: jump to a page or a person from anywhere in the console
 * — the suite palette (`packages/brand/react/CommandPalette`), fed the index
 * this layout already reads.
 *
 * The estate is small enough that the whole index arrives with the page and the
 * match runs in the browser — no endpoint, no debounce, no loading state. See
 * the note in `(console)/layout.tsx` about when that stops being true; the
 * palette's `sources` prop is where a search endpoint would plug in.
 *
 * A person lands on People, filtered to them: `?q=` is the parameter the page
 * already reads, so a result is also a link somebody can keep.
 */

/** What each page is for, in a sentence: the first line of its Help. */
const ABOUT: Record<string, string> = {
    "/": "Your people, your products, AI use and the server, on one page, with what needs you first.",
    "/people": "Everyone in your workspace, and their level in each product. Open a person to change it.",
    "/invitations": "Invite a colleague, choose their level in each product, then share the link with them.",
    "/directory": "Connect your company directory, map its groups to product access and preview changes before applying them.",
    "/settings/company": "Your company's name, logo and colour, as every product shows them.",
    "/settings/sign-in": "Who may join, and which ways of signing in are set up.",
    "/usage": "What each product spent on AI, the provider keys every product shares, and whether each product can run.",
    "/settings/models": "What each product may spend on AI, and which model answers each kind of request.",
    "/assistants": "What connected assistants did, whether they ask before acting, and the way in to their calls, failures, rules, schedule and events.",
    "/mcp/activity": "What assistants did through Foxden, call by call, including what was refused.",
    "/mcp/controls": "Pause an assistant, switch off a tool or set a daily limit.",
    "/mcp/scheduled": "Work an assistant was asked to do later or on a repeat. Only its creator can resume it.",
    "/events": "Tell another system when something happens in a product.",
    "/audit": "What happened in Admin and in every product: who did it, and when.",
    "/products": "What each product is running, whether it is up to date, what it still needs and how the products work together.",
    "/feed": "Whether each product has received the latest access changes.",
    "/server/connections": "Email, Google, Microsoft and AI providers: what every product shares, set once.",
    "/server/backups": "How the server's backups are checked, run and put back.",
    "/server/system": "What is wrong on the server, where each product is reached, and the command-line tool.",
    "/cli-access": "Create and revoke install codes for the Foxden command-line tool.",
};

/** The Help's opening line for a page: its own sentence, or its name. */
export function pageAbout(pathname: string): string {
  return ABOUT[pathname] ?? `${pageOf(pathname).label}. Changes need the Owner role.`;
}

export interface SearchEntry {
  id: string;
  label: string;
  sub: string;
}

export function ConsoleKeys({ entries, destinations, hidden = [], onHelp }: {
  entries: SearchEntry[];
  /** Pages this server does not draw (install codes without a release token): left out of the search. */
  hidden?: readonly string[];
  destinations: readonly Destination[];
  /** Opens the Help the sidebar draws; the `?` key asks for it from anywhere. */
  onHelp: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const page = pageOf(pathname);
  const area = AREAS.find(row => row.id === page.area)!;
  // Foxden, then the area, then the page when it is not the area's own first page.
  // A person's own page ends with their name, so the trail says whose record this is.
  const personId = /^\/people\/([^/]+)$/.exec(pathname)?.[1];
  const person = personId ? entries.find(entry => entry.id === decodeURIComponent(personId)) : undefined;
  const crumbs = page.href === "/"
    ? [{ label: "Foxden" }]
    : person
      ? [{ label: "Foxden", href: "/" }, ...(page.href === area.href ? [] : [{ label: area.label, href: area.href }]), { label: page.label, href: page.href }, { label: person.label }]
      : [{ label: "Foxden", href: "/" }, ...(page.href === area.href ? [] : [{ label: area.label, href: area.href }]), { label: page.label }];
  return (
    <>
    <TopBar crumbs={crumbs} />
    <SuiteKeys
      onHelp={onHelp}
      destinations={destinations}
      commands={[...CONSOLE_PAGES.filter(item => !hidden.includes(item.href) && !destinations.some(destination => destination.href === item.href)).map(item => ({ id: `page:${item.href}`, group: "Pages", label: item.label, href: item.href })), ...entries.map((entry) => ({
        id: `person:${entry.id}`,
        group: "People",
        label: entry.label,
        hint: entry.sub,
        href: `/people?q=${encodeURIComponent(entry.sub)}`,
      }))]}
      groups={["People", "Pages"]}
      idleLimit={{ People: 5 }}
      scopes={[{ prefix: "@", label: "People", groups: ["People"] }]}
      placeholder="Jump to a page or person…"
      recentKey="admin:palette-recent"
      navigate={(href) => router.push(href)}
    />
    </>
  );
}
