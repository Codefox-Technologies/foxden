import type { InventoryPage, ProviderReads } from "@/lib/driver/types";
import { isNotFound, TelnyxApiError, type TelnyxApi } from "./api";

/**
 * The reconciler and inventory reads (`ProviderReads`) over the TeXML REST API
 * (slice 2). Each was checked read-only against the live API:
 *
 *  - `GET /v2/texml/Accounts/{account}/Calls/{CallSid}` answers a finished call
 *    (still listed an hour after it ended) with Twilio-shaped `status`; an
 *    unknown id is a 404 → `null` (`absent-now`, never proof);
 *  - the TeXML Calls list takes only terminal `Status` values, so **live calls**
 *    come from `GET /v2/connections/{TeXML app id}/active_calls`, whose
 *    `call_control_id` is the TeXML `CallSid` (cursor paging);
 *  - `GET …/Conferences?Status=in-progress` pages by `next_page_uri`, and names
 *    a next page even when this one is empty — so an empty page ends the walk;
 *  - participants have `hold` but no label; recordings of a call are
 *    `…/Calls/{CallSid}/Recordings.json`.
 */
/** The TeXML API refuses PageSize > 20 (422, seen live not in the docs). */
const PAGE_SIZE = 20;
const enc = encodeURIComponent;

interface TexmlPage { next_page_uri?: string | null }

export function telnyxReads(api: TelnyxApi, configuredAccount: string, texmlAppId: string, agentConnectionId?: string): ProviderReads {
  const same = (account: string) => { if (account !== configuredAccount) throw new Error("read_account_mismatch"); };
  const T = `/v2/texml/Accounts/${enc(configuredAccount)}`;
  const orNull = async <R>(read: () => Promise<R>): Promise<R | null> => {
    try { return await read(); } catch (error) { if (isNotFound(error)) return null; throw error; }
  };

  // Slice 3: agents' browser legs live on the credential connection, so the
  // live-call walk covers the TeXML app, then that connection.
  const connections = agentConnectionId ? [texmlAppId, agentConnectionId] : [texmlAppId];
  function activeCalls(index: number, after: string | null): () => Promise<InventoryPage> {
    return async () => {
      const page = await api.get<{ data: Array<{ call_control_id: string }>; meta?: { cursors?: { after?: string | null } } }>(
        `/v2/connections/${enc(connections[index])}/active_calls`, { "page[size]": String(PAGE_SIZE), ...(after ? { "page[after]": after } : {}) });
      const cursor = page.data.length ? page.meta?.cursors?.after ?? null : null;
      const next = cursor ? activeCalls(index, cursor) : index + 1 < connections.length ? activeCalls(index + 1, null) : null;
      return { sids: page.data.map(c => c.call_control_id), next };
    };
  }
  function conferences(uri: string | null): () => Promise<InventoryPage> {
    return async () => {
      const page = uri ? await api.getUri<TexmlPage & { conferences: Array<{ sid: string }> }>(uri)
        : await api.get<TexmlPage & { conferences: Array<{ sid: string }> }>(`${T}/Conferences`, { Status: "in-progress", PageSize: String(PAGE_SIZE) });
      const next = page.conferences.length && page.next_page_uri ? page.next_page_uri : null;
      return { sids: page.conferences.map(c => c.sid), next: next ? conferences(next) : null };
    };
  }

  return {
    async fetchCall(account, callSid) {
      same(account);
      return orNull(async () => ({ status: String((await api.get<{ status: string }>(`${T}/Calls/${enc(callSid)}`)).status) }));
    },
    async listCallRecordings(account, callSid) {
      same(account);
      const page = await api.get<{ recordings: Array<{ sid: string; status: string }> }>(`${T}/Calls/${enc(callSid)}/Recordings.json`);
      return page.recordings.map(r => ({ sid: r.sid, status: r.status }));
    },
    async fetchParticipant(account, conferenceSid, callSid) {
      same(account);
      // Review E3 C1: a `completed` participant (OpenAPI `ParticipantResource.status`) has left and reads
      // `hold: false` — absent-now, never evidence that an unhold took.
      const p = await orNull(async () => api.get<{ hold: boolean; muted?: unknown; coaching?: unknown; coaching_call_sid?: unknown; status?: string }>(
        `${T}/Conferences/${enc(conferenceSid)}/Participants/${enc(callSid)}`));
      // Stage 5c: `muted` too, where the read carries it — the read-back of a consult hold that also mutes. Stage 5e:
      // `coaching` and `coaching_call_sid` (OpenAPI `ParticipantResource` [T3]) — a supervisor's mode, read back.
      return p && p.status !== "completed" ? { hold: p.hold === true, ...(typeof p.muted === "boolean" ? { muted: p.muted } : {}),
        ...(typeof p.coaching === "boolean" ? { coaching: p.coaching } : {}),
        ...(p.coaching_call_sid === null || typeof p.coaching_call_sid === "string" ? { coachingCallSid: p.coaching_call_sid || null } : {}) } : null;
    },
    async listParticipants(account, conferenceSid) {
      same(account);
      // TeXML participants carry no label: a label-matched lookup finds nothing, never a guess.
      return orNull(async () => (await api.get<{ participants: Array<{ call_sid: string }> }>(`${T}/Conferences/${enc(conferenceSid)}/Participants`))
        .participants.map(p => ({ callSid: p.call_sid, label: null })));
    },
    // Review F1b: `GET …/Conferences/{sid}` answers an ended conference with `status: completed` (and
    // `reason_conference_ended`), checked read-only on the spike's own room; an unknown sid is a 404.
    // Final gate (live on the spike): a conference ended long enough ago is no longer `completed` but a 422
    // `90019` "Conference has already ended" — the provider's own word that it ended, so read as `completed`; any other
    // 422 still throws (the room read skips it and asks again).
    async fetchConference(account, conferenceSid) {
      same(account);
      try {
        return await orNull(async () => ({ status: String((await api.get<{ status: string }>(`${T}/Conferences/${enc(conferenceSid)}`)).status) }));
      } catch (error) {
        if (error instanceof TelnyxApiError && error.status === 422 && error.reason?.startsWith("90019 ")) return { status: "completed" };
        throw error;
      }
    },
    // Slice 6: TeXML participants are addressable by the `Label` we created them with
    // (OpenAPI `GetTexmlConferenceParticipant`, `{call_sid_or_participant_label}`), though
    // their list carries no label. A 404 (no such participant now) is absent-now.
    async fetchParticipantByLabel(account, conferenceSid, label) {
      same(account);
      const p = await orNull(async () => api.get<{ call_sid?: unknown; status?: unknown }>(`${T}/Conferences/${enc(conferenceSid)}/Participants/${enc(label)}`));
      return p && typeof p.call_sid === "string" ? { callSid: p.call_sid, status: String(p.status ?? "") } : null;
    },
    // Slice 7: a join whose room was never bound — `GET …/Conferences?FriendlyName=` (OpenAPI `GetTexmlConferences`
    // documents the filter). Our `med_` ids are random, so more than one match is never guessed between.
    async findConference(account, friendlyName) {
      same(account);
      const page = await api.get<{ conferences: Array<{ sid: string; friendly_name?: string }> }>(`${T}/Conferences`,
        { FriendlyName: friendlyName, Status: "in-progress", PageSize: String(PAGE_SIZE) });
      const named = page.conferences.filter(c => c.friendly_name === friendlyName);
      return named.length === 1 ? named[0].sid : null;
    },
    // Slice 6: the Calls list for an origination whose response was lost. `StartTime>` takes
    // a UTC datetime (`./outage.ts`, checked live); pages of at most 20 (the 422 above), at
    // most 5 of them. A call is kept only when its own start (RFC 2822) is after the instant
    // and it is to and from exactly the numbers asked: a call we cannot date is never a
    // candidate, so a single wrong one cannot be bound.
    async listCalls(account, { to, from, startedAfter }) {
      same(account);
      const out: Array<{ sid: string; status: string }> = [];
      type Listed = TexmlPage & { calls: Array<{ sid: string; to?: string; from?: string; status: string; start_time?: string | null; date_created?: string | null }> };
      let page = await api.get<Listed>(`${T}/Calls`, { To: to, From: from, "StartTime>": startedAfter.toISOString(), PageSize: String(PAGE_SIZE) });
      for (let pages = 1; ; pages++) {
        for (const c of page.calls) {
          const started = new Date(c.start_time ?? c.date_created ?? "");
          if (c.to === to && c.from === from && Number.isFinite(started.getTime()) && started >= startedAfter) out.push({ sid: c.sid, status: String(c.status) });
        }
        if (!page.calls.length || !page.next_page_uri || pages >= 5) return out;
        page = await api.getUri<Listed>(page.next_page_uri);
      }
    },
    async listInProgress(kind) {
      return kind === "calls" ? activeCalls(0, null)() : conferences(null)();
    },
  };
}
