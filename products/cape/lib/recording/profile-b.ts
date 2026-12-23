import { recordingProfiles } from "@/lib/db/schema/recordings";
import { driverConfig } from "@/lib/driver/config";
import type { DriverId } from "@/lib/driver/types";

/** These declarations are the migration's rows, word for word, and a unit test holds the two together. */
const PROFILE_B = "twilio-b-customer-leg";
/** The recorded call is the first leg, so channel 1 is the customer whatever the join order. */
export const TELNYX_PROFILE_B = "telnyx-b-customer-leg";

export type Topology = "inbound-main-customer" | "outbound-main-customer";

const TWILIO_PROFILE_B_EVIDENCE = "inbound-main-customer: customer on channel 1 in 100/100 real Twilio calls — M0 gate G4, 28 Sep 2026 "
  + "(61/61; harness runs/2026-09-28.jsonl, scripts/m0-gates.ts) and harness 14–15 Oct 2026 (39/39, e.g. int_yQ7mVmNrJInXblbL); "
  + "outbound-main-customer: 9/9, tw-parity harness 14 Oct 2026 (8 E4 customer-on-channel-1, e.g. dial-answer int_3AhQQMUpUu9JfHHx; "
  + "1 dial-machine with the agent on channel 2 only) — founder ruling 2026-10-20: 9/9 accepted for Twilio outbound.";
const TELNYX_PROFILE_B_EVIDENCE = "inbound-main-customer: customer on channel 1 in 296/296 real Telnyx calls, harness 7–17 Oct 2026 "
  + "(E8, runs/2026-10-07.jsonl, e.g. int_TLsl42bmY0NxVgez); outbound-main-customer: 36/36, harness 10–16 Oct 2026 "
  + "(29 E4 customer-on-channel-1, e.g. dial-answer int_QmqIzYeKLOFMTWkd; 7 dial-machine with the agent on channel 2 only).";

/** Exactly as the migration writes them. */
export const PROFILE_B_DECLARATIONS = {
  twilio: { id: PROFILE_B, driver: "twilio", label: "B — customer-leg two-channel", topologies: ["inbound-main-customer", "outbound-main-customer"] as Topology[],
    declaredChannels: 2, channelIdentity: "guaranteed", capturesHold: "unknown", pausable: "yes", stoppable: "yes", captureStopMechanism: "stop",
    startBoundary: "join", processingRegion: "us1", evidenceRef: TWILIO_PROFILE_B_EVIDENCE },
  // A whisper should reach the coached agent only, as the recorded leg is the customer's own, but that is said only
  // from a real call: unknown until then.
  telnyx: { id: TELNYX_PROFILE_B, driver: "telnyx", label: "B — customer-leg two-channel (TeXML)",
    topologies: ["inbound-main-customer", "outbound-main-customer"] as Topology[], declaredChannels: 2, channelIdentity: "guaranteed", capturesHold: "unknown",
    pausable: "yes", stoppable: "yes", captureStopMechanism: "stop", startBoundary: "join", processingRegion: null, capturesWhisper: "unknown" as const,
    evidenceRef: TELNYX_PROFILE_B_EVIDENCE },
} satisfies Record<DriverId, typeof recordingProfiles.$inferInsert>;

export function profileB(): string {
  return PROFILE_B_DECLARATIONS[driverConfig().id].id;
}
