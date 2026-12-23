import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, enrolmentSteps, outreachMailboxes, prospectReasons, sequences, sequenceVersions, users } from "@/lib/db/schema";
import type { LinkedinStep, SequenceStep, TaskStep } from "./definition";
import { valuesFor } from "./enrol";
import { moveOn } from "./engine/advance";
import { fillFields } from "./merge";
import { TASK_WORDS } from "./words";

/**
 * Growth never opens LinkedIn, reads a LinkedIn page or calls a LinkedIn API: the member copies the words and opens
 * the profile with their own click. A LinkedIn `message` opens only once the member records that they are connected.
 */

export interface TodayCard {
  stepRowId: string;
  enrolmentId: string;
  kind: "linkedin" | "task";
  action: "connect" | "message" | null;
  person: { contactId: string | null; name: string; title: string | null; company: string | null; linkedinUrl: string | null };
  sequence: { id: string; name: string };
  reason: string | null;
  text: string;
  dueAt: Date;
  /** Its day plus the step's `due_within_days`. */
  dueBy: Date;
  overdue: boolean;
  owner: { id: string; name: string | null };
}

const endOfDay = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));

/** Kept only when it is LinkedIn's own https address. */
export function linkedinProfile(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && /(^|\.)linkedin\.com$/i.test(url.hostname) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The viewer's own (or `who`'s, for a manager). */
export async function listTasks(dbx: DbOrTx, opts: { ownerId: string | null; now?: Date }): Promise<TodayCard[]> {
  const now = opts.now ?? new Date();
  const rows = await dbx
    .select({ step: enrolmentSteps, enrolment: enrolments, sequenceName: sequences.name, definition: sequenceVersions.definition, contact: contacts, ownerId: outreachMailboxes.ownerId, ownerName: users.name })
    .from(enrolmentSteps)
    .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
    .innerJoin(sequences, eq(sequences.id, enrolments.sequenceId))
    .innerJoin(sequenceVersions, eq(sequenceVersions.id, enrolments.versionId))
    .leftJoin(contacts, eq(contacts.id, enrolments.contactId))
    .leftJoin(outreachMailboxes, eq(outreachMailboxes.id, enrolments.mailboxId))
    .leftJoin(users, eq(users.id, outreachMailboxes.ownerId))
    .where(
      and(
        eq(enrolmentSteps.state, "open"),
        inArray(enrolmentSteps.kind, ["linkedin", "task"]),
        eq(enrolments.state, "active"),
        lte(enrolmentSteps.dueAt, endOfDay(now)),
        // A person on the do-not-mail list is never reached by hand either.
        sql`NOT EXISTS (SELECT 1 FROM suppressions x WHERE x.removed_at IS NULL AND x.normalized_email IN (${contacts.normalizedEmail}, ${enrolments.address}))`,
        ...(opts.ownerId ? [eq(outreachMailboxes.ownerId, opts.ownerId)] : []),
      ),
    )
    .orderBy(asc(enrolmentSteps.dueAt), asc(enrolmentSteps.id))
    .limit(500);
  const reasonIds = [...new Set(rows.map((r) => r.enrolment.reasonId).filter((v): v is string => v !== null))];
  const reasons = new Map(reasonIds.length ? (await dbx.select({ id: prospectReasons.id, words: prospectReasons.words }).from(prospectReasons).where(inArray(prospectReasons.id, reasonIds))).map((r) => [r.id, r.words]) : []);
  return rows.flatMap((r): TodayCard[] => {
    const step = r.definition.steps.find((s: SequenceStep) => s.id === r.step.stepId) as LinkedinStep | TaskStep | undefined;
    if (!step || (step.kind !== "linkedin" && step.kind !== "task")) return [];
    const fennec = (r.contact?.fennecRecord ?? null) as { jobTitle?: string | null; linkedinUrl?: string | null } | null;
    const name = [r.contact?.firstName, r.contact?.lastName].filter(Boolean).join(" ") || r.enrolment.address || TASK_WORDS.someone;
    const text =
      step.kind === "linkedin"
        ? fillFields(step.text, valuesFor({ firstName: r.contact?.firstName ?? null, lastName: r.contact?.lastName ?? null, company: r.contact?.company ?? null }, fennec?.jobTitle ?? null, r.enrolment.frozen, step.id)).text
        : step.words;
    const dueBy = endOfDay(new Date(r.step.dueAt.getTime() + step.due_within_days * 86_400_000));
    return [
      {
        stepRowId: r.step.id,
        enrolmentId: r.enrolment.id,
        kind: step.kind,
        action: step.kind === "linkedin" ? step.action : null,
        person: { contactId: r.enrolment.contactId, name, title: fennec?.jobTitle ?? null, company: r.contact?.company ?? null, linkedinUrl: linkedinProfile(fennec?.linkedinUrl) },
        sequence: { id: r.enrolment.sequenceId, name: r.sequenceName },
        reason: (r.enrolment.reasonId ? reasons.get(r.enrolment.reasonId) : null) ?? r.enrolment.frozen.reason ?? null,
        text,
        dueAt: r.step.dueAt,
        dueBy,
        overdue: dueBy.getTime() < now.getTime(),
        owner: { id: r.ownerId ?? "", name: r.ownerName },
      },
    ];
  });
}

/** The call is made in Cape, not here. */
export interface CallWaiting {
  stepRowId: string;
  person: { contactId: string | null; name: string; company: string | null };
  sequence: { id: string; name: string };
  since: Date;
  why: string | null;
}

/** The viewer's own (or everyone's, for a manager), oldest first. */
export async function listCallsWaiting(dbx: DbOrTx, opts: { ownerId: string | null }): Promise<CallWaiting[]> {
  const rows = await dbx
    .select({ step: enrolmentSteps, enrolment: enrolments, sequenceName: sequences.name, first: contacts.firstName, last: contacts.lastName, company: contacts.company })
    .from(enrolmentSteps)
    .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
    .innerJoin(sequences, eq(sequences.id, enrolments.sequenceId))
    .leftJoin(contacts, eq(contacts.id, enrolments.contactId))
    .leftJoin(outreachMailboxes, eq(outreachMailboxes.id, enrolments.mailboxId))
    .where(and(eq(enrolmentSteps.kind, "call"), eq(enrolmentSteps.state, "open"), eq(enrolments.state, "active"), ...(opts.ownerId ? [eq(outreachMailboxes.ownerId, opts.ownerId)] : [])))
    .orderBy(asc(enrolmentSteps.dueAt), asc(enrolmentSteps.id))
    .limit(200);
  return rows.map((r) => ({
    stepRowId: r.step.id,
    person: { contactId: r.enrolment.contactId, name: [r.first, r.last].filter(Boolean).join(" ") || r.enrolment.address || TASK_WORDS.someone, company: r.company },
    sequence: { id: r.enrolment.sequenceId, name: r.sequenceName },
    since: r.step.dueAt,
    why: r.step.skipReason,
  }));
}

async function mayAct(tx: DbOrTx, by: User, stepRowId: string): Promise<{ enrolmentId: string; stepId: string } | Refused> {
  const [row] = await tx
    .select({ enrolmentId: enrolmentSteps.enrolmentId, stepId: enrolmentSteps.stepId, state: enrolmentSteps.state, ownerId: outreachMailboxes.ownerId })
    .from(enrolmentSteps)
    .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
    .leftJoin(outreachMailboxes, eq(outreachMailboxes.id, enrolments.mailboxId))
    .where(eq(enrolmentSteps.id, stepRowId))
    .for("update", { of: enrolmentSteps });
  if (!row || row.state !== "open") return { error: TASK_WORDS.notOpen };
  if (!ownsOrManages(by, row.ownerId)) return { error: TASK_WORDS.notYours };
  return { enrolmentId: row.enrolmentId, stepId: row.stepId };
}

/** Its owner, a manager, or a tool (recorded as the tool's). */
export const ownsOrManages = (by: User, ownerId: string | null): boolean => by.kind === "agent" || by.role === "admin" || ownerId === by.id;

export async function completeTask(db: Db, by: User, stepRowId: string, via: "screen" | "tool", now: Date = new Date()): Promise<Refused | { done: true }> {
  return db.transaction(async (tx) => {
    const may = await mayAct(tx, by, stepRowId);
    if ("error" in may) return may;
    await tx.update(enrolmentSteps).set({ state: "done", doneBy: by.id, doneVia: via, doneAt: now }).where(eq(enrolmentSteps.id, stepRowId));
    const [e] = await tx
      .select({ id: enrolments.id, stepId: enrolments.stepId, region: enrolments.region, state: enrolments.state, definition: sequenceVersions.definition, zone: sequences.timeZone })
      .from(enrolments)
      .innerJoin(sequenceVersions, eq(sequenceVersions.id, enrolments.versionId))
      .innerJoin(sequences, eq(sequences.id, enrolments.sequenceId))
      .where(eq(enrolments.id, may.enrolmentId))
      .for("update", { of: enrolments });
    if (e && e.state === "active" && e.stepId === may.stepId) await moveOn(tx, e, e.definition, e.zone, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.task_done", targetType: "enrolment_step", targetId: stepRowId, meta: { via } });
    return { done: true as const };
  });
}
