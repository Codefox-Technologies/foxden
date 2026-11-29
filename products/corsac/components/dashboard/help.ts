/**
 * Help's first line (den canon v9, 7.8; gate G3): what the screen in front of you shows, written only from what it
 * shows, and never the same words on two screens. The longest matching route wins; a document's own pages are
 * matched by shape, since their ids are in the path.
 */
const ABOUT: [route: string, about: string][] = [
  ["/documents", "Every document you can see, newest first: who it is for, how far signing has got, and what needs you. The figures are the status filter; the audit column beside the list is the newest events that changed a document, each with the start of its hash."],
  ["/documents?kind=template", "Your templates: documents with their fields and roles already placed, ready to send again to new people, one at a time or to a whole list."],
  ["/documents/archive", "The documents and templates you archived: out of your lists but kept as they were, each ready to restore or to delete for good."],
  ["/documents/new", "Upload a PDF to start a document: name it, then place its fields and choose who signs."],
  ["/documents/:id", "One document: its state, who signs and how far each has got, its key facts, who else can see it, and the actions it allows now (resend, copy a signing link, void, download)."],
  ["/documents/:id/builder", "The builder: choose who signs, place each person's fields on the pages, then send it for signature. Changes save as you make them."],
  ["/documents/:id/bulk", "Bulk send from this template: a CSV of people in, one separate document for each row out."],
  ["/bulk/:id", "A bulk send's progress: how many documents went out, how many are complete, and the rows that could not be sent, with why."],
  ["/settings", "This instance's settings: timestamp authorities, reminders, how long documents are kept, Vulpes Library, and the certificate every completed document is sealed with."],
  ["/settings/people", "Who can sign in to this instance, with which role, and the invitations still open."],
  ["/settings/organization", "The organization's name and domain, its branding on the signing page, and the sites allowed to embed signing."],
  ["/settings/sharing", "Who can open a document at each sharing level, and the level new documents start at: a manager sets it here, everyone else reads it."],
  ["/settings/api-keys", "The keys that let another system use Corsac's API, what each may do, and when each was last used."],
  ["/settings/webhooks", "The addresses Corsac notifies when a document changes state, and whether each is answering."],
  ["/settings/webhooks/:id", "One webhook: the events it receives and its recent deliveries, each with its result."],
  ["/settings/jobs", "The work Corsac does in the background (emails, sealing, reminders, sweeps): what is queued, what ran, and what failed, with a retry."],
  ["/settings/updates", "Which version this instance runs, whether a newer one is published, and how to update it."],
];

/** The route a pathname (and its `kind` query, for templates) stands for in ABOUT. */
export function routeOf(pathname: string, kind?: string | null): string {
  if (pathname === "/documents" && kind === "template") return "/documents?kind=template";
  if (/^\/documents\/(?!(new|archive)$)[^/]+$/.test(pathname)) return "/documents/:id";
  if (/^\/documents\/(?!new$)[^/]+\/(builder|bulk)$/.test(pathname)) return pathname.replace(/^\/documents\/[^/]+/, "/documents/:id");
  if (/^\/bulk\/[^/]+$/.test(pathname)) return "/bulk/:id";
  if (/^\/settings\/webhooks\/[^/]+$/.test(pathname)) return "/settings/webhooks/:id";
  return pathname;
}

export function helpFor(pathname: string, kind?: string | null): string {
  const route = routeOf(pathname, kind);
  let best: [string, string] | undefined;
  for (const entry of ABOUT) if ((route === entry[0] || route.startsWith(entry[0] + "/")) && (!best || entry[0].length > best[0].length)) best = entry;
  return best?.[1] ?? "This page of Corsac Sign.";
}

export const HELP_ROUTES = ABOUT.map(([route]) => route);
