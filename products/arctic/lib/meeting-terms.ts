import { COMMON_WORDS } from "./common-words";
import { foldLetters } from "./phonetics";
import { GLOSSARY_MAX_ENTRIES, type GlossaryEntry } from "./glossary";
import type { DetectedParticipant, InvitedAttendee } from "./types";

/**
 * Derived at read time from the names on this meeting and never stored: invitees, roster, speaker renames, the
 * org's name, then the title. A word survives with four or more letters, when it is no common word, no
 * corporate suffix and not in the curated glossary. One entry per word, because the fuzzy layer matches single
 * words.
 */

const MEETING_TERMS_MAX = 40;

/** Folded length; shorter is initials and noise. */
const WORD_MIN = 4;

/** Folded length; longer is junk. */
const WORD_MAX = 40;

const SUFFIXES = new Set([
  "inc", "llc", "ltd", "plc", "gmbh", "bv", "nv", "sa", "sas", "srl", "ag", "oy", "ab", "as", "aps", "kk", "kg",
  "corp", "co", "company", "holdings", "group", "labs", "studio", "solutions", "ventures",
]);

export interface MeetingTermsInput {
  title?: string | null;
  participants?: string[] | null;
  /** Display names only: emails make junk terms. */
  invitedAttendees?: InvitedAttendee[] | null;
  /** Keyed by raw label. */
  speakerNames?: Record<string, string> | null;
  detectedParticipants?: DetectedParticipant[] | null;
  /** Often the most misheard word in its meetings. */
  orgName?: string | null;
}

/** In first-seen order, with how many sources had it. */
interface Candidate {
  word: string;
  count: number;
  order: number;
}

/**
 * `curated` first and unchanged; a derived entry never shadows one. Capped, so a large roster cannot flood the
 * prompt.
 */
export function meetingTerms(input: MeetingTermsInput, curated: GlossaryEntry[]): GlossaryEntry[] {
  const covered = new Set<string>();
  for (const e of curated) {
    covered.add(foldLetters(e.term));
    for (const v of e.soundsLike) covered.add(foldLetters(v));
  }
  const seen = new Map<string, Candidate>();
  let order = 0;
  const add = (raw: string | null | undefined): void => {
    if (!raw) return;
    for (const word of raw.split(/[^\p{L}]+/u)) {
      const key = foldLetters(word);
      if (key.length < WORD_MIN || key.length > WORD_MAX) continue;
      if (COMMON_WORDS.has(key)) continue;
      if (SUFFIXES.has(key)) continue;
      if (covered.has(key)) continue;
      const c = seen.get(key);
      if (c) {
        c.count += 1;
        continue;
      }
      seen.set(key, { word, count: 1, order: order++ });
    }
  };

  for (const a of input.invitedAttendees ?? []) add(a.displayName);
  for (const d of input.detectedParticipants ?? []) add(d.name);
  for (const p of input.participants ?? []) add(p);
  for (const n of Object.values(input.speakerNames ?? {})) add(n);
  add(input.orgName);
  add(input.title);

  const room = Math.max(0, Math.min(MEETING_TERMS_MAX, GLOSSARY_MAX_ENTRIES - curated.length));
  const auto: GlossaryEntry[] = [...seen.values()]
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .slice(0, room)
    .map((c) => ({ term: c.word, soundsLike: [], note: null, source: "meeting" as const }));
  return [...curated, ...auto];
}
