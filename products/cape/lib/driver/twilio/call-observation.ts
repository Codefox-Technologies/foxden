import type { EachItem } from "@/lib/driver/types";
import { normalizeCallStatus, normalizePendingCallStatus, type CallStatusReader } from "@/lib/driver/intake/call-status";
import { providerTime } from "@/lib/driver/intake/fields";
import { callStatusKey } from "./dedupe";
import { scalar, sequence, sid } from "./fields";
import { TWILIO_TERMINAL_CALL_STATUSES } from "./statuses";

export { originationInFlightSql, UNBOUND_ORIGINATION_GRACE_SECONDS } from "@/lib/driver/intake/call-status";

/** Twilio's call status callback, read (`AccountSid`/`CallSid` as SIDs, [T1]); the rest is `lib/driver/intake/call-status.ts`. */
export function twilioCallStatusReader(configuredAccount: string): CallStatusReader {
  return {
    driver: "twilio",
    terminal: TWILIO_TERMINAL_CALL_STATUSES,
    read(p) {
      const a = scalar(p, "AccountSid"), c = scalar(p, "CallSid"), s = scalar(p, "CallStatus");
      if (!sid("AC", a) || !sid("CA", c) || !s) throw new Error("invalid_call_identity");
      // Plan 03 P1 (Twilio parity): a final status's `SipResponseCode` decides an outbound call's system outcome (invalid
      // number, network failure), as Telnyx's `SipHangupCause` does; kept only on an outbound customer leg (the intake).
      return { scope: a!, call: c!, status: s, sequence: sequence(scalar(p, "SequenceNumber")), providerTime: providerTime(p, "Timestamp"),
        sipCause: scalar(p, "SipResponseCode") };
    },
    stableKey: callStatusKey,
    ours: f => f.scope === configuredAccount,
  };
}

/** OB-1/OBS-25 for Twilio call status callbacks: the receipt has already committed. */
export function normalizeCallStatusReceipt(inboxId: bigint, configuredAccount: string): Promise<void> {
  return normalizeCallStatus(twilioCallStatusReader(configuredAccount), inboxId);
}

/** Recover verified Twilio callbacks stranded between durable intake and normalization. */
export function normalizePendingCallStatusReceipts(account: string, each?: EachItem): Promise<void> {
  return normalizePendingCallStatus(twilioCallStatusReader(account), each);
}
