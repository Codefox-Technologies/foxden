/** What Fennec answers Swift (`../contracts/growth-fennec.ts`), beside `./fennec-messages.ts`. */
import type { z } from "zod/v4";
import * as g from "../contracts/growth-fennec.ts";
import type { SuiteMessage } from "./message.ts";

type Of<S extends z.ZodType> = z.infer<S>;
const from = ["growth"] as const;

/** A page of what changed since a cursor, or some by id. */
export const contactsChanged: SuiteMessage<Of<typeof g.growthContactsRequestSchema>, Of<typeof g.growthContactsResponseSchema>> = {
  name: "contact.changed", from, perMinute: 300, ask: g.growthContactsRequestSchema, answer: g.growthContactsResponseSchema,
};
export const companiesChanged: SuiteMessage<Of<typeof g.growthCompaniesRequestSchema>, Of<typeof g.growthCompaniesResponseSchema>> = {
  name: "company.changed", from, perMinute: 300, ask: g.growthCompaniesRequestSchema, answer: g.growthCompaniesResponseSchema,
};
export const dealsChanged: SuiteMessage<Of<typeof g.growthDealsRequestSchema>, Of<typeof g.growthDealsResponseSchema>> = {
  name: "deal.changed", from, perMinute: 300, ask: g.growthDealsRequestSchema, answer: g.growthDealsResponseSchema,
};
/** Somebody said no to email, or a person here allowed it again. */
export const contactRefuseEmail: SuiteMessage<Of<typeof g.growthUnsubscribeRequestSchema>, Of<typeof g.growthUnsubscribeResponseSchema>> = {
  name: "contact.refuse_email", from, changes: true, perMinute: 300, ask: g.growthUnsubscribeRequestSchema, answer: g.growthUnsubscribeResponseSchema,
};
export const contactAllowEmail: SuiteMessage<Of<typeof g.growthAllowEmailRequestSchema>, Of<typeof g.growthAllowEmailResponseSchema>> = {
  name: "contact.allow_email", from, changes: true, perMinute: 300, ask: g.growthAllowEmailRequestSchema, answer: g.growthAllowEmailResponseSchema,
};
export const leadFromMention: SuiteMessage<Of<typeof g.growthLeadRequestSchema>, Of<typeof g.growthLeadResponseSchema>> = {
  name: "lead.from_mention", from, changes: true, perMinute: 60, ask: g.growthLeadRequestSchema, answer: g.growthLeadResponseSchema,
};
export const leadFromPerson: SuiteMessage<Of<typeof g.growthPersonLeadRequestSchema>, Of<typeof g.growthLeadResponseSchema>> = {
  name: "lead.from_person", from, changes: true, perMinute: 60, ask: g.growthPersonLeadRequestSchema, answer: g.growthLeadResponseSchema,
};
export const contactNote: SuiteMessage<Of<typeof g.growthNoteRequestSchema>, Of<typeof g.growthNoteResponseSchema>> = {
  name: "contact.note", from, changes: true, perMinute: 60, ask: g.growthNoteRequestSchema, answer: g.growthNoteResponseSchema,
};
/** Fennec's own sequences, and handing them to Swift. */
export const sequencesRead: SuiteMessage<Of<typeof g.growthSequencesRequestSchema>, Of<typeof g.growthSequencesResponseSchema>> = {
  name: "sequence.read", from, perMinute: 30, ask: g.growthSequencesRequestSchema, answer: g.growthSequencesResponseSchema,
};
export const sequencesHandOver: SuiteMessage<Of<typeof g.growthHandOverRequestSchema>, Of<typeof g.growthHandOverResponseSchema>> = {
  name: "sequence.hand_over", from, changes: true, perMinute: 10, ask: g.growthHandOverRequestSchema, answer: g.growthHandOverResponseSchema,
};
/** What Swift did for people, for Fennec's timeline: a batch, taken once. */
export const timelineTell: SuiteMessage<Of<typeof g.growthTimelineBatchSchema>, Of<typeof g.growthTimelineReceiptSchema>> = {
  name: "timeline.tell", from, changes: true, perMinute: 60, ask: g.growthTimelineBatchSchema, answer: g.growthTimelineReceiptSchema,
};
