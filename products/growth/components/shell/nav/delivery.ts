import type { BreadcrumbItem } from "@/packages/brand/react/Frame";
import type { AreaNav } from "./types";

/**
 * The delivery area's place in the shell (`./types.ts`): no rail page and no settings row of its own (its pages sit under
 * Settings, Sending: the mail services and the bounce mailbox); Help and
 * the trails for its pages here.
 */
const SENDING: BreadcrumbItem[] = [
  { label: "Settings", href: "/settings/sending" },
  { label: "Sending", href: "/settings/sending" },
];

const ABOUT: ReadonlyArray<[RegExp, string]> = [
  [
    /^\/settings\/sending\/services\/[^/]+$/,
    "A mail service: its connection and what its last check found, whether it is the main or the fallback, and what happened to it lately. Check now asks the provider and sends nothing; Send me a test sends one message to you through it.",
  ],
];

export const deliveryNav: AreaNav = {
  pages: [],
  settings: [],
  about: (pathname) => ABOUT.find(([re]) => re.test(pathname))?.[1] ?? null,
  crumbs: (pathname) => {
    if (/^\/settings\/sending\/services\/[^/]+$/.test(pathname)) return [...SENDING, { label: "Mail service" }];
    return null;
  },
};
