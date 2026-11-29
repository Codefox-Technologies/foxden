import type { RecordingCapture } from "./capture";

/**
 * What Admin says is being recorded (0079), in one place: Recording's header and panel, the Setup checklist's reading
 * and Settings → AI's checks all read these words, so no screen can say "Recording on" while no call could be recorded.
 * Pure and client-safe.
 */
export type CaptureTone = "on" | "off" | "warn";
const DRIVERS: Record<string, string> = { twilio: "Twilio", telnyx: "Telnyx" };

export function captureWords(c: RecordingCapture): { tone: CaptureTone; label: string; detail: string; notice: string | null } {
  const line = DRIVERS[c.driver] ?? c.driver;
  const notice = c.notice !== null ? `Inbound callers hear “${c.notice}” before they join the queue.`
    : c.inbound ? "Inbound callers are not told their call is recorded: the notice is off." : null;
  // A voicemail is the caller's own message and is kept whatever the policy says (`lib/engine/voicemail.ts`): "no call
  // is recorded" said otherwise.
  if (!c.recordCalls) return { tone: "off", label: "Recording off", detail: "No conversation is recorded. Voicemails callers leave are still kept.", notice: null };
  if (!c.inbound && !c.outbound) return { tone: "warn", label: "Not recording",
    detail: `Recording is on, but no call can be recorded on this ${line} line yet: its recording method hasn’t been proven on enough real calls.`, notice: null };
  if (c.inbound && c.outbound) return { tone: "on", label: "Recording on",
    detail: "Inbound and outbound calls are recorded, on numbers whose own switch is on. Outbound calls carry no spoken notice.", notice };
  if (c.inbound) return { tone: "on", label: "Recording on",
    detail: `Inbound calls are recorded, on numbers whose own switch is on. Outbound calls are not recorded yet: recording them on ${line} hasn’t been proven on enough real calls.`, notice };
  return { tone: "on", label: "Recording on",
    detail: `Outbound calls are recorded, on numbers whose own switch is on; they carry no spoken notice. Inbound calls are not recorded yet: recording them on ${line} hasn’t been proven on enough real calls.`, notice: null };
}
