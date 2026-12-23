import type twilio from "twilio";
import type { TwilioAccountRegion } from "@/lib/config/env";
import type { DeleteRecording, DownloadRecording, RecordingStatusFact } from "@/lib/driver/types";
import { RECORDING_DOWNLOAD_MS } from "@/lib/driver/recording-download";
import { twilioHost } from "./rest-client";

/**
 * From Twilio's own host only (the account region's): the API key never goes anywhere else. A URL that would leave
 * the host throws, which the import treats as a transport failure and retries.
 */
export type Transport = (url: string, auth: { user: string; pass: string }) => Promise<{ status: number; body: Buffer }>;

const httpDownload: Transport = async (url, auth) => {
  const res = await fetch(url, { headers: { authorization: `Basic ${Buffer.from(`${auth.user}:${auth.pass}`).toString("base64")}` },
    redirect: "error", signal: AbortSignal.timeout(RECORDING_DOWNLOAD_MS) });
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
};

export function twilioRecordingDownload(config: { apiKeySid: string; apiKeySecret: string; region?: TwilioAccountRegion; download?: Transport }): DownloadRecording {
  const host = twilioHost(config.region ?? "us1");
  return async ({ scope, id }, channels) => {
    const url = `https://${host}/2010-04-01/Accounts/${scope}/Recordings/${id}.wav?RequestedChannels=${channels}`;
    if (new URL(url).host !== host) throw new Error("recording_host_refused");
    return (config.download ?? httpDownload)(url, { user: config.apiKeySid, pass: config.apiKeySecret });
  };
}

/**
 * Called only once our copy is imported and re-verified. A 404 is "already gone"; anything else throws and the next
 * pass asks again. Runs beside the tick, never in it.
 */
export function twilioRecordingDelete(client: ReturnType<typeof twilio>, accountSid: string): DeleteRecording {
  return async ({ scope, id }) => {
    if (scope !== accountSid) throw new Error("recording_account_mismatch");
    if (!/^RE[0-9a-fA-F]{32}$/.test(id)) throw new Error("invalid_recording_sid");
    try { await client.recordings(id).remove(); return "deleted"; }
    catch (error) { if (typeof error === "object" && error !== null && (error as { status?: number }).status === 404) return "absent"; throw error; }
  };
}

const STATUSES = ["in-progress", "completed", "absent"] as const;

export function readRecordingStatus(body: string): RecordingStatusFact | null {
  const p = new URLSearchParams(body);
  const account = p.get("AccountSid"), sidValue = p.get("RecordingSid"), status = p.get("RecordingStatus");
  if (!account || !sidValue || !/^RE[0-9a-fA-F]{32}$/.test(sidValue) || !STATUSES.includes(status as typeof STATUSES[number])) return null;
  return { scope: account, recordingId: sidValue, callId: p.get("CallSid"), status: status as typeof STATUSES[number],
    startedAt: p.get("RecordingStartTime"), endedAt: null, durationSeconds: p.get("RecordingDuration"), channels: p.get("RecordingChannels"), errorCode: p.get("ErrorCode") };
}
