/**
 * Who may read the brain's daily report (0102; product owner).
 *
 * The report (./report.ts) is a manager's read. An agent is always a member and never a manager,
 * so a manager may name the agents that read it too: configuration on the instance, one
 * row per agent (`brain_report_readers`), made and removed on Settings, Brain, Daily report, or over MCP by a manager
 * acting as a person (`grant_brain_report`).
 *
 * - **A person manager's act.** Naming an agent, and removing one, is refused for anyone else, an agent above all: an
 *   agent never gives the report to itself or to another agent.
 * - **An active agent of the organisation,** as the brain's own identity must be (./identity.ts).
 * - **It grants the report and nothing else.** The agent's rights in every space stay as they are; the report names
 *   spaces it cannot open, and Settings, Brain says so where the agent is chosen.
 * - **Read at each call:** removing an agent takes the report away at its next call.
 * - **Audited** (`brain.report_reader`), and an unchanged choice writes nothing.
 * - **Not in a setup file:** like the agent the brain acts as (lib/setup/format.ts), an agent is this install's own,
 *   so a setup carries no report reader.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, brainReportReaders, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { Viewer } from "@/lib/spaces/access";

export class ReportReaderRefused extends Error {}

/** What the report is, as Settings, Brain says it where an agent is chosen. */
export const REPORT_WHAT =
  "An agent you choose can read a summary of what the brain did: counts, the names of spaces and of companies with no space yet, what failed and what is waiting. It reads no page and can change nothing.";

/** What choosing an agent does not do, and the one thing it shows the agent that it could not see before. */
export const REPORT_REACH =
  "The report names every space the brain worked in, including spaces the agent cannot open. It gives the agent no way into them.";

/** What an agent that was not chosen is told to do. */
export const REPORT_ASK = "Ask a manager to choose this agent under Settings, Brain, Daily report.";

export interface ReportReader {
  userId: string;
  name: string;
  email: string;
  /** False once the agent is switched off: it reads nothing until it is switched back on. */
  active: boolean;
  grantedAt: Date;
}

/** The agents chosen, by name. */
export async function reportReaders(db: DbOrTx, organisationId: string): Promise<ReportReader[]> {
  const rows = await db
    .select({ userId: users.id, name: users.name, email: users.email, deactivatedAt: users.deactivatedAt, grantedAt: brainReportReaders.grantedAt })
    .from(brainReportReaders)
    .innerJoin(users, and(eq(users.organisationId, brainReportReaders.organisationId), eq(users.id, brainReportReaders.userId)))
    .where(eq(brainReportReaders.organisationId, organisationId))
    .orderBy(asc(users.name), asc(users.id));
  return rows.map((r) => ({ userId: r.userId, name: r.name, email: r.email, active: !r.deactivatedAt, grantedAt: r.grantedAt }));
}

/**
 * Whether this caller reads the report: a manager, or an agent a manager chose, asked of the database at each call
 * (never of what the caller says it is).
 */
export async function readsReport(db: DbOrTx, viewer: Viewer): Promise<boolean> {
  const [me] = await db
    .select({ kind: users.kind, role: users.role, granted: sql<boolean>`exists (select 1 from ${brainReportReaders} where ${brainReportReaders.organisationId} = ${users.organisationId} and ${brainReportReaders.userId} = ${users.id})` })
    .from(users)
    .where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), isNull(users.deactivatedAt)));
  if (!me) return false;
  return me.role === "admin" || (me.kind === "agent" && me.granted);
}

/** A manager, a person, chooses an agent to read the report (`on`), or removes one. Answers whether it changed. */
export async function setReportReader(db: DbOrTx, manager: Viewer, userId: string, on: boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [me] = await tx.select({ kind: users.kind, role: users.role }).from(users).where(and(eq(users.id, manager.id), eq(users.organisationId, manager.organisationId), isNull(users.deactivatedAt)));
    if (me?.kind !== "person" || me.role !== "admin") throw new ReportReaderRefused("Only a manager, a person, chooses which agents read the brain's daily report.");
    const theRow = and(eq(brainReportReaders.organisationId, manager.organisationId), eq(brainReportReaders.userId, userId));
    if (!on) {
      const gone = await tx.delete(brainReportReaders).where(theRow).returning({ userId: brainReportReaders.userId });
      if (!gone.length) return false;
    } else {
      const [agent] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, userId), eq(users.organisationId, manager.organisationId), eq(users.kind, "agent"), isNull(users.deactivatedAt)));
      if (!agent) throw new ReportReaderRefused("Choose an active agent of this organisation: People lists them (an agent is added in Foxden Admin).");
      const made = await tx.insert(brainReportReaders).values({ organisationId: manager.organisationId, userId, grantedBy: manager.id }).onConflictDoNothing().returning({ userId: brainReportReaders.userId });
      if (!made.length) return false;
    }
    await tx.insert(audit).values({ id: newId("aud"), organisationId: manager.organisationId, actorId: manager.id, action: "brain.report_reader", subjectKind: "user", subjectId: userId, detail: { reads: on } });
    return true;
  });
}
