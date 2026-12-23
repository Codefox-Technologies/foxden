import { z } from "zod/v3";
import { MEETING_TRANSCRIPT_MAX } from "@codefox/shared/contracts/events.ts";

/**
 * Posted by the website's contact form and by Pampas' `fennec` destination. Every key beyond the first
 * eight must stay optional: an older sender keeps working, and an older Fennec strips what it does not
 * know (zod's default) rather than dead-lettering the delivery.
 */
export const websiteLeadSchema = z.object({
  name: z.string().min(1).max(200),
  // A Pampas form may ask for a phone number alone: `processWebsiteLead` refuses a lead with neither.
  email: z.string().email().optional().nullable(),
  company: z.string().max(200).optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  website: z.string().max(400).optional().nullable(),
  // A page locale ("fr-FR") is read down to its language. One not on the instance's list, or null, is stored
  // as English: refusing it here would lose the lead after the sender had its 202.
  language: z
    .preprocess(
      (v) => (typeof v === "string" ? v.trim().toLowerCase().split(/[-_]/)[0] : v),
      z.string().max(40),
    )
    .catch("en"),
  message: z.string().max(10_000).default(""),
  submittedAt: z.string().datetime({ offset: true }).optional(),
  // `splitName` splits on the first space, so "Anna Maria Botha" gets the surname "Maria Botha". A form with
  // its own surname box avoids that: these two win over `name` when present.
  firstName: z.string().max(120).optional().nullable(),
  lastName: z.string().max(120).optional().nullable(),
  jobTitle: z.string().max(120).optional().nullable(),
  linkedinUrl: z.string().max(300).optional().nullable(),
  hqPhone: z.string().max(40).optional().nullable(),
  vertical: z.string().max(120).optional().nullable(),
  companySize: z.string().max(40).optional().nullable(),
  location: z.string().max(200).optional().nullable(),
  // In the instance's own words (a configured lead source).
  leadSource: z.string().max(120).optional().nullable(),
  /** `rsp_...`, kept on the timeline line so Pampas can link to the record (`/from/pampas/responses/<id>`). */
  pampasResponseId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).optional().nullable(),
  /**
   * A token Fennec minted. Verified at the door and replaced with `partnerId`/`partnerUserId` before the
   * delivery is stored, so neither the worker nor the log ever holds it.
   */
  submissionToken: z.string().max(400).optional().nullable(),
  /** Resolved from `submissionToken` at the door; never accepted from a sender. */
  partnerId: z.string().max(60).optional().nullable(),
  partnerUserId: z.string().max(60).optional().nullable(),
  /** Why the token did not verify. Recorded, never shown. */
  partnerTokenRefusal: z.string().max(40).optional().nullable(),
});

/**
 * Each key beyond the schema's is a candidate for the lead custom field with the same key, which
 * `leadExtras` checks.
 */
export function websiteExtras(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return {};
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !Object.hasOwn(websiteLeadSchema.shape, key)));
}

/**
 * `partnerId`, `partnerUserId` and the refusal are stripped off the incoming body first, always: a sender
 * that posts one directly makes exactly the claim the token exists to stop.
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

/** Attendees marked `external: true` are the ones matched to CRM contacts. */
export const recallMeetingSchema = z.object({
  meetingId: z.string().min(1).max(120),
  /** When somebody booked it through an Arctic link. */
  bookingId: z.string().min(1).max(120).optional().nullable(),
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
  // Speaker-labelled. Optional: older Arctic builds send only the summary.
  transcript: z.string().max(MEETING_TRANSCRIPT_MAX).optional().nullable(),
});

export type RecallMeeting = z.infer<typeof recallMeetingSchema>;

/**
 * Our own shape, which the CloudTalk Automation is configured to post. The raw body is stored on the
 * `calls` row regardless. `outcome` is null when the rep set none.
 */
export const cloudtalkCallSchema = z.object({
  callId: z.string().min(1).max(120),
  /**
   * Stated by the sender, because talk time 0 cannot tell a rep who hung up from somebody who rang us and
   * got nobody. Absent means `call`.
   */
  event: z.enum(["call", "missed", "voicemail"]).optional(),
  // CloudTalk sends `incoming` / `outgoing`; both spellings are accepted. It can also post null, and a soft
  // field must never dead-letter a real call, so processCloudtalkCall defaults it.
  direction: z
    .enum(["inbound", "outbound", "incoming", "outgoing"])
    .transform((d) => (d === "incoming" ? "inbound" : d === "outgoing" ? "outbound" : d))
    .nullish(),
  // Matched to a contact by normalized phone.
  externalNumber: z.string().max(40).optional().nullable(),
  // The CRM user who owns the call.
  agentEmail: z.string().email().optional().nullable(),
  // Free text is accepted as it is, never a reason to reject the call. processCloudtalkCall maps it, or null
  // derives the outcome from the answer state.
  outcome: z.string().max(80).optional().nullable(),
  // CloudTalk dialer campaign name (dialer_data.campaign.name).
  campaign: z.string().max(200).optional().nullable(),
  // CloudTalk's times may have no timezone offset, so accept anything `Date` can parse. A body with no start
  // time is accepted too.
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
  // Model-generated only. Never fill these with the rep's own note (`note` below), which would mislabel it
  // as AI.
  aiSummary: z.string().max(8000).optional().nullable(),
  aiNotes: z.string().max(20_000).optional().nullable(),
  // The rep's own note, not AI. The timeline body when there is no AI summary or notes.
  note: z.string().max(20_000).optional().nullable(),
  recordingUrl: z.string().max(2000).optional().nullable(),
  // Its own key rather than `recordingUrl`, so the raw payload still says which it was.
  voicemailUrl: z.string().max(2000).optional().nullable(),
  transcriptUrl: z.string().max(2000).optional().nullable(),
  // An inline transcript also decides the outcome. `transcriptUrl` is the fallback for a body that only
  // links to one.
  transcript: z.string().max(200_000).optional().nullable(),
});

export type CloudtalkCall = z.infer<typeof cloudtalkCallSchema>;

/** Maps CloudTalk's "call ended" event to our flat shape. A body already in our shape passes through. */
/**
 * CloudTalk names its triggers in prose ("Missed call", "Voicemail left"), so match on the words. Anything
 * unrecognised is a plain call.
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
  // Only CloudTalk's raw event has these id fields; our own shape uses `callId`.
  if (payload.call_id == null && payload.call_uuid == null) return payload;
  const agent = payload.agent as Record<string, unknown> | undefined;
  const dialer = payload.dialer_data as Record<string, unknown> | undefined;
  const rawId = payload.call_id ?? payload.call_uuid;
  const voicemailUrl =
    typeof payload.voicemail_url === "string" ? payload.voicemail_url : null;
  // A voicemail recording is itself proof of the kind when the body names no event.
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
    startedAt: typeof payload.started_at === "string" ? payload.started_at : undefined,
    talkTimeSec: typeof payload.talking_time === "number" ? payload.talking_time : 0,
    // Free text ("Sale", "Voicemail"); mapDisposition maps what it can.
    outcome: typeof dialer?.disposition === "string" ? dialer.disposition : null,
    campaign:
      dialer?.campaign && typeof (dialer.campaign as Record<string, unknown>).name === "string"
        ? (dialer.campaign as Record<string, unknown>).name
        : null,
    // The audio, which our own transcription (`call.transcribe`) turns into text.
    recordingUrl: typeof payload.recording_url === "string" ? payload.recording_url : null,
    note: typeof payload.note === "string" && payload.note ? payload.note : null,
  };
}

/** The call id, never a header. A redelivery is a no-op. */
export function cloudtalkIdempotencyKey(payload: Record<string, unknown>): string | null {
  const id = payload.call_id ?? payload.call_uuid ?? payload.callId;
  if (id == null || id === "") return null;
  return `cloudtalk:${String(id)}`;
}
