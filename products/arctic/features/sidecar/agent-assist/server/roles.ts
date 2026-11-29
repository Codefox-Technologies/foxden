import "server-only";
import { getDb } from "@/lib/db";
import { normalizeName } from "@/lib/participant-match";
import type { DetectedParticipant, InvitedAttendee, TranscriptSegment } from "@/lib/types";

/**
 * Which side of the call a transcript speaker is on. Agent Assist cards exist
 * for the prospect's questions — a card fired by the rep's own pitch is noise
 * — so the pass labels every tail line with a role before the model sees it.
 *
 * "rep" is our side: any active member of the meeting's org. "prospect" is a
 * speaker positively resolved to someone outside it. Everything else stays
 * "unknown" — the resolver never guesses a side from absence, because an
 * unmatched colleague labelled "prospect" would let the rep's pitch through.
 */
export type SpeakerRole = "rep" | "prospect" | "unknown";

export interface SpeakerSides {
  /** normalizeName()'d labels and speaker ids on our side. */
  ours: ReadonlySet<string>;
  theirs: ReadonlySet<string>;
}

export const NO_SIDES: SpeakerSides = { ours: new Set(), theirs: new Set() };

interface SideInputs {
  orgMembers: ReadonlyArray<{ email: string; name: string | null }>;
  invitedAttendees?: readonly InvitedAttendee[] | null;
  detectedParticipants?: readonly DetectedParticipant[] | null;
  /** Raw transcript label or speaker id → the display name a human/AI mapped it to. */
  speakerNames?: Readonly<Record<string, string>> | null;
}

/**
 * Pure: builds both sides from the org roster plus what the meeting record
 * already reconciled (calendar invitees, the bot's roster scrape matched to
 * them, and speaker renames). A name that lands on both sides is dropped from
 * both — ambiguity resolves to "unknown", never to a side.
 */
export function resolveSpeakerSides(input: SideInputs): SpeakerSides {
  const ours = new Set<string>();
  const theirs = new Set<string>();
  const add = (set: Set<string>, label: string | null | undefined) => {
    const key = label ? normalizeName(label) : "";
    if (key && key !== "speaker") set.add(key);
  };
  const orgEmails = new Set(input.orgMembers.map((m) => m.email.toLowerCase()));
  for (const member of input.orgMembers) add(ours, member.name);

  const inOrg = new Set(orgEmails);
  for (const invitee of input.invitedAttendees ?? []) {
    const email = invitee.email?.toLowerCase() ?? "";
    const ourSide = invitee.isOrgMember || orgEmails.has(email);
    if (ourSide && email) inOrg.add(email);
    add(ourSide ? ours : theirs, invitee.displayName);
  }
  // The roster scrape's names are what the bot's active-speaker reader writes
  // into transcript segments, so these are the labels that actually match.
  for (const dp of input.detectedParticipants ?? []) {
    const email = dp.matchedEmail?.toLowerCase();
    if (!email) continue;
    add(inOrg.has(email) ? ours : theirs, dp.name);
  }
  for (const [raw, display] of Object.entries(input.speakerNames ?? {})) {
    const key = normalizeName(display);
    if (ours.has(key)) add(ours, raw);
    else if (theirs.has(key)) add(theirs, raw);
  }
  for (const key of [...ours]) {
    if (theirs.has(key)) {
      ours.delete(key);
      theirs.delete(key);
    }
  }
  return { ours, theirs };
}

export function speakerRole(segment: TranscriptSegment, sides: SpeakerSides): SpeakerRole {
  const keys = [segment.speakerId, segment.speaker]
    .filter((k): k is string => !!k)
    .map(normalizeName);
  if (keys.some((k) => sides.ours.has(k))) return "rep";
  if (keys.some((k) => sides.theirs.has(k))) return "prospect";
  return "unknown";
}

/** A jsonb field as the driver parsed it; anything but an object/array is absent. */
function jsonField<T>(value: unknown): T | null {
  return typeof value === "object" && value !== null ? (value as T) : null;
}

/**
 * Reads the org roster and the meeting's reconciled attendee fields — json
 * paths only, never the transcript — once per pass. Tenancy-scoped like every
 * assist read. No database, or a foreign meeting, yields NO_SIDES: every line
 * "unknown", which the prompt treats as a reason to stay quiet.
 */
export async function loadSpeakerSides(meetingId: string, orgId: string): Promise<SpeakerSides> {
  const db = getDb();
  if (!db) return NO_SIDES;
  const [meeting] = await db<{ invited: unknown; detected: unknown; names: unknown }[]>`
    select data->'invitedAttendees' as invited,
           data->'detectedParticipants' as detected,
           data->'speakerNames' as names
      from meetings where id = ${meetingId} and org_id = ${orgId}
     limit 1`;
  if (!meeting) return NO_SIDES;
  const orgMembers = await db<{ email: string; name: string | null }[]>`
    select email, name from users where org_id = ${orgId} and deactivated_at is null`;
  return resolveSpeakerSides({
    orgMembers,
    invitedAttendees: jsonField<InvitedAttendee[]>(meeting.invited),
    detectedParticipants: jsonField<DetectedParticipant[]>(meeting.detected),
    speakerNames: jsonField<Record<string, string>>(meeting.names),
  });
}
