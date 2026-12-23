/**
 * What Fennec answers the other apps, since the people, companies, deals and leads are Fennec's. A question
 * two apps ask is one message with both in its `from`.
 */
import { z } from "zod/v4";
import {
  arcticPeopleRequestSchema,
  arcticPeopleResponseSchema,
  calendarChangedRequestSchema,
  calendarChangedResponseSchema,
  fennecBookingGuestRequestSchema,
  fennecBookingGuestResponseSchema,
  fennecBookingResponseSchema,
  fennecBookingSchema,
} from "../contracts/arctic-fennec.ts";
import {
  capeContactsRequestSchema,
  capeContactsResponseSchema,
  capeDoNotCallRequestSchema,
  capeDoNotCallResponseSchema,
  capeLeadRequestSchema,
  capeLeadResponseSchema,
  contactLookupRequestSchema,
  contactLookupResponseSchema,
  contactNumbersRequestSchema,
  contactNumbersResponseSchema,
} from "../contracts/contact-lookup.ts";
import { culpeoLeadRequestSchema, culpeoLeadResponseSchema, culpeoLookupRequestSchema, culpeoLookupResponseSchema } from "../contracts/culpeo-fennec.ts";
import { libraryLookupSchema, libraryToFennecEventSchema, type LibraryLookup } from "../contracts/library-fennec.ts";
import { codeShapedId } from "../contracts/events.ts";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import type { SuiteMessage } from "./message.ts";

type Of<S extends z.ZodType> = z.infer<S>;

/** Who is on a number, and whether it may be called. Asked before every dial, so a full power run has to fit. */
export const contactByNumber: SuiteMessage<Of<typeof contactLookupRequestSchema>, Of<typeof contactLookupResponseSchema>> = {
  name: "contact.by_number", from: ["cape"], perMinute: 600, ask: contactLookupRequestSchema, answer: contactLookupResponseSchema,
};
/** Who an address is, for the support person looking. */
export const contactByEmail: SuiteMessage<Of<typeof culpeoLookupRequestSchema>, Of<typeof culpeoLookupResponseSchema>> = {
  name: "contact.by_email", from: ["communications"], perMinute: 120, ask: culpeoLookupRequestSchema, answer: culpeoLookupResponseSchema,
};
/** Who the people from outside on a meeting are, as the person looking may see them. */
export const contactsOfMeeting: SuiteMessage<Of<typeof arcticPeopleRequestSchema>, Of<typeof arcticPeopleResponseSchema>> = {
  name: "contact.of_meeting", from: ["recall"], perMinute: 300, ask: arcticPeopleRequestSchema, answer: arcticPeopleResponseSchema,
};
const worthKnowingAsk = z.object({
  /** Who is looking, from the asking app's session. Somebody with no place in Fennec is answered nothing. */
  reader: z.string().trim().toLowerCase().email().max(320),
  contactIds: boundedArray(codeShapedId(120), 10, 1),
});
const worthKnowingAnswer = z.object({
  /** One row per record, so two people on one opportunity are told once; a record with nothing to say is absent. */
  records: boundedArray(z.object({ contactIds: boundedArray(codeShapedId(120), 10, 1), lines: boundedArray(z.string().min(1).max(300), 4, 1) }), 10),
});
/**
 * What is worth knowing before talking to these people: what they have not answered, what is still to do for them, what
 * was last said. Fennec's own sentences, asked as a call or a meeting is opened and never kept by the app that asks.
 */
export const contactWorthKnowing: SuiteMessage<Of<typeof worthKnowingAsk>, Of<typeof worthKnowingAnswer>> = {
  name: "contact.worth_knowing", from: ["cape", "recall"], perMinute: 300, ask: worthKnowingAsk, answer: worthKnowingAnswer,
};
/** One contact's numbers, by Fennec's id: another app's outreach names a contact, never a number. */
export const contactNumbers: SuiteMessage<Of<typeof contactNumbersRequestSchema>, Of<typeof contactNumbersResponseSchema>> = {
  name: "contact.numbers", from: ["cape", "communications"], perMinute: 600, ask: contactNumbersRequestSchema, answer: contactNumbersResponseSchema,
};
/** People saved in Cape before the two were linked, added once. */
export const contactsAdd: SuiteMessage<Of<typeof capeContactsRequestSchema>, Of<typeof capeContactsResponseSchema>> = {
  name: "contact.add", from: ["cape"], changes: true, perMinute: 120, ask: capeContactsRequestSchema, answer: capeContactsResponseSchema,
};
/** Somebody said no to calls. */
export const contactRefuseCalls: SuiteMessage<Of<typeof capeDoNotCallRequestSchema>, Of<typeof capeDoNotCallResponseSchema>> = {
  name: "contact.refuse_calls", from: ["cape"], changes: true, perMinute: 300, ask: capeDoNotCallRequestSchema, answer: capeDoNotCallResponseSchema,
};
/** A lead from a phone call a person pressed "Add as a lead" on. */
export const leadFromCall: SuiteMessage<Of<typeof capeLeadRequestSchema>, Of<typeof capeLeadResponseSchema>> = {
  name: "lead.from_call", from: ["cape"], changes: true, perMinute: 60, ask: capeLeadRequestSchema, answer: capeLeadResponseSchema,
};
/** A lead from a support conversation. */
export const leadFromConversation: SuiteMessage<Of<typeof culpeoLeadRequestSchema>, Of<typeof culpeoLeadResponseSchema>> = {
  name: "lead.from_conversation", from: ["communications"], changes: true, perMinute: 60, ask: culpeoLeadRequestSchema, answer: culpeoLeadResponseSchema,
};
/** Whom a booking link's reference was made for. */
export const bookingGuest: SuiteMessage<Of<typeof fennecBookingGuestRequestSchema>, Of<typeof fennecBookingGuestResponseSchema>> = {
  name: "booking.guest", from: ["recall"], perMinute: 300, ask: fennecBookingGuestRequestSchema, answer: fennecBookingGuestResponseSchema,
};
/** A booking as it stands now, filed on its record. */
export const bookingFile: SuiteMessage<Of<typeof fennecBookingSchema>, Of<typeof fennecBookingResponseSchema>> = {
  name: "booking.file", from: ["recall"], changes: true, perMinute: 300, ask: fennecBookingSchema, answer: fennecBookingResponseSchema,
};
/** Somebody's calendar changed in Arctic. */
export const calendarChanged: SuiteMessage<Of<typeof calendarChangedRequestSchema>, Of<typeof calendarChangedResponseSchema>> = {
  name: "calendar.changed", from: ["recall"], changes: true, perMinute: 600, ask: calendarChangedRequestSchema, answer: calendarChangedResponseSchema,
};
/** What a deal room or a client space needs from Fennec; the lookup's `type` says which, and its own schema reads each answer. */
export const roomLookup: SuiteMessage<LibraryLookup, unknown> = { name: "room.lookup", from: ["library"], ask: libraryLookupSchema };

/** An event is kept once and worked on afterwards. */
export const eventReceiptSchema = z.object({ accepted: z.literal(true), replay: z.boolean() });
export type EventReceipt = z.infer<typeof eventReceiptSchema>;
/** A call that ended, what was said on it, or that it was deleted. Fennec's worker reads the body, so that it can say what is wrong with one. */
export const callTell: SuiteMessage<unknown, EventReceipt> = { name: "call.tell", from: ["cape"], changes: true, perMinute: 60, ask: z.unknown(), answer: eventReceiptSchema };
/** A visit to a deal's room, a question asked there, or a document sent. */
export const roomTell: SuiteMessage<Of<typeof libraryToFennecEventSchema>, EventReceipt> = {
  name: "room.tell", from: ["library"], changes: true, perMinute: 60, ask: libraryToFennecEventSchema, answer: eventReceiptSchema,
};
