import type { Meeting, TranscriptSegment } from "./types";

/**
 * A raw label that carries no identity: the transcriber's placeholder for
 * "somebody spoke". Kept case-sensitive and exact — a real participant called
 * "Speaker" is not a case we optimize for, but "speaker" typed by a human
 * rename is, and that must stay a real label.
 */
export function isGenericSpeakerLabel(label: string): boolean {
  const trimmed = label.trim();
  return trimmed === "" || trimmed === "Speaker";
}

/** Case/whitespace-insensitive form used to match a raw label to an identity. */
function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Minimum votes an incumbent label needs before it is protected by the margin
 * rule. Below this it is still "provisional" and plain majority applies, so the
 * very first real label can be corrected cheaply.
 */
const STICKY_MIN_VOTES = 2;

/**
 * How far a challenger must be AHEAD of an established incumbent to displace
 * it. A margin (not a single vote) is the whole point: a transcript is read
 * while it is still growing, and a label that flips on the vote that merely
 * ties or barely passes retroactively relabels history under the reader.
 */
const STICKY_MARGIN = 2;

/**
 * Everything derived from one transcript in a single pass, so nothing that
 * renders per-segment or per-mapping-row has to rescan it.
 *
 * - `labels`: opaque speakerId -> sticky inferred display label.
 * - `idByLabel`: normalized raw label -> the FIRST speakerId to wear it, in
 *   transcript order. Stable under append, which is what stops a saved rename
 *   un-applying mid-read; see the comment at the assignment below for why this
 *   beats omitting ambiguous labels.
 * - `firstSegmentById`: first segment carrying each speakerId (O(1) lookups).
 */
export interface SpeakerIndex {
  labels: Map<string, string>;
  idByLabel: Map<string, string>;
  firstSegmentById: Map<string, TranscriptSegment>;
}

const EMPTY_INDEX: SpeakerIndex = {
  labels: new Map(),
  idByLabel: new Map(),
  firstSegmentById: new Map(),
};

interface VoteState {
  /** Distinct labels in first-seen order — the tie-break. */
  firstSeen: string[];
  counts: Map<string, number>;
  incumbent?: string;
}

/** Plain majority over the votes seen so far, first-seen wins ties. */
function plainMajority(state: VoteState): string | undefined {
  let winner: string | undefined;
  let winnerCount = 0;
  for (const label of state.firstSeen) {
    const count = state.counts.get(label) ?? 0;
    if (count > winnerCount) {
      winner = label;
      winnerCount = count;
    }
  }
  return winner;
}

function buildSpeakerIndex(
  transcript: readonly TranscriptSegment[]
): SpeakerIndex {
  const votes = new Map<string, VoteState>();
  const firstSegmentById = new Map<string, TranscriptSegment>();
  /** normalized label -> every speakerId that has ever worn it. */
  const owners = new Map<string, Set<string>>();

  for (const segment of transcript) {
    const speakerId = segment.speakerId;
    if (!speakerId) continue;
    if (!firstSegmentById.has(speakerId)) {
      firstSegmentById.set(speakerId, segment);
    }
    const label = segment.speaker.trim();
    if (isGenericSpeakerLabel(label)) continue;

    let ownerSet = owners.get(normalizeLabel(label));
    if (!ownerSet) {
      ownerSet = new Set();
      owners.set(normalizeLabel(label), ownerSet);
    }
    ownerSet.add(speakerId);

    let state = votes.get(speakerId);
    if (!state) {
      state = { firstSeen: [], counts: new Map() };
      votes.set(speakerId, state);
    }
    if (!state.counts.has(label)) state.firstSeen.push(label);
    const count = (state.counts.get(label) ?? 0) + 1;
    state.counts.set(label, count);

    // Sticky vote, applied in transcript order:
    //  1. No incumbent yet -> this label takes the seat.
    //  2. Incumbent below STICKY_MIN_VOTES -> provisional, plain majority
    //     (first-seen tie-break) decides, exactly as before.
    //  3. Established incumbent -> only a challenger that leads it by
    //     STICKY_MARGIN or more takes over. Ties and one-vote leads do not
    //     flip a name a reader is already looking at.
    if (!state.incumbent) {
      state.incumbent = label;
    } else if (state.incumbent !== label) {
      const incumbentCount = state.counts.get(state.incumbent) ?? 0;
      if (incumbentCount < STICKY_MIN_VOTES) {
        state.incumbent = plainMajority(state) ?? state.incumbent;
      } else if (count >= incumbentCount + STICKY_MARGIN) {
        state.incumbent = label;
      }
    }
  }

  const labels = new Map<string, string>();
  for (const [speakerId, state] of votes) {
    if (state.incumbent) labels.set(speakerId, state.incumbent);
  }

  // FIRST OWNER WINS, and keeps winning.
  //
  // The tempting rule is "omit an ambiguous label rather than guess", so two
  // genuinely distinct diarized people who share a display name are never
  // merged. It is the wrong trade here, because resolution would then FLIP as
  // the meeting grows: an id-less segment resolves to id A, the reader renames
  // that speaker, and the moment a second id wears the same label the mapping
  // stops resolving — silently un-applying the saved rename and changing the
  // speaker's colour under someone who is mid-read.
  //
  // `owners` is populated in transcript order and the transcript is append-only,
  // so "first id to wear this label" is deterministic and, crucially, cannot
  // change as segments arrive. The cost is bounded: segments that carry their own
  // speakerId always keep it, so two distinct speakers sharing an exact label
  // stay distinct for every line diarization actually attributed. Only genuinely
  // unattributed lines are assigned, and they have to go somewhere.
  const idByLabel = new Map<string, string>();
  for (const [normalized, ownerSet] of owners) {
    const first = ownerSet.values().next().value;
    if (first) idByLabel.set(normalized, first);
  }

  return { labels, idByLabel, firstSegmentById };
}

/**
 * Memoized by transcript ARRAY IDENTITY. Arctic's transcripts arrive as fresh
 * arrays (JSON decode / setState), never mutated in place, so identity is a
 * safe cache key — and it keeps the per-segment default arguments below O(1)
 * instead of turning a render loop into an O(n^2) rescan.
 */
const indexCache = new WeakMap<object, SpeakerIndex>();

export function speakerIndex(
  transcript: readonly TranscriptSegment[]
): SpeakerIndex {
  if (transcript.length === 0) return EMPTY_INDEX;
  const cached = indexCache.get(transcript as object);
  if (cached) return cached;
  const built = buildSpeakerIndex(transcript);
  indexCache.set(transcript as object, built);
  return built;
}

/**
 * The opaque identity behind a segment, when one is knowable.
 *
 * Diarization is intermittent: the same human can produce one segment tagged
 * with a speakerId and the next tagged only with the raw label. Falling back to
 * the label index folds those back together, so a person is one identity — one
 * colour, one row in the speaker picker, one rename.
 */
export function resolveSpeakerId(
  segment: TranscriptSegment,
  index?: SpeakerIndex
): string | undefined {
  if (segment.speakerId) return segment.speakerId;
  if (!index) return undefined;
  const label = segment.speaker.trim();
  if (isGenericSpeakerLabel(label)) return undefined;
  return index.idByLabel.get(normalizeLabel(label));
}

/**
 * Stable rename/color key when identity exists; legacy raw label otherwise.
 *
 * Single-argument calls keep the pre-index behaviour (own speakerId, else raw
 * label). Pass the index — `speakerIndex(meeting.transcript)` — to also fold
 * label-only segments onto the identity they belong to.
 */
export function transcriptSpeakerKey(
  segment: TranscriptSegment,
  index?: SpeakerIndex
): string {
  return resolveSpeakerId(segment, index) ?? segment.speaker;
}

/** Every segment's key in one pass, keyed by the segment object itself. */
export function resolveSpeakerKeys(
  transcript: readonly TranscriptSegment[]
): Map<TranscriptSegment, string> {
  const index = speakerIndex(transcript);
  const out = new Map<TranscriptSegment, string>();
  for (const segment of transcript) {
    out.set(segment, transcriptSpeakerKey(segment, index));
  }
  return out;
}

/**
 * Infer a late-bound label for each opaque id from the whole transcript.
 * Majority wins while a label is provisional, with first-seen tie-breaking;
 * once a label is established it is STICKY (see STICKY_MARGIN) so names do not
 * change under a reader as later segments arrive. Generic "Speaker" rows do not
 * outvote a later real label for the same id.
 */
export function inferredSpeakerLabels(
  transcript: readonly TranscriptSegment[]
): Map<string, string> {
  // Copy: the cached index is shared, and this map has always been the
  // caller's to hold.
  return new Map(speakerIndex(transcript).labels);
}

export function displayTranscriptSpeaker(
  meeting: Pick<Meeting, "speakerNames" | "transcript">,
  segment: TranscriptSegment,
  inferred = inferredSpeakerLabels(meeting.transcript),
  index: SpeakerIndex = speakerIndex(meeting.transcript)
): string {
  const names = meeting.speakerNames ?? {};
  const speakerId = resolveSpeakerId(segment, index);
  if (speakerId && names[speakerId]) {
    return names[speakerId];
  }
  // Backward compatibility for AI/user mappings created before speakerId.
  if (names[segment.speaker]) return names[segment.speaker];
  if (speakerId) {
    const lateBound = inferred.get(speakerId);
    if (lateBound) return lateBound;
  }
  return segment.speaker;
}

/** One transcript line as the meeting page shows it, speaker named. */
export interface DisplayedTranscriptLine {
  id: string;
  t: number;
  tEnd: number | null;
  speaker: string;
  text: string;
}

/**
 * The transcript as the meeting page shows it: each line under its speaker's
 * display name ({@link displayTranscriptSpeaker}), renames applied. The label
 * index is built once for the whole transcript. What the notes, Ask and the
 * CRM push all read, so a speaker renamed in Arctic is renamed in each.
 */
export function displayedTranscriptLines(
  meeting: Pick<Meeting, "transcript" | "speakerNames">
): DisplayedTranscriptLine[] {
  const segments = meeting.transcript ?? [];
  if (segments.length === 0) return [];
  const inferred = inferredSpeakerLabels(segments);
  const index = speakerIndex(segments);
  return segments.map((s) => ({
    id: s.id,
    t: s.t,
    tEnd: s.tEnd ?? null,
    speaker: displayTranscriptSpeaker(meeting, s, inferred, index),
    text: s.text,
  }));
}

/** Speaker-labelled plain text, one `speaker: text` line per segment. */
export function displayedTranscriptText(lines: readonly DisplayedTranscriptLine[]): string {
  return lines.map((s) => `${s.speaker}: ${s.text}`).join("\n");
}
