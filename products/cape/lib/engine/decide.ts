import { and, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { callEvents, decisions, resources } from "@/lib/db/schema/engine";
import type { ResourceExpectation } from "@/lib/db/schema/executor";
import { hasPrefix, newId } from "@/lib/ids";
import { observations } from "@/lib/db/schema/observations";
import { assertEngineLease, lockEngineLease, type EngineLease } from "./lease";
import { notifyEvent } from "@/lib/notifications/notify";
import { announceCall } from "@/lib/suite-events/calls";

export interface ObservedResource { resourceId: string; kind: string; observedRevision: number; barrierSeq: number }
export interface Decision {
  tx: Tx;
  seq: bigint;
  leaderEpoch: number;
  revise(observed: ObservedResource[], preemptive?: boolean): Promise<ResourceExpectation[]>;
  /** The next `decisionOrdinal`: one decision may now commit several commands
   * (a superseded agent's termination and the customer's hold), and
   * `(decision_seq, decision_ordinal)` is their unique dispatch order. */
  ordinal(): number;
  event(type: string, payload: Record<string, unknown>, scope?: Partial<typeof callEvents.$inferInsert>): Promise<void>;
}
const rank: Record<string, number> = { interaction: 0, media_session: 1, leg: 2, recording: 3, fork: 4 };
export function canonicalResources<T extends { resourceId: string; kind: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (rank[a.kind] ?? 99) - (rank[b.kind] ?? 99) || a.resourceId.localeCompare(b.resourceId));
}

/** OBS-16–19: a timing enum is not evidence. Unknown decision metadata has
 * no fact time; timed events must preserve their durable observation's time,
 * quality and bound. Local support is limited to a bounded node-journal fact
 * with an identified clock domain. Provider clock upgrades remain unsupported.
 * causedByObservationId retains source/clock/raw-evidence provenance. */
async function validateEventTiming(tx: Tx, scope: Partial<typeof callEvents.$inferInsert>) {
  const quality = scope.timingQuality ?? "unknown";
  if (quality === "unknown") {
    if (scope.occurredAt != null || scope.errorBoundMs != null) throw new Error("event_timing_evidence_invalid");
    return;
  }
  if (!["provider-asserted", "local"].includes(quality) || !scope.causedByObservationId ||
      !(scope.occurredAt instanceof Date) || !Number.isFinite(scope.occurredAt.getTime())) throw new Error("event_timing_evidence_invalid");
  const [source] = await tx.select().from(observations).where(eq(observations.id, scope.causedByObservationId)).for("share");
  if (!source || source.timingQuality !== quality || source.providerTime?.getTime() !== scope.occurredAt.getTime() ||
      source.errorBoundMs !== (scope.errorBoundMs ?? null)) throw new Error("event_timing_evidence_invalid");
  if (quality === "local" && (source.source !== "node-journal" || !source.nodeGeneration || !hasPrefix(source.nodeGeneration, "ndg") ||
      !Number.isSafeInteger(source.errorBoundMs) || source.errorBoundMs === null || source.errorBoundMs < 0)) throw new Error("event_timing_evidence_invalid");
  if (quality === "provider-asserted" && scope.errorBoundMs != null) throw new Error("event_timing_evidence_invalid");
}

/** CMD-2 / REV-1: the sole decision-commit boundary, including sweeps and effects. */
export async function decide<T>(owner: EngineLease, work: (decision: Decision) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    // This row lock lasts until COMMIT. Allocation order is therefore commit
    // order even when another request is already waiting (06 ID-9).
    await lockEngineLease(tx, owner);
    const [row] = await tx.insert(decisions).values({ id: newId("dcs"), leaderEpoch: owner.leaderEpoch }).returning();
    const revised = new Map<string, ResourceExpectation>();
    let ordinal = 0;
    const decision: Decision = {
      tx, seq: row.seq, leaderEpoch: owner.leaderEpoch,
      ordinal: () => ordinal++,
      async revise(observed, preemptive = false) {
        const result: ResourceExpectation[] = [];
        for (const item of canonicalResources(observed)) {
          if (revised.has(item.resourceId)) throw new Error("resource_revised_twice_in_decision");
          const [resource] = await tx.select().from(resources).where(eq(resources.id, item.resourceId)).for("update");
          if (!resource || resource.kind !== item.kind || resource.currentRevision !== item.observedRevision || resource.barrierSeq !== item.barrierSeq) {
            throw new Error("decision_revision_conflict");
          }
          const next = { resourceId: resource.id, kind: resource.kind, revisionAtCommit: resource.currentRevision + 1,
            barrierSeq: resource.barrierSeq + (preemptive ? 1 : 0) };
          const changed = await tx.update(resources).set({ currentRevision: next.revisionAtCommit, barrierSeq: next.barrierSeq, updatedAt: sql`clock_timestamp()` })
            .where(and(eq(resources.id, resource.id), eq(resources.currentRevision, item.observedRevision))).returning();
          if (changed.length !== 1) throw new Error("decision_revision_conflict");
          revised.set(resource.id, next);
          result.push(next);
        }
        return result;
      },
      async event(type, payload, scope = {}) {
        await validateEventTiming(tx, scope);
        await tx.insert(callEvents).values({ ...scope, id: newId("evt"), type, payload, decisionSeq: row.seq,
          leaderEpoch: owner.leaderEpoch, engineAppliedAt: sql`clock_timestamp()`, timingQuality: scope.timingQuality ?? "unknown", completeness: "observed" });
        // CC-31: the bell's rows for this event, in this transaction (lib/notifications/notify.ts).
        await notifyEvent(tx, type, payload, scope.interactionId ?? null);
        // H14: a customer call's end, or its recording deleted, told to the suite in this transaction (lib/suite-events/calls.ts).
        await announceCall(tx, type, payload, scope.interactionId ?? null);
      },
    };
    const result = await work(decision);
    await assertEngineLease(tx, owner);
    return result;
  });
}
