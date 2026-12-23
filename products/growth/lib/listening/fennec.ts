import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { termsBound } from "./keeping";
import { newId } from "@/lib/ids";
import {
  GROWTH_MENTION_WORDS_MAX,
  type GrowthLeadRequest,
  type GrowthNoteRequest,
} from "@codefox/shared/contracts/growth-fennec.ts";
import type { Refused } from "@/lib/access/manage";
import { contactName, listContacts } from "@/lib/audience/contacts";
import { isEmail, normalizeEmail } from "@/lib/audience/email";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { env, fennecPeer } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, listeningSources, mentions, type MentionFennec } from "@/lib/db/schema";
import { askFennec, type FennecTrouble } from "@/lib/fennec/client";
import { contactNote, leadFromMention } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { TROUBLE_COPY } from "@/lib/fennec/words";
import { FENNEC_COPY, FENNEC_REFUSE, OWN_LINE_MAX } from "./fennec-words";
import { sourceLabelOf, whoOf } from "./inbox";
import { INBOX_REFUSE, webHref } from "./inbox-words";
import { getListeningSettings } from "./settings";
import { keepNoesOnNewContacts } from "@/lib/audience/erased-noes";

/**
 * Only ever by a person's press or a tool acting as a person, never by a rule. The same mention asked again is the
 * same lead; a note goes once per mention and contact. What was made is kept on the mention as ids and addresses
 * only, never a name.
 */

export interface LeadInput {
  name?: unknown;
  company?: unknown;
  email?: unknown;
  note?: unknown;
}

export interface LeadMade {
  leadId: string;
  url: string;
  /** False: Fennec already had this lead. */
  created: boolean;
  /** The typed address already had an open lead in Fennec, and this mention joined it. */
  joined: boolean;
}

export interface NoteMade {
  activityId: string;
  contactId: string;
  name: string;
  url: string;
  created: boolean;
}

export const fennecLinked = (): boolean => fennecPeer() !== null;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Nothing past the keeping rule. A hand-over to support reads the same, so the rule is applied in one place. */
export async function mentionFor(db: DbOrTx, id: string, now: Date) {
  const [row] = await db
    .select({ m: mentions, label: listeningSources.label, keepHours: listeningSources.keepHours })
    .from(mentions)
    .leftJoin(listeningSources, eq(listeningSources.id, mentions.source))
    .where(eq(mentions.id, id))
    .limit(1);
  if (!row) return null;
  const m = row.m;
  // A source whose terms keep what was written short: Fennec gets the addresses only, never the words or who wrote
  // them; a name only as typed.
  const bound = termsBound(m, row.keepHours ?? null);
  const gone = bound || m.wordsUntil <= now;
  const nameGone = gone || (!!m.nameUntil && m.nameUntil <= now);
  const said = gone ? "" : [m.title, m.words].filter(Boolean).join("\n\n");
  return {
    id: m.id,
    // Fennec takes a web address of at most 2,000 characters.
    url: m.url.length <= 2000 ? webHref(m.url) : null,
    itemUrl: `${env().BASE_URL.replace(/\/+$/, "")}/inbox?open=${encodeURIComponent(m.id)}`,
    source: sourceLabelOf(m.source, m.network, row.label).slice(0, 80),
    name: nameGone ? null : (m.authorName?.slice(0, 200) ?? null),
    handle: gone || !m.authorHandle ? null : (m.authorHandle.startsWith("@") ? m.authorHandle : `@${m.authorHandle}`).slice(0, 200),
    profileUrl: gone || !m.authorUrl || m.authorUrl.length > 2000 ? null : webHref(m.authorUrl),
    words: said.length > GROWTH_MENTION_WORDS_MAX ? `${said.slice(0, GROWTH_MENTION_WORDS_MAX - 1)}…` : said,
    who: whoOf({ authorName: nameGone ? null : m.authorName, authorHandle: gone ? null : m.authorHandle, network: m.network, source: m.source }),
    bound,
  };
}

/** A 400 is Fennec unable to read what was sent, never the link's secret (that is a 401). */
const troubleWords = (why: Exclude<FennecTrouble, "off">, status?: number): string => (status === 400 ? FENNEC_REFUSE.unread : TROUBLE_COPY[why]);

/** Under its row's lock; an activity entry only when the mention changed. */
async function keep(db: Db, by: User, id: string, entry: MentionFennec, same: (f: MentionFennec) => boolean, audit: { action: string; created: boolean; meta?: (held: boolean) => Record<string, boolean> }): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ fennec: mentions.fennec }).from(mentions).where(eq(mentions.id, id)).for("update").limit(1);
    // Forgotten while Fennec answered: what Fennec made stays there, and nothing is kept here.
    if (!row) return false;
    const list = row.fennec ?? [];
    const was = list.find(same);
    if (was && (entry.kind === "note" || was.lead_id === entry.lead_id)) return true;
    await tx.update(mentions).set({ fennec: [...list.filter((f) => !same(f)), entry] }).where(eq(mentions.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: audit.action, targetType: "mention", targetId: id, meta: { created: audit.created, ...audit.meta?.(false) } });
    return false;
  });
}

/** A company and an email address only when typed: Growth never guesses one. */
export async function makeLeadFromItem(db: Db, by: User, id: string, input: LeadInput = {}, now: Date = new Date(), via: "screen" | "tool" = "screen"): Promise<Refused | LeadMade> {
  if (!fennecLinked()) return { error: FENNEC_COPY.alone };
  const m = await mentionFor(db, id, now);
  if (!m) return { error: INBOX_REFUSE.notFound };
  if (!m.url) return { error: FENNEC_REFUSE.noLink };
  const name = text(input.name) ?? m.name ?? m.handle;
  if (!name) return { error: m.bound ? FENNEC_REFUSE.nameTerms : FENNEC_REFUSE.name };
  if (name.length > 200) return { error: FENNEC_REFUSE.nameLong };
  const company = text(input.company);
  if (company && company.length > 300) return { error: FENNEC_REFUSE.companyLong };
  const typed = text(input.email);
  if (typed && !isEmail(typed)) return { error: FENNEC_REFUSE.email };
  const note = text(input.note);
  if (note && note.length > OWN_LINE_MAX) return { error: FENNEC_REFUSE.ownLine };

  const request: GrowthLeadRequest = {
    mentionId: m.id,
    itemUrl: m.itemUrl,
    mentionUrl: m.url,
    source: m.source,
    name,
    handle: m.handle,
    profileUrl: m.profileUrl,
    company,
    email: typed ? normalizeEmail(typed) : null,
    words: m.words,
    staffEmail: by.email,
    leadSource: (await getListeningSettings(db)).fennecLeadSource || null,
    note,
  };
  const asked = await askFennec(leadFromMention, request);
  if (!asked.ok) return { error: asked.why === "off" ? FENNEC_COPY.alone : FENNEC_REFUSE.lead(troubleWords(asked.why, asked.status)) };
  const lead = asked.data;
  // Fennec answers created false both for the same mention asked again and for a typed address that joined an open
  // lead: told apart by what the mention held before.
  const joinedIf = (held: boolean) => !lead.created && !held;
  const held = await keep(db, by, id, { kind: "lead", lead_id: lead.leadId, contact_id: lead.contactId, url: lead.url, by: by.id, at: now.toISOString() }, (f) => f.kind === "lead", {
    action: "inbox.lead_made",
    created: lead.created,
    meta: (h): Record<string, boolean> => (joinedIf(h) ? { joined: true } : {}),
  });
  if (via === "tool") await markToolLead(db, lead.contactId, request.email, now);
  return { leadId: lead.leadId, url: lead.url, created: lead.created, joined: joinedIf(held) };
}

/**
 * A lead a tool made carries details a tool wrote, and its contact comes back by the mirror: marked as a tool's own,
 * so a live ad audience holds that person for a person's look instead of sending them at its next sync. One not
 * mirrored yet is made now, marked, and the mirror fills in the rest without touching the mark.
 */
async function markToolLead(db: Db, fennecId: string, email: string | null, now: Date): Promise<void> {
  const marked = await db
    .update(contacts)
    .set({ changedByTool: true, detailsByToolAt: now })
    .where(or(eq(contacts.fennecContactId, fennecId), ...(email ? [eq(contacts.normalizedEmail, email)] : [])))
    .returning({ id: contacts.id });
  if (marked.length || !email) return;
  await db.transaction(async (tx) => {
    const made = await tx
      .insert(contacts)
      .values({ id: newId("con"), email, normalizedEmail: email, source: "fennec", sourceDetail: fennecId, fennecContactId: fennecId, managedBy: "fennec", changedByTool: true, madeByTool: true, detailsByToolAt: now })
      .onConflictDoNothing()
      .returning({ id: contacts.id });
    // An erased person's noes, kept at the address, come back with a contact made again for it.
    if (made[0]) await keepNoesOnNewContacts(tx, [{ id: made[0].id, email }]);
  });
}

/** A contact Growth mirrors from Fennec, by Growth's id (list_contacts) or Fennec's own; null when it is not one. */
async function mirrored(dbx: DbOrTx, contactId: string) {
  const [c] = await dbx
    .select({ id: contacts.id, fennecId: contacts.fennecContactId, email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName, record: contacts.fennecRecord })
    .from(contacts)
    .where(
      and(
        or(eq(contacts.id, contactId), eq(contacts.fennecContactId, contactId)),
        eq(contacts.managedBy, "fennec"),
        isNotNull(contacts.fennecContactId),
        isNull(contacts.archivedAt),
        isNull(contacts.fennecGoneAt),
      ),
    )
    .limit(1);
  return c && c.fennecId ? { ...c, fennecId: c.fennecId } : null;
}

/** What was written is cut to leave room for the rest within Fennec's limit. */
function noteBody(m: NonNullable<Awaited<ReturnType<typeof mentionFor>>>, own: string | null, by: User): string {
  const head = own ? `${own}\n\n` : "";
  const said = (words: string) => (words ? `${m.who} wrote on ${m.source}: "${words}"` : `${m.who} wrote on ${m.source}.`);
  const tailOf = (url: string | null) => `\n\n${url ? `On ${m.source}: ${url}\n\n` : ""}Heard in ${HEAD.name}, noted by ${by.name}.`;
  // Never a note past Fennec's limit: the item's own link, which Fennec adds, leads to the mention.
  const tail = head.length + said("").length + tailOf(m.url).length <= GROWTH_MENTION_WORDS_MAX ? tailOf(m.url) : tailOf(null);
  // Quoted words add `: "` and `"` where the bare sentence has `.`: three characters more than said("").
  const room = GROWTH_MENTION_WORDS_MAX - head.length - tail.length - said("").length - 3;
  const words = room <= 1 ? "" : m.words.length > room ? `${m.words.slice(0, room - 1)}…` : m.words;
  return `${head}${said(words)}${tail}`;
}

export async function noteItemOnContact(db: Db, by: User, id: string, contactId: unknown, note?: unknown, now: Date = new Date()): Promise<Refused | NoteMade> {
  if (!fennecLinked()) return { error: FENNEC_COPY.alone };
  const own = text(note);
  if (own && own.length > OWN_LINE_MAX) return { error: FENNEC_REFUSE.ownLine };
  const m = await mentionFor(db, id, now);
  if (!m) return { error: INBOX_REFUSE.notFound };
  const contact = typeof contactId === "string" && contactId.trim() ? await mirrored(db, contactId.trim()) : null;
  if (!contact) return { error: FENNEC_REFUSE.contact };
  const name = contactName(contact);
  const url = webHref(contact.record?.url) ?? `${fennecPeer()!.origin}/contacts/${encodeURIComponent(contact.fennecId)}`;

  const request: GrowthNoteRequest = { mentionId: m.id, contactId: contact.fennecId, body: noteBody(m, own, by), itemUrl: m.itemUrl, source: m.source, staffEmail: by.email };
  const asked = await askFennec(contactNote, request);
  if (!asked.ok) {
    if (asked.why === "off") return { error: FENNEC_COPY.alone };
    return { error: asked.status === 404 ? FENNEC_REFUSE.contactGone : FENNEC_REFUSE.note(troubleWords(asked.why, asked.status)) };
  }
  await keep(db, by, id, { kind: "note", contact_id: contact.fennecId, url, by: by.id, at: now.toISOString() }, (f) => f.kind === "note" && f.contact_id === contact.fennecId, { action: "inbox.contact_noted", created: asked.data.created });
  return { activityId: asked.data.activityId, contactId: contact.fennecId, name, url, created: asked.data.created };
}

export async function fennecContactChoices(dbx: DbOrTx, q: string): Promise<Array<{ value: string; label: string; detail?: string }>> {
  const found = await listContacts(dbx, { filter: { origin: "fennec", q: q.trim() || undefined }, sort: "email", limit: 20, count: false });
  if ("error" in found) return [];
  return found.rows.map((c) => ({ value: c.id, label: contactName(c), ...(c.company ? { detail: c.company } : {}) }));
}

export async function fennecMade(dbx: DbOrTx, made: readonly MentionFennec[]): Promise<Array<{ kind: "lead" | "note"; url: string; name: string | null }>> {
  const ids = made.filter((f) => f.kind === "note").map((f) => f.contact_id);
  const rows = ids.length
    ? await dbx.select({ id: contacts.fennecContactId, email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName }).from(contacts).where(inArray(contacts.fennecContactId, ids))
    : [];
  const names = new Map(rows.map((c) => [c.id ?? "", contactName(c)]));
  return made.map((f) => ({ kind: f.kind, url: f.url, name: f.kind === "note" ? (names.get(f.contact_id) ?? null) : null }));
}
