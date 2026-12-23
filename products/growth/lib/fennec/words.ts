import type { FennecLiftAnswer } from "@/lib/db/schema";
import type { FennecTrouble } from "./client";
import { HEAD } from "@/lib/brand/head";

/** Said once, so a person and an agent are told the same thing. */

export function managedInFennec(url: string | null): string {
  return (
    `This contact is managed in Fennec: change their name, address or company, or archive them, in Fennec` +
    `${url ? ` (${url})` : ""}, and ${HEAD.name} follows. Their tags, attributes, topics and consent are kept here. ` +
    `Once Fennec no longer has them, they are archived here and what ${HEAD.name} holds about them can be erased here.`
  );
}

/** Fennec's answer cannot say whether they were erased there, so a person may erase what Growth holds. */
export function goneNotice(gone: ReadonlyArray<{ id: string; email: string }>): { title: string; body: string; href: string; groupKey: string } {
  const one = gone.length === 1 ? gone[0]! : null;
  return {
    title: one ? `Fennec no longer has ${one.email}` : `Fennec no longer has ${gone.length} contacts`,
    body:
      `${one ? "Their contact is" : "Their contacts are"} archived here, and their words are no longer quoted. If they were erased in Fennec, ` +
      `erase what ${HEAD.name} holds about them too (their answers, testimonials and referrals): Erase, on ${one ? "the contact's" : "each contact's"} page.`,
    href: one ? `/contacts/${one.id}` : "/contacts?archived=yes",
    groupKey: one ? `contact:${one.id}:fennec_gone` : "contacts:fennec_gone",
  };
}

/**
 * `n` of the `of` picked are mirrored from Fennec, so they are archived and brought back there; the rest
 * are done here.
 */
export function managedInFennecCount(n: number, of: number, url: string | null): string {
  const where = `in Fennec${url ? ` (${url})` : ""}`;
  if (n === of) return `${n === 1 ? "This contact is" : n === 2 ? "Both contacts are" : `All ${n} contacts are`} managed in Fennec: archive or restore them ${where}, and ${HEAD.name} follows.`;
  return `${n} of the ${of} contacts you picked ${n === 1 ? "is" : "are"} managed in Fennec and ${n === 1 ? "was" : "were"} left as ${n === 1 ? "it was" : "they were"}: archive or restore ${n === 1 ? "it" : "them"} ${where}, and ${HEAD.name} follows.`;
}

export const TROUBLE_COPY: Readonly<Record<Exclude<FennecTrouble, "off">, string>> = {
  unreachable: "Fennec did not answer.",
  refused: `Fennec refused ${HEAD.name}'s request: the link's secret may not be the same on both, or the link is off in Fennec.`,
  busy: `Fennec asked ${HEAD.name} to wait a moment before reading more.`,
  unreadable: "Fennec's answer could not be read: the two may be on versions that do not match.",
};

/**
 * Only what means "stop all mail to this address" reaches Fennec's own "do not email", which also stops
 * a rep's own email there (lib/fennec/report.ts sends exactly these).
 */
export const CROSSES_TO_FENNEC =
  "What reaches Fennec's own \"do not email\" is only what means stop all mail to this address: a reader's unsubscribe from everything, a bounce that will not change, a spam complaint, and an address a person put on the do-not-mail list by hand. A reader who leaves one topic stays here and does not stop a rep's own email in Fennec, and an import never writes to Fennec. Fennec's \"do not email\" comes the other way as it is: an address flagged there is not mailed here.";

/**
 * An address taken off the do-not-mail list here that Fennec still holds: what Fennec made of the ask to
 * take it back.
 */
export const LIFT_COPY: Readonly<Record<"fennecs" | "waiting" | FennecLiftAnswer, string>> = {
  fennecs: `Fennec keeps this unsubscribe: a person takes it off in Fennec, on their contact's page, and ${HEAD.name} follows.`,
  waiting: `Taken off in ${HEAD.name}. Fennec still holds it and has been asked to take it back; nothing is mailed until it does.`,
  allowed: `Taken off in ${HEAD.name} and in Fennec. It comes off here at the next read of Fennec, within a few minutes.`,
  kept: `Taken off in ${HEAD.name}, but Fennec still holds an unsubscribe of its own for them. A person who can manage Fennec lifts it there, on their contact's page: Allow email again.`,
  nobody: `Taken off in ${HEAD.name}, and Fennec has nobody at this address any more, so it cannot be lifted there. Take it off here again if they asked to hear from you.`,
  older: `Taken off in ${HEAD.name}, but this Fennec is older than that ask and still holds it. It is asked again until Fennec is updated; nothing is mailed before then.`,
};

/** An app running alone never names Fennec; `fennecSource` says which of these applies. */
export const SOURCE_WORDS = {
  reading: {
    title: "Bringing your contacts in from Customers",
    hint: "The contacts in Customers are being read for the first time. They show here as they arrive, and follow Customers from then on: there is nothing to import.",
  },
  empty: {
    title: "No contacts yet",
    hint: "The link to Customers is on, and no contact there has an email address yet. Anyone added there shows here within a few minutes. You can also bring in a list, or add someone by hand.",
  },
  offer: {
    title: "No contacts yet",
    hint: "Your CRM, Fennec, can fill this: link the two, and its contacts come in by themselves and stay in step. Or bring your list in from a CSV file or Mailchimp's export, or add someone by hand.",
    link: "Link Fennec",
    ask: `A person who can manage ${HEAD.place} can link it, in Settings, Connections.`,
  },
} as const;

export const PERSON_WORDS = {
  waitsForPerson: "Waiting for a person to let them in",
  waits: (why: string) => `Waiting: ${why}`,
  waiting: "Waiting",
  active: "In it now",
  paused: "Paused",
  finished: "Finished",
  stopped: "Stopped",
  doNotMail: (why: string) => `On the do-not-mail list (${why})`,
  entered: "They are in: the first step goes from the sequence's mailboxes.",
  held: `They wait for a person to let them in, on the sequence's page in ${HEAD.name}. Nothing is sent before then.`,
  later: (why: string) => `They are waiting (${why}). Nothing is sent before they are let in.`,
  notAUser: `Only people who use ${HEAD.name} add someone to a sequence, and you have not signed in to it yet.`,
  notHere: `${HEAD.name} has not read this person from Fennec yet. It reads Fennec every few minutes: try again shortly.`,
  behind: `${HEAD.name} could not read Fennec's latest changes just now, so nobody was added. Try again in a minute.`,
  notOpen: "This sequence takes nobody now: it is not started, paused or archived.",
} as const;

export const LINK_COPY = {
  alone: "Not linked.",
  linked: "Linked: Fennec's contacts are here.",
  firstRead: "Reading Fennec's contacts for the first time.",
  /** The practice Fennec (`FENNEC_FAKE_DIR`): a demo's, said plainly wherever the link is shown. */
  practice: "Linked to the practice Fennec of this demo: its contacts, companies and deals are here, and nothing is sent to any other server.",
  practicePlace: "The practice Fennec, kept inside this app for the demo",
} as const;

/**
 * It names no time: the page says since when on the reader's own clock. `read`: Fennec did not answer
 * (`trouble`, with why), or it answered and Growth has not caught up with it yet.
 */
export function waitReason(
  state: { firstReadAt: Date | null },
  read: { state: "trouble"; why: Exclude<FennecTrouble, "off"> } | { state: "behind" },
): string {
  if (!state.firstReadAt) {
    return `${HEAD.name} is still reading Fennec's contacts for the first time, so it cannot yet say who unsubscribed there. It goes when that is done.`;
  }
  const again = `${HEAD.name} reads who unsubscribed in Fennec just before a send, and tries again every minute.`;
  if (read.state === "trouble") return `${TROUBLE_COPY[read.why]} ${again}`;
  return `Fennec is answering, but ${HEAD.name} has not yet read all of its latest changes, so it cannot yet say who unsubscribed there. ${again}`;
}

/** The words are in lib/audit/words.ts and Admin's activity words. */
export const FENNEC_ACTIONS = {
  readAgain: "fennec.read_requested",
  archivedMissing: "fennec.contacts_archived",
  personAdded: "fennec.person_added",
} as const;

export const ADD_PERSON_COPY = {
  button: "Add to Customers",
  title: "Add to Customers",
  sentence: "Makes them a lead in Customers, owned by you. Their name and company are kept there from then on.",
  note: "A line for the lead",
  submit: "Add to Customers",
  added: "Added to Customers as a lead.",
  already: "Already a lead in Customers. They are linked now.",
  /** And what is said when the contact was made and the lead was not. */
  also: "Also add them to Customers as a lead",
  onlyHere: (why: string) => `Contact added here only. ${why}`,
} as const;

export const ADD_PERSON_NOTE_MAX = 500;

export const ADD_PERSON_REFUSE = {
  alone: `${HEAD.name} is not linked to Fennec.`,
  notFound: "No such contact.",
  mirrored: "They are in Fennec already.",
  archived: "They are archived. Bring them back first.",
  firstName: "A lead needs a first name. Add it to the contact first.",
  long: "Keep names under 200 characters and the company under 300.",
  note: `Keep the line under ${ADD_PERSON_NOTE_MAX} characters.`,
  older: "This Fennec is older than this feature. It works once Fennec is updated.",
  failed: (why: string) => `${why} They were not added; try again in a moment.`,
} as const;
