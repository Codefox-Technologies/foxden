import type { OutageListing } from "@/lib/driver/types";
import type { TelnyxApi } from "./api";
import { TELNYX_TERMINAL_CALL_STATUSES, telnyxIds } from "./fields";

/**
 * Finds the voicemails the fallback document took while we were down: ended calls to one of our numbers with a completed, one-channel `RecordVerb`
 * recording. API quirks: `StartTime>` takes a UTC datetime, never a date alone; pages are at most 20; `next_page_uri` is named even when the next page
 * is empty, so an empty page ends the walk. A call found with no recording well after it ended is remembered and not asked again.
 * The Calls list is account-wide and an account may hold several Cape instances, so a number's calls are listed only while it is on this instance's
 * TeXML app. `routedHere` says whether Telnyx's records prove the call was routed here: the app's voice URL is ours, and neither the number's nor the
 * app's `updated_at` is later than the call's start. Without that proof the voicemail is still imported, and keeps Telnyx's copy.
 */
/** The most calls one TeXML list page serves (the live API answers 422 above it). */
const TEXML_LIST_PAGE_SIZE = 20;
const date = (value: unknown): Date | null => {
  if (typeof value !== "string" || !value) return null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
};

interface TexmlCall { sid: string; to: string; from?: string | null; status: string; start_time?: string | null; end_time?: string | null }
interface TexmlRecording { sid: string; call_sid: string; source: string; status: string; channels: number; duration?: string | null; start_time?: string | null }

/** A call read this long after it ended with no fallback recording on it will never have one. */
const SETTLED_AFTER_END_MS = 10 * 60_000;
const EXAMINED_KEEP_MS = 72 * 3_600_000;

export function telnyxOutageListing(api: TelnyxApi, accountSid: string, texmlAppId: string, baseUrl: string, now: () => number = Date.now): OutageListing {
  const T = `/v2/texml/Accounts/${encodeURIComponent(accountSid)}`;
  const examined = new Map<string, number>();
  const ourVoiceUrl = `${baseUrl}/api/voice/telnyx/incoming`;
  return {
    scope: accountSid,
    async *list({ to, startedAfter, limit }) {
      const numbers = await api.get<{ data: Array<{ phone_number: string; connection_id: string | null; updated_at?: string | null }> }>("/v2/phone_numbers",
        { "filter[phone_number]": to });
      const number = numbers.data.find(n => n.phone_number === to);
      if (number?.connection_id !== texmlAppId) return;
      const { data: app } = await api.get<{ data: { voice_url?: string | null; updated_at?: string | null } }>(`/v2/texml_applications/${encodeURIComponent(texmlAppId)}`);
      const numberChanged = date(number.updated_at), appChanged = date(app.updated_at);
      const routingSince = app.voice_url === ourVoiceUrl && numberChanged && appChanged ? Math.max(numberChanged.getTime(), appChanged.getTime()) : null;
      for (const [sid, at] of examined) if (now() - at > EXAMINED_KEEP_MS) examined.delete(sid);
      let page = await api.get<{ calls: TexmlCall[]; next_page_uri?: string | null }>(`${T}/Calls`,
        { To: to, "StartTime>": startedAfter.toISOString(), PageSize: String(Math.min(limit, TEXML_LIST_PAGE_SIZE)) });
      let seen = 0;
      while (true) {
        for (const call of page.calls) {
          if (seen++ >= limit) return;
          if (call.to !== to || !TELNYX_TERMINAL_CALL_STATUSES.includes(call.status) || !telnyxIds.call(call.sid)) continue;
          if (examined.has(call.sid)) { yield { kind: "call" as const, known: true }; continue; }
          yield { kind: "call" as const };
          const callStart = date(call.start_time);
          const routedHere = routingSince !== null && callStart !== null && routingSince < callStart.getTime();
          const readAt = now();
          const recs = await api.get<{ recordings: TexmlRecording[] }>(`${T}/Calls/${encodeURIComponent(call.sid)}/Recordings.json`);
          const ended = date(call.end_time);
          if (ended && readAt - ended.getTime() >= SETTLED_AFTER_END_MS && !recs.recordings.some(r => r.source === "RecordVerb")) examined.set(call.sid, readAt);
          for (const rec of recs.recordings) {
            if (rec.call_sid !== call.sid || rec.source !== "RecordVerb" || rec.status !== "completed" || Number(rec.channels) !== 1 || !telnyxIds.uuid(rec.sid)) continue;
            const seconds = rec.duration == null || rec.duration === "" ? null : Number(rec.duration);
            yield { kind: "recording" as const,
              call: { id: call.sid, from: call.from ?? null, startTime: callStart, endTime: date(call.end_time) },
              recording: { id: rec.sid, durationSeconds: seconds !== null && Number.isFinite(seconds) ? seconds : null, startTime: date(rec.start_time) }, routedHere };
          }
        }
        if (!page.calls.length || !page.next_page_uri || seen >= limit) return;
        page = await api.getUri(page.next_page_uri);
      }
    },
  };
}
