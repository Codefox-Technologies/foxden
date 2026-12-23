import type { AreaNav, NavPage } from "./types";

const PAGES: NavPage[] = [
  { href: "/inbox", label: "Inbox", icon: "inbox" },
  { href: "/listening", label: "Listening", icon: "radar" },
];

function about(pathname: string): string | null {
  if (pathname === "/inbox") return "Inbox: comments on your posts, mentions of your accounts, replies to your outreach and what listening heard, oldest unanswered first. J and K move, Enter opens. Assign one, answer it, mark it done, or make it a lead, a note or an idea. Everything heard is there too, in the inbox or not.";
  if (pathname === "/listening") return "Listening: what is listened for (your company, products, rivals and topics, each with its words), and where: the sources, the company's own channels and data you bought, each with its state and its switch. What was heard is in the Inbox.";
  if (pathname === "/settings/listening") return "Listening settings: how much the watch list may hold, the AI's reading of moods and intents and its monthly limit, who may answer as the company and how long an answer may wait, and the forgotten authors.";
  return null;
}

function crumbs(pathname: string) {
  if (pathname === "/inbox") return [{ label: "Inbox" }];
  if (pathname === "/listening") return [{ label: "Inbox", href: "/inbox" }, { label: "Listening" }];
  return null;
}

export const listeningNav: AreaNav = {
  pages: PAGES,
  settings: [
    {
      id: "listening",
      group: "workspace",
      href: "/settings/listening",
      label: "Listening",
      blurb: "How much is watched, who may answer as the company, and the AI's reading of moods.",
      row: "What is watched, answering and AI.",
      manage: false,
      icon: "radar",
      crumb: "Listening",
    },
  ],
  about: (pathname) => about(pathname),
  crumbs,
};
