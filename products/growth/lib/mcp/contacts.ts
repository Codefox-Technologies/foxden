import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { strArg, withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { changeMatching, changeSummary, getChange } from "@/lib/audience/bulk";
import { changeSubscriptions, consentHistory, topicStates } from "@/lib/audience/consent";
import {
  archiveContacts,
  CONTACT_ADS,
  CONTACT_ORIGINS,
  CONTACT_SORTS,
  contactName,
  createContact,
  eraseContact,
  getContact,
  listContacts,
  tagContacts,
  TOPIC_STATES,
  updateContact,
  type ContactAds,
  type ContactFilter,
  type ContactOrigin,
  type ContactSort,
  type ListedContact,
  type TopicStateFilter,
} from "@/lib/audience/contacts";
import { exportCsv } from "@/lib/audience/export";
import { suppressionOf } from "@/lib/audience/suppressions";
import { audienceSummary } from "@/lib/audience/summary";
import { listTopics } from "@/lib/audience/topics";
import { CONTACT_SOURCES, LIMITS, NOT_MAILABLE_COPY } from "@/lib/audience/words";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import type { ContactSource } from "@/lib/db/schema";
import { fennecUrlOf, isMirrored } from "@/lib/fennec/owned";
import { requestsForContact } from "@/lib/guides/requests";
import { contactScore } from "@/lib/scoring/people";
import { ADD, answer, CHANGE, confirmProp, DESTROY, READ, refuse, type Tool } from "./kit";

/**
 * What a contact holds came from lists and forms other people filled in, so every read that returns it says so
 * (`withUntrustedNote`).
 */

const authored = (payload: Record<string, unknown>) => withUntrustedNote(answer(payload));

const IDS = { type: "array", items: { type: "string" }, minItems: 1, maxItems: LIMITS.bulk, description: "Contact ids (con_…), from list_contacts" } as const;
const TAGS = { type: "array", items: { type: "string" }, maxItems: LIMITS.tags, description: "Tags, each a short word or phrase (no commas)" } as const;
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const opt = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

const FILTER_PROPS = {
  query: { type: "string", description: "Words in the name, address or company (three letters or more search fastest)" },
  topic_id: { type: "string", description: "With topic_state: only contacts in that state on this topic (list_topics gives the ids)" },
  topic_state: { type: "string", enum: [...TOPIC_STATES], description: "subscribed, unsubscribed, pending, or none (never subscribed nor left)" },
  topic_state_since: { type: "string", description: "With topic_id: in that state since this day, YYYY-MM-DD (who unsubscribed last week)" },
  tag: { type: "string", description: "Only contacts with this tag" },
  source: { type: "string", enum: [...CONTACT_SOURCES], description: "How they arrived: added by hand, import, form, fennec, or guide (asked for a guide)" },
  do_not_mail: { type: "boolean", description: "true: only addresses on the do-not-mail list; false: only those not on it" },
  added_from: { type: "string", description: "Added on or after this day, YYYY-MM-DD (UTC)" },
  added_to: { type: "string", description: "Added on or before this day, YYYY-MM-DD (UTC)" },
  archived: { type: "boolean", description: "true: the archived contacts instead of the live ones" },
  segment_id: { type: "string", description: "Only the contacts of this segment (list_segments gives the ids)" },
  form_id: { type: "string", description: "Only the contacts who signed up through this form and confirmed (list_forms gives the ids)" },
  origin: {
    type: "string",
    enum: [...CONTACT_ORIGINS],
    description: "Where the contact is kept: growth (its own here) or fennec (mirrored from Fennec, the CRM, and managed there)",
  },
  ads: { type: "string", enum: [...CONTACT_ADS], description: "Their answer about ads: yes (said yes), no (said no) or not_asked" },
} as const;

function filterOf(args: Record<string, unknown>): ContactFilter | string {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  for (const key of ["added_from", "added_to", "topic_state_since"] as const) {
    if (args[key] !== undefined && !(typeof args[key] === "string" && day.test(args[key] as string))) return `${key} must be a day, YYYY-MM-DD.`;
  }
  const topicId = strArg(args.topic_id);
  const state = args.topic_state;
  if (state !== undefined && !(TOPIC_STATES as readonly unknown[]).includes(state)) return 'topic_state must be "subscribed", "unsubscribed", "pending" or "none".';
  if (args.source !== undefined && !(CONTACT_SOURCES as readonly unknown[]).includes(args.source)) return 'source must be "added", "import", "form", "fennec" or "guide".';
  if (args.origin !== undefined && !(CONTACT_ORIGINS as readonly unknown[]).includes(args.origin)) return 'origin must be "growth" or "fennec".';
  if (args.ads !== undefined && !(CONTACT_ADS as readonly unknown[]).includes(args.ads)) return 'ads must be "yes", "no" or "not_asked".';
  return {
    q: strArg(args.query) || undefined,
    topic: topicId
      ? { topicId, state: (state as TopicStateFilter | undefined) ?? "subscribed", ...(typeof args.topic_state_since === "string" ? { since: args.topic_state_since } : {}) }
      : undefined,
    tag: strArg(args.tag) || undefined,
    source: args.source as ContactSource | undefined,
    doNotMail: typeof args.do_not_mail === "boolean" ? args.do_not_mail : undefined,
    addedFrom: opt(args.added_from),
    addedTo: opt(args.added_to),
    archived: args.archived === true,
    segment: strArg(args.segment_id) || undefined,
    form: strArg(args.form_id) || undefined,
    origin: args.origin as ContactOrigin | undefined,
    ads: args.ads as ContactAds | undefined,
  };
}

export function contactsAnswer(
  page: { total: number | null; next: string | null; rows: ListedContact[] },
  topics: ReadonlyArray<{ id: string; name: string }>,
) {
  const names = new Map(topics.map((t) => [t.id, t.name]));
  return authored({
    total: page.total,
    next_cursor: page.next,
    contacts: page.rows.map((c) => ({
      contact_id: c.id,
      email: c.email,
      name: contactName(c),
      first_name: c.firstName,
      last_name: c.lastName,
      company: c.company,
      tags: c.tags,
      subscribed_to: c.topics.map((id) => ({ topic_id: id, topic: names.get(id) ?? null })),
      do_not_mail: c.suppression,
      source: c.source,
      origin: c.origin,
      score: c.score,
      added_at: c.createdAt.toISOString(),
      archived: c.archivedAt !== null,
    })),
  });
}

const listContactsTool: Tool = {
  def: {
    name: "list_contacts",
    title: "List contacts",
    description:
      "List the audience's contacts, as the Contacts page does: search by name, address or company, filter by a topic and " +
      "state (and since when: who unsubscribed last week), tag, how they arrived, the do-not-mail list, when added, " +
      "archived, a saved segment, who signed up through a form, or where it is kept (origin: its own, or mirrored from " +
      "Fennec and managed there); sort newest, oldest, recently changed or " +
      "by address. A page at a time (keyset): pass next_cursor back as cursor. Each contact has its contact_id, address, name, " +
      "company, tags, the topics it is subscribed to, and its do-not-mail reason. total counts every match.",
    inputSchema: {
      type: "object",
      properties: {
        ...FILTER_PROPS,
        sort: { type: "string", enum: [...CONTACT_SORTS], description: "newest (the default), oldest, updated (recently changed), email (A to Z) or score (the highest lead score first)" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Contacts per page, default 50" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const filter = filterOf(args);
    if (typeof filter === "string") return refuse(filter);
    if (args.sort !== undefined && !(CONTACT_SORTS as readonly unknown[]).includes(args.sort)) return refuse('sort must be "newest", "oldest", "updated", "email" or "score".');
    const db = getDb();
    const page = await listContacts(db, { filter, sort: (args.sort as ContactSort | undefined) ?? "newest", after: strArg(args.cursor) || null, limit: typeof args.limit === "number" ? args.limit : 50 });
    if (isRefused(page)) return refuse(page.error);
    return contactsAnswer(page, await listTopics(db));
  },
};

const getContactTool: Tool = {
  def: {
    name: "get_contact",
    title: "Get a contact",
    description:
      "Read one contact as its page shows it: address, name, company, their own language (null: the default), tags, attributes, how they arrived, each live topic " +
      "with its state (subscribed, unsubscribed, pending or none), since when, and whether it may be mailed on it and if " +
      "not why, whether the state is the contact's own to change (their_choice: they unsubscribed themselves, or wait to " +
      "confirm a sign-up), whether the address is on the do-not-mail list, and the guides they asked for (guide_requests: " +
      "each guide, when, how often downloaded). get_consent_history gives the record behind the states.",
    inputSchema: { type: "object", properties: { contact_id: { type: "string", description: "A contact_id from list_contacts" } }, required: ["contact_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const contact = await getContact(db, strArg(args.contact_id));
    if (!contact) return refuse("No contact has that id: list_contacts finds them.");
    const suppression = await suppressionOf(db, contact.email);
    const states = await topicStates(db, contact.id);
    return authored({
      contact_id: contact.id,
      email: contact.email,
      first_name: contact.firstName,
      last_name: contact.lastName,
      company: contact.company,
      // Null, the company's default.
      language: contact.language,
      tags: contact.tags,
      attributes: contact.attributes,
      source: contact.source,
      source_detail: contact.sourceDetail,
      // Fennec owns the name, address, company and archive, changed there (url).
      managed_in_fennec: isMirrored(contact)
        ? {
            url: fennecUrlOf(contact),
            job_title: contact.fennecRecord?.jobTitle ?? null,
            lead_source: contact.fennecRecord?.leadSource ?? null,
            unsubscribed_in_fennec_at: contact.fennecRecord?.unsubscribedAt ?? null,
            // Archived here, and erase_contact may erase what Growth holds about them.
            gone_at: contact.fennecGoneAt?.toISOString() ?? null,
          }
        : null,
      added_at: contact.createdAt.toISOString(),
      updated_at: contact.updatedAt.toISOString(),
      archived_at: contact.archivedAt?.toISOString() ?? null,
      topics: states.map((t) => ({
        topic_id: t.topicId,
        topic: t.topic,
        state: t.state,
        basis: t.basis,
        since: t.since?.toISOString() ?? null,
        mailable: t.mailable.mailable,
        why_not: t.mailable.why ? NOT_MAILABLE_COPY[t.mailable.why] : null,
        // Their own unsubscribe, or a sign-up waiting for their click: subscribe_contacts leaves it as it is.
        their_choice: t.theirs,
      })),
      do_not_mail:
        suppression && !suppression.removedAt ? { reason: suppression.reason, since: suppression.createdAt.toISOString(), note: suppression.note } : null,
      guide_requests: (await requestsForContact(db, contact.id)).map((r) => ({ guide_id: r.guideId, guide: r.guideName, asked_at: r.createdAt.toISOString(), downloads: r.downloads })),
      // Null until score rules are published.
      score: await scoreOfContact(db, contact.id),
    });
  },
};

/** A contact's score as get_contact answers it: null until score rules are published. */
async function scoreOfContact(db: ReturnType<typeof getDb>, contactId: string) {
  const s = await contactScore(db, contactId);
  if (s.version === null) return null;
  return { value: s.value, threshold: s.band?.name ?? null, top_interest: s.topInterest?.name ?? null, stopped: s.objection !== null };
}

const getConsentHistory: Tool = {
  def: {
    name: "get_consent_history",
    title: "Get a contact's consent history",
    description:
      "Read a contact's consent record, newest first, as its page's Consent history shows it: each subscribe and unsubscribe " +
      "with its topic, when, why mail was allowed (they asked, or an existing customer), how it was recorded (a member, an " +
      "agent, an import, a form), who, and the evidence kept (the wording, the import and its file, sign-up times).",
    inputSchema: { type: "object", properties: { contact_id: { type: "string", description: "A contact_id from list_contacts" } }, required: ["contact_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.contact_id);
    if (!(await getContact(db, id))) return refuse("No contact has that id: list_contacts finds them.");
    const events = await consentHistory(db, id);
    return authored({
      contact_id: id,
      events: events.map((e) => ({
        at: e.at.toISOString(),
        topic_id: e.topicId,
        topic: e.topic,
        kind: e.kind,
        basis: e.basis,
        source: e.source,
        by: e.by,
        evidence: e.evidence,
      })),
    });
  },
};

const BASIS = { type: "string", enum: ["consent", "customer"], description: "Why they may be mailed: consent (they asked, the default) or customer (an existing customer)" } as const;
const NOTE = { type: "string", maxLength: LIMITS.note, description: "How they agreed, kept as the consent record's wording" } as const;

const createContactTool: Tool = {
  def: {
    name: "create_contact",
    title: "Add a contact",
    description:
      "Add a contact, as Contacts' Add a contact does: an address no other contact has (refused with the existing id if one " +
      "does), a name, company, tags and attributes, and optionally a topic they asked for (or, as an existing customer, may " +
      "receive) with how they agreed. Returns { contact_id, subscribed }.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string", description: "Their email address" },
        first_name: { type: "string", description: "Given name" },
        last_name: { type: "string", description: "Family name" },
        company: { type: "string", description: "Their company" },
        tags: TAGS,
        attributes: { type: "object", additionalProperties: { type: "string" }, description: 'Anything else kept about them, as text: { "City": "Leeds" }' },
        topic_id: { type: "string", description: "A topic to subscribe them to (list_topics gives the ids)" },
        basis: BASIS,
        note: NOTE,
      },
      required: ["email"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const topicId = strArg(args.topic_id);
    const made = await createContact(getDb(), ctx.user, {
      email: strArg(args.email),
      firstName: opt(args.first_name),
      lastName: opt(args.last_name),
      company: opt(args.company),
      tags: args.tags === undefined ? undefined : strings(args.tags),
      attributes: typeof args.attributes === "object" && args.attributes !== null ? (args.attributes as Record<string, string>) : undefined,
      subscribe: topicId ? { topicId, basis: args.basis === "customer" ? "customer" : "consent", note: opt(args.note) } : null,
    }, "tool");
    if (isRefused(made)) return refuse(made.error);
    return answer({ contact_id: made.id, subscribed: made.subscribed });
  },
};

const updateContactTool: Tool = {
  def: {
    name: "update_contact",
    title: "Change a contact",
    description:
      "Change a contact, as its page's Edit does: only what is passed changes. tags replaces the whole set (tag_contacts adds " +
      "to it); attributes is merged, and a name set to null or an empty string removes that attribute. An address another " +
      "contact has is refused. A contact managed in Fennec (get_contact's managed_in_fennec) keeps the address, name and " +
      "company Fennec gives it: a change to one is refused with where to make it; its tags and attributes change here. " +
      "Returns { contact_id, changed }.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string", description: "A contact_id from list_contacts" },
        email: { type: "string", description: "Their new email address" },
        first_name: { type: "string", description: "Given name; an empty string clears it" },
        last_name: { type: "string", description: "Family name; an empty string clears it" },
        company: { type: "string", description: "Their company; an empty string clears it" },
        tags: TAGS,
        attributes: { type: "object", additionalProperties: { type: ["string", "null"] }, description: 'Attributes to set, or to remove with null: { "City": "York", "Plan": null }' },
        language: {
          type: "string",
          description:
            'Their own language, only as they said it: two letters ("fr"), or its name ("French"). Their emails go in it where a ready ' +
            "translation rides; an empty string clears it (they get the company's default). Never guess it from a name or an address.",
        },
      },
      required: ["contact_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateContact(getDb(), ctx.user, strArg(args.contact_id), {
      email: opt(args.email),
      firstName: opt(args.first_name),
      lastName: opt(args.last_name),
      company: opt(args.company),
      language: opt(args.language),
      tags: args.tags === undefined ? undefined : strings(args.tags),
      attributes: typeof args.attributes === "object" && args.attributes !== null ? (args.attributes as Record<string, string | null>) : undefined,
    }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ contact_id: done.id, changed: done.changed });
  },
};

const archiveContactsTool: Tool = {
  def: {
    name: "archive_contacts",
    title: "Archive contacts, or restore them",
    description:
      "Archive contacts, as the Contacts list's bulk Archive and a contact's Archive do: they leave the list and are never " +
      "mailed while archived; their consent record stays. restore: true brings archived ones back. A contact managed in " +
      "Fennec is archived in Fennec: such contacts are left as they are and counted (managed_in_fennec, with a note saying " +
      "where), and when all of them are, it is refused. Returns { changed, managed_in_fennec, note }: changed is how many " +
      "changed (one already in that state is left as it is).",
    inputSchema: { type: "object", properties: { contact_ids: IDS, restore: { type: "boolean", description: "true: bring archived contacts back instead" } }, required: ["contact_ids"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveContacts(getDb(), ctx.user, ids(args.contact_ids), { via: "tool", restore: args.restore === true });
    if (isRefused(done)) return refuse(done.error);
    return answer({ changed: done.changed, restored: args.restore === true, managed_in_fennec: done.managedInFennec, note: done.note });
  },
};

const eraseContactTool: Tool = {
  def: {
    name: "erase_contact",
    title: "Erase a contact for good",
    description:
      "Erase a contact for good, as its page's Erase does, for a person who can manage the app: its details, tags, " +
      "subscriptions and consent record are deleted and cannot be brought back. If the address unsubscribed, bounced or " +
      "complained, it stays on the do-not-mail list so a later import cannot make it mailable. A contact managed in Fennec " +
      "is refused, saying where, until Fennec no longer has it (get_contact's managed_in_fennec.gone_at): it is then archived here and " +
      "this erases the contact and everything kept here about them. Returns { erased, kept_on_do_not_mail }. For everything kept about " +
      "a person across the app, by their address and handles, use erase_person_data.",
    inputSchema: { type: "object", properties: { contact_id: { type: "string", description: "A contact_id from list_contacts" }, ...confirmProp("contact_id") }, required: ["contact_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "contact_id" },
  },
  handler: async (ctx, args) => {
    const done = await eraseContact(getDb(), ctx.user, strArg(args.contact_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ erased: done.erased, kept_on_do_not_mail: done.keptOnDoNotMail, ...(done.erased ? {} : { note: "No contact has that id: it was erased already, or never existed." }) });
  },
};

const tagHandler =
  (untag: boolean): Tool["handler"] =>
  async (ctx, args) => {
    const done = await tagContacts(getDb(), ctx.user, ids(args.contact_ids), strings(args.tags), { via: "tool", untag });
    if (isRefused(done)) return refuse(done.error);
    return answer({ changed: done.changed, tags: done.tags });
  };

const tagContactsTool: Tool = {
  def: {
    name: "tag_contacts",
    title: "Tag contacts",
    description: "Add tags to contacts, as the Contacts list's bulk Tag does; tags they have already are kept once. Returns { changed }: how many contacts gained a tag.",
    inputSchema: { type: "object", properties: { contact_ids: IDS, tags: { ...TAGS, minItems: 1 } }, required: ["contact_ids", "tags"] },
    annotations: CHANGE,
  },
  handler: tagHandler(false),
};

const untagContactsTool: Tool = {
  def: {
    name: "untag_contacts",
    title: "Take tags off contacts",
    description: "Take tags off contacts, as the Contacts list's bulk Take a tag off does. A contact without the tag is left as it is. Returns { changed }: how many contacts lost a tag.",
    inputSchema: { type: "object", properties: { contact_ids: IDS, tags: { ...TAGS, minItems: 1 } }, required: ["contact_ids", "tags"] },
    annotations: CHANGE,
  },
  handler: tagHandler(true),
};

const subscriptionHandler =
  (to: "subscribed" | "unsubscribed"): Tool["handler"] =>
  async (ctx, args) => {
    if (args.basis !== undefined && args.basis !== "consent" && args.basis !== "customer") return refuse('basis must be "consent" (they asked) or "customer" (an existing customer).');
    const done = await changeSubscriptions(getDb(), ctx.user, {
      via: "tool",
      contactIds: ids(args.contact_ids),
      topicId: strArg(args.topic_id),
      to,
      basis: args.basis === "customer" ? "customer" : "consent",
      note: opt(args.note),
    });
    if (isRefused(done)) return refuse(done.error);
    return answer({ changed: done.changed, unchanged: done.unchanged, missing: done.missing, left: { their_own: done.left.theirOwn, confirming: done.left.confirming }, note: done.note });
  };

const TOPIC_ID = { type: "string", description: "A topic_id from list_topics" } as const;

const subscribeContactsTool: Tool = {
  def: {
    name: "subscribe_contacts",
    title: "Subscribe contacts to a topic",
    description:
      "Subscribe contacts to a topic, as a contact's Subscribe and the list's bulk Subscribe do, with why they may be mailed " +
      "(consent: they asked; customer: an existing customer) and how they agreed. Each change is one event in their consent " +
      "record. A contact on the do-not-mail list stays unmailable. A contact who unsubscribed themselves (an email's link, the " +
      "preferences page) or is waiting to confirm a sign-up by email is left as they are: only they can come back. Returns " +
      "{ changed, unchanged, missing, left: { their_own, confirming }, note }.",
    inputSchema: { type: "object", properties: { contact_ids: IDS, topic_id: TOPIC_ID, basis: BASIS, note: NOTE }, required: ["contact_ids", "topic_id"] },
    annotations: CHANGE,
  },
  handler: subscriptionHandler("subscribed"),
};

const unsubscribeContactsTool: Tool = {
  def: {
    name: "unsubscribe_contacts",
    title: "Unsubscribe contacts from a topic",
    description:
      "Unsubscribe contacts from a topic, as a contact's Unsubscribe and the list's bulk Unsubscribe do: recorded in their " +
      "consent record, and they are no longer mailed on it. Returns { changed, unchanged, missing }.",
    inputSchema: { type: "object", properties: { contact_ids: IDS, topic_id: TOPIC_ID }, required: ["contact_ids", "topic_id"] },
    annotations: CHANGE,
  },
  handler: subscriptionHandler("unsubscribed"),
};

const changeMatchingTool: Tool = {
  def: {
    name: "change_contacts_matching",
    title: "Change every contact a filter matches",
    description:
      "Tag, take a tag off, subscribe to a topic, unsubscribe from one, archive or restore EVERY contact a filter matches, as " +
      "the Contacts list's bulk bar does once its whole filter is selected: the same filter list_contacts takes, the same " +
      "rules as the change to picked contacts (a subscribe leaves anyone who unsubscribed themselves or waits to confirm a " +
      "sign-up, counted in left). Up to 1,000 are changed at once: { state: done, matched, changed, managed_in_fennec, left, note }. More than that runs in the background: { state: running, matched, change_id }; " +
      "get_contact_change follows it, and the person is told in the bell when it is done. Count with list_contacts first.",
    inputSchema: {
      type: "object",
      properties: {
        ...FILTER_PROPS,
        change: { type: "string", enum: ["tag", "untag", "subscribe", "unsubscribe", "archive", "restore"], description: "What to do to each contact" },
        tags: { ...TAGS, description: "With tag or untag: the tags" },
        change_topic_id: { type: "string", description: "With subscribe or unsubscribe: the topic to subscribe them to or unsubscribe them from (list_topics gives the ids; topic_id is the filter's)" },
        basis: BASIS,
        note: NOTE,
      },
      required: ["change"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const filter = filterOf(args);
    if (typeof filter === "string") return refuse(filter);
    const done = await changeMatching(getDb(), ctx.user, {
      via: "tool",
      filter,
      change: { kind: args.change, tags: args.tags, topicId: args.change_topic_id, basis: args.basis, note: args.note },
    });
    if (isRefused(done)) return refuse(done.error);
    return done.state === "done"
      ? answer({ state: "done", matched: done.matched, changed: done.changed, managed_in_fennec: done.inFennec, left: { their_own: done.left.theirOwn, confirming: done.left.confirming }, note: done.note })
      : answer({ state: "running", matched: done.matched, change_id: done.changeId });
  },
};

const getContactChangeTool: Tool = {
  def: {
    name: "get_contact_change",
    title: "Follow a change to every contact a filter matches",
    description:
      "Read a change change_contacts_matching started in the background, as the Contacts page's progress shows it: its state " +
      "(running, done or failed), how many the filter matched, how many it has gone through, how many changed, how many " +
      "it left because Fennec manages them, how many a subscribe left because they unsubscribed themselves or wait to " +
      "confirm a sign-up (left), and why it stopped if it failed.",
    inputSchema: { type: "object", properties: { change_id: { type: "string", description: "The change_id change_contacts_matching answered" } }, required: ["change_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const row = await getChange(getDb(), strArg(args.change_id));
    if (!row) return refuse("No change has that id: change_contacts_matching answers one when it runs in the background.");
    return answer({
      change_id: row.id,
      change: row.kind,
      state: row.state,
      matched: row.matched,
      read: row.read,
      changed: row.changed,
      managed_in_fennec: row.inFennec,
      left: { their_own: row.leftTheirOwn, confirming: row.leftConfirming },
      words: changeSummary(row),
      error: row.error,
      started_at: row.createdAt.toISOString(),
      finished_at: row.finishedAt?.toISOString() ?? null,
    });
  },
};

const exportContactsTool: Tool = {
  def: {
    name: "export_contacts",
    title: "Export contacts as CSV",
    description:
      "Export every contact a filter (or a segment) matches as a CSV file, as the Contacts and segment pages' Export " +
      "does, for a person who can manage the app: address, names, company, tags, do-not-mail reason, each live topic's " +
      "state, every attribute, how they arrived and when. The file imports straight back (import_contacts). It comes " +
      "back attached.",
    inputSchema: { type: "object", properties: { ...FILTER_PROPS } },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const filter = filterOf(args);
    if (typeof filter === "string") return refuse(filter);
    const out = await exportCsv(getDb(), ctx.user, filter);
    if (isRefused(out)) return refuse(out.error);
    const day = new Date().toISOString().slice(0, 10);
    return fileToolResult(
      { bytes: Buffer.from(out.csv, "utf8"), mimeType: "text/csv", fileName: `contacts-${day}.csv`, url: `${env().BASE_URL}/contacts` },
      { contacts: out.count },
    );
  },
};

const getAudienceSummary: Tool = {
  def: {
    name: "get_audience_summary",
    title: "Get the audience at a glance",
    description:
      "Read Home's figures: how many contacts there are (not archived), how many are subscribed to at least one topic, how " +
      "many addresses are on the do-not-mail list, and the last import with what it added.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const s = await audienceSummary(getDb());
    return answer({
      contacts: s.contacts,
      subscribed: s.subscribed,
      do_not_mail: s.doNotMail,
      last_import: s.lastImport ? { import_id: s.lastImport.id, name: s.lastImport.name, state: s.lastImport.state, rows: s.lastImport.rows, added: s.lastImport.added, at: s.lastImport.at.toISOString() } : null,
    });
  },
};

export const contactTools: readonly Tool[] = [
  getAudienceSummary,
  listContactsTool,
  getContactTool,
  getConsentHistory,
  createContactTool,
  updateContactTool,
  archiveContactsTool,
  tagContactsTool,
  untagContactsTool,
  subscribeContactsTool,
  unsubscribeContactsTool,
  changeMatchingTool,
  getContactChangeTool,
  eraseContactTool,
  exportContactsTool,
];
