import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { recordingProfiles } from "@/lib/db/schema/recordings";
import { recordingPolicy, recordsOn, type RecordingPolicy } from "@/lib/admin/recording-policy";
import { driverConfig } from "@/lib/driver/config";
import type { DriverId } from "@/lib/driver/types";
import { profileB, type Topology } from "./profile-b";

export { PROFILE_B, PROFILE_B_DECLARATIONS, TELNYX_PROFILE_B, profileB, type Topology } from "./profile-b";

/**
 * Whether a call is recorded, decided once, the same way everywhere: the engine when it commits a caller's queue join
 * (is the notice spoken?) and when the customer is confirmed in the room (is the recording planned?), and Admin when it
 * says what is being recorded. A call is recorded iff
 *
 *  1. the tenant's recording policy records (Settings → Recording),
 *  2. the call's number records too (its own switch, Settings → Numbers), and
 *  3. the instance driver's profile B is proven for the call's topology — RP-1 (`05` v3 §5): a profile without an
 *     `evidenceRef` is `unknown`, `unknown` behaves as `no`, and nothing is recorded under it; RP-4: a topology is
 *     declared only after 30 real calls of it put the customer on channel 1, every one.
 *
 * Profile B and its evidence: `./profile-b.ts` and migration 0079.
 */
export type RecordingDecision = { profileId: string; topology: Topology; policy: RecordingPolicy } & (
  /** `notice`: the words an inbound caller hears before joining the queue; null = none (outbound, or switched off). */
  | { records: true; notice: string | null }
  | { records: false; reason: "policy" | "number" | "profile_unproven" });

/** One call's answer. `numberId` is the number dialled (inbound) or the line it is placed from (outbound). */
export async function recordingDecision(q: DbOrTx, tenantId: string, numberId: string | null, topology: Topology): Promise<RecordingDecision> {
  const profileId = profileB();
  const { records, policy } = await recordsOn(q, tenantId, numberId);
  if (!records) return { records: false, reason: policy.recordCalls ? "number" : "policy", profileId, topology, policy };
  if (!(await proven(q, profileId)).includes(topology)) return { records: false, reason: "profile_unproven", profileId, topology, policy };
  return { records: true, notice: topology === "inbound-main-customer" && policy.notice ? policy.noticeText : null, profileId, topology, policy };
}

/** The topologies a profile is declared for, with its evidence; none without an `evidenceRef` (RP-1). */
async function proven(q: DbOrTx, profileId: string): Promise<Topology[]> {
  const [profile] = await q.select({ topologies: recordingProfiles.topologies, evidenceRef: recordingProfiles.evidenceRef })
    .from(recordingProfiles).where(eq(recordingProfiles.id, profileId));
  return profile?.evidenceRef ? profile.topologies.filter((t): t is Topology => t === "inbound-main-customer" || t === "outbound-main-customer") : [];
}

/**
 * What Admin says is being recorded on this instance, before any number's own switch: the policy, and which calls the
 * instance driver's profile can record. Recording, Setup and AI read it, so none of them can say "Recording on" while
 * no call could be.
 */
export interface RecordingCapture {
  driver: DriverId; profileId: string;
  /** The tenant's policy (Settings → Recording's own switch). */
  recordCalls: boolean;
  /** The policy records AND the profile is proven for that direction (each number's own switch still applies). */
  inbound: boolean; outbound: boolean;
  /** The profile is proven for that direction, whatever the policy says. */
  proven: { inbound: boolean; outbound: boolean };
  /** Spoken to an inbound caller before the queue while their call will be recorded; null = no notice. */
  notice: string | null;
}
export async function recordingCapture(q: DbOrTx, tenantId: string): Promise<RecordingCapture> {
  const profileId = profileB(), policy = await recordingPolicy(q, tenantId), topologies = await proven(q, profileId);
  const inbound = topologies.includes("inbound-main-customer"), outbound = topologies.includes("outbound-main-customer");
  return { driver: driverConfig().id, profileId, recordCalls: policy.recordCalls, inbound: policy.recordCalls && inbound, outbound: policy.recordCalls && outbound,
    proven: { inbound, outbound }, notice: policy.recordCalls && inbound && policy.notice ? policy.noticeText : null };
}
