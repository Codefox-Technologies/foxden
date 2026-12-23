import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { recordingProfiles } from "@/lib/db/schema/recordings";
import { recordingPolicy, recordsOn, type RecordingPolicy } from "@/lib/admin/recording-policy";
import { driverConfig } from "@/lib/driver/config";
import type { DriverId } from "@/lib/driver/types";
import { profileB, type Topology } from "./profile-b";

export { PROFILE_B_DECLARATIONS, TELNYX_PROFILE_B, type Topology } from "./profile-b";

/**
 * Decided once, the same way everywhere. A profile without an `evidenceRef` behaves as `no`: nothing is recorded
 * under it.
 */
export type RecordingDecision = { profileId: string; topology: Topology; policy: RecordingPolicy } & (
  | { records: true; notice: string | null }
  | { records: false; reason: "policy" | "number" | "profile_unproven" });

export async function recordingDecision(q: DbOrTx, tenantId: string, numberId: string | null, topology: Topology): Promise<RecordingDecision> {
  const profileId = profileB();
  const { records, policy } = await recordsOn(q, tenantId, numberId);
  if (!records) return { records: false, reason: policy.recordCalls ? "number" : "policy", profileId, topology, policy };
  if (!(await proven(q, profileId)).includes(topology)) return { records: false, reason: "profile_unproven", profileId, topology, policy };
  return { records: true, notice: topology === "inbound-main-customer" && policy.notice ? policy.noticeText : null, profileId, topology, policy };
}

/** The topologies a profile is declared for, with its evidence; none without an `evidenceRef`. */
async function proven(q: DbOrTx, profileId: string): Promise<Topology[]> {
  const [profile] = await q.select({ topologies: recordingProfiles.topologies, evidenceRef: recordingProfiles.evidenceRef })
    .from(recordingProfiles).where(eq(recordingProfiles.id, profileId));
  return profile?.evidenceRef ? profile.topologies.filter((t): t is Topology => t === "inbound-main-customer" || t === "outbound-main-customer") : [];
}

/** Recording, Setup and AI read this, so none can say "Recording on" while no call could be recorded. */
export interface RecordingCapture {
  driver: DriverId; profileId: string;
  recordCalls: boolean;
  inbound: boolean; outbound: boolean;
  proven: { inbound: boolean; outbound: boolean };
  notice: string | null;
}
export async function recordingCapture(q: DbOrTx, tenantId: string): Promise<RecordingCapture> {
  const profileId = profileB(), policy = await recordingPolicy(q, tenantId), topologies = await proven(q, profileId);
  const inbound = topologies.includes("inbound-main-customer"), outbound = topologies.includes("outbound-main-customer");
  return { driver: driverConfig().id, profileId, recordCalls: policy.recordCalls, inbound: policy.recordCalls && inbound, outbound: policy.recordCalls && outbound,
    proven: { inbound, outbound }, notice: policy.recordCalls && inbound && policy.notice ? policy.noticeText : null };
}
