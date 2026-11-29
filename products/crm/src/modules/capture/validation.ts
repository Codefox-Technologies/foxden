import { z } from "zod/v3";
import { MEETING_TRANSCRIPT_MAX } from "@codefox/shared/contracts/events.ts";

/**
 * Payload posted by codefox-web's contact API route, and by Pampas' `fennec`
 * destination.
 *
 * The eight original keys are a WEBSITE CONTACT FORM — a name, an address and a
 * paragraph — and everything else the respondent typed was flattened into
 * `message` as `Label: value` lines. That is right for "somebody asked us a
 * question" and wrong for an intake we control end to end, where job title,
 * industry, size and region are columns Fennec already has and reports already
 * group by. A field that arrives as prose in a text column is unsearchable,
 * unreportable, and invisible to every play that reads `leads.vertical`.
 *
 * So the extension is additive and every new key is optional, which makes it
 * backwards-compatible in both directions at once: a sender that has not been
 * updated keeps working, and a Fennec that has not been updated strips the new
 * keys (zod's default) rather than dead-lettering the delivery.
 */
export const websiteLeadSchema = z.object({
  name: z.string().min(1).max(200),
  email: z.string().email(),
  company: z.string().max(200).optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  website: z.string().max(400).optional().nullable(),
  // A sender's page locale ("fr-FR", "EN", "de") is read down to its language.
  // The service keeps it when it is on the instance's language list (PLAT-15,
  // migration 0205: ar, fr and en, plus any an admin adds); anything else, or
  // null, is stored as English. Refusing it failed the delivery in the worker
  // after the sender had its 202, and the lead was never created.
  language: z
    .preprocess(
      (v) => (typeof v === "string" ? v.trim().toLowerCase().split(/[-_]/)[0] : v),
      z.string().max(40),
    )
    .catch("en"),
  message: z.string().max(10_000).default(""),
  submittedAt: z.string().datetime({ offset: true }).optional(),
  // Two fields, not one. `splitName` splits on the FIRST space, so
  // "Pieter van der Merwe" is right and "Anna Maria Botha" gives a surname of
  // "Maria Botha" — and every mail merge after it is wrong. A form with its own
  // surname box does not have that problem. `name` still rides as the joined
  // pair, so the existing website path and this schema's required field are
  // untouched; these two win when they are present.
  firstName: z.string().max(120).optional().nullable(),
  lastName: z.string().max(120).optional().nullable(),
  // Columns Fennec already has and which were arriving as prose.
  jobTitle: z.string().max(120).optional().nullable(),
  linkedinUrl: z.string().max(300).optional().nullable(),
  hqPhone: z.string().max(40).optional().nullable(),
  vertical: z.string().max(120).optional().nullable(),
  companySize: z.string().max(40).optional().nullable(),
  location: z.string().max(200).optional().nullable(),
  // Where the enquiry came from, in the instance's own words (a configured lead
  // source, e.g. "trade_show"). Without it every web-form lead read "Not set".
  leadSource: z.string().max(120).optional().nullable(),
  /**
   * Pampas' id for the response this lead came from (`rsp_...`). Kept on the timeline line the submission
   * leaves, so Pampas can link to the record by it (`/from/pampas/responses/<id>`).
   */
  pampasResponseId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).optional().nullable(),
  /**
   * Who submitted this, as a token Fennec minted (Phase 3, S-3). Verified AT THE
   * DOOR and replaced with `partnerId`/`partnerUserId` before the delivery is
   * stored, so the worker never sees it and the log never holds it.
   */
  submissionToken: z.string().max(400).optional().nullable(),
  /** Resolved from `submissionToken` at the door — never accepted from a sender. */
  partnerId: z.string().max(60).optional().nullable(),
  partnerUserId: z.string().max(60).optional().nullable(),
  /** Why the token did not verify, when it did not. Recorded, never shown. */
  partnerTokenRefusal: z.string().max(40).optional().nullable(),
});

/**
 * The keys a sender posted beyond the schema's (PART-10, Corwin): each is
 * a candidate for the lead custom field with the same key, which
 * `leadExtras` checks. The schema still strips them, so a field nobody made is
 * dropped, as before.
 */
export function websiteExtras(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return {};
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !Object.hasOwn(websiteLeadSchema.shape, key)));
}

/**
 * Trade a submission token for the identity it asserts, at the moment it
 * arrives.
 *
 * The three fields it resolves into are stripped off the incoming body first,
 * unconditionally — a sender that posts `partnerId` directly is making exactly
 * the claim the token exists to stop it making, and a body that arrives with one
 * must never be able to have it honoured just because the token was absent.
 */
export function resolvePartnerIntake(
  payload: Record<string, unknown>,
  verify: (token: string | null | undefined) => { ok: true; identity: { partnerId: string; partnerUserId: string } } | { ok: false; reason: string },
): Record<string, unknown> {
  const {
    submissionToken,
    partnerId: _claimed,
    partnerUserId: _claimedUser,
    partnerTokenRefusal: _claimedRefusal,
    ...rest
  } = payload;
  if (submissionToken == null) return rest;
  const verdict = verify(typeof submissionToken === "string" ? submissionToken : null);
  return verdict.ok
    ? { ...rest, partnerId: verdict.identity.partnerId, partnerUserId: verdict.identity.partnerUserId }
    : { ...rest, partnerTokenRefusal: verdict.reason };
}

export type WebsiteLead = z.infer<typeof websiteLeadSchema>;

/**
 * Meeting-completed event posted by Arctic's CRM notifier.
 * Attendees marked `external: true` are non-org participants — the ones
 * we try to match to CRM contacts.
 */
export const recallMeetingSchema = z.object({
  meetingId: z.string().min(1).max(120),
  title: z.string().min(1).max(500),
  platform: z.string().max(40).optional().nullable(),
  meetingUrl: z.string().max(2000).optional().nullable(),
  recallUrl: z.string().max(2000).optional().nullable(),
  startedAt: z.string().datetime({ offset: true }),
  durationSec: z.number().int().min(0).max(24 * 3600),
  organizerEmail: z.string().email().optional().nullable(),
  attendees: z
    .array(
      z.object({
        email: z.string().email(),
        name: z.string().max(200).optional().nullable(),
        external: z.boolean().default(false),
      }),
    )
    .max(100)
    .default([]),
  summary: z
    .object({
      tldr: z.string().max(4000).default(""),
      decisions: z.array(z.string().max(1000)).max(50).default([]),
      actionItems: z
        .array(
          z.object({
            text: z.string().min(1).max(1000),
            owner: z.string().max(200).optional().nullable(),
          }),
        )
        .max(50)
        .default([]),
      topics: z.array(z.string().max(200)).max(50).default([]),
    })
    .optional()
    .nullable(),
  // Full speaker-labelled meeting transcript (parity with a call's transcript).
  // Optional: older arctic builds send only the summary.
  transcript: z.string().max(MEETING_TRANSCRIPT_MAX).optional().nullable(),
});

export type RecallMeeting = z.infer<typeof recallMeetingSchema>;

/**
 * Call-completed event from CloudTalk. This is OUR canonical shape — CloudTalk
 * Automations let you template the webhook body, so the Automation is configured
 * to POST exactly these fields (when we get API access we confirm the mapping;
 * the raw body is stored losslessly on the `calls` row regardless).
 *
 * `outcome` is CloudTalk's disposition if the rep set one; otherwise null and
 * logged in the CRM later. AI Conversation Intelligence fields are optional —
 * notes are prioritized over the transcript link (team decision).
 */
export const cloudtalkCallSchema = z.object({
  callId: z.string().min(1).max(120),
  /**
   * What KIND of event this is, asserted rather than inferred from absent fields.
   *
   * Everything before this play arrived as one shape — a call that ended — and the
   * receiver read the rest off talk time. That works for a dialer, and it cannot
   * tell "the rep hung up after two rings" from "somebody rang us and nobody
   * picked up": both are `talking_time: 0`. The second is the whole of play C1,
   * and it has to be stated by the sender, not guessed at here.
   *
   * Optional, and absent means `call` — the existing shape parses and behaves
   * exactly as it did, which is what lets a second CloudTalk Automation start
   * sending missed calls without a Fennec release first.
   */
  event: z.enum(["call", "missed", "voicemail"]).optional(),
  // CloudTalk's Automation HTTP-request step sends the call direction as
  // `incoming` / `outgoing` (all lowercase — per their automation guide), NOT
  // `inbound` / `outbound`. Accept CloudTalk's wording and normalize to our
  // internal call_direction enum, while still accepting inbound/outbound from
  // any other caller.
  // Optional AND nullable: the `transcript` event (attach-only) doesn't carry it,
  // and — seen in the wild — CloudTalk's Automation can post `direction: null`
  // when its template variable fails to resolve. A soft field like this must
  // never dead-letter a real call, so accept null/undefined here and default it
  // downstream (processCloudtalkCall), rather than rejecting the whole delivery.
  direction: z
    .enum(["inbound", "outbound", "incoming", "outgoing"])
    .transform((d) => (d === "incoming" ? "inbound" : d === "outgoing" ? "outbound" : d))
    .nullish(),
  // Counterparty number (E.164-ish); matched to a contact by normalized phone.
  externalNumber: z.string().max(40).optional().nullable(),
  // CloudTalk agent's email → the CRM user (rep) who owns the call.
  agentEmail: z.string().email().optional().nullable(),
  // Accept CloudTalk's free-text disposition as-is (kept in the raw payload)
  // rather than rejecting the whole call on an unknown value. processCloudtalkCall
  // maps it to one of our outcomes, or null → auto-derive from the answer state.
  outcome: z.string().max(80).optional().nullable(),
  // CloudTalk dialer campaign name (dialer_data.campaign.name) — for funnel splits.
  campaign: z.string().max(200).optional().nullable(),
  // CloudTalk's started_at/ended_at variables aren't guaranteed to be RFC-3339
  // with a timezone offset — so accept anything JS's Date can parse (ISO with or
  // without offset, "YYYY-MM-DD HH:mm:ss", …) and reject only truly unparseable
  // input. processCloudtalkCall does `new Date(...)` on the value. Optional: the
  // `transcript` event (attach-only) has no started_at in its payload; required
  // for the `call` event (guarded in processCloudtalkCall).
  startedAt: z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), "invalid date/time")
    .optional(),
  endedAt: z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), "invalid date/time")
    .optional()
    .nullable(),
  talkTimeSec: z
    .number()
    .int()
    .min(0)
    .max(24 * 3600)
    .default(0),
  // AI Conversation Intelligence fields — genuinely model-generated. This
  // CloudTalk setup sends neither, so they stay null; do NOT fill them with the
  // rep's manual note (that's `note` below), which would mislabel it as AI.
  aiSummary: z.string().max(8000).optional().nullable(),
  aiNotes: z.string().max(20_000).optional().nullable(),
  // The rep's short free-text call note (CloudTalk `call.note`) — a plain note,
  // not AI. Surfaced as the timeline body when there's no AI summary/notes.
  note: z.string().max(20_000).optional().nullable(),
  recordingUrl: z.string().max(2000).optional().nullable(),
  // A voicemail IS a recording, and Fennec already turns one of those into text.
  // Kept as its own key rather than folded into `recordingUrl` by the sender, so
  // the raw payload still says which it was; the service feeds it to the same
  // transcription path either way.
  voicemailUrl: z.string().max(2000).optional().nullable(),
  transcriptUrl: z.string().max(2000).optional().nullable(),
  // Full transcript text. CloudTalk's "Transcription created" webhook — now the
  // single delivery per call — carries it inline, so the outcome (voicemail vs a
  // live conversation) is derived from it locally. `transcriptUrl` remains as a
  // fallback for a body that only links to it.
  transcript: z.string().max(200_000).optional().nullable(),
});

export type CloudtalkCall = z.infer<typeof cloudtalkCallSchema>;

/**
 * Map CloudTalk's "call ended" event — the single delivery per call — into our
 * canonical flat shape. It's flat (top-level `call_id`/`call_uuid`, `recording_url`,
 * `dialer_data.disposition`, and a real `started_at`). We transcribe the recording
 * ourselves, so there is no CloudTalk transcript to read here. A body already in
 * our canonical shape (a templated body / tests) passes through untouched.
 */
/**
 * CloudTalk names its Automation triggers in prose ("Call ended", "Missed call",
 * "Voicemail left"), and which words arrive depends on which trigger an operator
 * wired up — so match on the words rather than on an exact string we would have
 * to guess right the first time. Anything unrecognised is a plain call, which is
 * what every delivery before this play was.
 */
function eventKind(raw: unknown): "call" | "missed" | "voicemail" | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.toLowerCase();
  if (text.includes("voicemail")) return "voicemail";
  if (text.includes("missed") || text.includes("unanswered") || text.includes("no_answer")) {
    return "missed";
  }
  return undefined;
}

export function normalizeCloudtalkPayload(payload: Record<string, unknown>): Record<string, unknown> {
  // Detect CloudTalk's raw event by its own id fields; our canonical shape uses `callId`.
  if (payload.call_id == null && payload.call_uuid == null) return payload;
  const agent = payload.agent as Record<string, unknown> | undefined;
  const dialer = payload.dialer_data as Record<string, unknown> | undefined;
  const rawId = payload.call_id ?? payload.call_uuid;
  const voicemailUrl =
    typeof payload.voicemail_url === "string" ? payload.voicemail_url : null;
  // Whichever of CloudTalk's own keys carries the trigger name; a voicemail
  // recording is itself proof of the kind when the body names no event at all.
  const event =
    eventKind(payload.event) ??
    eventKind(payload.event_type) ??
    eventKind(payload.type) ??
    (voicemailUrl ? "voicemail" : undefined);
  return {
    callId: rawId == null ? undefined : String(rawId),
    ...(event ? { event } : {}),
    voicemailUrl,
    direction: typeof payload.direction === "string" ? payload.direction : undefined,
    externalNumber: typeof payload.external_number === "string" ? payload.external_number : null,
    agentEmail: typeof agent?.email === "string" ? agent.email : null,
    // The call-ended event carries a real start time (unlike the old transcription
    // event) — use it instead of falling back to receipt time.
    startedAt: typeof payload.started_at === "string" ? payload.started_at : undefined,
    talkTimeSec: typeof payload.talking_time === "number" ? payload.talking_time : 0,
    // CloudTalk's free-text disposition (e.g. "Sale", "Voicemail") when the rep set
    // one; mapDisposition maps what it can, else talk time / our transcript decides.
    outcome: typeof dialer?.disposition === "string" ? dialer.disposition : null,
    campaign:
      dialer?.campaign && typeof (dialer.campaign as Record<string, unknown>).name === "string"
        ? (dialer.campaign as Record<string, unknown>).name
        : null,
    // The audio recording — our STT (job `call.transcribe`) turns it into the
    // transcript. We no longer take CloudTalk's transcript.
    recordingUrl: typeof payload.recording_url === "string" ? payload.recording_url : null,
    // The rep's plain call note → timeline body. Kept as `note`, not `aiNotes`.
    note: typeof payload.note === "string" && payload.note ? payload.note : null,
  };
}

/**
 * Idempotency key for a CloudTalk delivery — its call id (never a header). One
 * delivery per call, so the key is just the call id; a redelivery is a no-op.
 * Reads the raw event's `call_id`/`call_uuid`, or our canonical `callId`.
 */
export function cloudtalkIdempotencyKey(payload: Record<string, unknown>): string | null {
  const id = payload.call_id ?? payload.call_uuid ?? payload.callId;
  if (id == null || id === "") return null;
  return `cloudtalk:${String(id)}`;
}
