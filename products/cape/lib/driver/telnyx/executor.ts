import { RECORDING_PAUSE_READ_GAP_MS, RECORDING_PAUSE_READS, type ProviderMutations, type SendBudgets } from "@/lib/driver/types";
import { TELNYX_DEFAULT_TIMEOUT_MS, type TelnyxApi } from "./api";
import { holdMusicUrl } from "./hold-audio";
import { RECORDING_START_TIMEOUT_MS, startTelnyxRecording } from "./record-start";
import { ORIGINATE_TIMEOUT_MS, telnyxOriginate } from "./originate";

/**
 * The participant update's own timeout. Real call
 * (`int_HqWMCpAU81oceQJp`): the client's 2 s default aborted the `Hold=true`
 * update at 2.006 s and Telnyx dropped it (the caller kept hearing the agent),
 * while `Hold=false` with no URL answered in 0.84 s — with `HoldUrl` Telnyx
 * resolves our document before it answers. 5 s is the ceiling the serial tick
 * allows: this request plus the 2 s read-back must stay inside the 10 s
 * executor lease (`TELNYX_SEND_BUDGETS` below; review E7 C4).
 */
export const HOLD_UPDATE_TIMEOUT_MS = 5000;
/**
 * Review E7 C3: ending a call has its own timeout too. Since slice 6 it is the
 * money-stopping mutation for an external leg (a failed transfer, TX-1, the
 * cap), and Telnyx mutations have taken over 2 s (above). A slow 2xx aborted at
 * the client's default would leave the termination `uncertain`, never re-sent
 * — the leg then ends only by `Timeout`/`TimeLimit`. Same ceiling as the hold.
 */
export const TERMINATE_TIMEOUT_MS = 5000;

/**
 * Stage 5d: a recording pause or resume (`POST …/Calls/{CallSid}/Recordings/{sid}.json` with `Status=paused|in-progress`,
 * OpenAPI `UpdateTeXMLCallRecording` [T6]) has the recording start's timeout. Convergent — asking for the state it is
 * in changes nothing — so a 429 is waited out inside it. Its effect is read back from the call's recordings list (its
 * `status` enum includes `paused`): up to two reads half a second apart in the dispatch (`RECORDING_PAUSE_READS`), then
 * the engine's read pass.
 */
export const RECORDING_PAUSE_TIMEOUT_MS = RECORDING_START_TIMEOUT_MS;

/**
 * Review E7 C4: what each mutation can take at worst, from the timeouts above
 * (reads and the redirect keep the client's default). Every one fits inside a
 * fresh 10 s lease with room for the fence's own transaction.
 *  - `hold`: the update, then the one participant read-back (G2);
 *  - `redirect`: the recordings list, one stop and the update. Profile B starts
 *    one recording per call and a start is never re-sent, so at most one runs.
 *    Full review m4: the list or our bound sids can still name more than one, so
 *    every stop shares that one stop's time (`stopRunningRecordings`).
 */
export const TELNYX_SEND_BUDGETS: SendBudgets = {
  terminate: TERMINATE_TIMEOUT_MS,
  hold: HOLD_UPDATE_TIMEOUT_MS + TELNYX_DEFAULT_TIMEOUT_MS,
  originateIntoSession: ORIGINATE_TIMEOUT_MS,
  startRecording: RECORDING_START_TIMEOUT_MS,
  redirect: TELNYX_DEFAULT_TIMEOUT_MS + RECORDING_START_TIMEOUT_MS + TELNYX_DEFAULT_TIMEOUT_MS,
  // Stage 5d: the update, then up to `RECORDING_PAUSE_READS` reads of the call's recordings `RECORDING_PAUSE_READ_GAP_MS` apart.
  setRecordingPaused: RECORDING_PAUSE_TIMEOUT_MS + RECORDING_PAUSE_READS * TELNYX_DEFAULT_TIMEOUT_MS + (RECORDING_PAUSE_READS - 1) * RECORDING_PAUSE_READ_GAP_MS,
  // Stage 5e: the participant update, then the one participant read-back (as a hold's).
  setMember: HOLD_UPDATE_TIMEOUT_MS + TELNYX_DEFAULT_TIMEOUT_MS,
};

/**
 * Review E7 B2: before a max-wait redirect moves a caller whose profile-B call
 * recording may be running into the voicemail document, stop that recording
 * (`POST …/Calls/{CallSid}/Recordings/{sid}.json` `Status=stopped`, OpenAPI
 * `UpdateTeXMLCallRecording`; the call's recordings from `FetchTeXMLCallRecordings`).
 * Telnyx documents neither concurrent recordings on one call nor whether a
 * redirect stops a REST-started one, so the voicemail `<Record>` must not depend
 * on either. Listing (rather than our bound sid) also catches a start whose
 * response was lost. Best effort by design: a failed read or stop still lets
 * the redirect go — a caller is never stranded in the queue to keep a recording
 * tidy; that failure leaves only the undocumented case the review describes.
 */
async function stopRunningRecordings(api: TelnyxApi, callPath: string, known: string[] = []): Promise<void> {
  let listed: Array<{ sid?: unknown; status?: unknown }> = [];
  try { listed = (await api.get<{ recordings?: Array<{ sid?: unknown; status?: unknown }> }>(`${callPath}/Recordings.json`)).recordings ?? []; }
  catch { /* best effort: our own recordings are still stopped below */ }
  // telnyx-recheck (spike-04): Telnyx's list never shows a running recording, so our own bound recordings are
  // stopped unless the list says they are over; the list still catches a start whose response was lost.
  const over = new Set(listed.filter(r => typeof r.sid === "string" && r.status !== "in-progress" && r.status !== "paused").map(r => r.sid as string));
  const running = listed.filter(r => r.status === "in-progress" || r.status === "paused").map(r => r.sid);
  const sids = [...new Set([...running, ...known.filter(sid => !over.has(sid))])];
  // Full review m4: all the stops together get the one stop's time the send budget reserves, never 3 s each.
  const until = Date.now() + RECORDING_START_TIMEOUT_MS;
  for (const sid of sids) {
    if (typeof sid !== "string" || !/^[0-9a-f-]{36}$/i.test(sid)) continue;
    const left = until - Date.now();
    if (left <= 0) break; // best effort: the redirect goes on time rather than every recording being asked
    try { await api.postForm(`${callPath}/Recordings/${encodeURIComponent(sid)}.json`, { Status: "stopped" }, { timeoutMs: left }); }
    catch { /* best effort: see above */ }
  }
}

/**
 * The executor's mutations on TeXML (slice 2). Each refuses a scope other than
 * the configured account before anything is sent.
 *
 *  - `terminate`: `POST …/Calls/{CallSid}` with `Status=completed` — "Setting
 *    the status to completed ends the call" (OpenAPI `UpdateTexmlCall`);
 *  - `redirect`: the same update with `Texml` = the enumerated document,
 *    rendered from the committed plan (ES-11). Only the max-wait redirect uses
 *    it; since slice 3 a staffed Telnyx line queues callers, so it is reachable,
 *    and still unproven on a real call. With a profile-B recording running it
 *    first stops it (`stopRunningRecordings`, review E7 B2);
 *  - `hold` (slice 4): `POST …/Conferences/{ConferenceSid}/Participants/{CallSid}`
 *    with `Hold` (OpenAPI `UpdateTexmlConferenceParticipant`), convergent, so a
 *    429 is waited out within its 5 s like the termination's (`./api.ts`). Telnyx supplies
 *    no hold music of its own, so a hold names ours: `HoldUrl` is a TeXML
 *    document (fetched with `HoldMethod=GET`, no credentials) looping our
 *    generated WAV, at `/api/voice/telnyx/hold-music`. Never Telnyx Media
 *    Storage's `/v2/media/<name>` (`./hold-audio.ts`). A 2xx proves only that Telnyx took the
 *    request; the effect is proven by reading the participant back (G2,
 *    `lib/executor/cleanup.ts` `dispatchHolds`);
 *  - `startRecording` (slice 5, profile B): `./record-start.ts`;
 *  - `setRecordingPaused` (stage 5d): the profile-B recording's `Status=paused|in-progress`, proven by the response's `status`;
 *  - external origination (slice 6): TeXML Participants create into the
 *    caller's conference, `./originate.ts`.
 */
/** `texmlAppId` (stage 3a): the TeXML app an outbound call's customer leg is placed on (`./originate.ts`). */
export function telnyxMutations(api: TelnyxApi, accountSid: string, baseUrl: string, texmlAppId: string | null = null): ProviderMutations {
  const call = (sid: string) => `/v2/texml/Accounts/${encodeURIComponent(accountSid)}/Calls/${encodeURIComponent(sid)}`;
  return {
    async terminate({ accountSid: account, callSid }) {
      if (account !== accountSid) throw new Error("cleanup_account_mismatch");
      // Convergent (ending an ended call ends nothing more): a 429 is waited out inside the same 5 s (`./api.ts`).
      await api.postForm(call(callSid), { Status: "completed" }, { timeoutMs: TERMINATE_TIMEOUT_MS, retry: true });
    },
    async redirect({ accountSid: account, callSid, twiml, stopCallRecordings, recordingSids }) {
      if (account !== accountSid) throw new Error("redirect_account_mismatch");
      if (stopCallRecordings) await stopRunningRecordings(api, call(callSid), recordingSids);
      await api.postForm(call(callSid), { Texml: twiml });
    },
    async hold({ accountSid: account, conferenceSid, callSid, hold, mute }) {
      if (account !== accountSid) throw new Error("hold_account_mismatch");
      // Stage 5c: `Muted` only where the driver's isolation says a consult's hold must also mute (OpenAPI `Muted`, same update).
      const muted: Record<string, string> = typeof mute === "boolean" ? { Muted: String(mute) } : {};
      await api.postForm(`/v2/texml/Accounts/${encodeURIComponent(accountSid)}/Conferences/${encodeURIComponent(conferenceSid)}/Participants/${encodeURIComponent(callSid)}`,
        hold ? { Hold: "true", HoldUrl: holdMusicUrl(baseUrl), HoldMethod: "GET", ...muted } : { Hold: "false", ...muted }, { timeoutMs: HOLD_UPDATE_TIMEOUT_MS, retry: true });
    },
    originateIntoSession: telnyxOriginate(api, accountSid, baseUrl, texmlAppId),
    startRecording: startTelnyxRecording(api, accountSid, baseUrl),
    /**
     * Stage 5e (plan 04 Phase 4, [T1]): a supervisor's mode is the participant update's `Muted`, `Coaching` and
     * `CallSidToCoach` (OpenAPI `UpdateTexmlConferenceParticipant`). Listen: `Muted=true`, `Coaching=false`. Whisper:
     * `Muted=false`, `Coaching=true`, `CallSidToCoach` = the coached agent's CallSid. Barge: `Muted=false`,
     * `Coaching=false`. Convergent (the same state asked twice changes nothing), so a 429 is waited out inside its 5 s.
     */
    async setMember({ accountSid: account, conferenceSid, callSid, muted, coaching, coachCallSid }) {
      if (account !== accountSid) throw new Error("member_account_mismatch");
      if (coaching && !coachCallSid) throw new Error("coaching_needs_a_call");
      await api.postForm(`/v2/texml/Accounts/${encodeURIComponent(accountSid)}/Conferences/${encodeURIComponent(conferenceSid)}/Participants/${encodeURIComponent(callSid)}`,
        { Muted: String(muted), Coaching: String(coaching), ...(coaching ? { CallSidToCoach: coachCallSid! } : {}) }, { timeoutMs: HOLD_UPDATE_TIMEOUT_MS, retry: true });
    },
    async setRecordingPaused({ accountSid: account, callSid, recordingSid, paused }) {
      if (account !== accountSid) throw new Error("recording_account_mismatch");
      if (!/^[0-9a-f-]{36}$/i.test(recordingSid)) throw new Error("invalid_recording_sid");
      // telnyx-recheck ruling: the response's own `status` is the proof (`recordingPause.proof: "response"`) — Telnyx's list never
      // shows a running recording (spike-04, int_ANGfgXnMsvzlsX1c). A response without one leaves the command uncertain.
      const r = await api.postForm<{ status?: unknown }>(`${call(callSid)}/Recordings/${encodeURIComponent(recordingSid)}.json`,
        { Status: paused ? "paused" : "in-progress" }, { timeoutMs: RECORDING_PAUSE_TIMEOUT_MS, retry: true });
      return typeof r?.status === "string" ? { status: r.status } : undefined;
    },
  };
}
