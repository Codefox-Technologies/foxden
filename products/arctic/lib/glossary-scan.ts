import "server-only";
import { getMeetingById, listMeetingIdsForOrg } from "./db";
import { aiConfigured, completeText } from "./anthropic";
import { glossaryEntries } from "./glossary-store";
import {
  countSightings,
  foldProposals,
  LEARN_MIN_TRANSCRIPT_CHARS,
  parseProposals,
  PROPOSALS_SCHEMA,
  PROPOSALS_SYSTEM_PROMPT,
} from "./glossary-learn";
import {
  applyChanges,
  claimScan,
  listSuggestions,
  pendingScanIds,
  recordSightings,
  scannedAmong,
  setScanState,
} from "./glossary-suggestions";
import { fenceUntrusted, UNTRUSTED_CONTENT_RULE } from "./prompt-fence";
import { publish } from "./live";
import { withAiPrincipal } from "./playground-limits";
import type { Meeting } from "./types";

/**
 * The glossary's learning job: once a meeting is written up, count where each
 * term was said, and ask Codefox Admin's gateway (lib/anthropic.ts
 * `completeText`, the only way out to a model) for the names and jargon the
 * glossary is missing. What comes back is a suggestion in
 * `org_glossary_suggestions`, never a term: an admin decides.
 *
 * Arctic's own in-process queue, like lib/enhance-queue.ts: one job at a time,
 * the ledger (`glossary_scans`) makes it once per meeting however often the
 * notes are re-run, and boot recovery (instrumentation.ts) re-queues what a
 * deploy roll left behind. With AI off the counting still runs, so a term's
 * meetings and last-seen stay true; only the proposals wait for Admin.
 */

/** The transcript the model reads: head and tail, at most this many characters. */
const PROMPT_TRANSCRIPT_CHARS = 60_000;

interface QueueState {
  pending: string[];
  running: string | null;
}
const globalForScan = globalThis as unknown as { __glossaryScanQueue?: QueueState };
const q = (): QueueState => (globalForScan.__glossaryScanQueue ??= { pending: [], running: null });

/**
 * Queue a meeting's scan. Once per meeting: a meeting already queued, running
 * or done is left alone unless `force` (an admin's "scan again").
 */
export async function enqueueGlossaryScan(meetingId: string, opts: { force?: boolean } = {}): Promise<boolean> {
  const m = await getMeetingById(meetingId);
  if (!m?.orgId || m.transcript.length === 0) return false;
  if (!(await claimScan(meetingId, m.orgId, opts.force))) return false;
  push(meetingId);
  return true;
}

function push(id: string): void {
  const state = q();
  if (state.running === id || state.pending.includes(id)) return;
  state.pending.push(id);
  void pump();
}

/** Re-queue what a previous process left queued or running. */
export async function recoverPendingGlossaryScans(): Promise<void> {
  try {
    for (const id of await pendingScanIds()) push(id);
  } catch (e) {
    console.warn(`[glossary] scan recovery failed: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * Queue the org's most recent written-up meetings that were never scanned:
 * how an install that had meetings before this feature gets a glossary to
 * review. Returns how many were queued.
 */
export async function scanRecentMeetings(orgId: string, limit = 20): Promise<number> {
  const ids = await listMeetingIdsForOrg(orgId, limit * 3);
  const seen = await scannedAmong(ids);
  let queued = 0;
  for (const id of ids) {
    if (queued >= limit) break;
    if (seen.has(id)) continue;
    if (await enqueueGlossaryScan(id)) queued++;
  }
  return queued;
}

async function pump(): Promise<void> {
  const state = q();
  if (state.running) return;
  const id = state.pending.shift();
  if (!id) return;
  state.running = id;
  try {
    await runScan(id);
  } finally {
    state.running = null;
    void pump();
  }
}

/** The words that were said, as heard: the misheard forms are what the scan looks for. */
export function heardText(m: Pick<Meeting, "transcript">): string {
  return m.transcript.map((s) => s.text).join("\n");
}

async function runScan(meetingId: string): Promise<void> {
  const m = await getMeetingById(meetingId);
  if (!m?.orgId) {
    await setScanState(meetingId, "failed", { error: "meeting_missing" });
    return;
  }
  const orgId = m.orgId;
  await setScanState(meetingId, "running");
  try {
    const text = heardText(m);
    const seenAt = m.startedAt;
    const entries = await glossaryEntries(orgId);
    // Every existing term's count for this meeting, AI or not.
    await recordSightings(orgId, meetingId, seenAt, countSightings(text, entries));

    // Pending suggestions are counted too, so a proposal's meetings grow
    // while it waits for a decision.
    const suggestions = await listSuggestions(orgId);
    const pending = suggestions.filter((s) => s.status === "pending");
    await recordSightings(orgId, meetingId, seenAt, countSightings(text, pending));

    let proposed = 0;
    const ai = aiConfigured() && text.length >= LEARN_MIN_TRANSCRIPT_CHARS;
    if (ai) {
      const reply = await withAiPrincipal(orgId, () =>
        completeText({
          system: `${PROPOSALS_SYSTEM_PROMPT}\n\n${UNTRUSTED_CONTENT_RULE}`,
          user: proposalsPrompt(m, entries),
          maxTokens: 2000,
          tier: "fast",
          schema: { name: "glossary_terms", schema: PROPOSALS_SCHEMA },
        }),
        m.createdBy,
      );
      const changes = foldProposals({ transcript: text, proposals: parseProposals(reply), entries, suggestions });
      const touched = await applyChanges(orgId, changes);
      await recordSightings(orgId, meetingId, seenAt, touched);
      proposed = changes.filter((c) => c.op === "create").length;
    }
    await setScanState(meetingId, "done", { ai, proposed });
    publish(orgId, { topic: "glossary" });
  } catch (err) {
    // The message of a gateway failure is a code (safeErrorCode); a parse
    // failure never gets here (parseProposals returns []).
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[glossary] scan failed for meeting ${meetingId}: ${message.slice(0, 120)}`);
    await setScanState(meetingId, "failed", { error: message.slice(0, 200) });
    publish(orgId, { topic: "glossary" });
  }
}

/** Head and tail of the transcript, cut on line breaks, so the wrap-up's names are kept too. */
function clamp(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const half = Math.floor(budget / 2);
  const headEnd = text.lastIndexOf("\n", half);
  const tailStart = text.indexOf("\n", text.length - half);
  return `${text.slice(0, headEnd > 0 ? headEnd : half)}\n…\n${text.slice(tailStart > 0 ? tailStart + 1 : text.length - half)}`;
}

function proposalsPrompt(m: Meeting, entries: { term: string; soundsLike: string[] }[]): string {
  const known = entries.length
    ? entries.map((e) => `- ${e.term}${e.soundsLike.length ? ` (also heard as: ${e.soundsLike.join(", ")})` : ""}`).join("\n")
    : "(none yet)";
  const invitees = (m.invitedAttendees ?? [])
    .map((a) => a.displayName?.trim())
    .filter((n): n is string => !!n)
    .slice(0, 30);
  return [
    "Terms the organization already has:",
    fenceUntrusted("known_terms", known),
    ...(invitees.length
      ? ["", "Invitees' names from the calendar (correct spellings of people who may be mentioned):", fenceUntrusted("invitees", invitees.map((n) => `- ${n}`).join("\n"))]
      : []),
    "",
    "Meeting title:",
    fenceUntrusted("meeting_title", m.title),
    "",
    "Transcript, as the speech recognizer heard it:",
    fenceUntrusted("transcript", clamp(heardText(m), PROMPT_TRANSCRIPT_CHARS)),
  ].join("\n");
}

/** Test seam. */
export function __glossaryScanIdle(): Promise<void> {
  return new Promise((resolve) => {
    const tick = () => (q().running || q().pending.length ? setTimeout(tick, 5) : resolve());
    tick();
  });
}
