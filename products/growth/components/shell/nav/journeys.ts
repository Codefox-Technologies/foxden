import type { AreaNav } from "./types";

const ABOUT: Array<[RegExp, string]> = [
  [/^\/journeys$/, "Every journey: emails that go by themselves, one contact at a time, when something happens. Each row says what starts it, how many are in it and what its emails did in the last 30 days."],
  [/^\/journeys\/[^/]+\/edit$/, "The journey's path: choose a step to change it, add steps between them, and read Before it starts. Save keeps the draft; starting it, or publishing a change, lets its mail go."],
  [/^\/journeys\/[^/]+\/emails\/[^/]+$/, "One email of the journey, in the same editor as the Emails page's. It goes to each person as they reach it."],
  [/^\/journeys\/[^/]+$/, "What the journey is doing: who is where on its path, how each step does, and what waits for a person. Choose a step for its numbers, and People for who is in it."],
];

export const journeysNav: AreaNav = {
  pages: [{ href: "/journeys", label: "Journeys", icon: "route" }],
  settings: [],
  about: (pathname) => ABOUT.find(([re]) => re.test(pathname))?.[1] ?? null,
  crumbs: (pathname) => {
    if (pathname === "/journeys") return [{ label: "Journeys" }];
    const m = /^\/journeys\/([^/]+)(?:\/(edit|emails)(?:\/[^/]+)?)?$/.exec(pathname);
    if (!m) return null;
    if (!m[2]) return [{ label: "Journeys", href: "/journeys" }, { label: "Journey" }];
    // The path editor's head ends in the journey's own name, so a generic "Journey" step is left out; one of
    // its emails sits under the path it was opened from.
    if (m[2] === "edit") return [{ label: "Journeys", href: "/journeys" }, { label: "Path" }];
    return [{ label: "Journeys", href: "/journeys" }, { label: "The path", href: `/journeys/${m[1]}/edit` }, { label: "Email" }];
  },
};
