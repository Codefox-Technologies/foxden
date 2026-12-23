import {
  GROWTH_COMPANIES_MAX_PAGE,
  GROWTH_CONTACTS_MAX_PAGE,
  GROWTH_DEALS_MAX_PAGE,
  GROWTH_TIMELINE_KINDS,
  growthAllowEmailRequestSchema,
  growthCompaniesRequestSchema,
  growthContactsRequestSchema,
  growthDealsRequestSchema,
  growthLeadRequestSchema,
  growthNoteRequestSchema,
  growthPersonLeadRequestSchema,
  growthTimelineBatchSchema,
  growthUnsubscribeRequestSchema,
  type GrowthCompany,
  type GrowthContact,
  type GrowthDeal,
  type GrowthHandedSequence,
  type GrowthLeadStage,
  type GrowthPipeline,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { companiesChanged, contactAllowEmail, contactNote, contactRefuseEmail, contactsChanged, dealsChanged, leadFromMention, leadFromPerson, sequencesHandOver, sequencesRead, timelineTell } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { env, PRACTICE_FENNEC_ORIGIN } from "@/lib/config/env";
import { practiceDoor, type PracticeAnswer } from "@/lib/practice-door";

/**
 * Answered inside Growth's own process: no key, no network, no DNS. Every message is read through the same schemas
 * Growth reads a real answer with. A box with a real link refuses the switch (`lib/config/env.ts`).
 */

/**
 * Taken from the runtime, never imported: the link's client is reached from modules a page's browser code also
 * imports, and a bundler refuses `node:fs` there.
 */
const fs = () => process.getBuiltinModule("node:fs");
const join = (...parts: string[]) => process.getBuiltinModule("node:path").join(...parts);

export interface PracticeBook {
  contacts: GrowthContact[];
  deals: GrowthDeal[];
  companies: GrowthCompany[];
  pipelines: GrowthPipeline[];
  leadStages: GrowthLeadStage[];
  defaultCurrency: string;
  timeZone: string;
  sequences: GrowthHandedSequence[];
  handedAt: string | null;
  leads: Record<string, { leadId: string; contactId: string; url: string }>;
  notes: Record<string, string>;
  stops: Record<string, string>;
  batches: string[];
}

export const emptyBook = (): PracticeBook => ({ contacts: [], deals: [], companies: [], pipelines: [], leadStages: [], defaultCurrency: "USD", timeZone: "UTC", sequences: [], handedAt: null, leads: {}, notes: {}, stops: {}, batches: [] });

const bookFile = (dir: string) => join(dir, "book.json");

export function readPracticeBook(dir: string): PracticeBook {
  if (!fs().existsSync(bookFile(dir))) return emptyBook();
  return { ...emptyBook(), ...(JSON.parse(fs().readFileSync(bookFile(dir), "utf8")) as Partial<PracticeBook>) };
}

/** Written beside itself and moved into place: whole or not at all. */
export function writePracticeBook(dir: string, book: PracticeBook): void {
  fs().mkdirSync(dir, { recursive: true });
  const part = `${bookFile(dir)}.${process.pid}.part`;
  fs().writeFileSync(part, JSON.stringify(book));
  fs().renameSync(part, bookFile(dir));
}

/** An address nothing answers. */
export const practiceUrl = (kind: "contacts" | "deals" | "companies" | "leads", id: string): string => `${PRACTICE_FENNEC_ORIGIN}/${kind}/${encodeURIComponent(id)}`;

type Keyed = { id: string; updatedAt: string };

function pageOf<T extends Keyed>(all: readonly T[], cursorIn: string | null | undefined, limit: number): { rows: T[]; next: string | null; more: boolean } {
  const from = cursorIn ? Buffer.from(cursorIn, "base64url").toString("utf8").split("|") : null;
  const after = (r: T) => !from || r.updatedAt > from[0]! || (r.updatedAt === from[0] && r.id > from[1]!);
  const sorted = all.filter(after).sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? -1 : 1) : a.updatedAt < b.updatedAt ? -1 : 1));
  const rows = sorted.slice(0, limit);
  const last = rows.at(-1);
  return { rows, next: last ? Buffer.from(`${last.updatedAt}|${last.id}`).toString("base64url") : (cursorIn ?? null), more: sorted.length > limit };
}

export function practiceAnswer(dir: string, message: string, body: unknown, now: Date = new Date()): PracticeAnswer {
  const book = readPracticeBook(dir);
  const at = now.toISOString();
  const clock = { horizon: at, asOf: at };
  const bad = { status: 400, body: { error: "invalid_body" } };
  switch (message) {
    case contactsChanged.name: {
      const r = growthContactsRequestSchema.safeParse(body);
      if (!r.success) return bad;
      const kinds = { timelineKinds: [...GROWTH_TIMELINE_KINDS] };
      if (r.data.ids?.length) return { status: 200, body: { contacts: book.contacts.filter((c) => r.data.ids!.includes(c.id)), next: r.data.cursor ?? null, more: false, ...clock, ...kinds } };
      const p = pageOf(book.contacts, r.data.cursor, Math.min(r.data.limit ?? GROWTH_CONTACTS_MAX_PAGE, GROWTH_CONTACTS_MAX_PAGE));
      return { status: 200, body: { contacts: p.rows, next: p.next, more: p.more, ...clock, ...kinds } };
    }
    case dealsChanged.name: {
      const r = growthDealsRequestSchema.safeParse(body);
      if (!r.success) return bad;
      const tail = { ...clock, defaultCurrency: book.defaultCurrency, timeZone: book.timeZone, pipelines: book.pipelines, leadStages: book.leadStages };
      if (r.data.ids?.length) return { status: 200, body: { deals: book.deals.filter((d) => r.data.ids!.includes(d.id)), next: r.data.cursor ?? null, more: false, ...tail } };
      const p = pageOf(book.deals, r.data.cursor, Math.min(r.data.limit ?? 200, GROWTH_DEALS_MAX_PAGE));
      return { status: 200, body: { deals: p.rows, next: p.next, more: p.more, ...tail } };
    }
    case companiesChanged.name: {
      const r = growthCompaniesRequestSchema.safeParse(body);
      if (!r.success) return bad;
      if (r.data.ids?.length) return { status: 200, body: { companies: book.companies.filter((c) => r.data.ids!.includes(c.id)), next: r.data.cursor ?? null, more: false, ...clock } };
      const p = pageOf(book.companies, r.data.cursor, Math.min(r.data.limit ?? 200, GROWTH_COMPANIES_MAX_PAGE));
      return { status: 200, body: { companies: p.rows, next: p.next, more: p.more, ...clock } };
    }
    case contactRefuseEmail.name: {
      const r = growthUnsubscribeRequestSchema.safeParse(body);
      if (!r.success) return bad;
      const found = book.contacts.find((c) => (r.data.contactId && c.id === r.data.contactId) || (r.data.email && c.email.toLowerCase() === r.data.email));
      if (!found) return { status: 200, body: { found: false, contactId: null, unsubscribedAt: null, changed: false } };
      const changed = !found.unsubscribedAt;
      if (changed) Object.assign(found, { unsubscribedAt: at, updatedAt: at });
      const had = book.stops[found.id];
      if (changed || (had && had < r.data.at)) book.stops[found.id] = r.data.at;
      writePracticeBook(dir, book);
      return { status: 200, body: { found: true, contactId: found.id, unsubscribedAt: found.unsubscribedAt, changed } };
    }
    case contactAllowEmail.name: {
      const r = growthAllowEmailRequestSchema.safeParse(body);
      if (!r.success) return bad;
      const found = book.contacts.find((c) => c.email.toLowerCase() === r.data.email);
      if (!found) return { status: 200, body: { state: "nobody" } };
      if (!found.unsubscribedAt) return { status: 200, body: { state: "allowed" } };
      const stop = book.stops[found.id];
      if (!stop || stop > r.data.at) return { status: 200, body: { state: "kept" } };
      Object.assign(found, { unsubscribedAt: null, updatedAt: at });
      delete book.stops[found.id];
      writePracticeBook(dir, book);
      return { status: 200, body: { state: "allowed" } };
    }
    case timelineTell.name: {
      const r = growthTimelineBatchSchema.safeParse(body);
      if (!r.success) return bad;
      const replay = book.batches.includes(r.data.batchId);
      if (!replay) {
        fs().mkdirSync(dir, { recursive: true });
        fs().appendFileSync(join(dir, "timeline.jsonl"), `${JSON.stringify({ at, ...r.data })}\n`);
        book.batches = [...book.batches, r.data.batchId].slice(-500);
        writePracticeBook(dir, book);
      }
      return { status: 202, body: { accepted: true, replay } };
    }
    case leadFromMention.name: {
      const r = growthLeadRequestSchema.safeParse(body);
      if (!r.success) return bad;
      const had = book.leads[r.data.mentionId];
      if (had) return { status: 200, body: { ...had, created: false } };
      const n = Object.keys(book.leads).length + 1;
      const known = r.data.email ? book.contacts.find((c) => c.email.toLowerCase() === r.data.email!.toLowerCase()) : undefined;
      const made = { leadId: `lead_practice_${n}`, contactId: known?.id ?? `con_practice_${n}`, url: practiceUrl("leads", `lead_practice_${n}`) };
      book.leads[r.data.mentionId] = made;
      writePracticeBook(dir, book);
      return { status: 200, body: { ...made, created: true } };
    }
    case leadFromPerson.name: {
      const r = growthPersonLeadRequestSchema.safeParse(body);
      if (!r.success) return bad;
      const p = r.data;
      const known = book.contacts.find((c) => c.email.toLowerCase() === p.email);
      const key = `person:${known?.id ?? p.personId}`;
      const had = book.leads[key];
      if (had) return { status: 200, body: { ...had, created: false } };
      const n = Object.keys(book.leads).length + 1;
      const made = { leadId: `lead_practice_${n}`, contactId: known?.id ?? `con_practice_${n}`, url: practiceUrl("leads", `lead_practice_${n}`) };
      if (!known) {
        book.contacts.push({
          id: made.contactId, email: p.email, firstName: p.firstName, lastName: p.lastName, company: p.company, jobTitle: null, leadSource: null,
          unsubscribedAt: p.doNotMail ? at : null, archivedAt: null, updatedAt: at, url: practiceUrl("contacts", made.contactId),
        });
      } else if (p.doNotMail && !known.unsubscribedAt) Object.assign(known, { unsubscribedAt: at, updatedAt: at });
      book.leads[`person:${made.contactId}`] = made;
      writePracticeBook(dir, book);
      return { status: 200, body: { ...made, created: true } };
    }
    case contactNote.name: {
      const r = growthNoteRequestSchema.safeParse(body);
      if (!r.success) return bad;
      if (!book.contacts.some((c) => c.id === r.data.contactId)) return { status: 404, body: { error: "contact_not_found" } };
      const key = `${r.data.mentionId}:${r.data.contactId}`;
      if (book.notes[key]) return { status: 200, body: { activityId: book.notes[key], created: false } };
      const activityId = `act_practice_${Object.keys(book.notes).length + 1}`;
      book.notes[key] = activityId;
      writePracticeBook(dir, book);
      return { status: 200, body: { activityId, created: true } };
    }
    case sequencesRead.name:
      return { status: 200, body: { handedAt: book.handedAt, sequences: book.sequences } };
    case sequencesHandOver.name: {
      if (book.handedAt) return { status: 200, body: { ok: true, replay: true, handedAt: book.handedAt, sequences: book.sequences } };
      book.handedAt = at;
      writePracticeBook(dir, book);
      return { status: 200, body: { ok: true, replay: false, handedAt: at, sequences: book.sequences } };
    }
    default:
      return { status: 404, body: { error: "unknown_message" } };
  }
}

export const practiceFennecFetch = (dir: string): typeof fetch => practiceDoor(PRACTICE_FENNEC_ORIGIN, "Fennec", (message, data) => practiceAnswer(dir, message, data));

export function practiceFetch(): typeof fetch | null {
  const dir = env().FENNEC_FAKE_DIR;
  return dir ? practiceFennecFetch(dir) : null;
}
