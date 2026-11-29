import "server-only";
import { getMeetingById, listMeetings, listPendingEnhancementIds, upsertMeeting } from "./db";
import { enhanceMeeting, enhanceNotes, resolveSpeakers } from "./anthropic";
import { aiErrorKindOf } from "./ai-core";
import { mergeSummary } from "./action-items";
import { adminRefusal, adminUsageUrl, friendlyAiError } from "./ai-error-messages";
import { applyGlossary, applyGlossaryToSummary } from "./glossary";
import { glossaryEntries } from "./glossary-store";
import { meetingTerms } from "./meeting-terms";
import { getOrgRecord } from "./tenancy";
import { publish } from "./live";
import { seriesKey } from "./meeting-history";
import { announceMeetingEnded } from "./suite-events";
import { notifyNotesReady } from "./notifications";
import { isNoteTemplateId, noteTemplate } from "./note-templates";
import type { EnhancementState, Meeting, MeetingSummary } from "./types";
import { withAiPrincipal } from "./playground-limits";
import { enhanceBlocker } from "./enhance-readiness";

/**
 * In-process background queue for meeting enhancement.
 *
 * Enhancement is minutes of model calls; as an inline HTTP request it died with
 * every deploy roll, tied the result to an open tab, and gave the user a long
 * blind spinner. Here the route (or the meeting-done webhook) enqueues, the
 * worker runs one job at a time (each job already makes two concurrent model
 * calls), and every state change is
 * persisted on the meeting (`Meeting.enhancement`) and published, so open
 * clients watch queued → running → notes-appear live.
 *
 * Crash/deploy safety comes from the persisted state, not process memory: boot
 * recovery (instrumentation.ts) re-enqueues every meeting stuck in
 * queued/running. Failures keep a user-facing error on the meeting; a retry is
 * one attempt, in-process — a failed-after-retry job waits for a human click.
 *
 * Not the suite's shared outbox (`@codefox/shared/jobs/outbox.ts`), on
 * purpose: the meeting row is the queue (the latest request for a meeting is
 * the one that runs), there is no backoff to share, and Arctic's store is raw
 * postgres.js rather than Drizzle.
 */

interface QueueState {
  pending: string[];
  running: string | null;
  retried: Set<string>;
}

// globalThis so dev hot-reload and route-bundle duplication share one queue
// (same pattern as lib/live.ts / lib/db.ts's mem store).
const globalForEnhance = globalThis as unknown as { __enhanceQueue?: QueueState };
function q(): QueueState {
  return (globalForEnhance.__enhanceQueue ??= { pending: [], running: null, retried: new Set() });
}

function stamp(
  state: EnhancementState["state"],
  error?: string,
  scope?: EnhancementState["scope"],
): EnhancementState {
  return { state, ...(error ? { error } : {}), ...(scope ? { scope } : {}), updatedAt: new Date().toISOString() };
}

function publishMeeting(m: Meeting): void {
  if (m.orgId) publish(m.orgId, { topic: "meeting", id: m.id });
}

export interface EnhanceRequest {
  /**
   * A note template id the caller has checked (`isNoteTemplateId`). Saved on
   * the meeting with the queued stamp, so the retry, a restart and the next
   * meeting in the series all see it.
   */
  templateId?: string;
  /**
   * Rewrite the notes only and keep the summary: what picking a template on a
   * written-up meeting runs. Ignored while there is no summary to keep.
   */
  notesOnly?: boolean;
}

/**
 * Queue a meeting for enhancement. Idempotent per meeting; skips quietly when
 * there's nothing to enhance (no/trivial transcript). Returns the meeting as
 * persisted (with `enhancement` set) or null when skipped/unknown.
 */
export async function enqueueEnhance(meetingId: string, req: EnhanceRequest = {}): Promise<Meeting | null> {
  const m = await getMeetingById(meetingId);
  if (!m) return null;
  // Callers say `NOTHING_TO_ENHANCE` for a null (lib/enhance-readiness.ts).
  if (enhanceBlocker(m.transcript)) return null;

  const state = q();
  // A job already waiting keeps the template it was queued with.
  if (state.running === meetingId || state.pending.includes(meetingId)) return m;

  state.retried.delete(meetingId); // a fresh request earns a fresh retry budget
  const next: Meeting = {
    ...m,
    ...(req.templateId ? { templateId: req.templateId } : {}),
    enhancement: stamp("queued", undefined, req.notesOnly && m.summary ? "notes" : undefined),
  };
  await upsertMeeting(next);
  publishMeeting(next);
  state.pending.push(meetingId);
  void pump();
  return next;
}

async function pump(): Promise<void> {
  const state = q();
  if (state.running) return;
  const id = state.pending.shift();
  if (!id) return;
  state.running = id;
  try {
    await runJob(id);
  } finally {
    state.running = null;
    void pump();
  }
}

async function runJob(meetingId: string): Promise<void> {
  const m = await getMeetingById(meetingId);
  if (!m) return;
  // Read from the persisted stamp, so the retry and a restart run the job that
  // was queued; with no summary left to keep it is a full run.
  const notesOnly = m.enhancement?.scope === "notes" && !!m.summary;
  const running: Meeting = { ...m, enhancement: stamp("running", undefined, notesOnly ? "notes" : undefined) };
  await upsertMeeting(running);
  publishMeeting(running);

  try {
    // The meeting's own pick, else the one its owner used earlier in the series.
    const inherited = m.templateId ? undefined : await seriesTemplateId(m);
    const template = noteTemplate(m.templateId ?? inherited);
    // The org's names and terms: in the prompt, and as a spelling pass over
    // what comes back, so a mishearing the model copied still comes out right.
    // Extended per meeting (lib/meeting-terms.ts): the people on THIS meeting
    // and the org's own name, derived at read time, never stored. A failed org
    // read costs the org's name only, never the job.
    const glossary = meetingTerms(
      {
        title: m.title,
        participants: m.participants,
        invitedAttendees: m.invitedAttendees,
        speakerNames: m.speakerNames,
        detectedParticipants: m.detectedParticipants,
        orgName: m.orgId ? (await getOrgRecord(m.orgId).catch(() => null))?.name ?? null : null,
      },
      await glossaryEntries(m.orgId),
    );
    // Speakers first, so the notes name people the way the page will (one
    // small fast-tier call ahead of the notes). Best-effort auto-attribution, same
    // contract as the old inline route: a resolver failure never blocks the
    // notes; log carries the id only. A notes-only run skips it: the names it
    // would seed were merged by the run that wrote the summary.
    let seeded: Record<string, string> = {};
    if (!notesOnly) {
      try {
        seeded = await withAiPrincipal(m.orgId, () => resolveSpeakers(m.transcript, m.invitedAttendees), m.createdBy);
      } catch {
        console.warn(`[resolveSpeakers] failed for meeting ${meetingId}`);
      }
    }
    const input = [
      m.title,
      m.rawNotes,
      m.transcript,
      m.invitedAttendees,
      m.chatMessages,
      { ...seeded, ...(m.speakerNames ?? {}) },
    ] as const;
    // Charged to the meeting's workspace on the playground (lib/playground-limits.ts).
    const written: { enhancedNotes: string; summary?: MeetingSummary } = await withAiPrincipal(m.orgId, async () =>
      notesOnly
        ? { enhancedNotes: await enhanceNotes(...input, template, glossary) }
        : await enhanceMeeting(...input, template, glossary, m.startedAt),
      m.createdBy,
    );
    const result = glossary.length
      ? {
          enhancedNotes: applyGlossary(written.enhancedNotes, glossary),
          ...(written.summary ? { summary: applyGlossaryToSummary(written.summary, glossary) } : {}),
        }
      : written;
    // Re-read before writing: the job ran for minutes and rawNotes/title may
    // have changed. Merge order: seeded first, existing user edits win.
    const fresh = (await getMeetingById(meetingId)) ?? m;
    const existingNames = fresh.speakerNames ?? {};
    const mergedNames =
      Object.keys(seeded).length > 0 ? { ...seeded, ...existingNames } : fresh.speakerNames;
    const firstNotes = !fresh.enhancedNotes;
    const done: Meeting = {
      ...fresh,
      enhancedNotes: result.enhancedNotes,
      // A notes-only run leaves the summary, and the ticks on it, as they are;
      // a full run keeps the ticks and removals of the one it replaces.
      ...(result.summary ? { summary: mergeSummary(fresh.summary, result.summary) } : {}),
      ...(mergedNames ? { speakerNames: mergedNames } : {}),
      // Recorded, so the page shows what the notes were written in.
      ...(inherited ? { templateId: inherited } : {}),
    };
    delete done.enhancement;
    await upsertMeeting(done);
    publishMeeting(done);
    // First notes settle the end of the meeting (a re-enhance changes nothing).
    if (firstNotes) await announceMeetingEnded(meetingId);
    // And its owner's bell hears the notes are ready, once, at the same moment.
    if (firstNotes) await notifyNotesReady(done);
    // The glossary learns from the transcript now it is final: once per meeting
    // (the scan ledger says no to a re-enhance), never in this job's failure path.
    void import("./glossary-scan")
      .then(({ enqueueGlossaryScan }) => enqueueGlossaryScan(meetingId))
      .catch((e) => console.warn(`[glossary] could not queue a scan: ${e instanceof Error ? e.message : e}`));
    // The CRM gets the summary; a notes-only run did not change it.
    if (notesOnly) return;
    const { notifyCrm } = await import("./crm-notify");
    await notifyCrm(done);
    // Opt-in recap emails (lib/recap-email.ts). Not awaited and outside this
    // job's failure path: a mail problem must never mark the notes as failed
    // or hold the queue. Once-per-person is the recap ledger's job, so a
    // re-enhance calling this again sends nothing new.
    void import("./recap-email")
      .then(({ sendMeetingRecaps }) => sendMeetingRecaps(done))
      .catch((e) =>
        console.error(`[recap] failed for meeting ${meetingId}: ${e instanceof Error ? e.message : e}`),
      );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Enhancement failed";
    console.error(`[enhance] job failed for meeting ${meetingId}: ${message}`);
    const state = q();
    // An Admin refusal (AI switched off, a limit) answers the same on a retry.
    if (!adminRefusal(message) && !state.retried.has(meetingId)) {
      state.retried.add(meetingId);
      state.pending.push(meetingId); // one in-process retry, back of the queue
      return;
    }
    const fresh = (await getMeetingById(meetingId)) ?? m;
    // Codefox Admin refusing (Arctic switched off, a limit reached, no key or
    // route for Arctic's tier) is changed in Admin → Usage, so the page links
    // there; any other failure is a retry.
    const usage = adminRefusal(message) ? adminUsageUrl(process.env) : null;
    const failed: Meeting = {
      ...fresh,
      // The gateway's words for the failure (see lib/ai-error-messages.ts),
      // with the shared AiError's kind where the error carries one.
      enhancement: {
        ...stamp("failed", friendlyAiError(message, { kind: aiErrorKindOf(err) })),
        ...(usage ? { adminUsageUrl: usage } : {}),
      },
    };
    await upsertMeeting(failed);
    publishMeeting(failed);
    // Failed for good: the meeting still ended, with no notes to read.
    if (!failed.enhancedNotes) await announceMeetingEnded(meetingId);
  }
}

/**
 * The template a meeting with no pick of its own is written in: the newest
 * earlier meeting in its series (`seriesKey`) that the same owner wrote up
 * with one. Per owner: a colleague's meeting of the same name is their choice,
 * not this owner's. The owner's own listing, as `priorMeetings` reads it, so
 * meeting-history.ts stays as it is. Best effort: a failed read means the
 * standard notes, never a failed job.
 */
async function seriesTemplateId(m: Meeting): Promise<string | undefined> {
  const key = seriesKey(m);
  const owner = m.createdBy;
  if (!key || !m.orgId || !owner) return undefined;
  const started = Date.parse(m.startedAt);
  try {
    // Newest first, so the first match is the latest choice.
    const prior = (await listMeetings(m.orgId, owner)).find(
      (p) =>
        p.id !== m.id &&
        p.createdBy === owner &&
        isNoteTemplateId(p.templateId) &&
        Date.parse(p.startedAt) < started &&
        seriesKey(p) === key,
    );
    return prior?.templateId;
  } catch {
    console.warn(`[enhance] series template lookup failed for meeting ${m.id}`);
    return undefined;
  }
}

/**
 * Boot recovery: re-enqueue every meeting a previous process left queued or
 * running. Called once from instrumentation.ts on server start.
 */
export async function recoverPendingEnhancements(): Promise<void> {
  try {
    const ids = await listPendingEnhancementIds();
    if (ids.length === 0) return;
    console.log(`[enhance] recovering ${ids.length} interrupted job(s)`);
    const state = q();
    for (const id of ids) {
      if (state.running !== id && !state.pending.includes(id)) state.pending.push(id);
    }
    void pump();
  } catch (err) {
    console.error("[enhance] recovery scan failed:", err instanceof Error ? err.message : err);
  }
}
