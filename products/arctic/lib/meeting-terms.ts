import { COMMON_WORDS } from "./common-words";
import { foldLetters } from "./phonetics";
import { GLOSSARY_MAX_ENTRIES, type GlossaryEntry } from "./glossary";
import type { DetectedParticipant, InvitedAttendee } from "./types";

/**
 * The per-meeting half of the glossary (ARC-166): the names on THIS meeting,
 * as terms, merged behind the admin-curated list. The curated glossary only
 * fixes what somebody typed in by hand; a meeting full of people the org never
 * thought to list stayed uncorrected. This derives their names at read time,
 * from facts already on the meeting row, and persists nothing: no schema, no
 * migration, and a term list that is exactly as wide as the meeting it serves.
 *
 * Sources, most reliable first: calendar invite display names, the roster the
 * bot observed (DetectedParticipant, then Meeting.participants), speaker
 * renames, the org's own name, and finally the title (where client companies
 * live, and where the junk lives too). Every source reduces to whole-word
 * candidates; a candidate survives only if it is four or more letters, not a
 * common English word (lib/common-words.ts), not a corporate suffix ("Inc",
 * "GmbH"), and not already covered by the curated glossary. A term keeps the
 * spelling its source shows: the roster's "Maya Chen" is how the transcript
 * should say it too.
 *
 * One entry per name WORD, not the full display name: a mishearing lands on
 * one spoken word ("soltan" for "Zoltan"), and the fuzzy layer
 * (lib/glossary.ts) matches single words only. An entry carries
 * `source: "meeting"` (provenance), an empty `soundsLike` (the fuzzy pass is
 * the variant list) and no note.
 *
 * ARC-162 hook: the local LLM correction pass consumes `meetingTerms` the same
 * way the enhance job and the transcript view do, and an accepted correction
 * will propose a new `soundsLike` for the entry it fixed (fold it through
 * `validateGlossary` into the stored glossary, the way lib/glossary-learn.ts
 * folds an accepted suggestion). The hook is this function's surface; the LLM
 * pass itself is not built here.
 */

/** Auto terms per meeting, regardless of how many people attended. */
export const MEETING_TERMS_MAX = 40;

/** Folded length an auto term must have: shorter is initials and noise. */
const WORD_MIN = 4;

/** Folded length beyond which a "word" from a roster or a title is junk. */
const WORD_MAX = 40;

/** Corporate suffixes a display name or a title trails; never terms. */
const SUFFIXES = new Set([
  "inc", "llc", "ltd", "plc", "gmbh", "bv", "nv", "sa", "sas", "srl", "ag", "oy", "ab", "as", "aps", "kk", "kg",
  "corp", "co", "company", "holdings", "group", "labs", "studio", "solutions", "ventures",
]);

export interface MeetingTermsInput {
  title?: string | null;
  /** Roster names the bot observed (Meeting.participants). */
  participants?: string[] | null;
  /** Calendar invitees (Meeting.invitedAttendees); display names only, emails make junk terms. */
  invitedAttendees?: InvitedAttendee[] | null;
  /** Friendly names for speakers, keyed by raw label (Meeting.speakerNames). */
  speakerNames?: Record<string, string> | null;
  /** Names the bot scraped from the live roster (Meeting.detectedParticipants). */
  detectedParticipants?: DetectedParticipant[] | null;
  /** The org's own name (organizations.name): its product is the most-misheard word in its meetings. */
  orgName?: string | null;
}

/** A candidate word: how its source spells it, how many sources had it, first-seen order. */
interface Candidate {
  word: string;
  count: number;
  order: number;
}

/**
 * The meeting's term list: `curated` first, unchanged, then this meeting's
 * derived entries, capped so a 40-person roster cannot flood the prompt or the
 * pass. Derived entries never shadow a curated one: a term or variant the
 * admin listed is dropped here, whatever its spelling.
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
