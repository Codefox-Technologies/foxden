/** What Cape, Culpeo, Arctic, Library and Corsac answer the other apps. */
import { z } from "zod/v4";
import { arcticActionItemsRequestSchema, arcticActionItemsResponseSchema, arcticBookingLinksRequestSchema, arcticBookingLinksResponseSchema, calendarCopyRequestSchema, calendarCopyResponseSchema, calendarWithRequestSchema, calendarWithResponseSchema } from "../contracts/arctic-fennec.ts";
import { capeFollowUpsRequestSchema, capeFollowUpsResponseSchema } from "../contracts/contact-lookup.ts";
import { culpeoSupportRequestSchema, culpeoSupportResponseSchema } from "../contracts/culpeo-fennec.ts";
import { libraryArcticMessageSchema } from "../contracts/library-arctic.ts";
import { capeCallAnswerSchema, libraryCallReadSchema } from "../contracts/library-cape.ts";
import { libraryToCorsacSchema } from "../contracts/library-corsac.ts";
import type { SuiteMessage } from "./message.ts";

type Of<S extends z.ZodType> = z.infer<S>;
/** The app that answers reads the body itself, so that a newer sender's is told apart from a wrong one. */
const own = z.unknown();

/** Where calls nobody answered stand. */
export const callFollowUps: SuiteMessage<Of<typeof capeFollowUpsRequestSchema>, Of<typeof capeFollowUpsResponseSchema>> = {
  name: "call.follow_ups", from: ["fennec"], perMinute: 600, ask: capeFollowUpsRequestSchema, answer: capeFollowUpsResponseSchema,
};
/** One ended customer call, as a page is made of it. */
export const callRead: SuiteMessage<Of<typeof libraryCallReadSchema>, Of<typeof capeCallAnswerSchema>> = {
  name: "call.read", from: ["library"], perMinute: 120, ask: libraryCallReadSchema, answer: capeCallAnswerSchema,
};
/** The support conversations of these people that the person looking may open. */
export const conversationsOfPeople: SuiteMessage<Of<typeof culpeoSupportRequestSchema>, Of<typeof culpeoSupportResponseSchema>> = {
  name: "conversation.of_people", from: ["fennec"], perMinute: 300, ask: culpeoSupportRequestSchema, answer: culpeoSupportResponseSchema,
};
/** One member's own booking links: Arctic's, which Pampas asks through Fennec. */
export const bookingLinks: SuiteMessage<Of<typeof arcticBookingLinksRequestSchema>, Of<typeof arcticBookingLinksResponseSchema>> = {
  name: "booking.links", from: ["fennec", "pampas"], ask: arcticBookingLinksRequestSchema, answer: arcticBookingLinksResponseSchema,
};
/** What these meetings agreed, for the ones shared with the whole company. */
export const actionItemsRead: SuiteMessage<Of<typeof arcticActionItemsRequestSchema>, Of<typeof arcticActionItemsResponseSchema>> = {
  name: "action_item.read", from: ["fennec"], ask: arcticActionItemsRequestSchema, answer: arcticActionItemsResponseSchema,
};
/** People's own calendar events with somebody Fennec knows. */
export const calendarWith: SuiteMessage<Of<typeof calendarWithRequestSchema>, Of<typeof calendarWithResponseSchema>> = {
  name: "calendar.with", from: ["fennec"], perMinute: 120, ask: calendarWithRequestSchema, answer: calendarWithResponseSchema,
};
/** A calendar connected in Fennec, for Arctic to follow too. */
export const calendarCopy: SuiteMessage<Of<typeof calendarCopyRequestSchema>, Of<typeof calendarCopyResponseSchema>> = {
  name: "calendar.copy", from: ["fennec"], changes: true, perMinute: 120, ask: calendarCopyRequestSchema, answer: calendarCopyResponseSchema,
};
/** Which meetings Library wants sent, and sending past ones. */
export const meetingsWanted: SuiteMessage<Of<typeof libraryArcticMessageSchema>, unknown> = { name: "meeting.wanted", from: ["library"], changes: true, ask: libraryArcticMessageSchema };
/** A meeting shared with the company, or taken back. */
export const meetingFile: SuiteMessage<unknown, unknown> = { name: "meeting.file", from: ["recall"], changes: true, ask: own };
/** A finished document of the sender's own. */
export const documentFile: SuiteMessage<unknown, unknown> = { name: "document.file", from: ["corsac", "fennec"], changes: true, ask: own };
/** A client's company, shelf or document, as Fennec has it now. */
export const clientFile: SuiteMessage<unknown, unknown> = { name: "client.file", from: ["fennec"], changes: true, ask: own };
/** Whether somebody outside may have a signed document. */
export const deliveryDecide: SuiteMessage<Of<typeof libraryToCorsacSchema>, unknown> = { name: "delivery.decide", from: ["library"], changes: true, ask: libraryToCorsacSchema };
