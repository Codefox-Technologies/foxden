import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { commands, unresolvedExecutions, type UnresolvedEvidence } from "@/lib/db/schema/executor";

/**
 * The two writes every piece of provider evidence makes, whoever found it — a
 * callback (RN-4, EX-17), a targeted lookup (RN-8) or a takeover inventory
 * (FX-6). Shared so the three paths cannot disagree about what "settled" means.
 *
 * `06` §3.4: only `submitted` and `uncertain` may become `accepted`. A command
 * that already reached a terminal state keeps it — `unresolved` is terminal
 * and history is not rewritten — but its open record is still closed by the
 * evidence (ES-16: "closed by later evidence").
 */
export function evidenceEntry(source: string, lookupKind: string, result: string, knowledgeStateProduced: "absent-now" | "execution-unknown" | "effect-observed"): UnresolvedEvidence {
  return { source, lookupKind, result, at: new Date().toISOString(), knowledgeStateProduced };
}

export async function acceptOnEvidence(tx: Tx, commandId: string, evidence: UnresolvedEvidence): Promise<boolean> {
  const promoted = await tx.update(commands).set({ state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` })
    .where(and(eq(commands.id, commandId), inArray(commands.state, ["submitted", "uncertain"]))).returning({ id: commands.id });
  await closeUnresolvedByEvidence(tx, commandId, evidence);
  return promoted.length > 0;
}

/** ES-16: closed by evidence, never by time. Returns the closed record's id. */
export async function closeUnresolvedByEvidence(tx: Tx, commandId: string, evidence: UnresolvedEvidence): Promise<string | null> {
  const [closed] = await tx.update(unresolvedExecutions).set({ disposition: "closed-by-evidence",
    evidence: sql`${unresolvedExecutions.evidence} || ${JSON.stringify([evidence])}::jsonb`, lastEvidenceAt: sql`clock_timestamp()` })
    .where(and(eq(unresolvedExecutions.commandId, commandId), eq(unresolvedExecutions.disposition, "open"))).returning({ id: unresolvedExecutions.id });
  return closed?.id ?? null;
}

/** Evidence that discriminates nothing is still recorded on an open record. */
export async function appendUnresolvedEvidence(tx: Tx, commandId: string, evidence: UnresolvedEvidence): Promise<void> {
  await tx.update(unresolvedExecutions).set({ evidence: sql`${unresolvedExecutions.evidence} || ${JSON.stringify([evidence])}::jsonb`,
    lastEvidenceAt: sql`clock_timestamp()` }).where(and(eq(unresolvedExecutions.commandId, commandId), eq(unresolvedExecutions.disposition, "open")));
}
