import { eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { interactions, legs, mediaSessions } from "@/lib/db/schema/engine";
import { driverConfig } from "@/lib/driver/config";
import type { ProviderReads } from "@/lib/driver/types";
import { lockExecutorLease, type ExecutorLease } from "@/lib/executor/lease";
import { decide } from "./decide";
import type { EngineLease } from "./lease";
import { onSessionEnded } from "./observe";
import { onCustomerLegEnded } from "./voicemail";
import { tickItem } from "./tick-item";

/**
 * Review F1b: a call's end is read when its webhook is lost. Telnyx and Twilio post a conference's end
 * ONCE; on the spike (int_cLx6DktM53llczdP) Telnyx's `conference-end` got a 502 from the Funnel and was not retried,
 * and the call stayed `live` for good — counted in `liveCalls` (which the deploy refuses on), on the wallboard and in
 * the reports. The caller's own leg had been ended by our termination (the agent hung up), and an end we caused is
 * not a close: only the room's end was left to close the call, and nothing read a room.
 *
 * So each live inbound call is read at the provider, beside the tick like the agent-leg reads (and never sooner after
 * the call began than its own interval: a new call's webhooks are still on their way):
 *  - its customer room, where it is bound, every `STEADY_READ_MS`, and every `HINTED_READ_MS` once the caller is known
 *    to be leaving (their leave, their call's end or their Dial's end received, or their leg ended): a room read
 *    `completed` is its end, applied as `conference-end` would be (`onSessionEnded`), `session.ended_by_read` in the log;
 *  - where no bound room is open (a caller still in the menu, on a voicemail, or redirected out of the room), or the
 *    room read is the provider's 404 — absent-now, never proof it ended (OB-19) — the caller's own call: a read that
 *    finds it ended (completed, busy, failed, no-answer, canceled) is their leg's end, applied as their call-status would
 *    be (`onCustomerLegEnded`), `leg.ended_by_read` in the log.
 * A room or call read in progress proves nothing new. Outbound calls are not read here: their room's end settles the
 * attempt (plan 03), whose own sweep is their backstop.
 *
 * The takeover inventory (`lib/executor/inventory.ts`) reads the same rooms and calls before dispatch reopens — those its
 * complete in-progress listing did not show — since a deploy stops the app too, and a webhook nobody answers is lost.
 */
export const STEADY_READ_MS = 60_000, HINTED_READ_MS = 5_000;
/** A provider's ended call (Twilio's terminal statuses; Telnyx's TeXML calls are Twilio-shaped). */
const ENDED_CALL = new Set(["completed", "busy", "failed", "no-answer", "canceled"]);
const LIMIT = 100;
const readAt = new Map<string, number>();

type Room = { media_session_id: string; interaction_id: string; scope: string; conference_sid: string; hinted: boolean; started_at: Date };
type Call = { leg_id: string; interaction_id: string; scope: string; call_sid: string; started_at: Date };
export type RoomFinding = { kind: "room"; mediaSessionId: string; interactionId: string; status: string }
  | { kind: "call"; legId: string; interactionId: string; status: string };
type Reads = Partial<Pick<ProviderReads, "fetchConference" | "fetchCall">>;

const liveRooms = () => db.execute<Room>(sql`
  SELECT m.id AS media_session_id, i.id AS interaction_id, rb.provider_scope AS scope, rb.provider_id AS conference_sid, i.started_at,
    EXISTS (SELECT 1 FROM legs c WHERE c.interaction_id = i.id AND c.role = 'customer' AND (c.state = 'ended'
      OR EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = c.id AND o.type IN ('member.left', 'leg.ended', 'dial.ended')))) AS hinted
  FROM interactions i
  JOIN media_sessions m ON m.interaction_id = i.id AND m.state = 'open' AND m.kind = 'main-customer'
  JOIN adapter_bindings rb ON rb.our_kind = 'media_session' AND rb.our_id = m.id AND rb.driver = ${driverConfig().id}
  WHERE i.state = 'live' AND i.direction = 'inbound'
  ORDER BY i.started_at, m.id LIMIT ${LIMIT}`);

/** A live inbound call's customer legs still up and bound to a provider call; `roomless`: only where no bound room is open. */
const liveCustomerCalls = (where: SQL, roomless: boolean) => db.execute<Call>(sql`
  SELECT l.id AS leg_id, i.id AS interaction_id, lb.provider_scope AS scope, lb.provider_id AS call_sid, i.started_at
  FROM interactions i
  JOIN legs l ON l.interaction_id = i.id AND l.role = 'customer' AND l.state <> 'ended' AND l.attempt_id IS NULL
  JOIN adapter_bindings lb ON lb.our_kind = 'leg' AND lb.our_id = l.id AND lb.driver = ${driverConfig().id}
  WHERE i.state = 'live' AND i.direction = 'inbound' AND ${where}
    AND (${!roomless} OR NOT EXISTS (SELECT 1 FROM media_sessions m
      JOIN adapter_bindings rb ON rb.our_kind = 'media_session' AND rb.our_id = m.id AND rb.driver = ${driverConfig().id}
      WHERE m.interaction_id = i.id AND m.state = 'open' AND m.kind = 'main-customer'))
  ORDER BY i.started_at, l.id LIMIT ${LIMIT}`);

/** One room read; on its 404, the call's customer calls are read instead. What was found ended, if anything. */
async function readRoom(reads: Reads, room: Room): Promise<RoomFinding[]> {
  if (!reads.fetchConference) return [];
  const read = await reads.fetchConference(room.scope, room.conference_sid);
  if (read) return read.status === "completed" ? [{ kind: "room", mediaSessionId: room.media_session_id, interactionId: room.interaction_id, status: read.status }] : [];
  const out: RoomFinding[] = [];
  for (const call of await liveCustomerCalls(sql`i.id = ${room.interaction_id}`, false)) out.push(...await readCall(reads, call));
  return out;
}
async function readCall(reads: Reads, call: Call): Promise<RoomFinding[]> {
  if (!reads.fetchCall) return [];
  const read = await reads.fetchCall(call.scope, call.call_sid);
  return read && ENDED_CALL.has(read.status) ? [{ kind: "call", legId: call.leg_id, interactionId: call.interaction_id, status: read.status }] : [];
}

/** A finding applied under both leases, re-checked in its decision: an end that arrived meanwhile has done all of it already. */
async function applyFinding(engine: EngineLease, executor: ExecutorLease, finding: RoomFinding): Promise<boolean> {
  let applied = false;
  await decide(engine, async d => {
    await lockExecutorLease(d.tx, executor);
    const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, finding.interactionId)).for("update");
    if (interaction?.state !== "live") return;
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    if (finding.kind === "room") {
      const [session] = await d.tx.select().from(mediaSessions).where(eq(mediaSessions.id, finding.mediaSessionId)).for("update");
      if (session?.state !== "open") return;
      await d.event("session.ended_by_read", { mediaSessionId: session.id, status: finding.status }, scope);
      await onSessionEnded(d, session, interaction, { read: "conference.read" });
    } else {
      const [leg] = await d.tx.select().from(legs).where(eq(legs.id, finding.legId)).for("update");
      if (!leg || leg.state === "ended") return;
      // The read carries no provider time: the leg's end time stays unknown, as does who ended it (OBS-21).
      await d.tx.update(legs).set({ state: "ended", endInitiator: "unknown" }).where(eq(legs.id, leg.id));
      await d.event("leg.ended_by_read", { legId: leg.id, callStatus: finding.status }, scope);
      await onCustomerLegEnded(d, leg.id, { id: null, providerTime: null }, scope, "call.read");
    }
    applied = true;
  });
  return applied;
}

export async function readRoomEnds(engine: EngineLease, executor: ExecutorLease, reads: Reads,
  opts: { stopped?: () => boolean; everyTime?: boolean; now?: () => number } = {}): Promise<number> {
  let rooms: Room[] = [], calls: Call[] = [];
  const listed = await tickItem(engine, "room-end-read-pass", "due", async () => {
    rooms = reads.fetchConference ? await liveRooms() : [];
    calls = reads.fetchCall ? await liveCustomerCalls(sql`TRUE`, true) : [];
  });
  if (!listed) return 0;
  const now = (opts.now ?? Date.now)();
  const due = (id: string, every: number, startedAt: Date) => {
    if (!opts.everyTime && now - Math.max(readAt.get(id) ?? 0, new Date(startedAt).getTime()) < every) return false;
    readAt.set(id, now);
    return true;
  };
  let looked = 0;
  const each = async (id: string, read: () => Promise<RoomFinding[]>) => {
    if (opts.stopped?.()) return;
    await tickItem(engine, "room-end-read", id, async () => {
      looked++;
      for (const finding of await read()) await applyFinding(engine, executor, finding);
    });
  };
  for (const room of rooms) if (due(room.media_session_id, room.hinted ? HINTED_READ_MS : STEADY_READ_MS, room.started_at)) await each(room.media_session_id, () => readRoom(reads, room));
  for (const call of calls) if (due(call.leg_id, STEADY_READ_MS, call.started_at)) await each(call.leg_id, () => readCall(reads, call));
  for (const [id, at] of readAt) if (now - at > 10 * 60_000) readAt.delete(id);
  return looked;
}

/**
 * The takeover inventory's share (FX-7 step 2, reads only): every live room and roomless call that the provider's
 * complete in-progress listing did NOT show is read once — a listing's absence is a reason to ask, never the answer
 * (OB-19). A read that fails is skipped (the background pass asks again): a room read never fails an inventory.
 * `live()` throws once the inventory's own time is up; `budgetLeft()` stops starting reads well before that.
 */
export async function readRoomEndsForInventory(reads: Reads, listing: { complete: Record<string, boolean>; seen: Record<string, string[]> },
  bounds: { live: () => void; budgetLeft: () => boolean }): Promise<{ read: number; findings: RoomFinding[] }> {
  const findings: RoomFinding[] = [];
  let read = 0;
  const conferences = new Set(listing.seen.conferences ?? []), calls = new Set(listing.seen.calls ?? []);
  const rooms = listing.complete.conferences && reads.fetchConference ? (await liveRooms()).filter(r => !conferences.has(r.conference_sid)) : [];
  const roomless = listing.complete.calls && reads.fetchCall ? (await liveCustomerCalls(sql`TRUE`, true)).filter(c => !calls.has(c.call_sid)) : [];
  for (const job of [...rooms.map(room => () => readRoom(reads, room)), ...roomless.map(call => () => readCall(reads, call))]) {
    bounds.live();
    if (!bounds.budgetLeft()) break;
    try { findings.push(...await job()); read++; }
    catch { /* skipped: the background pass asks again */ }
  }
  return { read, findings };
}

/** The inventory's findings applied (FX-7 step 4, in the tick): how many calls' ends were applied. */
export async function applyRoomFindings(engine: EngineLease, executor: ExecutorLease, findings: RoomFinding[]): Promise<number> {
  let ended = 0;
  for (const finding of findings) {
    const id = finding.kind === "room" ? finding.mediaSessionId : finding.legId;
    await tickItem(engine, "room-end-apply", id, async () => { if (await applyFinding(engine, executor, finding)) ended++; });
  }
  return ended;
}
