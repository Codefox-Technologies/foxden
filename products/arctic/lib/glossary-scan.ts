import "server-only";
import { getMeetingById, getMeetingVisibility } from "./db";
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
  dropScan,
  listSuggestions,
  pendingScanIds,
  recordSightings,
  setScanState,
} from "./glossary-suggestions";
import { fenceUntrusted, UNTRUSTED_CONTENT_RULE } from "./prompt-fence";
import { publish } from "./live";
import { withAiPrincipal } from "./playground-limits";
import type { Meeting } from "./types";

/**
 * Never a private meeting: the whole org sees the glossary, so one at "Only you" is not queued, not scanned,
 * and checked again against the stored row just before anything is written, because it can become private
 * meanwhile (`purgePrivateGlossary` in lib/db.ts removes what it had already taught).
 * What the model returns is a suggestion, never a term: an admin decides. Once per meeting (`glossary_scans`).
 * With AI off the counting still runs.
 */

/** Characters, head and tail. */
const PROMPT_TRANSCRIPT_CHARS = 60_000;

interface QueueState {
  pending: string[];
  running: string | null;
}
const globalForScan = globalThis as unknown as { __glossaryScanQueue?: QueueState };
const q = (): QueueState => (globalForScan.__glossaryScanQueue ??= { pending: [], running: null });

/** Once per meeting: one already queued, running or done is left alone. */
export async function enqueueGlossaryScan(meetingId: string): Promise<boolean> {
  const m = await getMeetingById(meetingId);
  if (!m?.orgId || m.transcript.length === 0) return false;
  if (m.visibility === "private") return false;
  if (!(await claimScan(meetingId, m.orgId))) return false;
  push(meetingId);
  return true;
}

function push(id: string): void {
  const state = q();
  if (state.running === id || state.pending.includes(id)) return;
  state.pending.push(id);
  void pump();
}

export async function recoverPendingGlossaryScans(): Promise<void> {
  try {
    for (const id of await pendingScanIds()) push(id);
  } catch (e) {
    console.warn(`[glossary] scan recovery failed: ${e instanceof Error ? e.message : e}`);
  }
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

/** As heard: the misheard forms are what the scan looks for. */
function heardText(m: Pick<Meeting, "transcript">): string {
  return m.transcript.map((s) => s.text).join("\n");
}

async function runScan(meetingId: string): Promise<void> {
  const m = await getMeetingById(meetingId);
  if (!m?.orgId) {
    await setScanState(meetingId, "failed", { error: "meeting_missing" });
    return;
  }
  const orgId = m.orgId;
  // It may have become private since it was queued.
  const stillShared = async () => (await getMeetingVisibility(meetingId)) !== "private";
  if (m.visibility === "private" || !(await stillShared())) {
    await dropScan(meetingId);
    return;
  }
  await setScanState(meetingId, "running");
  try {
    const text = heardText(m);
    const seenAt = m.startedAt;
    const entries = await glossaryEntries(orgId);
    await recordSightings(orgId, meetingId, seenAt, countSightings(text, entries));

    // Pending suggestions are counted too.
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
      // It may have become private during the model call.
      if (!(await stillShared())) {
        await dropScan(meetingId);
        return;
      }
      const touched = await applyChanges(orgId, changes);
      await recordSightings(orgId, meetingId, seenAt, touched);
      proposed = changes.filter((c) => c.op === "create").length;
    }
    await setScanState(meetingId, "done", { ai, proposed });
    publish(orgId, { topic: "glossary" });
  } catch (err) {
    // A gateway failure's message is a code; a parse failure never gets here.
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[glossary] scan failed for meeting ${meetingId}: ${message.slice(0, 120)}`);
    await setScanState(meetingId, "failed", { error: message.slice(0, 200) });
    publish(orgId, { topic: "glossary" });
  }
}

/** Cut on line breaks, so the wrap-up's names are kept too. */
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

