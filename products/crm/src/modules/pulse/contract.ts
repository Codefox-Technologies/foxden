import { z } from "zod/v3";
import { businessDateString, businessWallClock } from "@/common/business-days";
import { signBody } from "@codefox/shared/contracts/hmac.ts";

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
 * Pulse coerces its dates, so a `null` sent from here would arrive as 1970 rather than be refused. Both
 * are required ISO instants.
 */
const signedDataSchema = z.object({
  fennecCompanyId: z.string().min(1),
  fennecOpportunityId: z.string().min(1),
  signedAt: z.string().datetime(),
  agreedStartAt: z.string().datetime(),
  opportunityUrl: z.string().url(),
});

// Key order is wire format: zod emits keys in declaration order, the bytes are what is signed, and Pulse
// refuses a retried eventId whose bytes differ. Reordering these would make a job retried across the
// deploy answer 409 for ever.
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

/** Only the identity and the time: the deal row is gone, so there is no company to check. */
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
 * Pulse takes the start date from the instant's UTC calendar day, so local midnight in a zone east of UTC
 * would begin the day before; 09:00 business time does not. Right for business zones from UTC-15 to UTC+9
 * only.
 */
export function pulseStartAt(at: Date): string {
  return businessWallClock(businessDateString(at), "09:00").toISOString();
}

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
    // Rolling-deploy compatibility: an old Pulse returns the same UUID as a workstream.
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

/** `sha256=<hex>` over the exact bytes sent. */
export function handoffSignature(secret: string, rawBody: string): string {
  return signBody(rawBody, secret);
}
