import type { DetectedParticipant, InvitedAttendee, PresenceInterval } from "./types";

/**
 * Reconcile names the bot scraped from a meeting's participant roster with the
 * calendar's invited-attendee list. Pure, deterministic, DB-free — the bot
 * sends UI-visible names; this file decides which ones are the same human as an
 * invitee, and at what confidence.
 *
 * Two match tiers, both computed off the same normalized form:
 *  - "high"   — normalized name matches exactly. Safe to auto-seed as a
 *               speaker rename because ambiguity is nil.
 *  - "medium" — token-set match ("Alice Chen" ↔ "Chen, Alice" ↔ "Alice A. Chen").
 *               Recorded on the detected list but NOT auto-seeded (still a
 *               guess when two invitees share a first name).
 *
 * The bot may report the same person on multiple scrapes; `mergeDetected` folds
 * incoming names into the existing list, preserving each person's first
 * sighting timestamp and updating the last-seen.
 */

/**
 * Normalize a name for comparison — lowercase, collapse whitespace, drop
 * suffixes Meet appends ("Alice Chen (Guest)", "Bob (You)"), and strip
 * middle initials so "Alice A. Chen" and "Alice Chen" collide.
 */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    // Meet decorates the roster with tags in parens: "(You)", "(Guest)",
    // "(Meeting host)". Strip them before comparing.
    .replace(/\([^)]*\)/g, " ")
    // Comma-first form ("Chen, Alice") → space so tokenization still works;
    // exact match on this normalized form is not what makes "Chen, Alice"
    // match "Alice Chen" — that's the token-set path.
    .replace(/[,]/g, " ")
    // A single letter followed by a period is a middle initial ("Alice A. Chen").
    // Drop it so it doesn't perturb the exact-match tier.
    .replace(/\b[a-z]\.\s+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Split a normalized name into a lowercase token set for order-insensitive comparison. */
function tokenSet(normalized: string): Set<string> {
  return new Set(normalized.split(" ").filter(Boolean));
}

function tokenSetsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size || a.size === 0) return false;
  for (const t of a) if (!b.has(t)) return false;
  return true;
}

export interface MatchResult {
  attendee?: InvitedAttendee;
  confidence: "high" | "medium" | "none";
}

/**
 * Find the invitee this detected name most likely refers to. Prefers a
 * high-confidence (exact normalized) match; falls back to a token-set match
 * when no exact hit exists. Never returns a match when the confidence is
 * "none" — callers can then record the name on the detected list without an
 * `attendee` link.
 */
export function matchDetectedName(
  name: string,
  attendees: InvitedAttendee[] | undefined,
): MatchResult {
  if (!attendees || attendees.length === 0) return { confidence: "none" };
  const normDetected = normalizeName(name);
  if (!normDetected) return { confidence: "none" };
  const detectedTokens = tokenSet(normDetected);

  let mediumHit: InvitedAttendee | undefined;
  for (const a of attendees) {
    const inviteeName = (a.displayName ?? a.email.split("@")[0] ?? "").trim();
    if (!inviteeName) continue;
    const normInvitee = normalizeName(inviteeName);
    if (!normInvitee) continue;
    if (normInvitee === normDetected) {
      return { attendee: a, confidence: "high" };
    }
    if (!mediumHit && tokenSetsEqual(detectedTokens, tokenSet(normInvitee))) {
      // Continue scanning so an exact hit later in the list still wins.
      mediumHit = a;
    }
  }
  return mediumHit ? { attendee: mediumHit, confidence: "medium" } : { confidence: "none" };
}

/**
 * Enrich a raw scraped name into a DetectedParticipant record, resolving it
 * against the invitee list and stamping `firstSeenAt` / `lastSeenAt` to
 * `capturedAt`. New sightings only — mergeDetected owns the update path.
 */
export function buildDetectedParticipant(
  name: string,
  capturedAt: string,
  attendees: InvitedAttendee[] | undefined,
): DetectedParticipant {
  const match = matchDetectedName(name, attendees);
  const base: DetectedParticipant = {
    name: name.trim(),
    firstSeenAt: capturedAt,
    lastSeenAt: capturedAt,
    matchConfidence: match.confidence,
  };
  if (match.attendee) {
    base.matchedEmail = match.attendee.email;
    if (match.attendee.displayName) base.matchedDisplayName = match.attendee.displayName;
    if (match.attendee.userId) base.matchedUserId = match.attendee.userId;
    if (match.attendee.image) base.matchedImage = match.attendee.image;
  }
  return base;
}

/**
 * Fold a fresh scrape's names into the existing detected list. Preserves the
 * earliest `firstSeenAt` per person (the bot may see the same name across many
 * scrapes) and updates `lastSeenAt` to `capturedAt`. Re-runs match resolution
 * on incoming names so a match that was "none" on the first scrape can be
 * upgraded when the caller has since populated the attendee list.
 *
 * Dedup key is the trimmed name — the bot reports Meet's UI text, which is
 * the same string every scrape.
 */
export function mergeDetected(
  existing: DetectedParticipant[] | undefined,
  incoming: string[],
  capturedAt: string,
  attendees: InvitedAttendee[] | undefined,
): DetectedParticipant[] {
  const byName = new Map<string, DetectedParticipant>();
  for (const dp of existing ?? []) {
    byName.set(dp.name.trim(), dp);
  }

  for (const raw of incoming) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const current = byName.get(trimmed);
    if (current) {
      byName.set(trimmed, { ...current, lastSeenAt: capturedAt });
      continue;
    }
    byName.set(trimmed, buildDetectedParticipant(trimmed, capturedAt, attendees));
  }
  return Array.from(byName.values());
}

/**
 * Two roster snapshots less than this apart with the same person are treated as
 * one continuous presence — a real "left and came back" is minutes, not seconds.
 * Coalescing absorbs roster flicker (Meet virtualizes/re-renders the panel, so a
 * name can blink out of one scrape and back the next) so it isn't logged as a
 * spurious leave+rejoin.
 */
export const PRESENCE_COALESCE_MS = 60_000;

/** Last interval in the list, or undefined when there are none. */
function lastInterval(intervals: PresenceInterval[]): PresenceInterval | undefined {
  return intervals.length > 0 ? intervals[intervals.length - 1] : intervals[0];
}

/**
 * Back-fill an `intervals` array for a record that predates presence tracking:
 * a single stretch from first to last sighting.
 */
function intervalsOf(dp: DetectedParticipant): PresenceInterval[] {
  if (dp.intervals && dp.intervals.length > 0) return dp.intervals;
  return [{ joinedAt: dp.firstSeenAt, leftAt: dp.lastSeenAt }];
}

/**
 * Fold one roster SNAPSHOT (everyone currently visible) into the detected list,
 * maintaining each person's presence timeline. Unlike `mergeDetected` (which
 * only ever grows a union), this closes an interval for anyone who was present
 * and is now gone, and opens a fresh interval when they come back — so late
 * arrivals, early leaves, and rejoins are all captured.
 *
 * `present` is the full current roster at `capturedAt` (the bot sends it on every
 * change). Anyone in the existing list but absent from `present` has their open
 * interval closed at `capturedAt`. A reappearance within `PRESENCE_COALESCE_MS`
 * of leaving is coalesced back into the prior interval (flicker, not a rejoin).
 *
 * Pure and deterministic. Empty `present` is treated as a failed/blank scrape
 * and returns the list unchanged (the bot itself is always in a real roster, so
 * a truly empty snapshot means the read failed — never that everyone left).
 */
export function mergePresence(
  existing: DetectedParticipant[] | undefined,
  present: string[],
  capturedAt: string,
  attendees: InvitedAttendee[] | undefined,
): DetectedParticipant[] {
  const presentSet = new Set<string>();
  for (const raw of present) {
    const trimmed = raw.trim();
    if (trimmed) presentSet.add(trimmed);
  }
  const byName = new Map<string, DetectedParticipant>();
  for (const dp of existing ?? []) byName.set(dp.name.trim(), dp);

  // Blank scrape — don't let it close everyone's interval. Leave list as-is.
  if (presentSet.size === 0) return Array.from(byName.values());

  const capturedMs = Date.parse(capturedAt);

  // 1) Everyone currently present: ensure an open interval + refresh lastSeenAt.
  for (const name of presentSet) {
    const current = byName.get(name);
    if (!current) {
      const dp = buildDetectedParticipant(name, capturedAt, attendees);
      dp.intervals = [{ joinedAt: capturedAt }];
      byName.set(name, dp);
      continue;
    }
    const intervals = intervalsOf(current).map((iv) => ({ ...iv }));
    const last = lastInterval(intervals);
    if (last && last.leftAt === undefined) {
      // Already present — nothing to open.
    } else if (last && Number.isFinite(capturedMs) && Number.isFinite(Date.parse(last.leftAt!)) &&
               capturedMs - Date.parse(last.leftAt!) <= PRESENCE_COALESCE_MS) {
      // Reappeared within the flicker window — reopen the prior interval.
      delete last.leftAt;
    } else {
      // Genuine rejoin — a new stretch.
      intervals.push({ joinedAt: capturedAt });
    }
    // Re-resolve the match in case the attendee list was populated since.
    const rematched = buildDetectedParticipant(current.name, current.firstSeenAt, attendees);
    byName.set(name, {
      ...current,
      matchConfidence: rematched.matchConfidence,
      matchedEmail: rematched.matchedEmail,
      matchedDisplayName: rematched.matchedDisplayName,
      matchedUserId: rematched.matchedUserId,
      matchedImage: rematched.matchedImage,
      lastSeenAt: capturedAt,
      intervals,
    });
  }

  // 2) Everyone known but absent now: close their open interval (they left).
  // Always write back the materialized intervals so a legacy record (no
  // `intervals` yet, back-filled as a single [firstSeen, lastSeen] span) is
  // upgraded on the first snapshot that sees it gone — its departure stays at
  // `lastSeenAt` (last positive evidence), not this scrape's time.
  for (const [name, dp] of byName) {
    if (presentSet.has(name)) continue;
    const intervals = intervalsOf(dp).map((iv) => ({ ...iv }));
    const last = lastInterval(intervals);
    if (last && last.leftAt === undefined) last.leftAt = capturedAt;
    byName.set(name, { ...dp, intervals });
  }

  return Array.from(byName.values());
}

/** Presence status of one detected person, derived against the meeting window. */
export interface AttendanceSummary {
  /** ISO of their first arrival. */
  joinedAt: string;
  /** ISO of their final departure, or null if still present at the end. */
  leftAt: string | null;
  /** Still in the call at the last observation. */
  present: boolean;
  /** Left once and came back at least once. */
  rejoined: boolean;
  /** Number of distinct presence stretches. */
  stints: number;
  /** ms after meeting start that they first arrived (0 if at/before start). */
  lateByMs: number;
  /** ms before meeting end that they finally left, or null if present at end. */
  leftEarlyByMs: number | null;
}

/**
 * Summarize one participant's timeline against the meeting window
 * [startISO, endISO]. `endISO` omitted → "still present" left open.
 */
export function attendanceSummary(
  dp: DetectedParticipant,
  startISO: string,
  endISO?: string,
): AttendanceSummary {
  const intervals = intervalsOf(dp);
  const first = intervals[0];
  const last = intervals[intervals.length - 1];
  const startMs = Date.parse(startISO);
  const joinedMs = Date.parse(first.joinedAt);
  const present = last.leftAt === undefined;
  const leftAt = present ? null : last.leftAt!;

  const lateByMs =
    Number.isFinite(startMs) && Number.isFinite(joinedMs)
      ? Math.max(0, joinedMs - startMs)
      : 0;

  let leftEarlyByMs: number | null = null;
  if (!present && endISO) {
    const endMs = Date.parse(endISO);
    const leftMs = Date.parse(leftAt!);
    if (Number.isFinite(endMs) && Number.isFinite(leftMs)) {
      leftEarlyByMs = Math.max(0, endMs - leftMs);
    }
  }

  return {
    joinedAt: first.joinedAt,
    leftAt,
    present,
    rejoined: intervals.length > 1,
    stints: intervals.length,
    lateByMs,
    leftEarlyByMs,
  };
}

/**
 * Invitees who never showed: an invited attendee with no detected participant
 * matched to them (by email, or by normalized-name when unmatched). Declined
 * invitees are still reported (the UI can distinguish) — attendance is about
 * who was actually there, not who RSVP'd.
 */
export function absentInvitees(
  attendees: InvitedAttendee[] | undefined,
  detected: DetectedParticipant[] | undefined,
): InvitedAttendee[] {
  if (!attendees || attendees.length === 0) return [];
  const matchedEmails = new Set<string>();
  const detectedNames = new Set<string>();
  for (const dp of detected ?? []) {
    if (dp.matchedEmail) matchedEmails.add(dp.matchedEmail.toLowerCase());
    detectedNames.add(normalizeName(dp.name));
  }
  return attendees.filter((a) => {
    if (a.email && matchedEmails.has(a.email.toLowerCase())) return false;
    const inviteeName = normalizeName(a.displayName ?? a.email.split("@")[0] ?? "");
    if (inviteeName && detectedNames.has(inviteeName)) return false;
    return true;
  });
}

/**
 * Given the merged detected list, compute AI-seeded `speakerNames` entries for
 * high-confidence matches only. Keyed off the detected name (which is the
 * same string the bot's `activeSpeaker` reader emits into transcript segments),
 * so a rename maps a raw label directly to the invitee's display name.
 * Callers merge with `{ ...seeds, ...existing }` so user edits always win.
 */
export function seedSpeakerNames(
  detected: DetectedParticipant[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const dp of detected) {
    if (dp.matchConfidence !== "high") continue;
    const label = dp.matchedDisplayName ?? dp.matchedEmail;
    if (!label) continue;
    // Skip the no-op. `high` confidence IS `normalizeName(detected) ===
    // normalizeName(invitee)`, so a matched attendee whose detected name is
    // already spelled the invitee's way seeded "Otis Allard" → "Otis Allard".
    // Those entries rename nothing, yet they make `speakerNames` non-empty —
    // which summoned the speaker-mapping UI, always expanded, above the
    // transcript, listing each person as a mapping to themselves.
    //
    // Compared raw, NOT normalized: normalized equality holds for every high
    // match by definition, so normalizing here would drop the seeds that do
    // real work — "otis allard" → "Otis Allard" changes what's rendered.
    if (label === dp.name) continue;
    out[dp.name] = label;
  }
  return out;
}

/**
 * Re-resolve every detected participant's match against the CURRENT invitee
 * list. Stored verdicts go stale: the roster may have been scraped before an
 * invitee's user record (and thus display name) existed, and a quiet meeting
 * produces no later roster event to trigger the upgrade path in mergePresence.
 * Timeline fields pass through untouched; match fields are recomputed fully —
 * including back to "none" when an invitee has since been pruned.
 */
export function resolveDetected(
  detected: DetectedParticipant[] | undefined,
  attendees: InvitedAttendee[] | undefined,
): DetectedParticipant[] {
  return (detected ?? []).map((dp) => {
    const fresh = buildDetectedParticipant(dp.name, dp.firstSeenAt, attendees);
    return {
      ...dp,
      matchConfidence: fresh.matchConfidence,
      matchedEmail: fresh.matchedEmail,
      matchedDisplayName: fresh.matchedDisplayName,
      matchedUserId: fresh.matchedUserId,
      matchedImage: fresh.matchedImage,
    };
  });
}

/**
 * Google routinely leaves the ORGANIZER off an event's attendee list, so the
 * calendar owner's own meetings carried no invitee matching them — their
 * roster name rendered "(unmatched)" while their colleagues' matched. Append
 * the organizer as an implicit invitee when absent, enriched from the users
 * lookup the same way real attendees are. Organizers attend their own
 * meetings: responseStatus "accepted".
 */
export function withImplicitOrganizer(
  invited: InvitedAttendee[],
  organizer: { email: string; self: boolean } | undefined,
  userByEmail: Map<string, { id: string; name: string | null; image: string | null }>,
): InvitedAttendee[] {
  if (!organizer?.email) return invited;
  const email = organizer.email.toLowerCase();
  if (invited.some((a) => a.email.toLowerCase() === email)) return invited;
  const u = userByEmail.get(email);
  return [
    ...invited,
    {
      email: organizer.email,
      displayName: u?.name ?? undefined,
      responseStatus: "accepted",
      // Only org members exist in the users table — a solid proxy for the
      // implicit entry (Google's own isOrgMember flag isn't available here).
      isOrgMember: !!u,
      userId: u?.id,
      image: u?.image ?? undefined,
    },
  ];
}
