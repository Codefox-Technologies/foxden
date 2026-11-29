import { recordingProfiles } from "@/lib/db/schema/recordings";
import { driverConfig } from "@/lib/driver/config";
import type { DriverId } from "@/lib/driver/types";

/**
 * Profile B (`05` v3 §5, RP-2): the customer's OWN call leg recorded on two channels — channel 1 the customer, channel 2
 * everything they hear — declared per driver and per topology with the evidence that proves it (RP-1, RP-4: at least 30
 * real calls a cell, the customer on channel 1 on every one). These declarations are migration 0079's rows, word for
 * word (`./capture.test.ts` holds the two together), so a database and the code that reads it say the same thing.
 * Pure: no database, so a unit test and a client can read them.
 */
export const PROFILE_B = "twilio-b-customer-leg";
/**
 * Telnyx slice 5 (DR G4): TeXML's "Request recording for a call" on the customer's CallSid, `RecordingChannels=dual`
 * — "first leg on channel A, and the rest on channel B" (OpenAPI `StartTeXMLCallRecording`). The recorded call is the
 * first leg, so channel 1 is the customer whatever the join order, the same map as Twilio's.
 */
export const TELNYX_PROFILE_B = "telnyx-b-customer-leg";

export type Topology = "inbound-main-customer" | "outbound-main-customer";

/**
 * G4's evidence on Twilio (M0 gate verdicts, Twilio parity, 14–). Outbound has 9 real calls, fewer
 * than RP-4's 30: the founder's ruling accepts those 9/9 for Twilio outbound (PRODUCT.md, rule 4).
 */
export const TWILIO_PROFILE_B_EVIDENCE = "inbound-main-customer: customer on channel 1 in 100/100 real Twilio calls — M0 gate G4, 28 Sep 2026 "
  + "(61/61; harness runs/2026-09-28.jsonl, scripts/m0-gates.ts) and harness 14–15 Oct 2026 (39/39, e.g. int_yQ7mVmNrJInXblbL); "
  + "outbound-main-customer: 9/9, tw-parity harness 14 Oct 2026 (8 E4 customer-on-channel-1, e.g. dial-answer int_3AhQQMUpUu9JfHHx; "
  + "1 dial-machine with the agent on channel 2 only) — founder ruling 2026-10-20: 9/9 accepted for Twilio outbound.";
/** G4 on Telnyx (E8 harness report, and every harness run after it to). */
export const TELNYX_PROFILE_B_EVIDENCE = "inbound-main-customer: customer on channel 1 in 296/296 real Telnyx calls, harness 7–17 Oct 2026 "
  + "(E8, runs/2026-10-07.jsonl, e.g. int_TLsl42bmY0NxVgez); outbound-main-customer: 36/36, harness 10–16 Oct 2026 "
  + "(29 E4 customer-on-channel-1, e.g. dial-answer int_QmqIzYeKLOFMTWkd; 7 dial-machine with the agent on channel 2 only).";

/** The two declarations, exactly as 0079 writes them (`recording_profiles`; `./capture.test.ts` holds the two together). */
export const PROFILE_B_DECLARATIONS = {
  twilio: { id: PROFILE_B, driver: "twilio", label: "B — customer-leg two-channel", topologies: ["inbound-main-customer", "outbound-main-customer"] as Topology[],
    declaredChannels: 2, channelIdentity: "guaranteed", capturesHold: "unknown", pausable: "yes", stoppable: "yes", captureStopMechanism: "stop",
    startBoundary: "join", processingRegion: "us1", evidenceRef: TWILIO_PROFILE_B_EVIDENCE },
  // Telnyx publishes no processing region for it; TeXML can pause and stop a call recording (`UpdateTeXMLCallRecording`). Stage 5e (SV-3): the
  // recorded leg is the customer's own, so a whisper should reach the coached agent only — but that is said only from the `supervise`
  // hear-matrix's channel 2 (review M3, 0055): unknown until then.
  telnyx: { id: TELNYX_PROFILE_B, driver: "telnyx", label: "B — customer-leg two-channel (TeXML)",
    topologies: ["inbound-main-customer", "outbound-main-customer"] as Topology[], declaredChannels: 2, channelIdentity: "guaranteed", capturesHold: "unknown",
    pausable: "yes", stoppable: "yes", captureStopMechanism: "stop", startBoundary: "join", processingRegion: null, capturesWhisper: "unknown" as const,
    evidenceRef: TELNYX_PROFILE_B_EVIDENCE },
} satisfies Record<DriverId, typeof recordingProfiles.$inferInsert>;

/** The instance driver's profile B: what a new customer-leg recording is planned under. */
export function profileB(): string {
  return PROFILE_B_DECLARATIONS[driverConfig().id].id;
}
