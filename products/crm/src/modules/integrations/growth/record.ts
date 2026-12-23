import { and, eq, inArray } from "drizzle-orm";
import type { FennecRecordResponse } from "@codefox/shared/contracts/growth-fennec.ts";
import { marketingOfRecord as recordInMarketing, sequenceStop } from "@codefox/shared/suite/growth-messages.ts";
import { newId } from "@/common/ids";
import type { Db } from "@/db/client";
import { companies, contacts, deals } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { MARKETING_WORDS, READ_TIMEOUT_MS, WRITE_TIMEOUT_MS, ask, emailOf, peer, refuse } from "./person";

/**
 * Read as the page opens and never kept. Swift decides what the asker may open there; nothing here is an
 * amount of money.
 */
export type MarketingSubject = { dealId: string } | { companyId: string };
export type RecordMarketingView = { state: "off" } | { state: "silent" } | ({ state: "answered" } & FennecRecordResponse);

const recordOf = (subject: MarketingSubject) => ("dealId" in subject ? { kind: "deal" as const, id: subject.dealId } : { kind: "company" as const, id: subject.companyId });

async function recordExists(db: Db, record: { kind: "deal" | "company"; id: string }): Promise<boolean> {
  const [row] = record.kind === "deal" ? await db.select({ id: deals.id }).from(deals).where(eq(deals.id, record.id)).limit(1) : await db.select({ id: companies.id }).from(companies).where(eq(companies.id, record.id)).limit(1);
  return Boolean(row);
}

export async function marketingOfRecord(db: Db, input: { subject: MarketingSubject; userId: string }): Promise<RecordMarketingView> {
  const to = peer();
  if (!to) return { state: "off" };
  const actorEmail = await emailOf(db, input.userId);
  if (!actorEmail) return { state: "silent" };
  const answer = await ask(to, recordInMarketing, { ...recordOf(input.subject), actorEmail }, READ_TIMEOUT_MS);
  return answer ? { state: "answered", ...answer } : { state: "silent" };
}

/**
 * A deal is one stop by its id: Swift knows who is on it. A company is one stop for each person Swift
 * names as still in a sequence, and only those Fennec files under that company.
 */
export async function stopRecordOutreach(db: Db, input: { subject: MarketingSubject; userId: string }, now: Date = new Date()): Promise<{ ok: true; words: string } | { ok: false; reason: string; words: string }> {
  const to = peer();
  if (!to) return refuse("not_linked", MARKETING_WORDS.off);
  const record = recordOf(input.subject);
  const actorEmail = await emailOf(db, input.userId);
  if (!actorEmail || !(await recordExists(db, record))) return refuse("gone", MARKETING_WORDS.recordGone);
  const stop = (who: { contactId: string | null; dealId: string | null }) =>
    ask(to, sequenceStop, { key: newId("stp"), ...who, reason: "Stopped in Fennec", at: now.toISOString(), actorEmail }, WRITE_TIMEOUT_MS);
  let receipts: Array<{ replay: boolean } | null>;
  if (record.kind === "deal") {
    receipts = [await stop({ contactId: null, dealId: record.id })];
  } else {
    const view = await ask(to, recordInMarketing, { ...record, actorEmail }, READ_TIMEOUT_MS);
    if (!view) return refuse("no_answer", MARKETING_WORDS.silent);
    const going = view.known ? [...new Set(view.outreach.filter((line) => line.live).map((line) => line.contactId))] : [];
    const theirs = going.length ? await db.select({ id: contacts.id }).from(contacts).where(and(inArray(contacts.id, going), eq(contacts.companyId, record.id))) : [];
    receipts = await Promise.all(theirs.map((person) => stop({ contactId: person.id, dealId: null })));
  }
  const stopped = receipts.some((receipt) => receipt && !receipt.replay);
  // Written before a missing answer is reported: some of a company's people may be stopped while another's
  // was not.
  if (stopped) await writeAudit(db, { actorUserId: input.userId, action: `${record.kind}.outreach_stopped`, entityType: record.kind, entityId: record.id });
  if (receipts.includes(null)) return refuse("no_answer", MARKETING_WORDS.silent);
  if (!stopped) return { ok: true, words: MARKETING_WORDS.noneGoing };
  return { ok: true, words: MARKETING_WORDS.stopped };
}
