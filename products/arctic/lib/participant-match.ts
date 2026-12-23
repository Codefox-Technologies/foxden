import type { DetectedParticipant, InvitedAttendee, MeetingStatus, PresenceInterval } from "./types";

/**
 * "high": the normalized names are equal, safe to use as a speaker's name. "medium": the same words in another
 * order or with extras, recorded but never used by itself, because two invitees can share a first name.
 */

/** So "Alice A. Chen" and "Alice Chen (Guest)" are the same. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    // Meet adds "(You)", "(Guest)" and "(Meeting host)".
    .replace(/\([^)]*\)/g, " ")
    // "Chen, Alice": the token-set comparison then matches it.
    .replace(/[,]/g, " ")
    .replace(/\b[a-z]\.\s+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenSet(normalized: string): Set<string> {
  return new Set(normalized.split(" ").filter(Boolean));
}

function tokenSetsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size || a.size === 0) return false;
  for (const t of a) if (!b.has(t)) return false;
  return true;
}

interface MatchResult {
  attendee?: InvitedAttendee;
  confidence: "high" | "medium" | "none";
}

/** An exact match wins over a token-set one. */
function matchDetectedName(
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
      // Keep looking: an exact hit later in the list still wins.
      mediumHit = a;
    }
  }
  return mediumHit ? { attendee: mediumHit, confidence: "medium" } : { confidence: "none" };
}

function buildDetectedParticipant(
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
  }
  return base;
}

/**
 * Meet redraws its panel, so a name can blink out of one snapshot and back: a gap shorter than this is not
 * leaving and coming back.
 */
const PRESENCE_COALESCE_MS = 60_000;

/** Last interval in the list, or undefined when there are none. */
function lastInterval(intervals: PresenceInterval[]): PresenceInterval | undefined {
  return intervals.length > 0 ? intervals[intervals.length - 1] : intervals[0];
}

/** For a record from before intervals: one stretch from first to last sighting. */
function intervalsOf(dp: DetectedParticipant): PresenceInterval[] {
  if (dp.intervals && dp.intervals.length > 0) return dp.intervals;
  return [{ joinedAt: dp.firstSeenAt, leftAt: dp.lastSeenAt }];
}

/**
 * `present` is the full roster at `capturedAt`. Anyone missing from it has their interval closed; coming back
 * within `PRESENCE_COALESCE_MS` reopens it. An empty `present` is a failed read, never "everyone left",
 * because the bot itself is always there.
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

  // A blank read must not close everyone's interval.
  if (presentSet.size === 0) return Array.from(byName.values());

  const capturedMs = Date.parse(capturedAt);

  // 1) Present now: an open interval, and lastSeenAt refreshed.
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
    } else if (last && Number.isFinite(capturedMs) && Number.isFinite(Date.parse(last.leftAt!)) &&
               capturedMs - Date.parse(last.leftAt!) <= PRESENCE_COALESCE_MS) {
      // Back within the flicker window: reopen the interval.
      delete last.leftAt;
    } else {
      intervals.push({ joinedAt: capturedAt });
    }
    // The attendee list may have been filled since.
    const rematched = buildDetectedParticipant(current.name, current.firstSeenAt, attendees);
    byName.set(name, {
      ...current,
      matchConfidence: rematched.matchConfidence,
      matchedEmail: rematched.matchedEmail,
      matchedDisplayName: rematched.matchedDisplayName,
      matchedUserId: rematched.matchedUserId,
      lastSeenAt: capturedAt,
      intervals,
    });
  }

  // 2) Known but gone now: close the interval. An old record is upgraded on the way, and its departure stays at
  // `lastSeenAt`, the last evidence, not this snapshot's time.
  for (const [name, dp] of byName) {
    if (presentSet.has(name)) continue;
    const intervals = intervalsOf(dp).map((iv) => ({ ...iv }));
    const last = lastInterval(intervals);
    if (last && last.leftAt === undefined) last.leftAt = capturedAt;
    byName.set(name, { ...dp, intervals });
  }

  return Array.from(byName.values());
}

export interface AttendanceSummary {
  /** ISO, the first arrival. */
  joinedAt: string;
  /** ISO, the final departure; null if still there at the end. */
  leftAt: string | null;
  /** At the last observation. */
  present: boolean;
  rejoined: boolean;
  stints: number;
  /** After the meeting's start; 0 if on time. */
  lateByMs: number;
  /** Before the meeting's end; null if there at the end. */
  leftEarlyByMs: number | null;
}

/** Without `endISO`, "still present" stays open. */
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
 * Matched by email, or by normalized name. Declined invitees are included: this is who was there, not who said
 * they would come.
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

/** Nobody until the meeting has been held and recorded to its end. */
export function missedInvitees(
  status: MeetingStatus,
  attendees: InvitedAttendee[] | undefined,
  detected: DetectedParticipant[] | undefined,
): InvitedAttendee[] {
  return status === "done" ? absentInvitees(attendees, detected) : [];
}

/**
 * High-confidence matches only, keyed by the detected name, which is the label the transcript carries. Callers
 * merge `{ ...seeds, ...existing }`, so user edits win.
 */
export function seedSpeakerNames(
  detected: DetectedParticipant[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const dp of detected) {
    if (dp.matchConfidence !== "high") continue;
    const label = dp.matchedDisplayName ?? dp.matchedEmail;
    if (!label) continue;
    // A name already spelled the invitee's way renames nothing. Compared raw, not normalized: every high match is
    // equal when normalized, and "otis allard" to "Otis Allard" is a real change.
    if (label === dp.name) continue;
    out[dp.name] = label;
  }
  return out;
}

/**
 * Stored matches go stale when an invitee's record arrives later. The timeline stays; the match is computed
 * again, back to "none" when the invitee is gone.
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
    };
  });
}

/** Google often leaves the organizer off the attendee list, and their name would stay unmatched. */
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
      // Only org members are in the users table.
      isOrgMember: !!u,
      userId: u?.id,
      image: u?.image ?? undefined,
    },
  ];
}
