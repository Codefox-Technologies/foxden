import { HEAD } from "@/lib/brand/head";
import { PUBLIC_DOCS } from "@/packages/brand/react/den-v9";
import { areaAbout } from "./rail";

/** What Help says about the page in front of the person, from what it shows: an area's words first, then release 1's. */
export function aboutFor(pathname: string): string {
  const area = areaAbout(pathname);
  if (area) return area;
  if (pathname.startsWith("/review/")) return "A review: one thing that waits for a person, as it would go out. Read it, then let it go, or send it back with your reason.";
  if (/^\/settings\/connections\/[^/]+$/.test(pathname)) return "A destination: whether it is on, what posts here, its recent posts with what the receiver answered, and for a webhook the events it takes and how a post's signature is checked.";
  if (/^\/settings\/outreach\/mailboxes\/[^/]+$/.test(pathname)) return "An outreach mailbox: how much it sent today and may send, its signature and its own ceiling, its connection and its deliverability. Anyone may pause it; its owner or a manager changes it.";
  if (/^\/settings\/outreach\/rules\/[^/]+$/.test(pathname)) return "A country's outreach rule: what it asks before anyone there is written to, its sources, who checked it, and every version of it. A country with no rule of its own follows the default.";
  if (/^\/settings\/privacy\/[^/]+$/.test(pathname)) return "One person's data: everything kept about them, part by part, and what left the app. Export it, stop what is sent to them, or erase it. This address works for an hour; find them again on Privacy after that.";
  const settings = /^\/settings\/([a-z-]+)/.exec(pathname)?.[1];
  if (settings === "privacy") return "Privacy: whether what an assistant asks for waits for a person, one person's data (find it, export it or erase it), how long things are kept, and who may be sent to an ad platform.";
  if (settings === "connections") return "Connections: the Slack and Teams channels and webhooks events go to, the service that publishes your posts, the ad platforms' key, the Companies House key, and the link to Customers.";
  if (settings === "outreach") return "Outreach settings: the domains and mailboxes outreach goes from, the rule for each country, and how many go a day and how far apart.";
  if (settings === "updates") return "Updates: the version running here, and moving to a newer one.";
  if (settings === "sending") return `Sending: the domains your mail comes from and whether they pass their checks, your senders, the company's name and the postal address every email carries, how much and how fast mail goes, and the mail services that carry it.`;
  if (settings === "activity") return `Activity log: what changed in ${HEAD.place}, who changed it (a person, an agent, Foxden Admin or the app itself) and when, newest first.`;
  if (settings === "people") return `People: who can use ${HEAD.place} and at which level, and the invitations not used yet.`;
  if (/^\/contacts\/(?!imports)[^/]+$/.test(pathname)) return "A contact: their topics and whether each may mail them, every email sent to them, their sign-ups, their consent history, and their details, tags and attributes.";
  if (/^\/segments\/[^/]+$/.test(pathname)) return "A segment: who it holds, in words and as a list, how many, and when it was counted. Edit its rules, freeze today's contacts, or export them.";
  if (/^\/forms\/[^/]+$/.test(pathname)) return "A form: how it stands in Forms, which topics people join, who signed up through it and whether each address is confirmed, and its link and the code for your website.";
  if (pathname.startsWith("/contacts/imports")) return "Imports: bring a list in from a CSV file or Mailchimp's export. Each import says where its list came from, and an address on the do-not-mail list stays there.";
  if (pathname.startsWith("/contacts")) return "Contacts: the people you mail. Search and filter them, tag them, subscribe them to topics, import a list or export one.";
  if (pathname.startsWith("/segments")) return "Segments: the contacts you mean, said once in rules and kept. Each shows how many it holds and who they are; freeze one to keep today's contacts for good.";
  if (pathname.startsWith("/topics")) return "Topics: what a contact can subscribe to, and who a mail on each may reach.";
  if (pathname.startsWith("/forms")) return "Forms: a sign-up for your website, or a link to share. A person who signs up joins once they confirm their address by email, and what they agreed to is kept with them.";
  if (pathname.startsWith("/do-not-mail")) return "Do not mail: addresses that are never mailed, whatever their subscriptions say.";
  if (/^\/templates\/[^/]+/.test(pathname)) {
    return "The email editor: add blocks from the list, write in place, and see the email as a reader gets it on a desktop, a phone and in the dark. Alt with the up and down arrows moves the chosen block; Ctrl or Cmd with Z undoes, and with S saves.";
  }
  if (pathname.startsWith("/templates")) return "Templates: emails you design once and keep, each shown as your readers will get it. Start one blank or from a starter.";
  if (/^\/campaigns\/[^/]+\/write$/.test(pathname)) {
    return "Write: the email editor, with the email's subject in its settings. Add blocks from the list, write in place, and send yourself a test. Ctrl or Cmd with S saves.";
  }
  if (/^\/campaigns\/[^/]+$/.test(pathname)) {
    return "An email: while it is a draft, what it says, who gets it and who will not and why, and Send it; then where it stands, who it went to and who it did not and why, what readers did with it (clicks lead; opens are at least), and every recipient.";
  }
  if (pathname.startsWith("/campaigns")) {
    return `Emails: an email sent to the people on a topic, or a segment of them. Write it, choose who gets it and see who will not and why, check it, then send it now or at a time. Only a person who can manage ${HEAD.place} sends one.`;
  }
  return "Home: what waits for you, your campaigns and how far along each is, the past seven days and what goes out next. While you set up, the first steps are here too.";
}

/** Swift's page of the public docs for each part of the app; a part with none of its own opens the section's first page. */
const DOCS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/$/, "get-started"],
  [/^\/review\//, "the-hold"],
  [/^\/plans(\/|$)/, "campaigns"],
  [/^\/(campaigns|templates|journeys)(\/|$)/, "emails-and-journeys"],
  [/^\/(pages|forms|blog|guides|links|sites)(\/|$)/, "pages-forms-and-blog"],
  [/^\/(posts|calendar|inbox|listening|social)(\/|$)/, "posts-and-listening"],
  [/^\/outreach(\/|$)/, "outreach"],
  [/^\/studio(\/|$)/, "studio"],
  [/^\/(ads|reviews)(\/|$)/, "ads-and-reviews"],
  [/^\/(contacts|segments|topics|scores|do-not-mail)(\/|$)/, "people-and-scores"],
  [/^\/results(\/|$)/, "results"],
  [/^\/settings(\/|$)/, "set-up-for-your-team"],
];

/** Where Help's docs link leads from this page. */
export function docsFor(pathname: string): string {
  return `${PUBLIC_DOCS}/apps/swift/${DOCS.find(([re]) => re.test(pathname))?.[1] ?? ""}`;
}
