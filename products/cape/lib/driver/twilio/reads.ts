import type twilio from "twilio";

import type { InventoryPage, ProviderReads } from "@/lib/driver/types";

/** The reconciler and inventory reads (`ProviderReads`) over the Twilio REST client. */
type Client = ReturnType<typeof twilio>;
const notFound = (error: unknown) => typeof error === "object" && error !== null && (error as { status?: number }).status === 404;
const PAGE_SIZE = 50;

export function twilioReads(client: Client, configuredAccount: string): ProviderReads {
  const same = (account: string) => { if (account !== configuredAccount) throw new Error("read_account_mismatch"); };
  function wrap(page: { instances: Array<{ sid: string }>; nextPageUrl?: string; nextPage(): Promise<unknown> | undefined }): InventoryPage {
    return { sids: page.instances.map(i => i.sid),
      next: page.nextPageUrl ? async () => wrap(await page.nextPage() as Parameters<typeof wrap>[0]) : null };
  }
  return {
    async fetchCall(account, callSid) {
      same(account);
      try { const call = await client.calls(callSid).fetch(); return { status: call.status }; }
      catch (error) { if (notFound(error)) return null; throw error; }
    },
    async listCallRecordings(account, callSid) {
      same(account);
      const rows = await client.calls(callSid).recordings.list({ limit: 20 });
      return rows.map(r => ({ sid: r.sid, status: r.status }));
    },
    async fetchParticipant(account, conferenceSid, callSid) {
      same(account);
      // Stage 5c/5e (Twilio parity): `muted`, `coaching` and `call_sid_to_coach` too, where the read carries them — a consult
      // hold that also mutes, and a supervisor's mode, read back.
      try {
        const p = await client.conferences(conferenceSid).participants(callSid).fetch();
        return { hold: p.hold, ...(typeof p.muted === "boolean" ? { muted: p.muted } : {}), ...(typeof p.coaching === "boolean" ? { coaching: p.coaching } : {}),
          ...(p.callSidToCoach === null || typeof p.callSidToCoach === "string" ? { coachingCallSid: p.callSidToCoach || null } : {}) };
      }
      catch (error) { if (notFound(error)) return null; throw error; }
    },
    async listParticipants(account, conferenceSid) {
      same(account);
      try { return (await client.conferences(conferenceSid).participants.list({ limit: 50 })).map(p => ({ callSid: p.callSid, label: p.label ?? null })); }
      catch (error) { if (notFound(error)) return null; throw error; }
    },
    // Review F1b: a conference's own status (`init` | `in-progress` | `completed`); Twilio keeps an ended one readable.
    async fetchConference(account, conferenceSid) {
      same(account);
      try { return { status: String((await client.conferences(conferenceSid).fetch()).status) }; }
      catch (error) { if (notFound(error)) return null; throw error; }
    },
    // Full review I-1: a join whose room was never bound (its callbacks lost) — the in-progress conference our
    // document named. More than one match is never guessed between, as on Telnyx.
    async findConference(account, friendlyName) {
      same(account);
      const named = (await client.conferences.list({ friendlyName, status: "in-progress", limit: 20 })).filter(c => c.friendlyName === friendlyName);
      return named.length === 1 ? named[0].sid : null;
    },
    async listCalls(account, { to, from, startedAfter }) {
      same(account);
      return (await client.calls.list({ to, from, startTimeAfter: startedAfter, limit: 20 })).map(c => ({ sid: c.sid, status: String(c.status) }));
    },
    async listInProgress(kind) {
      const page = kind === "calls" ? await client.calls.page({ status: "in-progress", pageSize: PAGE_SIZE })
        : await client.conferences.page({ status: "in-progress", pageSize: PAGE_SIZE });
      return wrap(page as unknown as Parameters<typeof wrap>[0]);
    },
  };
}
