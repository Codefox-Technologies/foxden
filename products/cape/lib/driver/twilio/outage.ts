import type { OutageListing } from "@/lib/driver/types";
import { TWILIO_TERMINAL_CALL_STATUSES } from "./statuses";

/**
 * The Twilio half of outage-voicemail recovery (`00` §2.4, VM-1; the engine
 * half is `lib/recording/outage.ts`). During an outage the number's fallback
 * TwiML Bin answers with a `<Record>`; its callback to us failed, so recovery
 * lists the provider's calls to each of our numbers and their recordings.
 * What counts as a fallback voicemail is Twilio's vocabulary, so it is decided
 * here: an ended `CA…` call to exactly that number, and a completed, mono,
 * `RecordVerb` (`<Record>`, never `StartCallRecordingAPI`) `RE…` recording on it.
 */
export interface ProviderCall { sid: string; to: string; from: string | null; startTime: Date | null; endTime: Date | null; status: string }
export interface ProviderRecording { sid: string; callSid: string; source: string; channels: number; durationSeconds: number | null; status: string; startTime: Date | null }
/** The two Twilio list calls recovery makes, as `connect` wires them to the REST client. */
export interface OutageProvider {
  accountSid: string;
  listCalls(args: { to: string; startedAfter: Date; limit: number }): Promise<ProviderCall[]>;
  listRecordings(callSid: string): Promise<ProviderRecording[]>;
}

export function twilioOutageListing(provider: OutageProvider): OutageListing {
  return {
    scope: provider.accountSid,
    // Lazy, like the loop it replaced: a call's recordings are listed only
    // once the caller has finished with the previous call's.
    async *list({ to, startedAfter, limit }) {
      for (const call of await provider.listCalls({ to, startedAfter, limit })) {
        if (call.to !== to || !TWILIO_TERMINAL_CALL_STATUSES.includes(call.status) || !/^CA[0-9a-fA-F]{32}$/.test(call.sid)) continue;
        yield { kind: "call" as const };
        for (const rec of await provider.listRecordings(call.sid)) {
          if (rec.callSid !== call.sid || rec.source !== "RecordVerb" || rec.status !== "completed" || rec.channels !== 1 || !/^RE[0-9a-fA-F]{32}$/.test(rec.sid)) continue;
          yield { kind: "recording" as const, call: { id: call.sid, from: call.from, startTime: call.startTime, endTime: call.endTime },
            // D23: never proven here — Twilio (parked) cannot delete its copy anyway.
            recording: { id: rec.sid, durationSeconds: rec.durationSeconds, startTime: rec.startTime }, routedHere: false };
        }
      }
    },
  };
}
