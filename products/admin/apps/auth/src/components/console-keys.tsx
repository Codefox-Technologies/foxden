"use client";

import { TopBar } from "@brand/react/Frame";
import { AREAS, CONSOLE_PAGES, pageOf } from "@/lib/console-navigation";
import { usePathname } from "next/navigation";
import { useRouter } from "next/navigation";
import { SuiteKeys, type Destination } from "@brand/react/CommandPalette";

/** The whole index arrives with the page and the match runs in the browser (see `(console)/layout.tsx`). */

const ABOUT: Record<string, string> = {
    "/": "What needs you first, then your people, AI use and the week across your products.",
    "/people": "Everyone in your workspace, and their level in each product. Open a person to change it, or invite someone.",
    "/settings/company": "Your company's name, logo and colour, as every product shows them.",
    "/settings/sign-in": "Who may join, and which ways of signing in are set up.",
    "/usage": "What each product spent on AI, the provider keys every product shares, and the limits. Open a product to choose its models.",
    "/assistants": "What connected assistants did, what is held back from them, what they do on a schedule, and whether they ask before acting.",
    "/audit": "What happened in Admin and in every product: who did it, and when.",
    "/products": "What each product is running, whether it is up to date, what it still needs and how the products work together.",
    "/server/connections": "Email, Google, Microsoft and AI providers: what every product shares, set once.",
    "/server/backups": "How the server's backups are checked, run and put back.",
    "/server/system": "How the server is doing, what is wrong on it, where each product is reached, and the command-line tool.",
};

export function pageAbout(pathname: string): string {
  return ABOUT[pathname] ?? `${pageOf(pathname).label}. Changes need the Owner role.`;
}

export interface SearchEntry {
  id: string;
  label: string;
  sub: string;
}

export function ConsoleKeys({ entries, destinations, onHelp }: {
  entries: SearchEntry[];
  destinations: readonly Destination[];
  onHelp: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const page = pageOf(pathname);
  const area = AREAS.find(row => row.id === page.area)!;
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
      commands={[...CONSOLE_PAGES.filter(item => !destinations.some(destination => destination.href === item.href)).map(item => ({ id: `page:${item.href}`, group: "Pages", label: item.label, href: item.href })), ...entries.map((entry) => ({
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
