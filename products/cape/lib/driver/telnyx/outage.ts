import type { OutageListing } from "@/lib/driver/types";
import type { TelnyxApi } from "./api";
import { TELNYX_TERMINAL_CALL_STATUSES, telnyxIds } from "./fields";

/**
 * The Telnyx half of outage-voicemail recovery (`00` §2.4, VM-1, DR G5; the
 * engine half is `lib/recording/outage.ts`, unchanged). During an outage the
 * TeXML app's fallback document (`./fallback.ts`, in Telnyx Media Storage) answers with
 * a `<Record>`; its callback to us failed, so recovery lists Telnyx's calls to
 * each of our numbers and their recordings. A fallback voicemail is: an ended
 * call to exactly that number with a `v3:` id, and a completed, one-channel,
 * `RecordVerb` recording with a UUID id on it — the vocabulary of the TeXML
 * Recordings resource (OpenAPI `TexmlGetCallRecordingResponseBody`: `source`
 * `RecordVerb`, `channels` 1|2, `status` completed).
 *
 * `StartTime>` takes a UTC datetime (checked against the live API:
 * a date alone is refused, and the filter excludes a call started before it).
 * Times come back RFC 2822 (`Wed, 30 Sep 2026 06:05:45 +0000`). Pages of 20
 * (the most the TeXML list serves) follow `next_page_uri` (its `.json` form
 * 404s; the client drops it) and stop at an empty page (the API names a next
 * page even then), at the last page, or at `limit` calls — a safety bound far
 * above a day, so a busy day is read to its end (stage 3d: it used to stop at
 * 200 and could hide a voicemail). So that every pass of a busy day is not one
 * recordings read per call, a call read at least `SETTLED_AFTER_END_MS` after
 * it ended and found with no fallback recording is remembered (in this
 * process, for the lookback) and not asked again. Assumed, not verified live:
 * a `<Record>` recording is listed, in some state, well within ten minutes of
 * its call's end, and none appears on a call later. A call with one is always
 * asked again: its import may not have happened yet.
 *
 * Review EB B4: a Telnyx account can hold more than one Cape instance (staging
 * and production, a dev database seeded with the harness number), and the
 * Calls list is account-wide. A number's calls are listed only while Telnyx
 * has that number on THIS instance's TeXML app (`GET /v2/phone_numbers`, the
 * read `scripts/telnyx-setup.ts` checks the number with): a number on another
 * app is another instance's, and its fallback voicemails are never ours to
 * import. A number moved between apps inside the lookback is the residue.
 *
 * Decision D23 (founder) deletes an outage voicemail's provider
 * copy after our verified import too (`lib/recording/provider-copy.ts`), so
 * each recording says whether Telnyx's own records prove the call was routed
 * to this instance (`routedHere`) — all of:
 *  - the number is on our TeXML app (above);
 *  - the app's voice URL is this instance's, exactly as
 *    `scripts/telnyx-setup.ts --apply` sets it (`GET /v2/texml_applications`)
 *    — another instance configured with the same app id is not us;
 *  - neither the number's record nor the app's has changed since the call
 *    started (`updated_at` of each, before the call's `start_time`, which is
 *    whole seconds and so never later than the true start): the number was on
 *    this app, and the app pointed here, when Telnyx routed the call. That
 *    closes the residue. Any other change to either record also fails it,
 *    which only keeps a copy.
 * Without proof the voicemail is still imported (it may be ours), and keeps
 * Telnyx's copy. Assumption, not verified live: Telnyx bumps a number's
 * `updated_at` when its connection changes (both fields read live).
 */
/** The most calls one TeXML list page serves (the live API answers 422 above it). */
export const TEXML_LIST_PAGE_SIZE = 20;
const date = (value: unknown): Date | null => {
  if (typeof value !== "string" || !value) return null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
};

interface TexmlCall { sid: string; to: string; from?: string | null; status: string; start_time?: string | null; end_time?: string | null }
interface TexmlRecording { sid: string; call_sid: string; source: string; status: string; channels: number; duration?: string | null; start_time?: string | null }

/** A call read this long after it ended with no fallback recording on it will never have one. */
export const SETTLED_AFTER_END_MS = 10 * 60_000;
/** How long a call is remembered as examined: past any lookback the engine reads. */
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
      // D23: the last change to the routing — the number's record or the app's — or null if the app does not point here.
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
