import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { interactions, legs } from "@/lib/db/schema/engine";
import { adapterBindings } from "@/lib/db/schema/observations";
import { recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { numbers } from "@/lib/db/schema/scope";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { classifyInteraction, ensureProfileV, isVoicemailProfile, onVoicemailRecordingStatus, recordCallerNumber, VOICEMAIL_PROFILES, voicemailProfile } from "@/lib/engine/voicemail";
import { onInteractionClosed } from "@/lib/engine/lifecycle";
import { newId } from "@/lib/ids";
import { driverConfig } from "@/lib/driver/config";
import type { DriverId, OutageListing, OutageRecording } from "@/lib/driver/types";

/**
 * Voicemails recorded while we were down (`00` §2.4 application outage; `02`
 * VM-1; `05` GA-1, OB-10, C15; `06` BT-21).
 *
 * During an outage Twilio answers our numbers from the voice fallback URL — a
 * TwiML Bin outside our failure domain — with an apology and a `<Record>`. Its
 * recording-status callback points at us and therefore failed, so recovery
 * cannot wait for it: it asks the provider. For each of our numbers it lists
 * the calls to that number in a bounded window, and for each ended call its
 * recordings; a completed, mono, `RecordVerb` recording we have not bound is
 * imported:
 *
 *  - onto our own planned voicemail segment, where the call is ours and we did
 *    answer it with `<Record>` (the callback alone was lost) — a recovery, not
 *    an outage. A SID already bound to that segment whose completion never
 *    arrived (`completionPending`) is completed the same way; or
 *  - as an **outage** voicemail: amending the interaction the call is bound to
 *    (a plan committed whose response never reached Twilio), or creating one
 *    by late fact. Its start is the provider's own `StartTime`, labelled as
 *    such, never a time we invented (VM-1, CL-3).
 *
 * Decision D23 (founder): an outage voicemail records whether
 * the driver proved the provider routed its call to this instance
 * (`OutageRecording.routedHere`, `recording_segments.outage_routed_here`);
 * only a proven one loses its provider copy after our verified import
 * (`./provider-copy.ts`). Unproven, it is imported all the same.
 *
 * Profile-B recordings (`StartCallRecordingAPI`, two channels) are never
 * touched here; their correlation is the executor's (EX-17). Everything is
 * idempotent on the recording SID's binding.
 */
type OutageCall = OutageRecording["call"];
type OutageRec = OutageRecording["recording"];
/**
 * Stage 3d: a safety bound on the calls read per number per pass, far above a busy day — every page of the window is
 * read (it used to stop at 200 and could hide a voicemail). A number that reaches it is named in the report and in the
 * log, never silently cut.
 */
export const OUTAGE_CALLS_PER_NUMBER = 20_000;
/** An outage voicemail's recording: ownership inferred from the number, never proven by our own plan (review EB B4). */
export const OUTAGE_POLICY_VERSION = "m1-voicemail-outage";

export interface OutageReport { callsSeen: number; recordingsSeen: number; recovered: number; outageImported: number;
  /** Calls already read with no fallback recording on them (the driver remembers): not asked again. */
  callsKnown: number;
  /** Numbers whose window reached `OUTAGE_CALLS_PER_NUMBER` this pass. */
  capped: string[] }

/** `listing` is the driver's (`DriverConnection.outage`): which provider calls and
 * recordings count as a fallback voicemail is its vocabulary, not the engine's. */
export async function importOutageVoicemails(owner: EngineLease, listing: OutageListing, opts: { lookbackHours: number }): Promise<OutageReport> {
  const report: OutageReport = { callsSeen: 0, recordingsSeen: 0, recovered: 0, outageImported: 0, callsKnown: 0, capped: [] };
  const driver = driverConfig().id, scope = listing.scope;
  const [clock] = await db.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  const startedAfter = new Date(new Date(clock.at).getTime() - opts.lookbackHours * 3_600_000);
  // ID-5: only this instance's driver's numbers — the other provider has no calls to them to list.
  for (const number of await db.select().from(numbers).where(eq(numbers.driver, driver))) {
    let calls = 0;
    for await (const item of listing.list({ to: number.e164, startedAfter, limit: OUTAGE_CALLS_PER_NUMBER })) {
      if (item.kind === "call") { report.callsSeen++; calls++; if (item.known) report.callsKnown++; continue; }
      const { call, recording: rec, routedHere } = item;
      report.recordingsSeen++;
      const [bound] = await db.select({ segment: recordingSegments, recording: recordings }).from(adapterBindings)
        .leftJoin(recordingSegments, eq(recordingSegments.id, adapterBindings.ourId)).leftJoin(recordings, eq(recordings.id, recordingSegments.recordingId))
        .where(and(eq(adapterBindings.driver, driver), eq(adapterBindings.providerScope, scope), eq(adapterBindings.providerId, rec.id),
          eq(adapterBindings.ourKind, "recording_segment")));
      if (bound && !completionPending(bound)) continue;
      const kind = await importOne(owner, driver, scope, number, call, rec, routedHere);
      if (kind === "recovered") report.recovered++;
      if (kind === "outage") report.outageImported++;
    }
    if (calls >= OUTAGE_CALLS_PER_NUMBER) {
      report.capped.push(number.e164);
      console.warn(`Cape outage voicemail recovery read ${calls} calls to ${number.id} in ${opts.lookbackHours} h and stopped there: older calls in the window were not read`);
    }
  }
  return report;
}


/**
 * A binding is identity, not proof that the recording's completion was
 * applied (DB A1): our `<Record>`'s `in-progress` callback, or the reconciler
 * finding a completed recording, binds the SID without the completion. Such a
 * profile-V segment — no capture-stop boundary yet, not failed — is still
 * recovery's to complete; anything else bound is done.
 */
function completionPending(row: { segment: typeof recordingSegments.$inferSelect | null; recording: typeof recordings.$inferSelect | null }) {
  return !!row.segment && !!row.recording && isVoicemailProfile(row.segment.profileId) && row.segment.captureStopBoundary === null
    && ["planned", "capturing", "stopped", "imported"].includes(row.recording.state);
}

async function importOne(owner: EngineLease, driver: DriverId, account: string, number: typeof numbers.$inferSelect, call: OutageCall, rec: OutageRec,
  routedHere: boolean) {
  return decide(owner, async d => {
    const { tx } = d;
    // One import per provider call at a time; the binding re-check is under it.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${driver}/call/${account}/${call.id}`}, 0))`);
    // The segment row lock is the one a recording-status callback takes, so a
    // completion callback arriving now is either already applied or waits.
    const [again] = await tx.select({ segment: recordingSegments, recording: recordings }).from(adapterBindings)
      .innerJoin(recordingSegments, eq(recordingSegments.id, adapterBindings.ourId)).innerJoin(recordings, eq(recordings.id, recordingSegments.recordingId))
      .where(and(eq(adapterBindings.driver, driver), eq(adapterBindings.providerScope, account), eq(adapterBindings.providerId, rec.id),
        eq(adapterBindings.ourKind, "recording_segment"))).for("update", { of: recordingSegments });
    if (again && !completionPending(again)) return "skipped" as const;
    const [legBinding] = await tx.select().from(adapterBindings).where(and(eq(adapterBindings.driver, driver), eq(adapterBindings.providerScope, account),
      eq(adapterBindings.providerId, call.id), eq(adapterBindings.ourKind, "leg")));
    const [ours] = legBinding ? await tx.select().from(legs).where(eq(legs.id, legBinding.ourId)) : [];
    if (ours && ours.role !== "customer") return "skipped" as const;
    // A bound SID is only ever completed on the segment it is bound to, and only
    // where that segment belongs to this call's own contact.
    if (again && (!ours || again.recording.interactionId !== ours.interactionId)) return "skipped" as const;
    const seconds = rec.durationSeconds;
    const bind = (segmentId: string) => tx.insert(adapterBindings).values({ id: newId("bnd"), driver, providerScope: account,
      providerId: rec.id, ourKind: "recording_segment", ourId: segmentId });

    if (ours) {
      // Our own `<Record>` whose completion callback was lost: the segment the
      // SID is already bound to, or else its planned segment, if unbound.
      const [segment] = again ? [{ segment: again.segment, recording: again.recording }]
        : await tx.select({ segment: recordingSegments, recording: recordings }).from(recordingSegments)
          .innerJoin(recordings, eq(recordings.id, recordingSegments.recordingId))
          .leftJoin(adapterBindings, and(eq(adapterBindings.ourId, recordingSegments.id), eq(adapterBindings.ourKind, "recording_segment")))
          .where(and(eq(recordings.interactionId, ours.interactionId), inArray(recordingSegments.profileId, [...VOICEMAIL_PROFILES]),
            inArray(recordings.state, ["planned", "capturing"]), isNull(adapterBindings.id)))
          // Review EB C1: never an arbitrary one. A re-sent redirect (ruling 2) plans a second segment; the latest is the one a recording found now most likely belongs to.
          .orderBy(desc(recordingSegments.createdAt), desc(recordingSegments.id)).limit(1);
      if (segment) {
        const [i] = await tx.select().from(interactions).where(eq(interactions.id, ours.interactionId)).for("update");
        const scope = { tenantId: i.tenantId, clientId: i.clientId, interactionId: i.id };
        if (!again) await bind(segment.segment.id);
        await tx.update(recordings).set({ state: "stopped" }).where(and(eq(recordings.id, segment.recording.id), inArray(recordings.state, ["planned", "capturing"])));
        await tx.update(recordingSegments).set({ durationMs: segment.segment.durationMs ?? (seconds === null ? null : seconds * 1000), captureStopBoundary: "call-ended",
          ...(rec.startTime ? { captureStartedAt: rec.startTime } : {}) }).where(eq(recordingSegments.id, segment.segment.id));
        await d.event("recording.completed", { recordingId: segment.recording.id, segmentId: segment.segment.id, providerChannels: "1",
          durationSeconds: seconds, source: "provider-recordings-list" }, scope);
        if (i.state === "live") {
          // DB A2: we went down before the call's end reached us. The provider's
          // own call list says it is over (`ENDED`): end the customer leg and,
          // if it was the last, close the contact — as `onCustomerLegEnded` does.
          await tx.update(legs).set({ state: "ended", endedAt: call.endTime ?? sql`clock_timestamp()` }).where(and(eq(legs.id, ours.id), sql`${legs.state} <> 'ended'`));
          const [other] = await tx.select({ id: legs.id }).from(legs).where(and(eq(legs.interactionId, i.id), eq(legs.role, "customer"),
            sql`${legs.state} <> 'ended'`)).limit(1);
          if (!other) {
            await tx.update(interactions).set({ state: "closed", closedAt: call.endTime ?? sql`clock_timestamp()` }).where(eq(interactions.id, i.id));
            await d.event("interaction.closed", { reason: "provider_call_completed", legId: ours.id }, scope);
            await onInteractionClosed(d, scope);
          }
        }
        await onVoicemailRecordingStatus(d, segment.segment.id, "completed", seconds, scope);
        return "recovered" as const;
      }
    }

    // An outage voicemail.
    let interactionId = ours?.interactionId, created = false;
    if (!interactionId) {
      interactionId = newId("int");
      const legId = newId("leg");
      created = true;
      // VM-1: amended by late fact. The start is the provider's own call start.
      await tx.insert(interactions).values({ id: interactionId, tenantId: number.tenantId, clientId: number.clientId, direction: "inbound",
        state: "closed", startedAt: call.startTime ?? rec.startTime ?? sql`clock_timestamp()`, closedAt: call.endTime ?? sql`clock_timestamp()`, numberId: number.id });
      await tx.insert(legs).values({ id: legId, interactionId, tenantId: number.tenantId, role: "customer", state: "ended",
        startedAt: call.startTime ?? sql`clock_timestamp()`, endedAt: call.endTime });
      await tx.insert(adapterBindings).values({ id: newId("bnd"), driver, ourId: legId, ourKind: "leg", providerId: call.id, providerScope: account });
      await recordCallerNumber(tx, interactionId, call.from);
    }
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, interactionId)).for("update");
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId };
    await ensureProfileV(tx);
    const recordingId = newId("rec"), segmentId = newId("rsg"), profileId = voicemailProfile();
    await tx.insert(recordings).values({ id: recordingId, interactionId, profileId, mode: "auto", policyVersion: OUTAGE_POLICY_VERSION,
      noticeRequirement: "voicemail-prompt", retentionClass: "m1-voicemail", capturePaths: ["customer-leg"],
      renditions: [{ kind: "provider-wav", channels: 1 }], state: "stopped" });
    await tx.insert(recordingSegments).values({ id: segmentId, recordingId, profileId, declaredChannels: 1, channelMap: { "1": "customer" },
      durationMs: seconds === null ? null : seconds * 1000, captureStopBoundary: "call-ended", ...(rec.startTime ? { captureStartedAt: rec.startTime } : {}),
      outageRoutedHere: routedHere });
    await bind(segmentId);
    await d.event("voicemail.outage_imported", { numberId: number.id, recordingId, segmentId, durationSeconds: seconds, createdInteraction: created, routedHere,
      callStartedAt: call.startTime?.toISOString() ?? null, startedAtSource: call.startTime ? "provider-call-start-time" : "unknown" }, scope);
    await d.event("alert.raised", { kind: "outage_voicemail_imported", segmentId, numberId: number.id }, scope);
    if (interaction.state === "live") {
      // The provider's own call list says the call is over.
      await tx.update(interactions).set({ state: "closed", closedAt: call.endTime ?? sql`clock_timestamp()` }).where(eq(interactions.id, interactionId));
      await tx.update(legs).set({ state: "ended", endedAt: call.endTime }).where(and(eq(legs.interactionId, interactionId), eq(legs.role, "customer")));
      await d.event("interaction.closed", { reason: "provider_call_completed" }, scope);
    } else if (created) {
      await d.event("interaction.closed", { reason: "outage_recovery" }, scope);
    }
    if (seconds !== 0) await d.event("voicemail.recorded", { segmentId, recordingId, durationSeconds: seconds, outage: true }, scope);
    await classifyInteraction(d, interactionId, null);
    return "outage" as const;
  });
}
