import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  GROWTH_CONTACTS_MAX_IDS,
  GROWTH_CONTACTS_MAX_PAGE,
  type GrowthContact,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { isEmail, normalizeEmail } from "@/lib/audience/email";
import { writeAudit } from "@/lib/audit/write";
import { tellManagers } from "@/lib/notifications/tell";
import type { Db, Tx } from "@/lib/db/client";
import { contacts, fennecLink, type FennecRecord } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { askFennec, type FennecTrouble } from "./client";
import { contactsChanged } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { mirrorChanged, recordMoved, type FennecMirrorChange } from "./hooks";
import { FENNEC_FRESH_MS, isFresh, linked, linkState, type LinkState } from "./state";
import { FENNEC_ACTIONS, goneNotice, TROUBLE_COPY } from "./words";
import { keepNoesOnNewContacts } from "@/lib/audience/erased-noes";

/**
 * Fennec owns a mirrored contact's name, address, company and archive; Growth keeps the tags,
 * attributes, topics and consent. A contact Growth had already is adopted by address, never duplicated.
 * Being mirrored subscribes nobody.
 * Fennec's unsubscribe puts the address on the do-not-mail list with reason `fennec`, unless it is there
 * for a reason of Growth's own; cleared in Fennec, only a `fennec` row comes off.
 * Each page is applied and the cursor moved in one transaction on the locked state row, so two readers
 * at once never apply the same page twice, and a stopped read goes on from the last page.
 * A cursor never says that a contact was deleted, so a daily full read asks about those it did not find.
 * Fennec's answer cannot tell an erase from an address taken away, so Growth never erases on its own:
 * they are archived, marked (`fennec_gone_at`), and the managers told.
 */

/** Fennec caps it there too. */
const PAGE = GROWTH_CONTACTS_MAX_PAGE;
export const FULL_READ_EVERY_MS = 24 * 60 * 60 * 1000;

export interface Summary {
  read: number;
  added: number;
  adopted: number;
  updated: number;
  /** Fennec sent no address Growth can use. */
  skipped: number;
  /** Fennec moved a contact to an address another contact holds here. */
  conflicts: number;
  /** Archived, and marked, because Fennec no longer has them. */
  vanished: number;
}

/**
 * Only the facts this Fennec sent: an older Fennec's page leaves the record as it was, so nothing reads
 * as changed.
 */
function outreachFacts(f: GrowthContact): Partial<FennecRecord> {
  const keys = ["country", "phoneCountry", "hasPhone", "doNotCall", "linkedinUrl", "emailStatus", "ownerEmail", "leadId", "inbound"] as const;
  return Object.fromEntries(keys.filter((k) => f[k] !== undefined).map((k) => [k, f[k]])) as Partial<FennecRecord>;
}

const zero = (): Summary => ({ read: 0, added: 0, adopted: 0, updated: 0, skipped: 0, conflicts: 0, vanished: 0 });
const add = (a: Summary, b: Summary): Summary => ({
  read: a.read + b.read,
  added: a.added + b.added,
  adopted: a.adopted + b.adopted,
  updated: a.updated + b.updated,
  skipped: a.skipped + b.skipped,
  conflicts: a.conflicts + b.conflicts,
  vanished: a.vanished + b.vanished,
});

/** In the caller's transaction, which holds the state row. */
export async function applyContacts(tx: Tx, list: readonly GrowthContact[], now: Date): Promise<Summary> {
  const sum = zero();
  if (list.length === 0) return sum;
  sum.read = list.length;
  type Row = Pick<typeof contacts.$inferSelect, "id" | "normalizedEmail" | "archivedAt" | "fennecRecord" | "firstName" | "lastName" | "company">;
  const pick = (r: typeof contacts.$inferSelect): Row => ({ id: r.id, normalizedEmail: r.normalizedEmail, archivedAt: r.archivedAt, fennecRecord: r.fennecRecord, firstName: r.firstName, lastName: r.lastName, company: r.company });
  const byFennec = new Map(
    (await tx.select().from(contacts).where(inArray(contacts.fennecContactId, list.map((c) => c.id))).for("update")).map((r) => [r.fennecContactId!, pick(r)]),
  );
  const addresses = [...new Set(list.filter((c) => isEmail(c.email)).map((c) => normalizeEmail(c.email)))];
  const byEmail = new Map<string, Row>(
    addresses.length ? (await tx.select().from(contacts).where(inArray(contacts.normalizedEmail, addresses)).for("update")).map((r) => [r.normalizedEmail, pick(r)]) : [],
  );
  const flagged: string[] = [];
  const cleared: string[] = [];
  const seen: string[] = [];
  const newlyArchived: Array<{ id: string; normalizedEmail: string }> = [];
  const changes: FennecMirrorChange[] = [];
  /** Addresses Fennec holds from this read on, mailable there. */
  const newThere: string[] = [];

  for (const f of list) {
    const known = byFennec.get(f.id) ?? null;
    // An older picture of a contact than the one Growth holds (a full read's page after a later change came
    // in by the cursor) changes nothing: Fennec's clock of the change decides.
    if (known?.fennecRecord && f.updatedAt < known.fennecRecord.updatedAt) {
      seen.push(known.id);
      continue;
    }
    if (!isEmail(f.email)) {
      sum.skipped++;
      if (known) seen.push(known.id);
      continue;
    }
    const email = normalizeEmail(f.email);
    const record: FennecRecord = { url: f.url, jobTitle: f.jobTitle, leadSource: f.leadSource, unsubscribedAt: f.unsubscribedAt, updatedAt: f.updatedAt, fieldsByToolAt: f.fieldsByToolAt ?? null, ...outreachFacts(f) };
    const adopt = known ? null : (byEmail.get(email) ?? null);
    const row = known ?? adopt;
    // What Fennec owns. An address another contact here already holds is left as it was, and counted.
    const holder = byEmail.get(email);
    const addressTaken = Boolean(row && holder && holder.id !== row.id);
    const owned = {
      ...(addressTaken ? {} : { email: f.email.trim(), normalizedEmail: email }),
      firstName: f.firstName,
      lastName: f.lastName,
      company: f.company,
      archivedAt: f.archivedAt ? (row?.archivedAt ?? now) : null,
    };
    // The stage of their newest lead; an older Fennec sends none.
    const mirror = {
      fennecContactId: f.id,
      managedBy: "fennec" as const,
      fennecRecord: record,
      fennecSeenAt: now,
      fennecGoneAt: null,
      fennecLeadStage: f.leadStage ?? null,
      // A Fennec that predates companies says nothing, and what Growth holds stays.
      ...(f.companyId !== undefined ? { fennecCompanyId: f.companyId } : {}),
      updatedAt: now,
    };
    // An assistant's write through Fennec's MCP rail is marked as a Growth tool's own write is, so a live ad
    // audience holds it for a person's look. A person's write in Fennec (or a Fennec too old to say) carries
    // no mark and is never held.
    const viaTool = f.byToolAt != null;
    const detailsChanged = row !== null && ((!addressTaken && row.normalizedEmail !== email) || (row.firstName ?? null) !== f.firstName || (row.lastName ?? null) !== f.lastName);
    // The rail's change of what else a segment reads marks a contact by changed_by_tool alone. Read as the
    // rail's only when Fennec's stamp moved past the one last read and a field changed, so a person's later
    // edit is never taken for an assistant's.
    const fieldsMoved = f.fieldsByToolAt != null && f.fieldsByToolAt !== (row?.fennecRecord?.fieldsByToolAt ?? null);
    const fieldsChanged = row !== null && ((row.company ?? null) !== f.company || (row.fennecRecord?.jobTitle ?? null) !== f.jobTitle || (row.fennecRecord?.leadSource ?? null) !== f.leadSource || (row.archivedAt !== null && !f.archivedAt));
    const marks = row
      ? { ...(viaTool && detailsChanged ? { changedByTool: true, detailsByToolAt: now } : {}), ...(fieldsMoved && fieldsChanged ? { changedByTool: true } : {}) }
      : viaTool || f.madeByTool || fieldsMoved ? { changedByTool: true, madeByTool: f.madeByTool === true } : {};
    const id = row?.id ?? newId("con");
    try {
      await tx.transaction(async (sp) => {
        if (row) await sp.update(contacts).set({ ...owned, ...mirror, ...marks }).where(eq(contacts.id, id));
        else {
          await sp.insert(contacts).values({ id, email: f.email.trim(), normalizedEmail: email, ...owned, source: "fennec", sourceDetail: f.id, ...mirror, ...marks });
          // An erased person's noes, kept at the address, come back with it.
          await keepNoesOnNewContacts(sp, [{ id, email }]);
        }
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Another contact took the address or the id in between: the next read finds it and adopts it.
      sum.conflicts++;
      continue;
    }
    if (addressTaken) sum.conflicts++;
    if (adopt) sum.adopted++;
    else if (row) sum.updated++;
    else sum.added++;
    const kept = addressTaken ? row!.normalizedEmail : email;
    // Archived in Fennec just now: what already carries their words (a scheduled post) is taken down too.
    if (row && !row.archivedAt && owned.archivedAt) newlyArchived.push({ id, normalizedEmail: kept });
    // For the areas that act on it (`./hooks.ts`): new to the mirror, Fennec's picture moved, or archived or
    // back.
    const before = row?.fennecRecord ?? null;
    if (!row || recordMoved(before, record) || Boolean(row.archivedAt) !== Boolean(owned.archivedAt)) changes.push({ contactId: id, normalizedEmail: kept, before, after: record, archived: Boolean(owned.archivedAt), gone: false });
    if (row && row.normalizedEmail !== kept) byEmail.delete(row.normalizedEmail);
    byEmail.set(kept, { id, normalizedEmail: kept, archivedAt: owned.archivedAt, fennecRecord: record, firstName: f.firstName, lastName: f.lastName, company: f.company });
    (f.unsubscribedAt ? flagged : cleared).push(kept);
    if (!f.unsubscribedAt && !addressTaken && (!known || known.normalizedEmail !== email)) newThere.push(kept);
  }

  if (newlyArchived.length) {
    const { contactReach } = await import("@/lib/feedback/withdrawn");
    for (const c of newlyArchived) await contactReach(tx, c, now, "archive");
  }
  const list_ = (values: readonly string[]) => sql`ARRAY[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::text[]`;
  if (seen.length) await tx.update(contacts).set({ fennecSeenAt: now }).where(inArray(contacts.id, seen));
  if (flagged.length) {
    // Only where the address is not on the list already: whatever is there keeps its reason, so a Fennec
    // user clearing the flag lifts only what Fennec set, never the reader's own choice. What Fennec made of
    // an earlier lift stays with the row, unless it said it held nothing: then this is a stop from since.
    await tx.execute(sql`
      INSERT INTO suppressions (normalized_email, reason, source)
      SELECT a, 'fennec', 'fennec' FROM unnest(${list_(flagged)}) AS a
      ON CONFLICT (normalized_email) DO UPDATE SET
        reason = 'fennec', source = 'fennec', note = NULL, created_at = now(), created_by = NULL, removed_at = NULL, removed_by = NULL,
        fennec_lift_of = CASE WHEN suppressions.fennec_lift_answer IN ('allowed', 'nobody') THEN NULL ELSE suppressions.fennec_lift_of END,
        fennec_lift_answer = CASE WHEN suppressions.fennec_lift_answer IN ('allowed', 'nobody') THEN NULL ELSE suppressions.fennec_lift_answer END
      WHERE suppressions.removed_at IS NOT NULL`);
    // Fennec took one back, and holds a stop again: this one is from since.
    await tx.execute(sql`
      UPDATE suppressions SET fennec_lift_of = NULL, fennec_lift_at = NULL, fennec_lift_by = NULL, fennec_lift_answer = NULL
      WHERE reason = 'fennec' AND removed_at IS NULL AND fennec_lift_answer = 'allowed' AND normalized_email = ANY(${list_(flagged)})`);
  }
  if (cleared.length) {
    // Fennec cleared it because a manager here took the address off: that manager took it off. Else Fennec
    // did, and nobody here.
    await tx.execute(sql`
      UPDATE suppressions SET removed_at = now(),
        removed_by = CASE WHEN fennec_lift_answer = 'allowed' THEN (SELECT u.id FROM users u WHERE u.email = fennec_lift_by) END,
        fennec_lift_of = NULL, fennec_lift_at = NULL, fennec_lift_by = NULL, fennec_lift_answer = NULL
      WHERE reason = 'fennec' AND removed_at IS NULL AND normalized_email = ANY(${list_(cleared)})`);
  }
  if (newThere.length) {
    // Fennec was told of this address before it had anyone by it ("nobody here"), and now it has: told again
    // (`reportToFennec`), so it never mails someone who left everything here.
    await tx.execute(sql`
      UPDATE suppressions SET fennec_told_at = NULL
      WHERE removed_at IS NULL AND fennec_told_at IS NOT NULL AND normalized_email = ANY(${list_(newThere)})`);
  }
  await mirrorChanged(tx, changes, now);
  return sum;
}

export type ReadOutcome =
  | { state: "off" }
  | { state: "trouble"; why: Exclude<FennecTrouble, "off">; summary: Summary; fresh: boolean }
  | { state: "done" | "more"; summary: Summary; fresh: boolean };

export interface ReadOptions {
  /** A page is 500 contacts. */
  maxPages?: number;
  /** Stop asking after this long; what was applied stays. */
  budgetMs?: number;
  /** The worker goes on with the daily full read when the incremental read is done; a send's read does not. */
  fullRead?: boolean;
  now?: () => Date;
}

async function noteTrouble(db: Db, why: Exclude<FennecTrouble, "off">, now: Date): Promise<void> {
  await db.update(fennecLink).set({ error: TROUBLE_COPY[why], errorAt: now, updatedAt: now }).where(eq(fennecLink.id, 1));
}

/**
 * `done` reached the end, `more` stopped at its budget with more to read, `trouble` stopped where Fennec
 * did not answer. `fresh` says whether a send may now go on what Growth holds.
 */
export async function readFennec(db: Db, opts: ReadOptions = {}): Promise<ReadOutcome> {
  if (!linked()) return { state: "off" };
  const now = opts.now ?? (() => new Date());
  const pages = { left: opts.maxPages ?? 40 };
  const until = Date.now() + (opts.budgetMs ?? Number.POSITIVE_INFINITY);
  await linkState(db);
  await db.update(fennecLink).set({ linkedSince: now() }).where(and(eq(fennecLink.id, 1), isNull(fennecLink.linkedSince)));
  let summary = zero();

  for (;;) {
    if (pages.left <= 0 || Date.now() > until) return { state: "more", summary, fresh: isFresh(await linkState(db), now()) };
    const state = await linkState(db);
    const first = state.firstReadAt === null;
    const from = first ? state.fullCursor : state.cursor;
    pages.left--;
    const asked = await askFennec(contactsChanged, { cursor: from, limit: PAGE });
    if (!asked.ok) {
      if (asked.why === "off") return { state: "off" };
      await noteTrouble(db, asked.why, now());
      return { state: "trouble", why: asked.why, summary, fresh: isFresh(await linkState(db), now()) };
    }
    const page = asked.data;
    const applied = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(fennecLink).where(eq(fennecLink.id, 1)).for("update");
      if (!locked || (locked.firstReadAt === null) !== first || (first ? locked.fullCursor : locked.cursor) !== from) return null;
      const at = now();
      const done = await applyContacts(tx, page.contacts, at);
      const set: Partial<LinkState> = { answeredAt: at, horizon: new Date(page.horizon), error: null, errorAt: null, updatedAt: at };
      if (first) {
        set.fullCursor = page.next;
        if (!locked.fullStartedAt) set.fullStartedAt = at;
      } else {
        set.cursor = page.next;
      }
      if (!page.more) {
        if (first) {
          // The first read's end is where every later read starts, and it counts as the first full read.
          Object.assign(set, { firstReadAt: at, cursor: page.next, fullCursor: null, fullStartedAt: null, fullDoneAt: at });
        }
        if (Date.parse(page.asOf) - Date.parse(page.horizon) <= FENNEC_FRESH_MS) set.freshAt = at;
      }
      await tx.update(fennecLink).set(set).where(eq(fennecLink.id, 1));
      return done;
    });
    // Another reader applied this page first: read again from where it left off.
    if (applied === null) continue;
    summary = add(summary, applied);
    if (!page.more) break;
  }

  if (opts.fullRead) {
    const full = await continueFullRead(db, now, pages, until);
    summary = add(summary, full.summary);
    if (full.state === "trouble") return { state: "trouble", why: full.why ?? "unreachable", summary, fresh: isFresh(await linkState(db), now()) };
    if (full.state === "more") return { state: "more", summary, fresh: isFresh(await linkState(db), now()) };
    // Companies only once the contacts are read; a Fennec in trouble there says so as it would for the
    // contacts.
    const companies = await (await import("@/lib/scoring/companies")).readCompanies(db, now);
    if ("trouble" in companies) return { state: "trouble", why: companies.trouble === "off" ? "refused" : companies.trouble, summary, fresh: isFresh(await linkState(db), now()) };
  }
  return { state: "done", summary, fresh: isFresh(await linkState(db), now()) };
}

/** Started when the last one is a day old, from its own cursor, so it never moves the incremental one. */
async function continueFullRead(
  db: Db,
  now: () => Date,
  pages: { left: number },
  until: number,
): Promise<{ state: "done" | "more" | "trouble"; why?: Exclude<FennecTrouble, "off">; summary: Summary }> {
  let summary = zero();
  let state = await linkState(db);
  if (!state.fullStartedAt) {
    if (state.fullDoneAt && now().getTime() - state.fullDoneAt.getTime() < FULL_READ_EVERY_MS) return { state: "done", summary };
    await db.update(fennecLink).set({ fullStartedAt: now(), fullCursor: null }).where(and(eq(fennecLink.id, 1), isNull(fennecLink.fullStartedAt)));
    state = await linkState(db);
  }
  const startedAt = state.fullStartedAt!;
  for (;;) {
    if (pages.left <= 0 || Date.now() > until) return { state: "more", summary };
    state = await linkState(db);
    if (!state.fullStartedAt || state.fullStartedAt.getTime() !== startedAt.getTime()) return { state: "done", summary };
    const from = state.fullCursor;
    pages.left--;
    const asked = await askFennec(contactsChanged, { cursor: from, limit: PAGE });
    if (!asked.ok) {
      if (asked.why !== "off") await noteTrouble(db, asked.why, now());
      return { state: "trouble", why: asked.why === "off" ? "refused" : asked.why, summary };
    }
    const page = asked.data;
    const applied = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(fennecLink).where(eq(fennecLink.id, 1)).for("update");
      if (!locked?.fullStartedAt || locked.fullStartedAt.getTime() !== startedAt.getTime() || locked.fullCursor !== from) return null;
      const at = now();
      const done = await applyContacts(tx, page.contacts, at);
      await tx.update(fennecLink).set({ fullCursor: page.next, answeredAt: at, error: null, errorAt: null, updatedAt: at }).where(eq(fennecLink.id, 1));
      return done;
    });
    if (applied === null) continue;
    summary = add(summary, applied);
    if (!page.more) break;
  }
  const vanished = await reconcile(db, startedAt, now, pages, until);
  summary = add(summary, vanished.summary);
  if (vanished.state !== "done") return { ...vanished, summary };
  await db
    .update(fennecLink)
    .set({ fullStartedAt: null, fullCursor: null, fullDoneAt: now(), updatedAt: now() })
    .where(and(eq(fennecLink.id, 1), eq(fennecLink.fullStartedAt, startedAt)));
  return { state: "done", summary };
}

/**
 * Those Fennec still has are taken as it answers; the rest are archived and marked here, and the
 * managers told. Its answer does not say whether they were deleted there or lost their address.
 */
async function reconcile(
  db: Db,
  startedAt: Date,
  now: () => Date,
  pages: { left: number },
  until: number,
): Promise<{ state: "done" | "more" | "trouble"; why?: Exclude<FennecTrouble, "off">; summary: Summary }> {
  let summary = zero();
  for (;;) {
    const candidates = await db
      .select({ id: contacts.id, fennecContactId: contacts.fennecContactId })
      .from(contacts)
      // Archived ones too (Fennec archives a contact before deleting it with its lead), so each one Fennec
      // drops is marked and a person may erase it here.
      .where(and(eq(contacts.managedBy, "fennec"), isNull(contacts.fennecGoneAt), or(isNull(contacts.fennecSeenAt), lt(contacts.fennecSeenAt, startedAt))))
      .orderBy(asc(contacts.id))
      .limit(GROWTH_CONTACTS_MAX_IDS);
    const asking = candidates.filter((c) => c.fennecContactId);
    if (asking.length === 0) return { state: "done", summary };
    if (pages.left <= 0 || Date.now() > until) return { state: "more", summary };
    pages.left--;
    const asked = await askFennec(contactsChanged, { ids: asking.map((c) => c.fennecContactId!) });
    if (!asked.ok) {
      if (asked.why !== "off") await noteTrouble(db, asked.why, now());
      return { state: "trouble", why: asked.why === "off" ? "refused" : asked.why, summary };
    }
    const found = new Set(asked.data.contacts.map((c) => c.id));
    const gone = asking.filter((c) => !found.has(c.fennecContactId!)).map((c) => c.id);
    const still = asking.filter((c) => found.has(c.fennecContactId!)).map((c) => c.id);
    summary = add(
      summary,
      await db.transaction(async (tx) => {
        const at = now();
        const done = await applyContacts(tx, asked.data.contacts, at);
        // Found, whatever the answer changed: not asked about again in this read.
        if (still.length) await tx.update(contacts).set({ fennecSeenAt: at }).where(inArray(contacts.id, still));
        // Never erased on its own (an erase cannot be told from an address taken away): archived, its words no
        // longer quoted, and a person told they may erase what Growth holds about them.
        if (gone.length) {
          const marked = await tx
            .update(contacts)
            .set({ archivedAt: sql`coalesce(${contacts.archivedAt}, ${at.toISOString()}::timestamptz)`, fennecGoneAt: at, fennecSeenAt: at, updatedAt: at })
            .where(inArray(contacts.id, gone))
            .returning({ id: contacts.id, email: contacts.email, normalizedEmail: contacts.normalizedEmail, fennecRecord: contacts.fennecRecord });
          // Archived here: what already carries their words (a scheduled post) is taken down too.
          const { contactReach } = await import("@/lib/feedback/withdrawn");
          for (const c of marked) await contactReach(tx, c, at, "archive");
          await mirrorChanged(tx, marked.map((c) => ({ contactId: c.id, normalizedEmail: c.normalizedEmail, before: c.fennecRecord, after: null, archived: true, gone: true })), at);
          await writeAudit(tx, { actor: { type: "system" }, action: FENNEC_ACTIONS.archivedMissing, targetType: "contact", meta: { count: marked.length } });
          await tellManagers(tx, { topic: "trouble", tone: "warning", ...goneNotice(marked) });
        }
        return { ...done, vanished: gone.length };
      }),
    );
  }
}
