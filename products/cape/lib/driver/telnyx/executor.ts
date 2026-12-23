import { RECORDING_PAUSE_READ_GAP_MS, RECORDING_PAUSE_READS, type ProviderMutations, type SendBudgets } from "@/lib/driver/types";
import { TELNYX_DEFAULT_TIMEOUT_MS, type TelnyxApi } from "./api";
import { holdMusicUrl } from "./hold-audio";
import { RECORDING_START_TIMEOUT_MS, startTelnyxRecording } from "./record-start";
import { ORIGINATE_TIMEOUT_MS, telnyxOriginate } from "./originate";

/**
 * With `HoldUrl`, Telnyx resolves our document before it answers, which takes over the client's 2 s default; an aborted update is dropped and the
 * caller keeps hearing the agent. 5 s is the ceiling: this plus the 2 s read-back must stay inside the 10 s executor lease.
 */
const HOLD_UPDATE_TIMEOUT_MS = 5000;
/**
 * A slow 2xx aborted at the client's default would leave the termination `uncertain`, never re-sent, and the leg would run on, costing money, until
 * its `Timeout` or `TimeLimit`. Same ceiling as the hold.
 */
const TERMINATE_TIMEOUT_MS = 5000;

/** Convergent: asking for the state it is in changes nothing, so a 429 is waited out inside it. */
const RECORDING_PAUSE_TIMEOUT_MS = RECORDING_START_TIMEOUT_MS;

/**
 * What each mutation can take at worst, from the timeouts above. Every one must fit inside a fresh 10 s lease with room for the fence's own
 * transaction. `redirect` is the recordings list, one stop and the update; every stop shares that one stop's time.
 */
export const TELNYX_SEND_BUDGETS: SendBudgets = {
  terminate: TERMINATE_TIMEOUT_MS,
  hold: HOLD_UPDATE_TIMEOUT_MS + TELNYX_DEFAULT_TIMEOUT_MS,
  originateIntoSession: ORIGINATE_TIMEOUT_MS,
  startRecording: RECORDING_START_TIMEOUT_MS,
  redirect: TELNYX_DEFAULT_TIMEOUT_MS + RECORDING_START_TIMEOUT_MS + TELNYX_DEFAULT_TIMEOUT_MS,
  setRecordingPaused: RECORDING_PAUSE_TIMEOUT_MS + RECORDING_PAUSE_READS * TELNYX_DEFAULT_TIMEOUT_MS + (RECORDING_PAUSE_READS - 1) * RECORDING_PAUSE_READ_GAP_MS,
  setMember: HOLD_UPDATE_TIMEOUT_MS + TELNYX_DEFAULT_TIMEOUT_MS,
};

/**
 * Before a max-wait redirect moves a caller into the voicemail document, stop any running call recording: Telnyx documents neither concurrent
 * recordings nor whether a redirect stops one. Listing also catches a start whose response was lost. Best effort: a failed stop still lets the
 * redirect go, as a caller is never stranded in the queue to keep a recording tidy.
 */
async function stopRunningRecordings(api: TelnyxApi, callPath: string, known: string[] = []): Promise<void> {
  let listed: Array<{ sid?: unknown; status?: unknown }> = [];
  try { listed = (await api.get<{ recordings?: Array<{ sid?: unknown; status?: unknown }> }>(`${callPath}/Recordings.json`)).recordings ?? []; }
  catch { /* best effort: our own recordings are still stopped below */ }
  // Telnyx's list never shows a running recording, so our own bound recordings are stopped unless the list says they
  // are over.
  const over = new Set(listed.filter(r => typeof r.sid === "string" && r.status !== "in-progress" && r.status !== "paused").map(r => r.sid as string));
  const running = listed.filter(r => r.status === "in-progress" || r.status === "paused").map(r => r.sid);
  const sids = [...new Set([...running, ...known.filter(sid => !over.has(sid))])];
  // All the stops together get the one stop's time the send budget reserves, never 3 s each.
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
 * Each refuses a scope other than the configured account before anything is sent. Telnyx supplies no hold music of its own, so a hold names ours:
 * `HoldUrl` is a TeXML document fetched with no credentials, never Media Storage's `/v2/media/<name>` (`./hold-audio.ts`). A 2xx proves only that
 * Telnyx took the request; a hold is proven by reading the participant back.
 */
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
      const muted: Record<string, string> = typeof mute === "boolean" ? { Muted: String(mute) } : {};
      await api.postForm(`/v2/texml/Accounts/${encodeURIComponent(accountSid)}/Conferences/${encodeURIComponent(conferenceSid)}/Participants/${encodeURIComponent(callSid)}`,
        hold ? { Hold: "true", HoldUrl: holdMusicUrl(baseUrl), HoldMethod: "GET", ...muted } : { Hold: "false", ...muted }, { timeoutMs: HOLD_UPDATE_TIMEOUT_MS, retry: true });
    },
    originateIntoSession: telnyxOriginate(api, accountSid, baseUrl, texmlAppId),
    startRecording: startTelnyxRecording(api, accountSid, baseUrl),
    /**
     * Listen: `Muted=true`, `Coaching=false`. Whisper: `Muted=false`, `Coaching=true`, `CallSidToCoach` = the coached agent's CallSid. Barge:
     * `Muted=false`, `Coaching=false`. Convergent, so a 429 is waited out.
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
      // The response's own `status` is the proof: Telnyx's list never shows a running recording. A response without one
      // leaves the command uncertain.
      const r = await api.postForm<{ status?: unknown }>(`${call(callSid)}/Recordings/${encodeURIComponent(recordingSid)}.json`,
        { Status: paused ? "paused" : "in-progress" }, { timeoutMs: RECORDING_PAUSE_TIMEOUT_MS, retry: true });
      return typeof r?.status === "string" ? { status: r.status } : undefined;
    },
  };
}
