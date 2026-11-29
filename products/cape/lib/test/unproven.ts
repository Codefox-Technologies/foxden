import { twilioDriver } from "@/lib/driver/twilio";
import { telnyxDriver } from "@/lib/driver/telnyx";

/**
 * Twilio parity: consult, Pause recording, listen, barge and outbound calls were proven on Twilio's real
 * calls and flipped on. The refusals for a line without that evidence (PRODUCT.md rule 4) are still the product's, so
 * the tests that pin them run Twilio as it was before its evidence: this puts the declarations back to unproven and
 * returns the function that restores them.
 */
export function unprovenTwilio(): () => void {
  const kept = { isolatesHeldMember: twilioDriver.isolatesHeldMember, recordingPause: twilioDriver.recordingPause,
    supervises: twilioDriver.supervises, placesOutboundCalls: twilioDriver.placesOutboundCalls };
  Object.assign(twilioDriver, { isolatesHeldMember: { evidenceRef: null, consultHoldMutes: false }, recordingPause: { evidenceRef: null, proof: "response" },
    supervises: { listen: "unknown", whisper: "unknown", barge: "unknown" }, placesOutboundCalls: false });
  return () => { Object.assign(twilioDriver, kept); };
}

/**
 * telnyx-recheck: consult and listen / whisper / barge, then Pause recording (r2), were proven on Telnyx's
 * real calls and flipped on. The refusal tests run Telnyx as it was before that evidence; returns the restore.
 */
export function unprovenTelnyx(): () => void {
  const kept = { isolatesHeldMember: telnyxDriver.isolatesHeldMember, supervises: telnyxDriver.supervises, recordingPause: telnyxDriver.recordingPause };
  Object.assign(telnyxDriver, { isolatesHeldMember: { evidenceRef: null, consultHoldMutes: false },
    supervises: { listen: "unknown", whisper: "unknown", barge: "unknown" }, recordingPause: { evidenceRef: null, proof: "response" } });
  return () => { Object.assign(telnyxDriver, kept); };
}

/**
 * telnyx-recheck ruling: Telnyx's pause is now proven by the update's response. The read-back proof — a list
 * that shows `paused`, the 2 s reads, "undone" and the automatic re-pause — is still the product's for a line whose reads
 * show a pause, so the tests that pin it run Telnyx declared as before the ruling; returns the restore.
 */
export function readProofTelnyx(): () => void {
  const kept = telnyxDriver.recordingPause;
  Object.assign(telnyxDriver, { recordingPause: { evidenceRef: null } });
  return () => { Object.assign(telnyxDriver, { recordingPause: kept }); };
}
