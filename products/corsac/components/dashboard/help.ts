/**
 * Written only from what the screen shows, and never the same words on two screens. The longest matching route
 * wins; a document's pages are matched by shape, since their ids are in the path.
 */
const ABOUT: [route: string, about: string][] = [
  ["/documents", "Every document you can see, newest first: who it is for, how far signing has got, and what needs you. Archived ones are behind the last tab, ready to restore or to delete for good."],
  ["/documents?kind=template", "Your templates: documents with their fields and roles already placed, ready to send again to new people, one at a time or to a whole list."],
  ["/documents/:id", "One document: its state, who signs and how far each has got, who else can see it, everything that happened to it, and the actions it allows now (resend, copy a signing link, void, download)."],
  ["/documents/:id/builder", "The builder: choose who signs, place each person's fields on the pages, then send it for signature. Changes save as you make them."],
  ["/settings", "How signing works here: where new documents start, reminders, Vulpes Library, what signers see, and the certificate every completed document is sealed with."],
  ["/settings/people", "Who can sign in to this instance, with which role, and the invitations still open."],
  ["/settings/api-keys", "What lets another system use Corsac: keys to its API, the addresses told when a document changes, and the sites allowed to show the signing page."],
  ["/settings/updates", "Which version this instance runs, whether a newer one is published, and how to update it."],
];

function routeOf(pathname: string, kind?: string | null): string {
  if (pathname === "/documents" && kind === "template") return "/documents?kind=template";
  if (/^\/documents\/[^/]+$/.test(pathname)) return "/documents/:id";
  if (/^\/documents\/[^/]+\/builder$/.test(pathname)) return "/documents/:id/builder";
  return pathname;
}

export function helpFor(pathname: string, kind?: string | null): string {
  const route = routeOf(pathname, kind);
  let best: [string, string] | undefined;
  for (const entry of ABOUT) if ((route === entry[0] || route.startsWith(entry[0] + "/")) && (!best || entry[0].length > best[0].length)) best = entry;
  return best?.[1] ?? "This page of Signatures.";
}
