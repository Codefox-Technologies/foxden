import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { commands, unresolvedExecutions, type UnresolvedEvidence } from "@/lib/db/schema/executor";

/** A terminal command keeps its state, but its open record is still closed by the evidence. */
export function evidenceEntry(source: string, lookupKind: string, result: string, knowledgeStateProduced: "absent-now" | "execution-unknown" | "effect-observed"): UnresolvedEvidence {
  return { source, lookupKind, result, at: new Date().toISOString(), knowledgeStateProduced };
}

export async function acceptOnEvidence(tx: Tx, commandId: string, evidence: UnresolvedEvidence): Promise<boolean> {
  const promoted = await tx.update(commands).set({ state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` })
    .where(and(eq(commands.id, commandId), inArray(commands.state, ["submitted", "uncertain"]))).returning({ id: commands.id });
  await closeUnresolvedByEvidence(tx, commandId, evidence);
  return promoted.length > 0;
}

/** Closed by evidence, never by time. Returns the closed record's id. */
async function closeUnresolvedByEvidence(tx: Tx, commandId: string, evidence: UnresolvedEvidence): Promise<string | null> {
  const [closed] = await tx.update(unresolvedExecutions).set({ disposition: "closed-by-evidence",
    evidence: sql`${unresolvedExecutions.evidence} || ${JSON.stringify([evidence])}::jsonb`, lastEvidenceAt: sql`clock_timestamp()` })
    .where(and(eq(unresolvedExecutions.commandId, commandId), eq(unresolvedExecutions.disposition, "open"))).returning({ id: unresolvedExecutions.id });
  return closed?.id ?? null;
}

export async function appendUnresolvedEvidence(tx: Tx, commandId: string, evidence: UnresolvedEvidence): Promise<void> {
  await tx.update(unresolvedExecutions).set({ evidence: sql`${unresolvedExecutions.evidence} || ${JSON.stringify([evidence])}::jsonb`,
    lastEvidenceAt: sql`clock_timestamp()` }).where(and(eq(unresolvedExecutions.commandId, commandId), eq(unresolvedExecutions.disposition, "open")));
}
