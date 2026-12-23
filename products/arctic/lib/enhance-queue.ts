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
 * One job at a time. The state lives on the meeting (`Meeting.enhancement`), so a restart picks it up; a job
 * that fails after its one retry waits for a person. Not the suite's shared outbox, on purpose: the meeting
 * row is the queue, and the latest request is the one that runs.
 */

interface QueueState {
  pending: string[];
  running: string | null;
  retried: Set<string>;
}

// globalThis, so hot reload and duplicated route bundles share one queue.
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
   * Already checked by the caller (`isNoteTemplateId`). Saved with the queued stamp, so the retry, a restart and
   * the next meeting in the series see it.
   */
  templateId?: string;
  /** Keeps the summary. Ignored while there is none. */
  notesOnly?: boolean;
}

/** Idempotent per meeting. Null when skipped or unknown. */
export async function enqueueEnhance(meetingId: string, req: EnhanceRequest = {}): Promise<Meeting | null> {
  const m = await getMeetingById(meetingId);
  if (!m) return null;
  // Callers say `NOTHING_TO_ENHANCE` for a null.
  if (enhanceBlocker(m.transcript)) return null;

  const state = q();
  // A waiting job keeps the template it was queued with.
  if (state.running === meetingId || state.pending.includes(meetingId)) return m;

  state.retried.delete(meetingId);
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
  // From the persisted stamp, so the retry and a restart run the job that was queued. With no summary to keep it
  // is a full run.
  const notesOnly = m.enhancement?.scope === "notes" && !!m.summary;
  const running: Meeting = { ...m, enhancement: stamp("running", undefined, notesOnly ? "notes" : undefined) };
  await upsertMeeting(running);
  publishMeeting(running);

  try {
    // Else the one its owner used earlier in the series.
    const inherited = m.templateId ? undefined : await seriesTemplateId(m);
    const template = noteTemplate(m.templateId ?? inherited);
    // Used in the prompt and as a spelling pass over the reply. The names on this meeting are derived here, never
    // stored. A failed org read costs only the org's name.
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
    // Speakers first, so the notes name people as the page will. A failure never blocks the notes; log the id
    // only. A notes-only run skips it: those names were already merged.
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
    // Charged to the meeting's workspace on the playground.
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
    // Read again: the job ran for minutes, and the title or raw notes may have changed. User edits win over seeded
    // names.
    const fresh = (await getMeetingById(meetingId)) ?? m;
    const existingNames = fresh.speakerNames ?? {};
    const mergedNames =
      Object.keys(seeded).length > 0 ? { ...seeded, ...existingNames } : fresh.speakerNames;
    const firstNotes = !fresh.enhancedNotes;
    const done: Meeting = {
      ...fresh,
      enhancedNotes: result.enhancedNotes,
      // A notes-only run leaves the summary and its ticks; a full run carries the ticks and removals over.
      ...(result.summary ? { summary: mergeSummary(fresh.summary, result.summary) } : {}),
      ...(mergedNames ? { speakerNames: mergedNames } : {}),
      ...(inherited ? { templateId: inherited } : {}),
    };
    delete done.enhancement;
    await upsertMeeting(done);
    publishMeeting(done);
    // First notes settle the end of the meeting; writing them again changes nothing.
    if (firstNotes) await announceMeetingEnded(meetingId);
    if (firstNotes) await notifyNotesReady(done);
    // Once per meeting (the scan ledger refuses a second), and never in this job's failure path.
    void import("./glossary-scan")
      .then(({ enqueueGlossaryScan }) => enqueueGlossaryScan(meetingId))
      .catch((e) => console.warn(`[glossary] could not queue a scan: ${e instanceof Error ? e.message : e}`));
    // The CRM gets the summary, which a notes-only run did not change.
    if (notesOnly) return;
    const { notifyCrm } = await import("./crm-notify");
    await notifyCrm(done);
    // Not awaited: a mail problem must never mark the notes as failed or hold the queue. The recap ledger keeps it
    // to once per person.
    void import("./recap-email")
      .then(({ sendMeetingRecaps }) => sendMeetingRecaps(done))
      .catch((e) =>
        console.error(`[recap] failed for meeting ${meetingId}: ${e instanceof Error ? e.message : e}`),
      );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Enhancement failed";
    console.error(`[enhance] job failed for meeting ${meetingId}: ${message}`);
    const state = q();
    // An Admin refusal answers the same on a retry.
    if (!adminRefusal(message) && !state.retried.has(meetingId)) {
      state.retried.add(meetingId);
      state.pending.push(meetingId); // One retry, at the back of the queue.
      return;
    }
    const fresh = (await getMeetingById(meetingId)) ?? m;
    // An Admin refusal is changed in Admin's AI page, so the page links there.
    const usage = adminRefusal(message) ? adminUsageUrl(process.env) : null;
    const failed: Meeting = {
      ...fresh,
      enhancement: {
        ...stamp("failed", friendlyAiError(message, { kind: aiErrorKindOf(err) })),
        ...(usage ? { adminUsageUrl: usage } : {}),
      },
    };
    await upsertMeeting(failed);
    publishMeeting(failed);
    // The meeting still ended, with no notes to read.
    if (!failed.enhancedNotes) await announceMeetingEnded(meetingId);
  }
}

/**
 * From the newest earlier meeting in the series by the same owner: a colleague's meeting of the same name is
 * their choice. A failed read means the standard notes, never a failed job.
 */
async function seriesTemplateId(m: Meeting): Promise<string | undefined> {
  const key = seriesKey(m);
  const owner = m.createdBy;
  if (!key || !m.orgId || !owner) return undefined;
  const started = Date.parse(m.startedAt);
  try {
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

/** Called once at server start. */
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
