import type { OutageListing } from "@/lib/driver/types";
import { TWILIO_TERMINAL_CALL_STATUSES } from "./statuses";

/**
 * Finds the voicemails the fallback Bin took while we were down: an ended `CA…` call to exactly that number with a
 * completed, mono, `RecordVerb` (`<Record>`, never `StartCallRecordingAPI`) recording.
 */
export interface ProviderCall { sid: string; to: string; from: string | null; startTime: Date | null; endTime: Date | null; status: string }
export interface ProviderRecording { sid: string; callSid: string; source: string; channels: number; durationSeconds: number | null; status: string; startTime: Date | null }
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
            // Never proven here, so Twilio's copy is kept.
            recording: { id: rec.sid, durationSeconds: rec.durationSeconds, startTime: rec.startTime }, routedHere: false };
        }
      }
    },
  };
}
