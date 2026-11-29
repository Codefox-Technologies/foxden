import { z } from "zod/v3";
import { businessDateString, businessWallClock } from "@/common/business-days";
import { hmacSignature } from "@/common/crypto";

const ownerSchema = z.object({
  fennecUserId: z.string().min(1),
  name: z.string().min(1),
  email: z.string().email(),
});

const qualifiedDataSchema = z.object({
  fennecCompanyId: z.string().min(1),
  companyName: z.string().min(1),
  fennecOpportunityId: z.string().min(1),
  opportunityName: z.string().min(1),
  opportunityUrl: z.string().url(),
  owner: ownerSchema,
  qualifiedAt: z.string().datetime(),
});
/**
 * Play 18: the win, as Pulse's `signedDataSchema` takes it. Both dates are
 * required ISO instants here — Pulse coerces its dates, so a `null` sent from
 * this side would arrive as 1970 rather than be refused.
 */
const signedDataSchema = z.object({
  fennecCompanyId: z.string().min(1),
  fennecOpportunityId: z.string().min(1),
  signedAt: z.string().datetime(),
  agreedStartAt: z.string().datetime(),
  opportunityUrl: z.string().url(),
});

// Key order is wire format: zod emits keys in declaration order, the bytes are
// what is signed, and Pulse refuses a retried eventId whose bytes differ — so a
// qualified job retried across a deploy that reordered these would 409 for ever.
// Both envelopes keep the order the qualified one has always had.
const qualifiedEnvelopeSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.literal("opportunity.qualified"),
  version: z.literal(1),
  occurredAt: z.string().datetime(),
  data: qualifiedDataSchema,
});

const signedEnvelopeSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.literal("opportunity.signed"),
  version: z.literal(1),
  occurredAt: z.string().datetime(),
  data: signedDataSchema,
});

/**
 * The opportunity was deleted here (`deleteDeal`: a duplicate, a test). Pulse
 * removes the folder it opened for it when nothing was put in it, and marks it
 * otherwise. Only the identity and the time: a deletion has no company to
 * check, the deal row being gone.
 */
const deletedEnvelopeSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.literal("opportunity.deleted"),
  version: z.literal(1),
  occurredAt: z.string().datetime(),
  data: z.object({
    fennecOpportunityId: z.string().min(1),
    deletedAt: z.string().datetime(),
  }),
});

/**
 * The agreed start as Pulse is sent it: 09:00 business time on its business
 * day. Pulse turns the instant into the engagement's start date by its UTC
 * calendar day, so a start stored as local midnight in a zone east of UTC
 * would otherwise begin the day before.
 *
 * ponytail: right for business zones from UTC−15 to UTC+9; further east wants
 * noon here, or Pulse reading the date in the business zone.
 */
export function pulseStartAt(at: Date): string {
  return businessWallClock(businessDateString(at), "09:00").toISOString();
}

/** The control-plane events Fennec sends. Evidence stays in its source systems. */
export const pulseEnvelopeSchema = z.discriminatedUnion("eventType", [
  qualifiedEnvelopeSchema,
  signedEnvelopeSchema,
  deletedEnvelopeSchema,
]);

export type PulseEnvelope = z.infer<typeof pulseEnvelopeSchema>;
type QualifiedEnvelope = z.infer<typeof qualifiedEnvelopeSchema>;

export const pulseResultSchema = z
  .union([
    z.object({ companyId: z.string().min(1), discoveryChannelId: z.string().min(1) }),
    // Rolling-deploy compatibility: old Pulse returns the same UUID as a
    // workstream. The Pulse migration re-homes that UUID as a channel.
    z.object({ companyId: z.string().min(1), workstreamId: z.string().min(1) }),
  ])
  .transform((result) => ({
    companyId: result.companyId,
    discoveryChannelId:
      'discoveryChannelId' in result ? result.discoveryChannelId : result.workstreamId,
  }));

export function pulseResultUpdate(
  envelope: QualifiedEnvelope,
  result: z.infer<typeof pulseResultSchema>,
  deliveredAt = new Date(),
) {
  return {
    pulseCompanyId: result.companyId,
    pulseDiscoveryChannelId: result.discoveryChannelId,
    pulseHandoffAt: deliveredAt,
    pulseQualifiedAt: new Date(envelope.data.qualifiedAt),
  };
}

export function handoffSignature(secret: string, rawBody: string): string {
  return `sha256=${hmacSignature(secret, rawBody)}`;
}
