/** What Swift asks Cape, Culpeo, Arctic and Pampas, and what it answers. What it asks Fennec is `./fennec-growth-messages.ts`. */
import { z } from "zod/v4";
import { arcticBookingLinkRequestSchema, arcticBookingLinkAnswerSchema } from "../contracts/growth-arctic.ts";
import * as c from "../contracts/growth-cape.ts";
import * as w from "../contracts/growth-culpeo.ts";
import * as f from "../contracts/growth-fennec.ts";
import * as p from "../contracts/pampas-growth.ts";
import type { SuiteMessage } from "./message.ts";

type Of<S extends z.ZodType> = z.infer<S>;
type M<A extends z.ZodType, B extends z.ZodType> = SuiteMessage<Of<A>, Of<B>>;
const from = ["growth"] as const;
const nothing = z.object({}).strict();
const own = z.unknown();

// Cape answers.
export const callListPut: M<typeof c.growthCallListRequestSchema, typeof c.growthCallListResponseSchema> = { name: "call_list.put", from, changes: true, perMinute: 600, ask: c.growthCallListRequestSchema, answer: c.growthCallListResponseSchema };
export const callFacts: M<typeof c.growthCallsRequestSchema, typeof c.growthCallsResponseSchema> = { name: "call.facts", from, perMinute: 600, ask: c.growthCallsRequestSchema, answer: c.growthCallsResponseSchema };

// Culpeo answers.
export const conversationHandOver: M<typeof w.growthHandoverSchema, typeof w.growthHandoverResponseSchema> = { name: "conversation.hand_over", from, changes: true, perMinute: 600, ask: w.growthHandoverSchema, answer: w.growthHandoverResponseSchema };
export const conversationOpenWith: M<typeof w.growthSupportRequestSchema, typeof w.growthSupportResponseSchema> = { name: "conversation.open_with", from, perMinute: 600, ask: w.growthSupportRequestSchema, answer: w.growthSupportResponseSchema };
export const whatsAppSend: M<typeof w.growthWhatsAppSendSchema, typeof w.growthWhatsAppSendResponseSchema> = { name: "whatsapp.send", from, changes: true, perMinute: 600, ask: w.growthWhatsAppSendSchema, answer: w.growthWhatsAppSendResponseSchema };
export const whatsAppTemplates: M<typeof w.growthWhatsAppTemplatesRequestSchema, typeof w.growthWhatsAppTemplatesResponseSchema> = { name: "whatsapp.templates", from, perMinute: 600, ask: w.growthWhatsAppTemplatesRequestSchema, answer: w.growthWhatsAppTemplatesResponseSchema };

// Arctic answers.
export const bookingDefaultLink: M<typeof arcticBookingLinkRequestSchema, typeof arcticBookingLinkAnswerSchema> = { name: "booking.default_link", from, ask: arcticBookingLinkRequestSchema, answer: arcticBookingLinkAnswerSchema };

// Pampas answers.
export const formMake: M<typeof p.growthPampasFormSchema, typeof p.growthPampasFormAnswerSchema> = { name: "form.make", from, changes: true, ask: p.growthPampasFormSchema, answer: p.growthPampasFormAnswerSchema };
export const formOrigins: M<typeof p.growthPampasOriginsSchema, typeof p.growthPampasOriginsAnswerSchema> = { name: "form.origins", from, changes: true, ask: p.growthPampasOriginsSchema, answer: p.growthPampasOriginsAnswerSchema };

// Swift answers Cape and Culpeo.
export const enrolmentActive: M<typeof c.capeEnrolmentRequestSchema, typeof c.capeEnrolmentResponseSchema> = { name: "enrolment.active", from: ["cape"], perMinute: 1200, ask: c.capeEnrolmentRequestSchema, answer: c.capeEnrolmentResponseSchema };
export const stepActive: M<typeof w.culpeoStepRequestSchema, typeof w.culpeoStepResponseSchema> = { name: "step.active", from: ["communications"], perMinute: 1200, ask: w.culpeoStepRequestSchema, answer: w.culpeoStepResponseSchema };
export const whatsAppHeard: SuiteMessage<unknown, Of<typeof w.culpeoWhatsAppReceiptSchema>> = { name: "whatsapp.heard", from: ["communications"], changes: true, perMinute: 600, ask: own, answer: w.culpeoWhatsAppReceiptSchema };

// Swift answers Fennec.
const accepted = z.object({ accepted: z.literal(true), replay: z.boolean() });
export const sequenceEnrol: M<typeof f.fennecEnrolRequestSchema, typeof accepted> = { name: "sequence.enrol", from: ["fennec"], changes: true, perMinute: 120, ask: f.fennecEnrolRequestSchema, answer: accepted };
export const sequenceStop: M<typeof f.fennecStopRequestSchema, typeof accepted> = { name: "sequence.stop", from: ["fennec"], changes: true, perMinute: 120, ask: f.fennecStopRequestSchema, answer: accepted };
export const sequenceAdd: M<typeof f.fennecSequenceAddRequestSchema, typeof f.fennecSequenceAddResponseSchema> = { name: "sequence.add", from: ["fennec"], changes: true, perMinute: 120, ask: f.fennecSequenceAddRequestSchema, answer: f.fennecSequenceAddResponseSchema };
export const marketingOfPerson: M<typeof f.fennecPersonRequestSchema, typeof f.fennecPersonResponseSchema> = { name: "marketing.of_person", from: ["fennec"], perMinute: 120, ask: f.fennecPersonRequestSchema, answer: f.fennecPersonResponseSchema };
export const marketingOfRecord: M<typeof f.fennecRecordRequestSchema, typeof f.fennecRecordResponseSchema> = { name: "marketing.of_record", from: ["fennec"], perMinute: 120, ask: f.fennecRecordRequestSchema, answer: f.fennecRecordResponseSchema };

// Swift answers Pampas. What it refuses it says in words of its own, so it reads these bodies itself.
export const signUpForms: SuiteMessage<Record<string, never>, Of<typeof p.pampasGrowthFormsAnswerSchema>> = { name: "sign_up.forms", from: ["pampas"], perMinute: 60, ask: nothing, answer: p.pampasGrowthFormsAnswerSchema };
export const signUpTake: SuiteMessage<unknown, Of<typeof p.pampasGrowthSignupAnswerSchema>> = { name: "sign_up.take", from: ["pampas"], changes: true, perMinute: 120, ask: own, answer: p.pampasGrowthSignupAnswerSchema };
export const surveysRead: SuiteMessage<Record<string, never>, Of<typeof p.pampasGrowthSurveysAnswerSchema>> = { name: "survey.read", from: ["pampas"], perMinute: 60, ask: nothing, answer: p.pampasGrowthSurveysAnswerSchema };
export const surveyPair: SuiteMessage<unknown, Of<typeof p.pampasGrowthSurveyPairAnswerSchema>> = { name: "survey.pair", from: ["pampas"], changes: true, perMinute: 60, ask: own, answer: p.pampasGrowthSurveyPairAnswerSchema };
export const surveyAnswer: SuiteMessage<unknown, Of<typeof p.pampasGrowthSurveyResponseAnswerSchema>> = { name: "survey.answer", from: ["pampas"], changes: true, perMinute: 120, ask: own, answer: p.pampasGrowthSurveyResponseAnswerSchema };
