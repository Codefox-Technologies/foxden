import { and, asc, eq, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { complianceAsks, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { openBox, sealBox } from "@/lib/links/secrets";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { ERASE_COPY, PERSON_COPY } from "./copy";
import { findPerson } from "./find";
import { subjectKey, subjectKeysOf, subjectOf, subjectRef, type SubjectInput } from "./subject";

/**
 * An erase a tool asked for: always an ask, hold on or off, because an erase is irreversible and an assistant reading
 * a forged "please delete me" must not wipe a customer. The ask keeps the subject sealed under Growth's key (its id
 * the associated data); the sealed subject is cleared when the ask is answered. A manager releases it by pressing
 * Erase on the person's page.
 */

const SALT = "growth.compliance-erase";

export type EraseAsk = typeof complianceAsks.$inferSelect & { askedByName: string | null; askedByAgent: boolean };

export async function askErase(db: Db, by: User, input: SubjectInput, fingerprint: unknown, note: unknown): Promise<Refused | { asked: string }> {
  if (!canManage(by)) return { error: PERSON_COPY.refuse };
  const subject = await subjectOf(db, input);
  const record = await findPerson(db, subject, input.email);
  if (fingerprint !== record.fingerprint) return { error: ERASE_COPY.changed };
  const id = newId("cak");
  const said = typeof note === "string" && note.trim() ? note.trim().slice(0, 300) : null;
  await db.transaction(async (tx) => {
    await tx.insert(complianceAsks).values({
      id,
      kind: "erase",
      subjectSealed: sealBox(JSON.stringify(input), { salt: SALT, aad: id }),
      subjectKey: subjectKey(input.email),
      fingerprint: record.fingerprint,
      askedBy: by.id,
      note: said,
    });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "compliance.erase_asked", targetType: "compliance_ask", targetId: id, meta: { subject_key: subjectKey(input.email), contact_ids: subject.contactIds.join(",") || null } });
    await tellManagers(tx, { topic: "asks", tone: "warning", title: ERASE_COPY.askTitle, body: ERASE_COPY.askWaits, href: "/settings/privacy#waiting", groupKey: `compliance_ask:${id}` });
  });
  return { asked: id };
}

export function askSubject(ask: Pick<EraseAsk, "id" | "subjectSealed">): SubjectInput | null {
  if (!ask.subjectSealed) return null;
  const opened = openBox(ask.subjectSealed, { salt: SALT, aad: ask.id });
  if (!opened) return null;
  try {
    const v = JSON.parse(opened) as SubjectInput;
    return typeof v.email === "string" && Array.isArray(v.handles) ? v : null;
  } catch {
    return null;
  }
}

/** Good for an hour. */
export const askPage = (ask: Pick<EraseAsk, "id" | "subjectSealed">): string | null => {
  const input = askSubject(ask);
  return input ? `/settings/privacy/${subjectRef(input)}` : null;
};

export async function waitingEraseAsks(dbx: DbOrTx): Promise<EraseAsk[]> {
  const rows = await dbx
    .select({ a: complianceAsks, name: users.name, kind: users.kind })
    .from(complianceAsks)
    .leftJoin(users, eq(users.id, complianceAsks.askedBy))
    .where(and(eq(complianceAsks.kind, "erase"), eq(complianceAsks.state, "waiting")))
    .orderBy(asc(complianceAsks.askedAt));
  return rows.map((r) => ({ ...r.a, askedByName: r.name, askedByAgent: r.kind === "agent" }));
}

/**
 * The erase on the person's page releases every ask waiting about the same mailbox whose handles it covered too, in
 * its own transaction. An ask that named a handle the erase did not keeps waiting: what listening holds under it is
 * still here, so its asker is never told "erased".
 */
export async function releaseEraseAsksIn(tx: Tx, by: User, input: SubjectInput, done: { fennecLeft: number }): Promise<number> {
  const erased = new Set(input.handles);
  const waiting = await tx
    .select({ id: complianceAsks.id, subjectSealed: complianceAsks.subjectSealed })
    .from(complianceAsks)
    .where(and(eq(complianceAsks.kind, "erase"), eq(complianceAsks.state, "waiting"), inArray(complianceAsks.subjectKey, subjectKeysOf(input.email))))
    .for("update");
  const covered = waiting.filter((a) => askSubject(a)?.handles.every((h) => erased.has(h)) ?? false).map((a) => a.id);
  if (!covered.length) return 0;
  const asks = await tx
    .update(complianceAsks)
    // The note may name the person too: it goes with the sealed subject.
    .set({ state: "released", answeredBy: by.id, answeredAt: new Date(), subjectSealed: null, note: null })
    .where(inArray(complianceAsks.id, covered))
    .returning({ id: complianceAsks.id, askedBy: complianceAsks.askedBy });
  // What the erase did, exactly: a contact Fennec manages stays until it is erased there. Told whoever pressed it too.
  for (const a of asks) await tellPerson(tx, a.askedBy, { topic: "answers", tone: done.fennecLeft ? "warning" : "success", title: ERASE_COPY.askerTold(by.name, done.fennecLeft), href: "/settings/privacy", groupKey: `compliance_ask:${a.id}:answer` });
  return asks.length;
}

export async function sendBackEraseAsk(db: Db, by: User, askId: string, reason: unknown): Promise<Refused | { sentBack: true }> {
  if (by.kind === "agent" || !canManage(by)) return { error: ERASE_COPY.refuse };
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) return { error: ERASE_COPY.sayWhy };
  if (why.length > 300) return { error: ERASE_COPY.reasonLong };
  return db.transaction(async (tx) => {
    const [ask] = await tx.select().from(complianceAsks).where(and(eq(complianceAsks.id, askId), eq(complianceAsks.kind, "erase"))).for("update").limit(1);
    if (!ask || ask.state !== "waiting") return { error: ERASE_COPY.notWaiting };
    await tx.update(complianceAsks).set({ state: "sent_back", answeredBy: by.id, answeredAt: new Date(), sentBackNote: why, subjectSealed: null, note: null }).where(eq(complianceAsks.id, ask.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "compliance.erase_sent_back", targetType: "compliance_ask", targetId: ask.id });
    await tellPerson(tx, ask.askedBy, { topic: "answers", tone: "warning", title: `${by.name} sent back your erase of a person's data`, body: why, href: "/settings/privacy", groupKey: `compliance_ask:${ask.id}:answer` }, by.id);
    return { sentBack: true as const };
  });
}
