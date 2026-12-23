import { and, asc, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { formatSender } from "@codefox/shared/email/envelope.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { Refused } from "@/lib/access/manage";
import { isEmail } from "@/lib/audience/email";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { senders, sendingDomains, testSends, type DomainStatus, type ReportState, type TestSendOutcome } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { domainKey } from "./dns";
import { LIMITS, MAIL_REFUSE, senderUsesWords, UNCHECKED_RECIPIENTS } from "./words";

/**
 * Senders: who Growth's mail comes from. Adding, changing and archiving one are a manager's; anyone who can use
 * Growth reads them and sends themselves a test from one.
 */

export interface SenderRow {
  id: string;
  name: string;
  email: string;
  replyTo: string | null;
  isDefault: boolean;
  domainId: string;
  domain: string;
  domainStatus: DomainStatus;
  domainRemoved: boolean;
  archivedAt: Date | null;
  createdAt: Date;
}

export const fromLine = (s: Pick<SenderRow, "name" | "email">): string => formatSender(s.name, s.email);

const NOT_FOUND = "No sender has that id: list_senders, or Settings, Sending, names them.";

function select(dbx: DbOrTx) {
  return dbx
    .select({
      id: senders.id,
      name: senders.fromName,
      email: senders.fromEmail,
      replyTo: senders.replyTo,
      isDefault: senders.isDefault,
      domainId: senders.domainId,
      domain: sendingDomains.domain,
      domainStatus: sendingDomains.status,
      domainRemoved: sql<boolean>`${sendingDomains.removedAt} IS NOT NULL`,
      archivedAt: senders.archivedAt,
      createdAt: senders.createdAt,
    })
    .from(senders)
    .innerJoin(sendingDomains, eq(sendingDomains.id, senders.domainId));
}

export async function listSenders(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<SenderRow[]> {
  return select(dbx)
    .where(opts.archived ? undefined : isNull(senders.archivedAt))
    .orderBy(sql`${senders.archivedAt} IS NOT NULL`, desc(senders.isDefault), asc(senders.fromName), asc(senders.id));
}

/** One sender, live or archived, or null. */
export async function senderOf(dbx: DbOrTx, id: string): Promise<SenderRow | null> {
  const [row] = await select(dbx).where(eq(senders.id, id)).limit(1);
  return row ?? null;
}

/** The default sender, or null when there is none. */
export async function defaultSender(dbx: DbOrTx): Promise<SenderRow | null> {
  const [row] = await select(dbx).where(and(eq(senders.isDefault, true), isNull(senders.archivedAt))).limit(1);
  return row ?? null;
}

/**
 * Whether `sender` may carry a send to `recipients` people (`"self"`: a test to the person sending it): null when it
 * may, else why not. A domain that fails its checks, or was never checked, carries only a test to oneself and up to
 * `UNCHECKED_RECIPIENTS`, so a large send cannot land in spam folders unseen.
 */
export function mayCarry(
  sender: Pick<SenderRow, "name" | "email" | "domain" | "domainStatus" | "domainRemoved" | "archivedAt"> | null,
  recipients: number | "self",
): string | null {
  if (!sender) return "There is no sender to send from. Add one on Settings, Sending.";
  if (sender.archivedAt) return `${sender.name} (${sender.email}) is archived. Choose a live sender.`;
  if (sender.domainRemoved) return `${sender.domain} is no longer one of your sending domains.`;
  if (sender.domainStatus === "passing" || recipients === "self" || recipients <= UNCHECKED_RECIPIENTS) return null;
  return (
    `${sender.domain} does not pass its checks${sender.domainStatus === "unchecked" ? " yet" : ""}, so mail from ${sender.email} may go to at most ` +
    `${UNCHECKED_RECIPIENTS} people, and this send has ${recipients}. Add the records Settings, Sending shows for the domain, check it again, then send.`
  );
}

interface SenderInput {
  name?: unknown;
  email?: unknown;
  replyTo?: unknown;
}

function cleanName(raw: unknown): string | Refused {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name) return { error: "Give the sender a name, as people will see it beside the address: your company's, or a person's." };
  if (name.length > LIMITS.name) return { error: `Keep the name under ${LIMITS.name} characters.` };
  if (/[<>"\\]/.test(name)) return { error: 'A sender\'s name cannot hold <, >, " or \\.' };
  return name;
}

function cleanReplyTo(raw: unknown): string | null | Refused {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return null;
  if (!isEmail(text)) return { error: "Replies go to an email address, like name@example.com." };
  return text;
}

async function onADomain(dbx: DbOrTx, raw: unknown): Promise<Refused | { email: string; domainId: string }> {
  const email = typeof raw === "string" ? raw.trim() : "";
  if (!isEmail(email)) return { error: "Enter the address mail comes from, like news@news.example.com." };
  const domain = domainKey(email.slice(email.lastIndexOf("@") + 1));
  const [row] = await dbx
    .select({ id: sendingDomains.id })
    .from(sendingDomains)
    .where(and(eq(sendingDomains.domain, domain), isNull(sendingDomains.removedAt)))
    .limit(1);
  if (!row) return { error: `${domain} is not one of your sending domains. Add it under Sending domains first, then the sender.` };
  return { email: `${email.slice(0, email.lastIndexOf("@"))}@${domain}`, domainId: row.id };
}

const TAKEN = "A live sender has that address already.";

/** The first one is the default. */
export async function createSender(
  db: Db,
  by: User,
  input: SenderInput & { makeDefault?: unknown },
): Promise<Refused | SenderRow> {
  if (!canManage(by)) return { error: MAIL_REFUSE.senders };
  const name = cleanName(input.name);
  if (typeof name !== "string") return name;
  const replyTo = cleanReplyTo(input.replyTo);
  if (replyTo && typeof replyTo !== "string") return replyTo;
  try {
    const id = await db.transaction(async (tx) => {
      const at = await onADomain(tx, input.email);
      if ("error" in at) return at;
      const [{ live }] = await tx.select({ live: sql<number>`count(*)::int` }).from(senders).where(isNull(senders.archivedAt));
      const isDefault = live === 0 || input.makeDefault === true || input.makeDefault === "true" || input.makeDefault === "on";
      if (isDefault) await tx.update(senders).set({ isDefault: false, updatedAt: new Date() }).where(and(eq(senders.isDefault, true), isNull(senders.archivedAt)));
      const id = newId("snd");
      await tx.insert(senders).values({ id, domainId: at.domainId, fromName: name, fromEmail: at.email, replyTo: replyTo as string | null, isDefault, createdBy: by.id });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "sender.created", targetType: "sender", targetId: id, meta: { default: isDefault } });
      return id;
    });
    if (typeof id !== "string") return id;
    return (await senderOf(db, id))!;
  } catch (err) {
    if (isUniqueViolation(err)) return { error: TAKEN };
    throw err;
  }
}

/**
 * The mail that will still read a sender when it goes, by name: a campaign let go or asked for that has not started
 * (a send freezes its sender when it starts), and a journey not archived whose live, waiting or still-peopled retired
 * version sends from it (each email is frozen only when its first person reaches it).
 */
export async function senderUses(dbx: DbOrTx, senderId: string): Promise<{ journeys: string[]; campaigns: string[] }> {
  const journeys = (await dbx.execute(sql`
    SELECT j.name FROM journeys j
    WHERE j.state <> 'archived' AND EXISTS (
      SELECT 1 FROM journey_versions v WHERE v.journey_id = j.id
        AND (v.state IN ('live', 'waiting')
          OR (v.state = 'retired' AND EXISTS (SELECT 1 FROM journey_enrolments e WHERE e.version_id = v.id AND e.ended_at IS NULL)))
        AND jsonb_path_exists(v.definition, '$.** ? (@.sender_id == $id)', jsonb_build_object('id', ${senderId}::text)))
    ORDER BY j.updated_at DESC, j.id DESC`)) as unknown as Array<{ name: string }>;
  const campaigns = (await dbx.execute(sql`
    SELECT name FROM campaigns WHERE sender_id = ${senderId} AND state IN ('waiting', 'scheduled') AND frozen IS NULL
    ORDER BY updated_at DESC, id DESC`)) as unknown as Array<{ name: string }>;
  return { journeys: journeys.map((r) => r.name), campaigns: campaigns.map((r) => r.name) };
}

/**
 * Change a sender, for a person who can manage Growth. Only what is given changes. A tool's change, while the hold is
 * on, is refused when mail a person let go or is asked to (`senderUses`) will come from it: what a person approved is
 * what goes.
 */
export async function updateSender(db: Db, by: User, id: string, input: SenderInput, via: Via): Promise<Refused | { sender: SenderRow; changed: boolean }> {
  if (!canManage(by)) return { error: MAIL_REFUSE.senders };
  const patch: Partial<typeof senders.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    if (typeof name !== "string") return name;
    patch.fromName = name;
  }
  if (input.replyTo !== undefined) {
    const replyTo = cleanReplyTo(input.replyTo);
    if (replyTo && typeof replyTo !== "string") return replyTo;
    patch.replyTo = replyTo as string | null;
  }
  try {
    const done = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(senders).where(eq(senders.id, id)).for("update").limit(1);
      if (!row) return { error: NOT_FOUND };
      if (row.archivedAt) return { error: `${row.fromName} is archived and cannot be changed.` };
      if (input.email !== undefined) {
        const at = await onADomain(tx, input.email);
        if ("error" in at) return at;
        patch.fromEmail = at.email;
        patch.domainId = at.domainId;
      }
      const changes = Object.entries(patch).filter(([k, v]) => row[k as keyof typeof row] !== v);
      if (changes.length === 0) return { changed: false };
      if (await mustAsk(tx, by, via)) {
        const uses = senderUsesWords(await senderUses(tx, id));
        if (uses) return { error: MAIL_REFUSE.senderInUse(row.fromName, uses) };
      }
      await tx.update(senders).set({ ...Object.fromEntries(changes), updatedAt: new Date() }).where(eq(senders.id, id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "sender.updated", targetType: "sender", targetId: id });
      return { changed: true };
    });
    if ("error" in done) return done;
    return { sender: (await senderOf(db, id))!, changed: done.changed };
  } catch (err) {
    if (isUniqueViolation(err)) return { error: TAKEN };
    throw err;
  }
}

export async function setDefaultSender(db: Db, by: User, id: string): Promise<Refused | { id: string; changed: boolean }> {
  if (!canManage(by)) return { error: MAIL_REFUSE.senders };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(senders).where(eq(senders.id, id)).for("update").limit(1);
    if (!row) return { error: NOT_FOUND };
    if (row.archivedAt) return { error: `${row.fromName} is archived and cannot be the default.` };
    if (row.isDefault) return { id, changed: false };
    await tx.update(senders).set({ isDefault: false, updatedAt: new Date() }).where(and(eq(senders.isDefault, true), isNull(senders.archivedAt), ne(senders.id, id)));
    await tx.update(senders).set({ isDefault: true, updatedAt: new Date() }).where(eq(senders.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "sender.made_default", targetType: "sender", targetId: id });
    return { id, changed: true };
  });
}

/**
 * Nothing more goes out from it, and what it sent keeps its name. The default is archived only when it is the last
 * live sender.
 */
export async function archiveSender(db: Db, by: User, id: string): Promise<Refused | { id: string; archived: boolean }> {
  if (!canManage(by)) return { error: MAIL_REFUSE.senders };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(senders).where(eq(senders.id, id)).for("update").limit(1);
    if (!row) return { error: NOT_FOUND };
    if (row.archivedAt) return { id, archived: false };
    if (row.isDefault) {
      const [{ others }] = await tx
        .select({ others: sql<number>`count(*)::int` })
        .from(senders)
        .where(and(isNull(senders.archivedAt), ne(senders.id, id)));
      if (others > 0) return { error: `${row.fromName} is the default sender. Make another the default first, then archive this one.` };
    }
    await tx.update(senders).set({ archivedAt: new Date(), isDefault: false, updatedAt: new Date() }).where(eq(senders.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "sender.archived", targetType: "sender", targetId: id });
    return { id, archived: true };
  });
}

export interface TestSendRow {
  id: string;
  toEmail: string;
  outcome: TestSendOutcome;
  providerMessageId: string | null;
  report: ReportState | null;
  reportDetail: string | null;
  reportedAt: Date | null;
  sentAt: Date;
}

export async function recentTestSends(dbx: DbOrTx, senderId: string, limit = 10): Promise<TestSendRow[]> {
  return dbx
    .select({
      id: testSends.id,
      toEmail: testSends.toEmail,
      outcome: testSends.outcome,
      providerMessageId: testSends.providerMessageId,
      report: testSends.report,
      reportDetail: testSends.reportDetail,
      reportedAt: testSends.reportedAt,
      sentAt: testSends.sentAt,
    })
    .from(testSends)
    .where(eq(testSends.senderId, senderId))
    .orderBy(desc(testSends.sentAt), desc(testSends.id))
    .limit(limit);
}
