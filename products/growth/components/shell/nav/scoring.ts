import type { AreaNav } from "./types";

export const scoringNav: AreaNav = {
  pages: [{ href: "/scores", label: "Scores", icon: "gauge" }],
  settings: [],
  about: (pathname) => (pathname === "/scores" ? "Scores: the points each thing a person does earns, the thresholds, and how points fade. A draft changes nothing; publishing makes it the next version. Who is warming up is Contacts, ordered by score." : null),
  crumbs: () => null,
};
