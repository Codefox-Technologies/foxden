import { boundedArray } from "../validation/bounded-array-v4.ts";
/**
 * Cross-product event payloads — one definition, both ends. The schema is the clamp:
 * builders produce what the receiver's `parse` accepts by construction.
 * `v` lives in the payload; unknown versions are rejected loudly.
 */

import type { Visibility } from "../access/visibility.ts";
import { z } from "zod/v4";

export const CONTRACT_VERSION = 2 as const;

/** Still accepted for one release: roll out receivers first, then senders, then drop it. */
export const PREVIOUS_CONTRACT_VERSION = 1 as const;

export const contractVersionSchema = z.union([
  z.literal(PREVIOUS_CONTRACT_VERSION),
  z.literal(CONTRACT_VERSION),
]);

/** Grantable apps, by product name. Separate from sources because `auth` emits but is not grantable. */
export const APP_IDS = ["recall", "fennec", "pulse", "management", "corsac", "pampas", "communications", "cape", "library"] as const;
export const appIdSchema = z.enum(APP_IDS);
export type AppId = z.infer<typeof appIdSchema>;

export const EVENT_SOURCES = [...APP_IDS, "auth"] as const;
export const eventSourceSchema = z.enum(EVENT_SOURCES);
export type EventSource = z.infer<typeof eventSourceSchema>;

/** Security control: an id field that accepts prose will eventually carry PII into every consumer's logs. */
export const codeShapedId = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_.:-]+$/, "opaque_id_expected");

/** `orgId` is what keeps two tenants from fanning into one CRM. */
const envelope = {
  v: contractVersionSchema,
  source: z.enum(EVENT_SOURCES),
  /** `org_<domain>` form. */
  orgId: z.string().min(1).max(120),
  emittedAt: z.string().datetime(),
};

const emailAddress = z.string().email().max(320);

/** Cap on `meeting.enhanced`'s `viewerEmails`. */
export const VIEWER_EMAILS_MAX = 500;

const attendee = z.object({
  email: emailAddress,
  name: z.string().max(200).nullable(),
  external: z.boolean(),
});

/**
 * An address the schema accepts, trimmed and lower-cased, or `null`. A
 * calendar can hand over an address the schema refuses ("a@b", a stray
 * space); kept, it would fail the whole event, and every retry of it, for
 * one attendee. Lower case so a provider's casing ("Bob.Smith@Bank.com")
 * neither reads as a change nor names two people.
 */
export function exportableEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const email = raw.trim().toLowerCase();
  return emailAddress.safeParse(email).success ? email : null;
}

const actionItem = z.object({
  text: z.string().min(1).max(1000),
  owner: z.string().max(200).nullable(),
});

const summary = z.object({
  tldr: z.string().max(4000),
  decisions: boundedArray(z.string().max(1000), 50),
  actionItems: boundedArray(actionItem, 50),
  topics: boundedArray(z.string().max(200), 50),
});

const MEETING_SEGMENTS_MAX = 20_000;
/**
 * The transcript's cap, and the total text the segments may carry, so the two
 * carry the same words. Receivers that mirror the field (Fennec) import it.
 */
export const MEETING_TRANSCRIPT_MAX = 200_000;

/** The cap on `meeting.enhanced`'s `notes`: the meeting's written notes, markdown. */
export const MEETING_NOTES_MAX = 50_000;

/** One timed transcript line. `t`/`tEnd` are seconds from the start of the recording. */
const meetingSegment = z.object({
  /** The emitter's segment id; opaque, and whole (a cut id names another line). */
  id: z.string().min(1).max(120),
  t: z.number().min(0).max(86_400),
  /** `null` when the emitter did not measure an end. */
  tEnd: z.number().min(0).max(86_400).nullable(),
  /** The name the emitter shows for the speaker, renames applied. */
  speaker: z.string().max(200),
  text: z.string().max(4000),
});

/**
 * An AI-enhanced meeting cleared for export. A meeting not shared with the whole org
 * must never reach the CRM; the schema can't enforce it, so `buildMeetingEnhanced` refuses.
 */
export const meetingEnhancedSchema = z.object({
  ...envelope,
  type: z.literal("meeting.enhanced"),
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(500),
  platform: z.string().max(40).nullable(),
  meetingUrl: z.string().max(2000).nullable(),
  sourceUrl: z.string().max(2000).nullable(),
  startedAt: z.string().datetime(),
  durationSec: z.number().int().min(0).max(24 * 3600),
  organizerEmail: z.string().email().max(320).nullable(),
  attendees: boundedArray(attendee, 100),
  summary: summary.nullable(),
  /** Optional (not a version bump); Fennec reads `?? null`. */
  transcript: z.string().max(MEETING_TRANSCRIPT_MAX).nullable().optional(),
  /**
   * The same lines, timed: what a receiver needs to point at one moment (the
   * emitter's `sourceUrl` plus `#at=<t>`). Optional (not a version bump), like
   * `transcript`; a receiver that predates it strips it (zod's default), and
   * Fennec maps named fields only. The builder keeps the text under the
   * transcript's own cap, {@link MEETING_TRANSCRIPT_MAX}.
   */
  segments: boundedArray(meetingSegment, MEETING_SEGMENTS_MAX).nullable().optional(),
  /**
   * The meeting's written notes (Arctic's enhanced notes), markdown, at most
   * {@link MEETING_NOTES_MAX}. Optional (not a version bump), like `segments`:
   * sent only to a receiver that files the notes themselves (Library's brain),
   * never to Fennec, which maps named fields only and would ignore it.
   */
  notes: z.string().max(MEETING_NOTES_MAX).nullable().optional(),
  /**
   * The meeting's sharing rung. Absent means `org`, and an org meeting omits it,
   * so its payload is what it always was. Present only on a scoped export.
   */
  visibility: z.enum(["org", "admins", "private"]).optional(),
  /**
   * The exact people allowed to read a non-org meeting: lower-cased, deduped,
   * valid addresses. Only a destination that enforces per-person access opts in
   * to these. Required when `visibility` is not `org`, forbidden otherwise.
   */
  viewerEmails: z.array(emailAddress).max(VIEWER_EMAILS_MAX).optional(),
});

/**
 * The rule the schema cannot carry (a `superRefine` would break the
 * discriminated union): a non-org meeting names its viewers, an org one none.
 */
export function meetingScopeProblem(m: {
  visibility?: "org" | "admins" | "private";
  viewerEmails?: string[];
}): "viewer_emails_required" | "viewer_emails_forbidden_for_org" | null {
  const scoped = m.visibility !== undefined && m.visibility !== "org";
  if (scoped && (!m.viewerEmails || m.viewerEmails.length === 0)) return "viewer_emails_required";
  if (!scoped && m.viewerEmails !== undefined) return "viewer_emails_forbidden_for_org";
  return null;
}

/** Receivers must delete or tombstone their copy (data retention). */
export const meetingDeletedSchema = z.object({
  ...envelope,
  type: z.literal("meeting.deleted"),
  id: z.string().min(1).max(120),
});

/** The cap on what a guest may write when they book. */
export const BOOKING_NOTE_MAX = 2000;

/**
 * Somebody outside booked a time through a person's booking link. Sent only when that link's owner
 * chose to tell the CRM, which answers by filing the guest as an inbound lead. One guest, by design:
 * a booking has exactly one.
 */
export const meetingBookedSchema = z.object({
  ...envelope,
  type: z.literal("meeting.booked"),
  /** The booking's id in the emitter: the receiver's idempotency key. */
  id: z.string().min(1).max(120),
  /** The kind of meeting booked, in the host's words ("Intro call"). */
  title: z.string().min(1).max(200),
  startsAt: z.string().datetime(),
  durationMin: z.number().int().min(5).max(24 * 60),
  hostEmail: emailAddress,
  hostName: z.string().max(200).nullable(),
  guestEmail: emailAddress,
  guestName: z.string().min(1).max(200),
  note: z.string().max(BOOKING_NOTE_MAX).nullable(),
  meetingUrl: z.string().max(2000).nullable(),
});

export const dealWonSchema = z.object({
  ...envelope,
  type: z.literal("deal.won"),
  id: z.string().min(1).max(120),
  companyId: z.string().min(1).max(120),
  companyName: z.string().max(300),
  primaryContactEmail: z.string().email().max(320).nullable(),
  valueMinor: z.number().int().min(0).nullable(),
  currency: z.string().length(3).nullable(),
  wonAt: z.string().datetime(),
});

/** Never free text: reasons reach every app's deny-list and logs. Add a code rather than overloading one. */
export const REVOCATION_REASONS = [
  "identity_suspended",
  "identity_deleted",
  "grant_revoked",
  "grant_expired",
  "app_disabled",
  "org_offboarded",
] as const;
export const revocationReasonSchema = z.enum(REVOCATION_REASONS);
export type RevocationReason = z.infer<typeof revocationReasonSchema>;

/**
 * Push half of revocation — best-effort latency optimisation; the guarantee is the
 * pull feed in `revocations.ts`. Every field is a code, id or timestamp: no prose/PII.
 */
export const accessRevokedSchema = z.object({
  ...envelope,
  type: z.literal("access.revoked"),
  orgId: codeShapedId(120),
  /** Also the idempotency key, so webhook and feed replays dedupe to one row. */
  id: codeShapedId(120),
  /** `idn_*`. Never an email. */
  identityId: codeShapedId(120),
  app: appIdSchema,
  /** The app's own user id from `app_identities`. */
  externalUserId: codeShapedId(200),
  /** Distinct from `emittedAt`: a replayed revocation still took effect at the original instant. */
  revokedAt: z.string().datetime(),
  reason: revocationReasonSchema,
});

/** Shape only; vocabulary is `isRoleValid` in `auth/grants.ts` (which imports this module). */
export const appRoleSchema = codeShapedId(64);

/**
 * Grants are cached on sessions, so without this a new grant waits for session expiry.
 * Deliberately no `reason`: it would be the only field inviting free text.
 */
export const accessGrantedSchema = z.object({
  ...envelope,
  type: z.literal("access.granted"),
  orgId: codeShapedId(120),
  id: codeShapedId(120),
  identityId: codeShapedId(120),
  app: appIdSchema,
  externalUserId: codeShapedId(200),
  grantedAt: z.string().datetime(),
  /** Verbatim in the target app's vocabulary; never mapped across apps. */
  role: appRoleSchema,
  /** `null` is perpetual; lets an app deny on its own clock before the feed catches up. */
  expiresAt: z.string().datetime().nullable(),
});

/**
 * A pointer to a file in another product — never the bytes, and not a capability:
 * fetching requires a download grant checked by the owner (`@codefox/shared/files`).
 */
export const fileRefSchema = z.object({
  /** Required: a file with no org is one no consumer can safely show. */
  orgId: codeShapedId(120),
  /** The owner, who decides who may read it. */
  app: appIdSchema,
  objectId: codeShapedId(200),
  filename: z.string().min(1).max(300),
  contentType: z.string().min(1).max(160),
  bytes: z.number().int().min(0),
  sha256: z.string().regex(/^[a-f0-9]{64}$/, "sha256_hex_expected"),
  /** On the owning product's origin. */
  href: z.string().max(2000),
});

export type FileRef = z.infer<typeof fileRefSchema>;

/** A document reached a terminal signed state; the sealed PDF rides as a {@link fileRefSchema}. */
export const documentCompletedSchema = z.object({
  ...envelope,
  orgId: codeShapedId(120),
  type: z.literal("document.completed"),
  id: codeShapedId(120),
  title: z.string().min(1).max(500),
  sourceUrl: z.string().max(2000).nullable(),
  /** In signing order. */
  signers: boundedArray(z.object({
        email: z.string().email().max(320),
        name: z.string().max(200).nullable(),
        signedAt: z.string().datetime(),
      }), 50),
  completedAt: z.string().datetime(),
  /** `null` while sealing is in flight; consumers must not block on it. */
  sealed: fileRefSchema.nullable(),
  verifyUrl: z.string().max(2000).nullable(),
  /**
   * The template the document was made from — what says which KIND of document
   * this is (an SOW, an NDA) whatever somebody titled it. `null` for a one-off
   * upload. Optional, so a Corsac from before it existed still parses: absent
   * and `null` mean the same thing to a receiver.
   */
  templateId: codeShapedId(120).nullable().optional(),
  /** A test document: practice, which no receiver should treat as a signature. Absent = not a test. */
  testMode: z.boolean().optional(),
});

export type DocumentCompleted = z.infer<typeof documentCompletedSchema>;

/* ── bug.reported ────────────────────────────────────────────────────────── */

/** Vocabulary, not display text. Mirrors Pulse's `impact` enum. */
export const BUG_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export const bugSeveritySchema = z.enum(BUG_SEVERITIES);
export type BugSeverity = z.infer<typeof bugSeveritySchema>;

export const BUG_KINDS = ["bug", "feature"] as const;
export const bugKindSchema = z.enum(BUG_KINDS);
export type BugKind = z.infer<typeof bugKindSchema>;

/** No `image/svg+xml`: an SVG is script, opened in a tracker by someone more privileged. */
export const BUG_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const bugImageTypeSchema = z.enum(BUG_IMAGE_TYPES);

/** Decoded; base64 in `contracts/bug-report.ts` inflates 4/3, keeping it inside the receiver's 10 MB body limit. */
export const BUG_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const BUG_MAX_ATTACHMENTS = 3;
export const BUG_TITLE_MAX = 200;

/**
 * A screenshot already uploaded to the RECEIVER's store — the inverse of {@link fileRefSchema},
 * since a pasted screenshot has no owner. `sha256`/`bytes` let the receiver verify the object.
 */
export const bugAttachmentSchema = z.object({
  /** The receiver's id, from its upload response. */
  objectId: codeShapedId(200),
  filename: z.string().min(1).max(300),
  contentType: bugImageTypeSchema,
  bytes: z.number().int().min(1).max(BUG_IMAGE_MAX_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/, "sha256_hex_expected"),
});

export type BugAttachment = z.infer<typeof bugAttachmentSchema>;

const bugRequest = z.object({
  method: z.string().min(1).max(10),
  /** Path only: a query string carries ids, tokens and search terms. */
  path: z.string().min(1).max(300),
  status: z.number().int().min(0).max(599),
  durationMs: z.number().int().min(0).max(600_000).nullable(),
});

const bugConsoleError = z.object({
  kind: z.enum(["error", "unhandledrejection"]),
  message: z.string().min(1).max(300),
});

/** Auto-captured context. Bounded and path-only: the tracker has wider readers than the page. */
export const bugContextSchema = z.object({
  pageUrl: z.string().max(2000).nullable(),
  route: z.string().max(300).nullable(),
  userAgent: z.string().max(500).nullable(),
  viewport: z.string().max(40).nullable(),
  release: z.string().max(120).nullable(),
  requests: boundedArray(bugRequest, 10),
  errors: boundedArray(bugConsoleError, 5),
  /** Client reading time; distinct from `emittedAt`, which the relay sets later. */
  capturedAt: z.string().datetime(),
});

/** Emitted by every product. `source` is the product reported on; no separate `app` field to disagree with it. */
export const bugReportedSchema = z.object({
  ...envelope,
  type: z.literal("bug.reported"),
  /** Idempotency key, so a retried delivery doesn't open a second ticket. */
  id: codeShapedId(120),
  kind: bugKindSchema,
  severity: bugSeveritySchema,
  title: z.string().min(1).max(BUG_TITLE_MAX),
  description: z.string().min(10).max(5000),
  reporter: z.object({
    email: z.string().email().max(320),
    name: z.string().max(200).nullable(),
  }),
  context: bugContextSchema,
  attachments: boundedArray(bugAttachmentSchema, BUG_MAX_ATTACHMENTS),
});

export type BugReported = z.infer<typeof bugReportedSchema>;

/* ── Cape → Fennec: calls (stage 9) ──────────────────────────────────────── */

/** E.164 only: a national number is a guess about a country, and the receiver matches contacts on it. */
const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/, "e164_expected");
const seconds = z.number().int().min(0).max(24 * 3600);

/** How the call ended, as Cape's log knows it — never inferred from talk time. */
export const CAPE_CALL_RESULTS = ["answered", "missed", "voicemail", "busy", "no-answer", "failed", "cancelled"] as const;
export type CapeCallResult = (typeof CAPE_CALL_RESULTS)[number];

/**
 * The canonical roll-up of an agent's wrap-up outcome (`04` §4.1). Cape derives it from the outcome set's flags, so a
 * custom set needs no mapping screen; the receiver maps it to its own vocabulary and keeps the full disposition.
 */
export const CALL_CATEGORIES = ["connected", "no_answer", "busy", "voicemail", "wrong_number", "do_not_contact", "callback", "positive", "negative"] as const;
export type CallCategory = (typeof CALL_CATEGORIES)[number];

/** Why Cape deleted a call's personal data. Codes, never prose. */
export const CALL_DELETE_REASONS = ["retention", "erasure"] as const;

/**
 * One customer call, once it has settled: wrapped up, ended unanswered, landed on the worklist, or an hour past its end
 * with no wrap-up (sent with no disposition). `id` is Cape's interaction id and the idempotency key's last part, so a
 * call is one row in the receiver however often it is sent. Internal calls are never built.
 */
export const callCompletedSchema = z.object({
  ...envelope,
  source: z.literal("cape"),
  orgId: codeShapedId(120),
  type: z.literal("call.completed"),
  id: codeShapedId(120),
  direction: z.enum(["inbound", "outbound"]),
  /** Null: the caller withheld their number. */
  externalNumber: e164.nullable(),
  /** The line the call came in on or went out from. */
  line: e164.nullable(),
  agentEmail: z.string().email().max(320).nullable(),
  /** Set on click-to-call and when exactly one contact matched — never a guess between two. */
  fennecContactId: codeShapedId(120).nullable(),
  startedAt: z.string().datetime(),
  answeredAt: z.string().datetime().nullable(),
  endedAt: z.string().datetime(),
  ringSec: seconds,
  talkSec: seconds,
  holdSec: seconds,
  result: z.enum(CAPE_CALL_RESULTS),
  disposition: z
    .object({
      code: codeShapedId(64),
      label: z.string().min(1).max(120),
      category: z.enum(CALL_CATEGORIES),
    })
    .nullable(),
  note: z.string().max(4000).nullable(),
  campaign: z.object({ id: codeShapedId(120), name: z.string().min(1).max(200) }).nullable(),
  /** The audio stays in Cape: a reference, fetched under Cape's own rules when someone presses play. */
  recording: fileRefSchema.nullable(),
});

export type CallCompleted = z.infer<typeof callCompletedSchema>;

/** A call's transcript (already redacted by Cape) and summary, sent only after its `call.completed` was taken. */
export const callAnalyzedSchema = z.object({
  ...envelope,
  source: z.literal("cape"),
  orgId: codeShapedId(120),
  type: z.literal("call.analyzed"),
  /** The analysis (or transcript) id: a later revision is a new event that replaces the text. */
  id: codeShapedId(120),
  /** The interaction id `call.completed` carried. */
  callId: codeShapedId(120),
  transcript: z.string().max(200_000).nullable(),
  summary: z
    .object({
      tldr: z.string().max(4000),
      actionItems: boundedArray(z.string().min(1).max(1000), 50),
      topics: boundedArray(z.string().max(200), 50),
    })
    .nullable(),
  /** Standing ruling: every Cape call is English. */
  language: z.literal("en"),
});

export type CallAnalyzed = z.infer<typeof callAnalyzedSchema>;

/** Cape deleted the call's recording and personal data; the receiver clears its copy and keeps the row (D28). */
export const callDeletedSchema = z.object({
  ...envelope,
  source: z.literal("cape"),
  orgId: codeShapedId(120),
  type: z.literal("call.deleted"),
  id: codeShapedId(120),
  reason: z.enum(CALL_DELETE_REASONS),
});

export type CallDeleted = z.infer<typeof callDeletedSchema>;

export const codefoxEventSchema = z.discriminatedUnion("type", [
  meetingEnhancedSchema,
  meetingDeletedSchema,
  meetingBookedSchema,
  dealWonSchema,
  accessRevokedSchema,
  accessGrantedSchema,
  documentCompletedSchema,
  bugReportedSchema,
  callCompletedSchema,
  callAnalyzedSchema,
  callDeletedSchema,
]);

export type MeetingEnhanced = z.infer<typeof meetingEnhancedSchema>;
export type MeetingSegment = z.infer<typeof meetingSegment>;
export type MeetingDeleted = z.infer<typeof meetingDeletedSchema>;
export type AccessRevoked = z.infer<typeof accessRevokedSchema>;
export type AccessGranted = z.infer<typeof accessGrantedSchema>;
export type MeetingBooked = z.infer<typeof meetingBookedSchema>;
export type CodefoxEvent = z.infer<typeof codefoxEventSchema>;

/**
 * At most `max` UTF-16 units, never ending on half a surrogate pair: a lone
 * surrogate is not text, and a receiver that refuses it (AcmeCRM) or
 * cannot store it (Postgres) would refuse the same event on every retry.
 */
const cut = (s: string, max: number): string => {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
};

export interface MeetingEnhancedInput {
  orgId: string;
  meetingId: string;
  title: string;
  platform?: string | null;
  meetingUrl?: string | null;
  sourceUrl?: string | null;
  startedAt: string;
  durationSec?: number | null;
  organizerEmail?: string | null;
  attendees?: { email: string; name?: string | null; external: boolean }[];
  summary?: {
    tldr?: string | null;
    decisions?: string[];
    actionItems?: { text: string; owner?: string | null }[];
    topics?: string[];
  } | null;
  transcript?: string | null;
  /** Timed lines, in transcript order. Clamped and capped by {@link meetingSegments}. */
  segments?: MeetingSegmentInput[] | null;
  /** The written notes. Left out (`undefined`), the event carries no `notes` key at all, as before it existed. */
  notes?: string | null;
  /** Anything but `"org"` throws, including admins-only, unless `allowScoped` is set. */
  visibility: Visibility;
  /** The destination enforces per-person access. Requires `viewerEmails` on a non-org meeting. */
  allowScoped?: boolean;
  /** Who may read a non-org meeting. Forbidden on an org one. */
  viewerEmails?: string[];
  emittedAt: string;
}

export interface MeetingSegmentInput {
  id: string;
  t: number;
  tEnd?: number | null;
  speaker: string;
  text: string;
}

const clampSeconds = (n: number): number => Math.min(86_400, Math.max(0, n));

/**
 * Prose is cut to the schema (speaker 200, text 4000) and a line with no text is
 * dropped. Lines are added in order until the next would take the text past
 * {@link MEETING_TRANSCRIPT_MAX} or the list reaches {@link MEETING_SEGMENTS_MAX},
 * so a long meeting arrives as its opening, never as gaps. A line whose id or
 * start is unusable is dropped rather than repaired: a cut id names another line.
 * `null` when nothing is left.
 */
function meetingSegments(input: MeetingSegmentInput[] | null | undefined): MeetingSegment[] | null {
  const out: MeetingSegment[] = [];
  let total = 0;
  for (const s of input ?? []) {
    if (out.length >= MEETING_SEGMENTS_MAX) break;
    if (!s.id || s.id.length > 120 || !Number.isFinite(s.t)) continue;
    if (s.text.trim().length === 0) continue;
    const text = cut(s.text, 4000);
    if (total + text.length > MEETING_TRANSCRIPT_MAX) break;
    total += text.length;
    out.push({
      id: s.id,
      t: clampSeconds(s.t),
      tEnd: s.tEnd != null && Number.isFinite(s.tEnd) ? clampSeconds(s.tEnd) : null,
      speaker: cut(s.speaker, 200),
      text,
    });
  }
  return out.length > 0 ? out : null;
}

/** Each exportable address once, in the order given, at most 100. */
function meetingAttendees(input: MeetingEnhancedInput["attendees"]): z.infer<typeof attendee>[] {
  const seen = new Set<string>();
  const out: z.infer<typeof attendee>[] = [];
  for (const a of input ?? []) {
    const email = exportableEmail(a.email);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, name: a.name ? cut(a.name, 200) : null, external: a.external });
    if (out.length === 100) break;
  }
  return out;
}

export interface MeetingDeletedInput {
  orgId: string;
  meetingId: string;
  emittedAt: string;
}

/**
 * The receiver must drop its copy: the meeting was deleted, or is no longer
 * shared with the whole org and so no longer exportable.
 */
export function buildMeetingDeleted(input: MeetingDeletedInput): MeetingDeleted {
  return meetingDeletedSchema.parse({
    v: CONTRACT_VERSION,
    source: "recall",
    type: "meeting.deleted",
    orgId: cut(input.orgId, 120),
    emittedAt: input.emittedAt,
    id: cut(input.meetingId, 120),
  });
}

export interface MeetingBookedInput {
  orgId: string;
  emittedAt: string;
  bookingId: string;
  title: string;
  startsAt: string;
  durationMin: number;
  hostEmail: string;
  hostName: string | null;
  guestEmail: string;
  guestName: string;
  note: string | null;
  meetingUrl: string | null;
}

/** A booking for the CRM. Throws on an address the schema refuses; the caller checked it when the guest booked. */
export function buildMeetingBooked(input: MeetingBookedInput): MeetingBooked {
  return meetingBookedSchema.parse({
    v: CONTRACT_VERSION,
    source: "recall",
    type: "meeting.booked",
    orgId: cut(input.orgId, 120),
    emittedAt: input.emittedAt,
    id: cut(input.bookingId, 120),
    title: cut(input.title, 200),
    startsAt: input.startsAt,
    durationMin: input.durationMin,
    hostEmail: input.hostEmail.trim().toLowerCase(),
    hostName: input.hostName ? cut(input.hostName, 200) : null,
    guestEmail: input.guestEmail.trim().toLowerCase(),
    guestName: cut(input.guestName, 200),
    note: input.note ? cut(input.note, BOOKING_NOTE_MAX) : null,
    meetingUrl: input.meetingUrl ? cut(input.meetingUrl, 2000) : null,
  });
}

/** Clamps prose to schema limits; throws unless visibility is exactly `"org"` so new rungs are refused by default. */
function cleanViewerEmails(raw: string[]): string[] {
  const cleaned = raw.map((e) => e.trim().toLowerCase()).filter((e) => emailAddress.safeParse(e).success);
  const viewers = [...new Set(cleaned)];
  // Cutting the list would silently take access away from whoever fell off it.
  if (viewers.length > VIEWER_EMAILS_MAX) throw new Error("viewer_emails_too_many");
  return viewers;
}

export function buildMeetingEnhanced(input: MeetingEnhancedInput): MeetingEnhanced {
  const scoped = input.visibility !== "org";
  if (scoped && !input.allowScoped) {
    throw new Error("meeting_not_exportable: visibility must be 'org'");
  }
  if (!scoped && input.viewerEmails !== undefined) {
    throw new Error("viewer_emails_forbidden_for_org");
  }
  const viewerEmails = scoped ? cleanViewerEmails(input.viewerEmails ?? []) : undefined;
  if (viewerEmails && viewerEmails.length === 0) {
    throw new Error("viewer_emails_required");
  }
  return meetingEnhancedSchema.parse({
    ...(scoped ? { visibility: input.visibility, viewerEmails } : {}),
    v: CONTRACT_VERSION,
    source: "recall",
    type: "meeting.enhanced",
    orgId: cut(input.orgId, 120),
    emittedAt: input.emittedAt,
    id: cut(input.meetingId, 120),
    title: cut(input.title || "Meeting", 500),
    platform: input.platform ?? null,
    meetingUrl: input.meetingUrl ? cut(input.meetingUrl, 2000) : null,
    sourceUrl: input.sourceUrl ? cut(input.sourceUrl, 2000) : null,
    startedAt: input.startedAt,
    durationSec: Math.min(24 * 3600, Math.max(0, Math.round(input.durationSec ?? 0))),
    organizerEmail: exportableEmail(input.organizerEmail),
    transcript: input.transcript ? cut(input.transcript, MEETING_TRANSCRIPT_MAX) : null,
    segments: meetingSegments(input.segments),
    ...(input.notes !== undefined ? { notes: input.notes?.trim() ? cut(input.notes, MEETING_NOTES_MAX) : null } : {}),
    attendees: meetingAttendees(input.attendees),
    summary: input.summary
      ? {
          tldr: cut(input.summary.tldr ?? "", 4000),
          decisions: (input.summary.decisions ?? []).slice(0, 50).map((d) => cut(d, 1000)),
          actionItems: (input.summary.actionItems ?? [])
            .filter((a) => a.text.trim().length > 0)
            .slice(0, 50)
            .map((a) => ({ text: cut(a.text, 1000), owner: a.owner ? cut(a.owner, 200) : null })),
          topics: (input.summary.topics ?? []).slice(0, 50).map((t) => cut(t, 200)),
        }
      : null,
  });
}

export interface DocumentCompletedInput {
  orgId: string;
  documentId: string;
  title: string;
  sourceUrl?: string | null;
  signers: { email: string; name?: string | null; signedAt: string }[];
  completedAt: string;
  sealed?: FileRef | null;
  verifyUrl?: string | null;
  templateId?: string | null;
  testMode?: boolean;
  emittedAt: string;
}

/** Clamps prose only; identifiers and the `sealed` ref pass through whole (a cut id names something else). */
export function buildDocumentCompleted(input: DocumentCompletedInput): DocumentCompleted {
  return documentCompletedSchema.parse({
    v: CONTRACT_VERSION,
    source: "corsac",
    type: "document.completed",
    orgId: input.orgId,
    emittedAt: input.emittedAt,
    id: input.documentId,
    title: cut(input.title || "Document", 500),
    sourceUrl: input.sourceUrl ? cut(input.sourceUrl, 2000) : null,
    signers: input.signers
      .filter((s) => s.email.includes("@"))
      .slice(0, 50)
      .map((s) => ({
        email: s.email,
        name: s.name ? cut(s.name, 200) : null,
        signedAt: s.signedAt,
      })),
    completedAt: input.completedAt,
    sealed: input.sealed ?? null,
    verifyUrl: input.verifyUrl ? cut(input.verifyUrl, 2000) : null,
    templateId: input.templateId ?? null,
    testMode: input.testMode === true,
  });
}

export interface AccessRevokedInput {
  revocationId: string;
  orgId: string;
  identityId: string;
  app: AppId;
  externalUserId: string;
  revokedAt: string;
  reason: RevocationReason;
  emittedAt: string;
}

/** Clamps nothing: a truncated `identityId` revokes a different person, so bad ids throw here. */
export function buildAccessRevoked(input: AccessRevokedInput): AccessRevoked {
  return accessRevokedSchema.parse({
    v: CONTRACT_VERSION,
    source: "auth",
    type: "access.revoked",
    orgId: input.orgId,
    emittedAt: input.emittedAt,
    id: input.revocationId,
    identityId: input.identityId,
    app: input.app,
    externalUserId: input.externalUserId,
    revokedAt: input.revokedAt,
    reason: input.reason,
  });
}

export interface AccessGrantedInput {
  grantId: string;
  orgId: string;
  identityId: string;
  app: AppId;
  externalUserId: string;
  grantedAt: string;
  role: string;
  expiresAt?: string | null;
  emittedAt: string;
}

/** Clamps nothing (a cut role is a different word). Role validity is checked where the grant is minted. */
export function buildAccessGranted(input: AccessGrantedInput): AccessGranted {
  return accessGrantedSchema.parse({
    v: CONTRACT_VERSION,
    source: "auth",
    type: "access.granted",
    orgId: input.orgId,
    emittedAt: input.emittedAt,
    id: input.grantId,
    identityId: input.identityId,
    app: input.app,
    externalUserId: input.externalUserId,
    grantedAt: input.grantedAt,
    role: input.role,
    expiresAt: input.expiresAt ?? null,
  });
}

export interface CallCompletedInput {
  /** The client's Fennec link. Anything but `true` throws — the switch is checked where the bytes are made. */
  linkEnabled: boolean;
  /** A call between two of the client's own people. Never exported. */
  internal: boolean;
  orgId: string;
  interactionId: string;
  direction: "inbound" | "outbound";
  externalNumber: string | null;
  line: string | null;
  agentEmail: string | null;
  fennecContactId: string | null;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string;
  ringSec: number;
  talkSec: number;
  holdSec: number;
  result: CapeCallResult;
  disposition: { code: string; label: string; category: CallCategory } | null;
  note: string | null;
  campaign: { id: string; name: string } | null;
  recording: FileRef | null;
  emittedAt: string;
}

/** Whole seconds in [0, one day]. Not the transcript helper above: a call duration is rounded, a line's start is not. */
const wholeSeconds = (n: number) => Math.min(24 * 3600, Math.max(0, Math.round(n)));

/** Clamps prose and durations; identifiers pass through whole and throw when malformed (a cut id names another call). */
export function buildCallCompleted(input: CallCompletedInput): CallCompleted {
  if (input.linkEnabled !== true) throw new Error("fennec_link_off: the client's Fennec link is not on");
  if (input.internal) throw new Error("internal_call: internal calls are never exported");
  return callCompletedSchema.parse({
    v: CONTRACT_VERSION,
    source: "cape",
    type: "call.completed",
    orgId: input.orgId,
    emittedAt: input.emittedAt,
    id: input.interactionId,
    direction: input.direction,
    externalNumber: input.externalNumber,
    line: input.line,
    agentEmail: input.agentEmail?.includes("@") ? input.agentEmail : null,
    fennecContactId: input.fennecContactId,
    startedAt: input.startedAt,
    answeredAt: input.answeredAt,
    endedAt: input.endedAt,
    ringSec: wholeSeconds(input.ringSec),
    talkSec: wholeSeconds(input.talkSec),
    holdSec: wholeSeconds(input.holdSec),
    result: input.result,
    disposition: input.disposition
      ? { code: input.disposition.code, label: cut(input.disposition.label, 120), category: input.disposition.category }
      : null,
    note: input.note?.trim() ? cut(input.note, 4000) : null,
    campaign: input.campaign ? { id: input.campaign.id, name: cut(input.campaign.name, 200) } : null,
    recording: input.recording,
  });
}

export interface CallAnalyzedInput {
  linkEnabled: boolean;
  orgId: string;
  analysisId: string;
  interactionId: string;
  transcript: string | null;
  summary: { tldr: string; actionItems: string[]; topics: string[] } | null;
  emittedAt: string;
}

export function buildCallAnalyzed(input: CallAnalyzedInput): CallAnalyzed {
  if (input.linkEnabled !== true) throw new Error("fennec_link_off: the client's Fennec link is not on");
  return callAnalyzedSchema.parse({
    v: CONTRACT_VERSION,
    source: "cape",
    type: "call.analyzed",
    orgId: input.orgId,
    emittedAt: input.emittedAt,
    id: input.analysisId,
    callId: input.interactionId,
    transcript: input.transcript ? cut(input.transcript, 200_000) : null,
    summary: input.summary
      ? {
          tldr: cut(input.summary.tldr, 4000),
          actionItems: input.summary.actionItems.filter((a) => a.trim()).slice(0, 50).map((a) => cut(a, 1000)),
          topics: input.summary.topics.slice(0, 50).map((t) => cut(t, 200)),
        }
      : null,
    language: "en",
  });
}

export interface CallDeletedInput {
  orgId: string;
  interactionId: string;
  reason: (typeof CALL_DELETE_REASONS)[number];
  emittedAt: string;
}

/**
 * Not gated on the link: a deletion must still reach a receiver that holds the call after the link was switched off —
 * the sender decides only whether it ever sent the call.
 */
export function buildCallDeleted(input: CallDeletedInput): CallDeleted {
  return callDeletedSchema.parse({
    v: CONTRACT_VERSION,
    source: "cape",
    type: "call.deleted",
    orgId: input.orgId,
    emittedAt: input.emittedAt,
    id: input.interactionId,
    reason: input.reason,
  });
}

/** First non-empty line, whitespace-collapsed and ellipsis-clipped. Throws on empty: a titleless ticket is worse. */
export function titleFromDescription(description: string, max = BUG_TITLE_MAX): string {
  for (const line of description.split(/\r?\n/)) {
    const collapsed = line.split(/\s+/).filter(Boolean).join(" ");
    if (!collapsed) continue;
    if (collapsed.length <= max) return collapsed;
    return collapsed.slice(0, max - 1).trimEnd() + "…";
  }
  throw new Error("description is empty: cannot derive a bug report title");
}

export interface BugReportedInput {
  orgId: string;
  source: AppId;
  reportId: string;
  kind: BugKind;
  severity: BugSeverity;
  description: string;
  title?: string | null;
  reporter: { email: string; name?: string | null };
  context: {
    pageUrl?: string | null;
    route?: string | null;
    userAgent?: string | null;
    viewport?: string | null;
    release?: string | null;
    requests?: { method: string; path: string; status: number; durationMs?: number | null }[];
    errors?: { kind: "error" | "unhandledrejection"; message: string }[];
    capturedAt: string;
  };
  attachments?: BugAttachment[];
  emittedAt: string;
}

/** Clamps all client-supplied prose and telemetry; strips request query strings here so no sender forgets. */
export function buildBugReported(input: BugReportedInput): BugReported {
  return bugReportedSchema.parse({
    v: CONTRACT_VERSION,
    source: input.source,
    type: "bug.reported",
    orgId: input.orgId,
    emittedAt: input.emittedAt,
    id: input.reportId,
    kind: input.kind,
    severity: input.severity,
    title: cut(
      (input.title ?? "").trim() || titleFromDescription(input.description),
      BUG_TITLE_MAX,
    ),
    description: cut(input.description, 5000),
    reporter: {
      email: input.reporter.email,
      name: input.reporter.name ? cut(input.reporter.name, 200) : null,
    },
    context: {
      pageUrl: input.context.pageUrl ? cut(input.context.pageUrl, 2000) : null,
      route: input.context.route ? cut(input.context.route, 300) : null,
      userAgent: input.context.userAgent ? cut(input.context.userAgent, 500) : null,
      viewport: input.context.viewport ? cut(input.context.viewport, 40) : null,
      release: input.context.release ? cut(input.context.release, 120) : null,
      requests: (input.context.requests ?? []).slice(0, 10).map((r) => ({
        method: cut(r.method, 10),
        path: cut(pathOnly(r.path), 300),
        status: r.status,
        durationMs: r.durationMs ?? null,
      })),
      errors: (input.context.errors ?? []).slice(0, 5).map((e) => ({
        kind: e.kind,
        message: cut(e.message, 300),
      })),
      capturedAt: input.context.capturedAt,
    },
    attachments: (input.attachments ?? []).slice(0, BUG_MAX_ATTACHMENTS),
  });
}

/** `https://crm.codefox.ai/api/deals?q=acme` → `/api/deals`. Never throws. */
function pathOnly(value: string): string {
  const withoutQuery = value.split(/[?#]/)[0] ?? value;
  if (!/^https?:\/\//i.test(withoutQuery)) return withoutQuery || "/";
  try {
    return new URL(withoutQuery).pathname || "/";
  } catch {
    return withoutQuery;
  }
}
