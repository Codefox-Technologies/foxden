import type { Meeting, TranscriptSegment } from "./types";

/**
 * The transcriber's placeholder. Case-sensitive and exact: "speaker" typed by a person as a rename must stay a
 * real label.
 */
export function isGenericSpeakerLabel(label: string): boolean {
  const trimmed = label.trim();
  return trimmed === "" || trimmed === "Speaker";
}

/** Ignores case and whitespace. */
function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Below this many votes a label is provisional and plain majority decides, so the first real label can be
 * corrected cheaply.
 */
const STICKY_MIN_VOTES = 2;

/**
 * How far ahead a challenger must be. A transcript is read while it grows, and a label that flips on one vote
 * renames history under the reader.
 */
const STICKY_MARGIN = 2;

/**
 * From one pass over the transcript. `labels`: speakerId to its label. `idByLabel`: raw label to the first
 * speakerId that wore it, stable as lines are added. `firstSegmentById`: the first segment of each speakerId.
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
  firstSeen: string[];
  counts: Map<string, number>;
  incumbent?: string;
}

/** First-seen wins ties. */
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
  /** Normalized label to every speakerId that has worn it. */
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

    // In transcript order. No incumbent: this label takes the seat. Fewer than STICKY_MIN_VOTES: plain majority.
    // After that only a challenger ahead by STICKY_MARGIN takes over.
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

  // The first owner wins, and keeps winning. Leaving out an ambiguous label would make a saved rename stop
  // working in the middle of a meeting, when a second id wears the same label. Segments with their own speakerId
  // always keep it, so only unattributed lines are assigned here.
  const idByLabel = new Map<string, string>();
  for (const [normalized, ownerSet] of owners) {
    const first = ownerSet.values().next().value;
    if (first) idByLabel.set(normalized, first);
  }

  return { labels, idByLabel, firstSegmentById };
}

/**
 * Keyed by array identity, because transcripts arrive as new arrays and are never changed in place. Without it
 * the default arguments below would make a render loop O(n^2).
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
 * The same person can have one segment with a speakerId and the next with only a label: falling back to the
 * label index keeps them one identity.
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
 * The key for renames and colours. Pass `speakerIndex(meeting.transcript)` to fold label-only segments onto
 * their identity; without it, the segment's own speakerId, else its raw label.
 */
export function transcriptSpeakerKey(
  segment: TranscriptSegment,
  index?: SpeakerIndex
): string {
  return resolveSpeakerId(segment, index) ?? segment.speaker;
}

/** Generic "Speaker" rows never outvote a real label for the same id. */
export function inferredSpeakerLabels(
  transcript: readonly TranscriptSegment[]
): Map<string, string> {
  // A copy: the cached index is shared, and callers may change this map.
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
  // For mappings made before speakerId existed.
  if (names[segment.speaker]) return names[segment.speaker];
  if (speakerId) {
    const lateBound = inferred.get(speakerId);
    if (lateBound) return lateBound;
  }
  return segment.speaker;
}

export interface DisplayedTranscriptLine {
  id: string;
  t: number;
  tEnd: number | null;
  speaker: string;
  text: string;
}

/** The notes, Ask and the CRM push all read this, so a renamed speaker is renamed in each. */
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

/** One `speaker: text` line per segment. */
export function displayedTranscriptText(lines: readonly DisplayedTranscriptLine[]): string {
  return lines.map((s) => `${s.speaker}: ${s.text}`).join("\n");
}
