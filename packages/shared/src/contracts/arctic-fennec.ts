import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { createPurposeKeys } from "../crypto/purpose-keys.ts";
import { contactRecordSchema } from "./contact-lookup.ts";
import { codeShapedId } from "./events.ts";

/**
 * Arctic asks Fennec who the people from outside on a meeting are: the company Fennec files each under, where
 * they stand (their open opportunity and its stage, else their lead, else the contact alone) and who owns it, for
 * the person card, the meeting header and the contacts view. Asked by Arctic's server, never the browser.
 *
 * The secret is the one Arctic's meeting push already uses (`CRM_WEBHOOK_SECRET` on Arctic, `ARCTIC_WEBHOOK_SECRET` on
 * Fennec).
 *
 * By email, several at once: a meeting has many people and a contacts page has more. Fennec answers only the
 * addresses it has a live contact for, each once (an address is one contact's in Fennec); an address it does not
 * know is simply absent.
 *
 * For one reader: the person looking at the meeting, named by the address Arctic signed them in with. Fennec answers
 * what that person would see in Fennec, so someone with no place there is answered nobody, the same as for addresses
 * Fennec does not know: Arctic never learns which.
 */

/** The most addresses one ask names; a longer list is asked in pieces. */
export const ARCTIC_PEOPLE_MAX_EMAILS = 25;

const email = z.string().trim().toLowerCase().email().max(320);

export const arcticPeopleRequestSchema = z.object({
  /** Who is looking. Arctic's server fills it from the session, never from the browser. */
  reader: email,
  emails: boundedArray(email, ARCTIC_PEOPLE_MAX_EMAILS, 1),
});

export const arcticPersonSchema = z.object({
  /** The address asked about, lower case: the key Arctic matches its attendee by. */
  email,
  contactId: codeShapedId(120),
  company: z.string().max(300).nullable(),
  /** The company's id in Fennec; absent from an older Fennec, null for a person with no company. */
  companyId: codeShapedId(120).nullable().optional(),
  /**
   * Where the person stands, as Cape's lookup says it (`contactRecordSchema`): the record whose page a person
   * opens, the kind's word, the stage's label and the owner's name, in that Fennec's own words. Arctic builds the
   * link from its own Fennec origin and `kind`/`id` ({@link fennecRecordPath}), never from an address in here.
   */
  record: contactRecordSchema,
  /** The open opportunity's title while `record.kind` is `deal`; null otherwise. */
  dealTitle: z.string().max(300).nullable(),
});

export type ArcticPerson = z.infer<typeof arcticPersonSchema>;

export const arcticPeopleResponseSchema = z.object({
  people: boundedArray(arcticPersonSchema, ARCTIC_PEOPLE_MAX_EMAILS),
});

const RECORD_PATHS = { deal: "deals", lead: "leads", contact: "contacts" } as const;

/** On Fennec's origin: the page of the record a person stands on (the opportunity, the lead, else the contact). */
export function fennecRecordPath(record: { kind: keyof typeof RECORD_PATHS; id: string }): string {
  return `/${RECORD_PATHS[record.kind]}/${encodeURIComponent(record.id)}`;
}

/** The most meetings one ask names. */
export const ARCTIC_ACTION_ITEMS_MAX_MEETINGS = 10;

export const arcticActionItemsRequestSchema = z.object({
  meetingIds: boundedArray(z.string().min(1).max(120), ARCTIC_ACTION_ITEMS_MAX_MEETINGS, 1),
});

export const arcticActionItemSchema = z.object({
  text: z.string().min(1).max(1000),
  /** Who the meeting gave it to, as the notes name them; null when nobody. */
  owner: z.string().max(200).nullable(),
  /** That person's address, when the notes matched one of the invitees. */
  ownerEmail: email.nullable(),
  /** Ticked in Arctic. */
  done: z.boolean(),
  /** The day it is due (`YYYY-MM-DD`), when the meeting named one. */
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  /** On a work board already: whoever has it there finishes it there, and Arctic ticks it. Absent from an older Arctic. */
  onBoard: z.boolean().optional(),
});

export const arcticActionItemsResponseSchema = z.object({
  meetings: boundedArray(
    z.object({ meetingId: z.string().min(1).max(120), items: boundedArray(arcticActionItemSchema, 50) }),
    ARCTIC_ACTION_ITEMS_MAX_MEETINGS,
  ),
});

/**
 * Meetings booked from a record (three more doors of the same pair, each signed with its own path as the read above).
 *
 * A person in Fennec offers a meeting from a lead, a contact or an opportunity: Fennec asks Arctic for that person's
 * own booking links and puts a reference of its own on the one they pick (`?ref=`), which names the record and the
 * customer and is signed by Fennec, so Arctic carries it without reading it.
 *
 * - **The customer types nothing, and the link says nothing.** Arctic asks Fennec who a reference was made for only
 *   on its own server. The booking page is told that somebody is known, never who: a link is forwarded, and whoever
 *   opens it must not learn a name or an address from it. The invitation goes to the address Fennec holds.
 * - **Fennec hears the booking as it stands**: when it is made, moved or cancelled, the same message with the latest
 *   facts, so a repeat or a late one changes nothing (`changedAt`).
 */

/** The query parameter a booking link carries its reference in. */
export const BOOKING_LINK_REF_PARAM = "ref";
/** What Fennec's own references start with: another product's reference is never asked about here. */
export const FENNEC_BOOKING_REF_PREFIX = "fnc.";
/** Of those, one for somebody who has just answered a form (`response-booking.ts`): their lead is on its way to Fennec. */
export const FENNEC_RESPONSE_REF_PREFIX = "fnc.r.";
const bookingRef = z.string().regex(/^[A-Za-z0-9._~-]{1,200}$/);

export const arcticBookingLinksRequestSchema = z.object({
  /** The person offering the meeting, from Fennec's session, never from the browser. */
  email,
});

export const ARCTIC_BOOKING_LINKS_MAX = 20;

export const arcticBookingLinksResponseSchema = z.object({
  /**
   * Whether anybody could book with this person now: `ready`; `calendar`, their own calendar is not connected for
   * booking yet; `server`, this server has no calendar service to connect.
   */
  state: z.enum(["ready", "calendar", "server"]),
  /** Their live links, oldest first. */
  links: boundedArray(z.object({ url: z.string().url().max(2000), title: z.string().min(1).max(200), durationMin: z.number().int().min(1).max(1440) }), ARCTIC_BOOKING_LINKS_MAX),
});
export type ArcticBookingLinks = z.infer<typeof arcticBookingLinksResponseSchema>;

export const fennecBookingGuestRequestSchema = z.object({ ref: bookingRef });
export const fennecBookingGuestResponseSchema = z.object({
  /** Null: not a reference Fennec made, or the person is gone or has no address. The page then asks, as for anybody. */
  guest: z.object({ name: z.string().trim().min(1).max(120), email }).nullable(),
});
export type FennecBookingGuest = NonNullable<z.infer<typeof fennecBookingGuestResponseSchema>["guest"]>;

export const fennecBookingSchema = z.object({
  id: codeShapedId(120),
  status: z.enum(["booked", "cancelled"]),
  title: z.string().min(1).max(200),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  host: z.object({ email, name: z.string().max(200).nullable() }),
  guest: z.object({ email, name: z.string().min(1).max(200) }),
  note: z.string().max(2000).nullable(),
  cancelledBy: z.enum(["guest", "host"]).nullable(),
  /** The reference the link carried, whoever made it. */
  ref: bookingRef.nullable(),
  /**
   * The host shares their meetings with the company. Fennec is read by the whole team, so a booking made through any
   * other link than one from a record is filed only when this is true.
   */
  shared: z.boolean(),
  /** When this last changed in Arctic. An older message never overwrites a newer one. */
  changedAt: z.string().datetime(),
});
export type FennecBooking = z.infer<typeof fennecBookingSchema>;

/** `filed` false: nobody in Fennec booked it, and nothing was kept. */
export const fennecBookingResponseSchema = z.object({ filed: z.boolean() });

/** On Arctic's origin: the page that opens a booked meeting, for whoever may. */
export function arcticBookingPath(bookingId: string): string {
  return `/booking/${encodeURIComponent(bookingId)}`;
}
/** On Arctic's origin: a person's Booking page, with the new link form open. */
export const ARCTIC_NEW_BOOKING_LINK_PATH = "/?view=booking&new=1";
/** On Arctic's origin: a person's Booking page. */
export const ARCTIC_BOOKING_PAGE_PATH = "/?view=booking";

/*
 * People's calendar events with somebody Fennec knows, read from the calendars Arctic already follows, so Fennec reads
 * no Google or Microsoft calendar itself. Asked for people who connected their calendar in Fennec, never for others.
 */

/** The most addresses one ask names (a call takes 256 KB); a longer book is asked in pieces. */
export const CALENDAR_WITH_MAX_PEOPLE = 3_000;
export const CALENDAR_WITH_MAX_READERS = 200;
export const CALENDAR_WITH_MAX_KNOWN = 50;
export const CALENDAR_WITH_MAX_EVENTS = 5_000;

/** As a calendar or a contact book has it: one odd address must not refuse a whole ask. */
const looseEmail = z.string().trim().toLowerCase().min(1).max(320);
/** Google's event id, or `ms:` and the iCalendar UID of an Outlook event: the same in every mailbox that has the event. */
const eventKey = z.string().min(1).max(1_100);
const instant = z.iso.datetime({ offset: true });

export const calendarWithRequestSchema = z.object({
  /** Whose calendars. */
  readers: boundedArray(looseEmail, CALENDAR_WITH_MAX_READERS, 1),
  from: instant,
  to: instant,
  /** Only events with one of these on them, as a guest or the organizer. */
  people: boundedArray(looseEmail, CALENDAR_WITH_MAX_PEOPLE),
  /** Events Fennec already has, each from the calendar of `reader`: which of them are gone is answered. */
  known: boundedArray(z.object({ key: eventKey, reader: looseEmail }), CALENDAR_WITH_MAX_KNOWN),
});
export type CalendarWithRequest = z.infer<typeof calendarWithRequestSchema>;

const calendarPerson = z.object({
  email: looseEmail,
  name: z.string().nullable(),
  response: z.enum(["accepted", "declined", "tentative", "needsAction"]).nullable(),
});
export const calendarWithEventSchema = z.object({
  key: eventKey,
  /** Whose calendars have it. */
  readers: boundedArray(looseEmail, CALENDAR_WITH_MAX_READERS, 1),
  title: z.string(),
  /** UTC ISO, or a date alone when all-day (its end is then the day after the last). */
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  location: z.string().nullable(),
  meetingUrl: z.string().nullable(),
  /** The event in Google Calendar or Outlook. */
  href: z.string().nullable(),
  createdAt: z.string().nullable(),
  organizer: calendarPerson.nullable(),
  attendees: z.array(calendarPerson),
});
export type CalendarWithEvent = z.infer<typeof calendarWithEventSchema>;

export const calendarWithResponseSchema = z.object({
  /**
   * Each person asked about. `ready`: their calendar is followed and was read within the hour, and `account` at
   * `provider` is the mailbox it is. Anything else, and nothing here speaks for them: not that an event is there, nor that it is gone.
   */
  readers: z.array(z.object({ email: looseEmail, state: z.enum(["ready", "none"]), provider: z.enum(["google", "microsoft"]).nullable(), account: looseEmail.nullable(), wanted: z.boolean().optional() })),
  /**
   * The Google and Microsoft apps Arctic signs people in with. A connection works only under the app it was made with,
   * so Fennec copies one (`calendar.copy`) only for a reader who is `wanted`, and only where the two apps use the same.
   */
  clients: z.object({ google: z.string().nullable(), microsoft: z.string().nullable() }).optional(),
  /** Each event once, as the calendar that changed last has it. A private one is left out, and not called gone. */
  events: boundedArray(calendarWithEventSchema, CALENDAR_WITH_MAX_EVENTS),
  /** There were more than one answer carries: the latest are missing. */
  truncated: z.boolean(),
  /** Of `known`: deleted or cancelled, as the provider itself says. */
  gone: z.array(eventKey),
});
export type CalendarWith = z.infer<typeof calendarWithResponseSchema>;

/** Somebody's calendar changed: only whose. What changed is asked for with `calendar.with`. */
export const calendarChangedRequestSchema = z.object({ email: looseEmail });
/** Whether Fennec takes this person's meetings from Arctic. False: it need not be told again for a while. */
export const calendarChangedResponseSchema = z.object({ taken: z.boolean() });

/**
 * A calendar connected in Fennec, copied to Arctic so its person need not connect it again. Once each, never over a
 * connection Arctic has or had. The two apps then hold a connection of their own: ending one leaves the other.
 */
export const calendarCopyRequestSchema = z.object({
  email: looseEmail,
  provider: z.enum(["google", "microsoft"]),
  account: looseEmail,
  scopes: boundedArray(z.string().max(300), 50),
  /** The key, sealed (`sealCalendarKey`): a call is signed, and its body may cross a wire or a log in the clear. */
  sealed: z.string().min(1).max(20_000),
});
export const calendarCopyResponseSchema = z.object({ copied: z.boolean() });

const copyKeys = (secret: string) => createPurposeKeys<"calendar-copy">({ servicePrefix: "arctic-fennec", secret: () => secret });
/** The refresh token under the pair's own secret, bound to whose it is. */
export const sealCalendarKey = (secret: string, email: string, refreshToken: string): string =>
  copyKeys(secret).encryptSecret(JSON.stringify([email, refreshToken]), "calendar-copy");
/** Null for one sealed with another secret, or for somebody else. */
export function openCalendarKey(secret: string, email: string, sealed: string): string | null {
  try {
    const [whose, refreshToken] = JSON.parse(copyKeys(secret).decryptSecret(sealed, "calendar-copy")) as [string, string];
    return whose === email && refreshToken ? refreshToken : null;
  } catch {
    return null;
  }
}
