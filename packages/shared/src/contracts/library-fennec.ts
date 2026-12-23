import { boundedArray } from "../validation/bounded-array-v4.ts";
/**
 * Fennec → Library (design §8.6 and §14, phase 2): with Fennec set to keep its client documents in
 * Library, Fennec tells Library about its companies, so each client has its one client space, and moves
 * its existing documents in. One contract with two owners, imported at both ends, as Cape → Fennec is.
 * Its second half, below, is the other direction: Library's deal rooms asking about a Fennec deal and
 * telling Fennec what happened in the room.
 *
 * - **One message,** `client.file`, told apart by `type`, signed with the pair's one secret, `LIBRARY_FENNEC_SECRET`,
 *   through the suite door (`../suite/door.ts`).
 * - **The envelope's `orgId` names the Library organisation** (`org_<domain>`, `orgIdForDomain` of
 *   Fennec's first sign-in domain). Library refuses one it does not have.
 * - **`id` is the event's own,** the same on every retry of it. Library keeps the ids it has seen, so a
 *   resent company event is absorbed; a move is answered from Library's ledger of moved documents, so a
 *   resent move gets the same page back.
 * - **A document's bytes never ride in the body.** Each version is a {@link fileRefSchema} on Fennec's
 *   origin ({@link fennecDocumentFilePath}); Library fetches it with `fetchFile` (pinned to Fennec's
 *   origin, signed with the same secret, checked by hash) and Fennec answers with `verifyFileRequest`.
 * - **A confidential document moves too, and never to more readers than Fennec gives it** (phase 2,
 *   item 2, until then it stayed in Fennec). It arrives marked confidential (Library's page
 *   classification, 0059), and the move says who reads it in Fennec (`visibleTo`, Fennec's
 *   `confidential_documents_visible_to`). Library still restricts a space, not a page, so one Fennec shows
 *   its admins only goes only into a client space no one but Library's admins reads; any other is refused
 *   `space_too_wide`, and a run after the space is narrowed tries it again.
 */

import { z } from "zod/v4";
import { originFor } from "../apps/registry.ts";
import { codeShapedId, fileRefSchema } from "./events.ts";

export const LIBRARY_FENNEC_VERSION = 1 as const;

/** On Library's origin: a Fennec company's client space, where Fennec's client record links. */
export function libraryClientSpacePath(companyId: string): string {
  return `/clients/${encodeURIComponent(companyId)}`;
}

/**
 * "Open in Vulpes", wherever a product names a Fennec company (a caller in Cape, a visitor in Culpeo): that
 * company's client space, built from Library's configured origin and the id, never from a URL a peer's answer
 * carried. Null with no company id or no http(s) Library origin, and then no link is drawn.
 */
export function libraryClientSpaceUrl(companyId: string | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  if (!companyId) return null;
  const origin = originFor("library", env);
  return origin ? `${origin}${libraryClientSpacePath(companyId)}` : null;
}

/** On Fennec's origin: one document version's bytes, served to Library alone. */
export function fennecDocumentFilePath(versionId: string): string {
  return `/api/files/${encodeURIComponent(versionId)}`;
}

/** The most versions one document brings; a longer history is refused rather than cut short. */
export const LIBRARY_MOVE_MAX_VERSIONS = 200;

const envelope = {
  v: z.literal(LIBRARY_FENNEC_VERSION),
  source: z.literal("fennec"),
  /** `org_<domain>`: the Library organisation. */
  orgId: codeShapedId(120),
  /** The event's own id, the same on every retry. */
  id: codeShapedId(120),
  emittedAt: z.string().datetime(),
};

const company = z.object({
  id: codeShapedId(120),
  /** The company's name when the event was sent, not when it was queued. */
  name: z.string().trim().min(1).max(300),
  /**
   * The other names it goes by (Fennec's aliases), when the sender gives them: Library finds a space made by hand
   * under any of them before it makes one. Optional, so a sender that does not know them sends none.
   */
  aliases: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
});

export type FennecCompany = z.infer<typeof company>;

/** A company that is now a client: Library gives it its client space, or links the one made by hand. */
export const fennecCompanyCreatedSchema = z.object({ ...envelope, type: z.literal("fennec.company.created"), company });

/** A new name: the client space's label follows it, and nothing else in Library changes. */
export const fennecCompanyRenamedSchema = z.object({ ...envelope, type: z.literal("fennec.company.renamed"), company });

/** `company` was folded into `into`: its space is unlinked, with a note saying so. */
export const fennecCompanyMergedSchema = z.object({ ...envelope, type: z.literal("fennec.company.merged"), company, into: company });

/** The company is gone from Fennec: its space is unlinked, with a note saying so. */
export const fennecCompanyDeletedSchema = z.object({ ...envelope, type: z.literal("fennec.company.deleted"), company });

const person = z.object({
  /** How Library credits a version: to the member with this address, else as imported under the name. */
  email: z.string().email().max(320).nullable(),
  name: z.string().max(200).nullable(),
});

export type FennecPerson = z.infer<typeof person>;

const movedVersion = z.object({
  version: z.number().int().min(1),
  /** When the version was made in Fennec: Library keeps it as the version's time. */
  createdAt: z.string().datetime(),
  author: person.nullable(),
  note: z.string().max(2000).nullable(),
  file: fileRefSchema,
});

export type FennecMovedVersion = z.infer<typeof movedVersion>;

/**
 * One document and every version of it, oldest first, to become one file page in the company's client
 * space with its versions in the same order. Library answers with {@link libraryMoveAnswerSchema}.
 */
export const fennecDocumentMoveSchema = z.object({
  ...envelope,
  type: z.literal("fennec.document.move"),
  company,
  document: z.object({
    id: codeShapedId(120),
    title: z.string().trim().min(1).max(200),
    /** The instance's document kind, as its slug. */
    kind: z.string().min(1).max(80),
    audience: z.enum(["internal", "client"]),
    /** Marked confidential in Fennec: Library marks its page so (0059), and a room refuses it. */
    confidential: z.boolean(),
    /**
     * Who opens it in Fennec: every member, or admins only (a confidential document while Fennec's
     * `confidential_documents_visible_to` is `admins`). Library moves it into no space read more widely.
     * Absent (a sender from earlier) reads as admins for a confidential document.
     */
    visibleTo: z.enum(["everyone", "admins"]).optional(),
    dealId: codeShapedId(120).nullable(),
    createdAt: z.string().datetime(),
  }),
  versions: boundedArray(movedVersion, LIBRARY_MOVE_MAX_VERSIONS, 1).refine(
    (versions) => versions.every((v, i) => i === 0 || v.version > versions[i - 1]!.version),
    "versions_in_order",
  ),
  /** Who asked for the move, for Library's audit trail. */
  movedBy: person.nullable(),
});

export type FennecDocumentMove = z.infer<typeof fennecDocumentMoveSchema>;

/** The most accounts one message names, and the most people one account carries. */
export const LIBRARY_ACCOUNTS_MAX = 200;
export const LIBRARY_ACCOUNT_PEOPLE_MAX = 50;

/** An address a person signs in with, as an account's people are named. A sender leaves out one this does not take. */
export const libraryAccountEmailSchema = z.string().trim().toLowerCase().email().max(320);

/**
 * Who works on each account: the person who owns the company in Fennec, and those who own a deal with it that is not
 * lost, by the address they sign in with. Library lets them edit the company's client space while they do, where
 * everyone in the organisation can already read it; it opens no space to anyone.
 *
 * Each account is said whole, never as a change: a person who is not named any more works on it no more, and nobody
 * named means nobody does. `emittedAt` is when Fennec read them, so an older message arriving late changes nothing.
 * An older Library refuses the type (`invalid_body`), and Fennec keeps what it had to say until it is taken.
 */
export const fennecAccountPeopleSchema = z.object({
  ...envelope,
  type: z.literal("fennec.account.people"),
  accounts: boundedArray(z.object({ companyId: codeShapedId(120), people: boundedArray(libraryAccountEmailSchema, LIBRARY_ACCOUNT_PEOPLE_MAX) }), LIBRARY_ACCOUNTS_MAX, 1),
});

export type FennecAccountPeople = z.infer<typeof fennecAccountPeopleSchema>;

/** Library's 2xx to {@link fennecAccountPeopleSchema}. */
export const libraryAccountPeopleAnswerSchema = z.object({ outcome: z.literal("taken") });
export type LibraryAccountPeopleAnswer = z.infer<typeof libraryAccountPeopleAnswerSchema>;

/**
 * What Library holds for one client or one deal, asked as its page opens in Fennec and never kept there: the client's
 * space with its newest pages, and the rooms linked to the deal. Asked for the person looking (`viewerEmail`), and Library's own
 * access rules decide every line, so they see what Library would show them.
 */
export const fennecClientShelfSchema = z.object({
  ...envelope,
  type: z.literal("fennec.client.shelf"),
  companyId: codeShapedId(120).nullable(),
  /** The deal whose rooms are asked for; null for the client's space alone. */
  dealId: codeShapedId(120).nullable(),
  viewerEmail: z.string().trim().toLowerCase().email().max(320),
});

export type FennecClientShelf = z.infer<typeof fennecClientShelfSchema>;

/** Everything `client.file` carries. */
export const fennecToLibrarySchema = z.discriminatedUnion("type", [
  fennecCompanyCreatedSchema,
  fennecCompanyRenamedSchema,
  fennecCompanyMergedSchema,
  fennecCompanyDeletedSchema,
  fennecDocumentMoveSchema,
  fennecAccountPeopleSchema,
  fennecClientShelfSchema,
]);

export type FennecToLibrary = z.infer<typeof fennecToLibrarySchema>;
export type FennecCompanyEvent = Exclude<FennecToLibrary, FennecDocumentMove | FennecAccountPeople | FennecClientShelf>;

/** How many of the client space's pages, and of the deal's rooms, one answer lists. */
export const LIBRARY_SHELF_PAGES_MAX = 8;
export const LIBRARY_SHELF_ROOMS_MAX = 20;

/** A link to Library's own pages: only ever http(s), and the caller checks the origin before it draws one. */
const libraryUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");

/** Where a room is: not published yet, open to its people, or past the day it closes. */
export const LIBRARY_ROOM_STATES = ["draft", "published", "closed"] as const;

export const libraryClientShelfAnswerSchema = z.discriminatedUnion("state", [
  /** The person has no place in Library: said before anything else is looked at. */
  z.object({ state: z.literal("no_access") }),
  z.object({
    state: z.literal("found"),
    /** The client's space, or null when it has none or the person cannot open it: one answer for both. */
    space: z
      .object({
        name: z.string().max(300),
        url: libraryUrl,
        /** Whether they may add and change pages there. */
        edits: z.boolean(),
        /** Its newest pages, the last changed first, and how many there are in all. */
        pages: boundedArray(z.object({ id: codeShapedId(120), title: z.string().max(300), url: libraryUrl, changedAt: z.string().datetime() }), LIBRARY_SHELF_PAGES_MAX),
        total: z.number().int().min(0),
      })
      .nullable(),
    /** The deal's rooms the person may see in Library, the newest first. */
    rooms: boundedArray(
      z.object({ id: codeShapedId(120), name: z.string().max(200), url: libraryUrl, state: z.enum(LIBRARY_ROOM_STATES), /** The people it was made for, links taken back aside. */ people: z.number().int().min(0) }),
      LIBRARY_SHELF_ROOMS_MAX,
    ),
  }),
]);
export type LibraryClientShelfAnswer = z.infer<typeof libraryClientShelfAnswerSchema>;

/** What Library did with a company event. A 2xx with this body is delivered; anything else is tried again. */
export const LIBRARY_COMPANY_OUTCOMES = [
  /** A client space was made for it. */
  "created",
  /** A client space made by hand for the same company was linked to it. */
  "adopted",
  /** It already had its space. */
  "exists",
  /** Its space's label now reads the new name. */
  "renamed",
  /** Its space was unlinked and the note written. */
  "unlinked",
  /** Nothing in Library is linked to it, so there was nothing to do. */
  "ignored",
  /** This event id was seen before. */
  "duplicate",
] as const;

export const libraryCompanyAnswerSchema = z.object({ outcome: z.enum(LIBRARY_COMPANY_OUTCOMES) });
export type LibraryCompanyAnswer = z.infer<typeof libraryCompanyAnswerSchema>;

/**
 * Why Library will not take a document. Fennec records it on the document. Most are final, since sending
 * the same files again gets the same answer; the ones a person's change in Library lifts are
 * {@link LIBRARY_MOVE_RETRYABLE}. A failure that might pass (Fennec or Library unreachable) is never a
 * refusal: it is a non-2xx answer, and Fennec tries again later.
 */
export const LIBRARY_MOVE_REFUSALS = [
  /** A version's bytes did not hash to its reference: that document stops, nothing of it is written. */
  "hash_mismatch",
  /** A version is over what Library takes for a file. */
  "too_large",
  /** Fennec said a version's file is not there, or is not one it may hand over. */
  "not_found",
  "not_exportable",
  /** The client space it belongs in is one Library will not write into (made by hand, narrowed). */
  "space_unavailable",
  /** It is confidential and Fennec shows it to admins only, but its client space is read more widely. */
  "space_too_wide",
] as const;

export type LibraryMoveRefusal = (typeof LIBRARY_MOVE_REFUSALS)[number];

/**
 * The refusals a person lifts in Library (a space type linked, a space chosen or narrowed): Fennec moves
 * such a document again the next time the move is run. Every other refusal is final for that document.
 */
export const LIBRARY_MOVE_RETRYABLE: readonly LibraryMoveRefusal[] = ["space_unavailable", "space_too_wide"];

export const libraryMoveAnswerSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("moved"),
    pageId: codeShapedId(120),
    /** The file page on Library's origin, which Fennec shows the moved document as. */
    url: z.string().url().max(2000),
    /** How many versions the page has from Fennec. */
    versions: z.number().int().min(0),
  }),
  z.object({
    status: z.literal("refused"),
    code: z.enum(LIBRARY_MOVE_REFUSALS),
    /** One sentence for the admin who asked for the move. */
    message: z.string().max(500),
  }),
]);

export type LibraryMoveAnswer = z.infer<typeof libraryMoveAnswerSchema>;

/** Library's refusals of the request itself, as `{ error: <code> }`: a code, never prose. */
export const LIBRARY_FENNEC_ERRORS = [
  "not_configured",
  "bad_timestamp",
  "stale_request",
  "bad_signature",
  "invalid_body",
  "unknown_org",
  "no_manager",
  /** A version's file could not be fetched from Fennec just now (unreachable, or it refused the request): try again later. */
  "fetch_failed",
] as const;

export type LibraryFennecError = (typeof LIBRARY_FENNEC_ERRORS)[number];

const stamp = (orgId: string, id: string, emittedAt: Date) => ({
  v: LIBRARY_FENNEC_VERSION,
  source: "fennec" as const,
  orgId,
  id,
  emittedAt: emittedAt.toISOString(),
});

export function buildFennecCompanyEvent(input: {
  type: "fennec.company.created" | "fennec.company.renamed" | "fennec.company.deleted";
  orgId: string;
  id: string;
  company: FennecCompany;
  emittedAt?: Date;
}): FennecCompanyEvent {
  return fennecToLibrarySchema.parse({
    ...stamp(input.orgId, input.id, input.emittedAt ?? new Date()),
    type: input.type,
    company: input.company,
  }) as FennecCompanyEvent;
}

export function buildFennecCompanyMerged(input: { orgId: string; id: string; company: FennecCompany; into: FennecCompany; emittedAt?: Date }): FennecCompanyEvent {
  return fennecCompanyMergedSchema.parse({
    ...stamp(input.orgId, input.id, input.emittedAt ?? new Date()),
    type: "fennec.company.merged",
    company: input.company,
    into: input.into,
  });
}

export function buildFennecDocumentMove(input: {
  orgId: string;
  id: string;
  company: FennecCompany;
  document: FennecDocumentMove["document"];
  versions: FennecMovedVersion[];
  movedBy: FennecPerson | null;
  emittedAt?: Date;
}): FennecDocumentMove {
  return fennecDocumentMoveSchema.parse({
    ...stamp(input.orgId, input.id, input.emittedAt ?? new Date()),
    type: "fennec.document.move",
    company: input.company,
    document: input.document,
    versions: input.versions,
    movedBy: input.movedBy,
  });
}

export function buildFennecAccountPeople(input: { orgId: string; id: string; accounts: FennecAccountPeople["accounts"]; emittedAt: Date }): FennecAccountPeople {
  return fennecAccountPeopleSchema.parse({ ...stamp(input.orgId, input.id, input.emittedAt), type: "fennec.account.people", accounts: input.accounts });
}

export function buildFennecClientShelf(input: { orgId: string; id: string; companyId: string | null; dealId: string | null; viewerEmail: string }): FennecClientShelf {
  return fennecClientShelfSchema.parse({ ...stamp(input.orgId, input.id, new Date()), type: "fennec.client.shelf", companyId: input.companyId, dealId: input.dealId, viewerEmail: input.viewerEmail });
}

// ═════════════════════════════════════════════════════════════════════════════
// Library → Fennec: deal rooms (phase 2)
// ═════════════════════════════════════════════════════════════════════════════
//
// A Library room linked to a Fennec deal (`rooms.fennec_deal_id`) asks Fennec about the deal and tells it
// what happened in the room, with the same pair secret, signed the same way, in the other direction.
//
// - **Lookups, answered in the request** (`room.lookup`): the deal's facts (its
//   company, its contacts as suggested invitees, its owner, the paper kinds its pipeline lists), the state
//   of the deal's own document of one kind, the company's brand kit, and the outsider-delivery decision
//   (./outsider-delivery.ts) for the signing link. Fennec decides the document's state "however it was
//   recorded": a completed paper of that kind, or a live `<kind>_signed` milestone where the deal's
//   pipeline lists that step; a voided paper or a voided milestone is not signed.
// - **Events, stored and processed by Fennec's worker** (`room.tell`): a visit
//   (one timeline entry per visit, updated in place, worded as the old data room's note), a question (a
//   task, due today on Fennec's business clock), and a version published to a room (recorded on the deal
//   only while Fennec keeps its own documents). `id` is the event's own, the same on every retry, and
//   Fennec takes each id once.
// - **The words are rendered here, once:** {@link renderRoomVisitNote} and {@link renderRoomQuestionTask},
//   ported line for line from the old room's `noteBody` and its question task
//   (`tools/data-room/lib/app.mjs` on `sales/data-room`), so the founder reads the same lines in Fennec as before.

/** On Library's origin: a new room for a Fennec deal, where the deal's room card links. */
export function libraryNewRoomPath(dealId: string): string {
  return `/rooms/new?fennec_deal=${encodeURIComponent(dealId)}`;
}

const fromLibrary = {
  v: z.literal(LIBRARY_FENNEC_VERSION),
  source: z.literal("library"),
  /** `org_<domain>`: the Library organisation, which Fennec checks is its own. */
  orgId: codeShapedId(120),
  /** The message's own id, the same on every retry. */
  id: codeShapedId(160),
  emittedAt: z.string().datetime(),
};

/** A paper kind's key, as Fennec lists it on a pipeline (`nda`). */
const kindKey = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/, "kind_key_expected");

export const libraryDealReadSchema = z.object({ ...fromLibrary, type: z.literal("library.deal.read"), dealId: codeShapedId(120) });

export const libraryDealDocumentReadSchema = z.object({
  ...fromLibrary,
  type: z.literal("library.deal-document.read"),
  dealId: codeShapedId(120),
  kind: kindKey,
});

export const libraryBrandKitReadSchema = z.object({ ...fromLibrary, type: z.literal("library.company.brand-kit"), companyId: codeShapedId(120) });

/**
 * The outsider-delivery decision. `delivery` is read by Fennec with `parseOutsiderDeliveryRequest`, so a
 * request it cannot read is answered with a deny rather than refused.
 */
export const libraryOutsiderDeliverySchema = z.object({ ...fromLibrary, type: z.literal("library.outsider.delivery"), delivery: z.unknown() });

/** The most addresses one placement asks about: Arctic's own cap on a meeting's attendees. */
export const LIBRARY_PLACE_MAX_EMAILS = 100;
/** The most companies one placement answers with. */
export const LIBRARY_PLACE_MAX_COMPANIES = 20;

/**
 * Where a call belongs (Library's brain, B2): for the outside people on a call, the companies Fennec files them under
 * and each one's open deal, by Fennec's own rule for a call (`openDealForContact`). Library sends only the outside
 * addresses on a call Arctic sent it (one shared with the organisation, or, where Library's admin asked for every
 * call matched to a company, `library-arctic.ts`, any call with someone from outside on it), and Fennec answers only
 * companies, never a contact: who the person is stays in Fennec.
 *
 * A phone call (H14, `library-cape.ts`) has no address: its other party is the Fennec contact Cape holds them as, so
 * the same placement takes `contactIds` too, answered by the same rule. Absent is none, and Library sends the field
 * only when it names one, so an Arctic call's message is what it was. An older Fennec refuses a message with no
 * address, which Library reads as Fennec not answering, and asks again.
 */
export const libraryContactsPlaceSchema = z
  .object({
    ...fromLibrary,
    type: z.literal("library.contacts.place"),
    emails: boundedArray(z.string().email().max(320), LIBRARY_PLACE_MAX_EMAILS),
    contactIds: boundedArray(codeShapedId(120), LIBRARY_PLACE_MAX_EMAILS).optional(),
  })
  .refine((v) => v.emails.length + (v.contactIds?.length ?? 0) > 0, { message: "nobody_to_place", path: ["emails"] });

/** The most companies one ask for meetings coming up names: every client space an install keeps, in pages of this. */
export const LIBRARY_UPCOMING_MAX_COMPANIES = 500;
/** The most meetings one answer carries. */
export const LIBRARY_UPCOMING_MAX_MEETINGS = 200;
/** The longest window one ask covers. */
export const LIBRARY_UPCOMING_MAX_WINDOW_MS = 7 * 24 * 60 * 60_000;

/**
 * The meetings coming up with these companies' people (Library's brain, B4: a briefing before a meeting), from the
 * meetings Fennec already keeps on its contacts' timelines from its people's synced calendars, starting inside
 * `[from, to)`. Library names only companies its client spaces are linked to. An old Fennec refuses the type, which
 * Library reads as "no meetings known".
 */
export const libraryMeetingsUpcomingSchema = z
  .object({
    ...fromLibrary,
    type: z.literal("library.meetings.upcoming"),
    companyIds: boundedArray(codeShapedId(120), LIBRARY_UPCOMING_MAX_COMPANIES, 1),
    from: z.string().datetime(),
    to: z.string().datetime(),
  })
  .refine((v) => Date.parse(v.to) > Date.parse(v.from) && Date.parse(v.to) - Date.parse(v.from) <= LIBRARY_UPCOMING_MAX_WINDOW_MS, { message: "window_expected", path: ["to"] });

export const libraryLookupSchema = z.discriminatedUnion("type", [
  libraryDealReadSchema,
  libraryDealDocumentReadSchema,
  libraryBrandKitReadSchema,
  libraryOutsiderDeliverySchema,
  libraryContactsPlaceSchema,
  libraryMeetingsUpcomingSchema,
]);

export type LibraryLookup = z.infer<typeof libraryLookupSchema>;
export type LibraryLookupType = LibraryLookup["type"];

const named = z.object({ name: z.string().max(200), email: z.string().email().max(320).nullable() });

/** A deal as a room needs it. Its paper kinds say, each, whether the pipeline lists the kind's signed step. */
export const fennecDealSchema = z.object({
  id: codeShapedId(120),
  title: z.string().max(300),
  status: z.enum(["open", "won", "lost"]),
  stage: z.string().max(200).nullable(),
  /**
   * When it entered the won stage it is in, while `status` is `won` (Fennec's `won_at`); null otherwise. Optional
   * (Library's brain, H12): a Fennec from before it sends none, and a Library before it reads past it.
   */
  wonAt: z.string().datetime().nullable().optional(),
  /** The deal's page in Fennec. */
  url: z.string().url().max(2000),
  company: z.object({ id: codeShapedId(120), name: z.string().max(300) }).nullable(),
  owner: named.nullable(),
  /** Its people, the main contact first: a new room's suggested invitees. */
  contacts: boundedArray(
    z.object({ id: codeShapedId(120), name: z.string().max(200), email: z.string().email().max(320).nullable(), title: z.string().max(200).nullable(), primary: z.boolean() }),
    100,
  ),
  /** The paper kinds its pipeline lists, in order. */
  documents: boundedArray(z.object({ kind: kindKey, label: z.string().max(120), signedStep: z.string().max(120), signedStepListed: z.boolean() }), 50),
});

export type FennecDeal = z.infer<typeof fennecDealSchema>;

/** Fennec's answer to {@link libraryContactsPlaceSchema}: no company for an address it does not know. */
export const fennecPlacementAnswerSchema = z.object({
  companies: boundedArray(
    z.object({
      id: codeShapedId(120),
      name: z.string().max(300),
      /** The open deal a call with these people goes on; null when they have none. */
      deal: z.object({ id: codeShapedId(120), title: z.string().max(300), stage: z.string().max(200).nullable() }).nullable(),
    }),
    LIBRARY_PLACE_MAX_COMPANIES,
  ),
});
export type FennecPlacementAnswer = z.infer<typeof fennecPlacementAnswerSchema>;

/**
 * Fennec's answer to {@link libraryMeetingsUpcomingSchema}: one entry per meeting and company, soonest first. `id` is
 * the meeting's own, the same when it is moved; `people` are the addresses of that company's people invited to it,
 * so Library can say which of a room's readers are coming, and nothing else about them.
 */
export const fennecUpcomingAnswerSchema = z.object({
  meetings: boundedArray(
    z.object({
      id: codeShapedId(120),
      companyId: codeShapedId(120),
      start: z.string().datetime(),
      end: z.string().datetime().nullable(),
      title: z.string().max(300),
      people: boundedArray(z.string().email().max(320), 50),
    }),
    LIBRARY_UPCOMING_MAX_MEETINGS,
  ),
});
export type FennecUpcomingAnswer = z.infer<typeof fennecUpcomingAnswerSchema>;

export const fennecDealAnswerSchema = z.union([z.object({ found: z.literal(false) }), z.object({ found: z.literal(true), deal: fennecDealSchema })]);
export type FennecDealAnswer = z.infer<typeof fennecDealAnswerSchema>;

/** How a deal's document was found signed: its paper completed, or its signed step marked on the deal. */
export const DEAL_DOCUMENT_SIGNED_BY = ["paper", "milestone"] as const;

export const fennecDealDocumentSchema = z.object({
  /** The kind as the deal's pipeline names it; null when the pipeline does not offer it (any more). */
  kind: z.object({ key: kindKey, label: z.string().max(120) }).nullable(),
  /** The milestone step a signature of this kind writes (`nda_signed`), and whether the pipeline lists it. */
  signedStep: z.string().max(120),
  milestoneListed: z.boolean(),
  signed: z.boolean(),
  how: z.enum(DEAL_DOCUMENT_SIGNED_BY).nullable(),
  /** When it became so, by whichever record says it. */
  at: z.string().datetime().nullable(),
  /** The paper's or the milestone's id. */
  ref: codeShapedId(120).nullable(),
  paper: z
    .object({ id: codeShapedId(120), status: z.string().max(40), sentAt: z.string().datetime().nullable(), completedAt: z.string().datetime().nullable() })
    .nullable(),
  /** Whom the paper is for: the person who signs it. */
  signatory: named.nullable(),
  /** `corsac`: the paper was confirmed in Corsac just now; `own_copy`: Fennec's own record (Corsac not set up, not reachable, or no paper). */
  checked: z.enum(["corsac", "own_copy"]),
});

export type FennecDealDocument = z.infer<typeof fennecDealDocumentSchema>;

export const fennecDealDocumentAnswerSchema = z.union([z.object({ found: z.literal(false) }), z.object({ found: z.literal(true), document: fennecDealDocumentSchema })]);
export type FennecDealDocumentAnswer = z.infer<typeof fennecDealDocumentAnswerSchema>;

/** The most a brand kit's logo may weigh as base64 (a mark is a 160 px WebP). */
export const BRAND_KIT_LOGO_MAX_BASE64 = 400_000;

export const fennecBrandKitAnswerSchema = z.union([
  z.object({ found: z.literal(false) }),
  z.object({
    found: z.literal(true),
    company: z.object({ id: codeShapedId(120), name: z.string().max(300) }),
    /** The site's own colour, `#rrggbb`. */
    accent: z.string().regex(/^#[0-9a-f]{6}$/).nullable(),
    /** An image Fennec holds itself (never a logo service's link, which may not be fetched on a server). */
    logo: z
      .object({ contentType: z.enum(["image/png", "image/jpeg", "image/webp"]), base64: z.string().max(BRAND_KIT_LOGO_MAX_BASE64).regex(/^[A-Za-z0-9+/]+=*$/), sha256: z.string().regex(/^[a-f0-9]{64}$/) })
      .nullable(),
  }),
]);

export type FennecBrandKitAnswer = z.infer<typeof fennecBrandKitAnswerSchema>;

const room = z.object({
  id: codeShapedId(120),
  name: z.string().max(200),
  /** Who the room is prepared for, as it greets them; the old room's "prospect". */
  preparedFor: z.string().max(200).nullable(),
  dealId: codeShapedId(120).nullable(),
});

const visitor = z.object({
  id: codeShapedId(120),
  name: z.string().max(200),
  email: z.string().email().max(320),
  /** The Fennec contact the invitation was made for, if it was. */
  fennecContactId: codeShapedId(120).nullable(),
});

/** One item read in a visit, as the note lists it. */
const visitItem = z.object({
  title: z.string().max(300),
  seconds: z.number().int().min(0),
  /** How far down it was read, 0 to 1. */
  depth: z.number().min(0).max(1),
  /** Its parts reached (3 s or more) of how many, or null for an item with none. */
  parts: z.object({ reached: z.number().int().min(0), of: z.number().int().min(1), unit: z.enum(["section", "page"]) }).nullable(),
  /** The titles of the parts read most, at most three, most first. */
  most: boundedArray(z.string().max(300), 3),
});

export const libraryRoomVisitSchema = z.object({
  ...fromLibrary,
  type: z.literal("library.room.visit"),
  room,
  invitee: visitor,
  visit: z.object({
    id: codeShapedId(120),
    /** The line the note carries to name the visit ("dr-…"). */
    ref: z.string().min(1).max(60),
    startedAt: z.string().datetime(),
    lastBeatAt: z.string().datetime(),
    /** Null while it is being read. */
    endedAt: z.string().datetime().nullable(),
    /** A coarse family ("Safari on iOS"), never the user agent. */
    browser: z.string().max(80),
    /** Where it started, by title. */
    firstItem: z.string().max(300),
    /** Every item read for more than no time, in the order first read. */
    items: boundedArray(visitItem, 200),
    downloads: boundedArray(z.object({ title: z.string().max(300), pdf: z.boolean() }), 200),
    questions: boundedArray(z.object({ body: z.string().max(2000), on: z.string().max(700) }), 100),
  }),
});

export type LibraryRoomVisit = z.infer<typeof libraryRoomVisitSchema>;

export const libraryRoomQuestionSchema = z.object({
  ...fromLibrary,
  type: z.literal("library.room.question"),
  room,
  invitee: visitor,
  question: z.object({
    id: codeShapedId(120),
    ref: z.string().min(1).max(80),
    body: z.string().min(1).max(2000),
    /** Where it was asked: the item, and the part when one was being read ("The deck › Pricing"). */
    on: z.string().max(700),
    askedAt: z.string().datetime(),
  }),
});

export type LibraryRoomQuestion = z.infer<typeof libraryRoomQuestionSchema>;

/** The most text a published doc brings inline; a file's bytes ride as a reference, fetched with `fetchFile`. */
export const LIBRARY_SENT_TEXT_MAX = 500_000;

export const libraryDocumentSentSchema = z.object({
  ...fromLibrary,
  type: z.literal("library.document.sent"),
  room,
  item: z.object({ id: codeShapedId(120), title: z.string().max(300) }),
  page: z.object({ id: codeShapedId(120), title: z.string().min(1).max(300), url: z.string().url().max(2000) }),
  version: z.object({
    id: codeShapedId(120),
    number: z.number().int().min(1),
    publishedAt: z.string().datetime(),
    fileName: z.string().min(1).max(300),
    content: z.union([z.object({ text: z.string().max(LIBRARY_SENT_TEXT_MAX) }).strict(), z.object({ file: fileRefSchema }).strict()]),
  }),
  /** The room's invitees it went to: live links, never a preview. */
  recipients: boundedArray(z.object({ name: z.string().max(200), email: z.string().email().max(320), fennecContactId: codeShapedId(120).nullable() }), 200),
  /** Who published it, so Fennec credits the person it knows by that address. */
  publishedBy: named.nullable(),
});

export type LibraryDocumentSent = z.infer<typeof libraryDocumentSentSchema>;

export const libraryToFennecEventSchema = z.discriminatedUnion("type", [libraryRoomVisitSchema, libraryRoomQuestionSchema, libraryDocumentSentSchema]);
export type LibraryToFennecEvent = z.infer<typeof libraryToFennecEventSchema>;

/** The key Fennec takes an event once by: its type and its own id, from the signed body. */
export const libraryEventKey = (event: Pick<LibraryToFennecEvent, "type" | "id">) => `${event.type}:${event.id}`;

const fromStamp = (orgId: string, id: string, emittedAt: Date) => ({ v: LIBRARY_FENNEC_VERSION, source: "library" as const, orgId, id, emittedAt: emittedAt.toISOString() });

type Stamp = { orgId: string; id: string; emittedAt?: Date };
/** A message of one type as its builder takes it: everything but the stamp, which the builder writes. */
type Unstamped<T> = T extends unknown ? Omit<T, "v" | "source" | "orgId" | "id" | "emittedAt"> & Stamp : never;

export function buildLibraryLookup<K extends LibraryLookupType>(input: Unstamped<Extract<LibraryLookup, { type: K }>>): Extract<LibraryLookup, { type: K }> {
  const { orgId, id, emittedAt, ...rest } = input as Stamp & Record<string, unknown>;
  return libraryLookupSchema.parse({ ...fromStamp(orgId, id, emittedAt ?? new Date()), ...rest }) as Extract<LibraryLookup, { type: K }>;
}

export function buildLibraryEvent<K extends LibraryToFennecEvent["type"]>(input: Unstamped<Extract<LibraryToFennecEvent, { type: K }>>): Extract<LibraryToFennecEvent, { type: K }> {
  const { orgId, id, emittedAt, ...rest } = input as Stamp & Record<string, unknown>;
  return libraryToFennecEventSchema.parse({ ...fromStamp(orgId, id, emittedAt ?? new Date()), ...rest }) as Extract<LibraryToFennecEvent, { type: K }>;
}

export const fmtTime = (at: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
export const fmtDay = (at: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(at);

/** Locales whose short names for a zone people use ("SAST", "AEST", "IST"), tried in turn; "GMT+2" is the last resort. */
const NAMING = ["en-GB", "en-US", "en-ZA", "en-AU", "en-IN", "en-NZ", "en-CA", "en-IE", "en-SG"];

/** The zone's short name at that moment, as people there say it. */
export function zoneName(at: Date, zone: string): string {
  let fallback: string | null = null;
  for (const locale of NAMING) {
    const name = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value;
    if (!name) continue;
    fallback ??= name;
    if (!/^(GMT|UTC)[+\-−]/.test(name)) return name;
  }
  return fallback ?? zone;
}

const span = (a: Date, b: Date, zone: string) =>
  fmtDay(a, zone) === fmtDay(b, zone)
    ? `${fmtDay(a, zone)}, ${fmtTime(a, zone)} to ${fmtTime(b, zone)} ${zoneName(b, zone)}`
    : `${fmtDay(a, zone)}, ${fmtTime(a, zone)} to ${fmtDay(b, zone)}, ${fmtTime(b, zone)} ${zoneName(b, zone)}`;

const mins = (s: number) => (s < 60 ? `${s} s` : `${Math.round(s / 60)} min`);

/** The longest a timeline entry's body is kept (the old room's `add_note` limit). */
export const ROOM_NOTE_MAX = 9_500;

/** The one timeline entry for a visit: live while it is read, a summary once it is over (the old room's `noteBody`). */
export function renderRoomVisitNote(event: Pick<LibraryRoomVisit, "room" | "invitee" | "visit">, zone: string): string {
  const { room: r, invitee, visit } = event;
  const started = new Date(visit.startedAt);
  const last = new Date(visit.lastBeatAt);
  const total = visit.items.reduce((n, i) => n + i.seconds, 0);
  const read = visit.items.filter((i) => i.seconds > 0);
  const pages = `${read.length} page${read.length === 1 ? "" : "s"}`;
  const lines: string[] = [];
  if (!visit.endedAt) {
    lines.push(`Data room · ${invitee.name} · reading now`, "");
    lines.push(`Opened the ${r.preparedFor ?? r.name} data room at ${fmtTime(started, zone)} ${zoneName(started, zone)} on ${fmtDay(started, zone)} (${visit.browser}), starting on ${visit.firstItem}. Ref ${visit.ref}.`);
    if (total) lines.push(`So far, as of ${fmtTime(last, zone)}: ${mins(total)} across ${pages}:`);
  } else {
    lines.push(`Data room · ${invitee.name} · ${mins(total)} read`, "");
    lines.push(`${span(started, last, zone)} (${visit.browser}). Ref ${visit.ref}.`);
    lines.push(total ? `Read for ${mins(total)} across ${pages}:` : "Opened the room; no reading time was recorded.");
  }
  // The same list while reading and once it is over, longest first (a stable sort keeps first-read order on a tie).
  for (const i of [...read].sort((a, b) => b.seconds - a.seconds)) {
    const of = i.parts ? `, ${i.parts.reached} of ${i.parts.of} ${i.parts.unit}s` : "";
    lines.push(`- ${i.title}: ${mins(i.seconds)}${of}, ${Math.round(i.depth * 100)}% down the page${i.most.length ? ` (most on: ${i.most.join("; ")})` : ""}`);
  }
  if (visit.downloads.length) lines.push(`Downloaded: ${visit.downloads.map((d) => d.title).join(", ")}${visit.downloads.every((d) => d.pdf) ? " (PDF)" : ""}`);
  if (visit.questions.length) {
    lines.push("", "Questions asked:");
    for (const q of visit.questions) lines.push(`- "${q.body}" (on ${q.on})`);
  }
  lines.push("", "Full activity: the data room dashboard.");
  return lines.join("\n").slice(0, ROOM_NOTE_MAX);
}

/** A question as the old room made it a task: its words, where and when it was asked, whom to reply to, due that day in `zone`. */
export function renderRoomQuestionTask(event: Pick<LibraryRoomQuestion, "invitee" | "question">, zone: string): { title: string; body: string; dueOn: string } {
  const { invitee, question } = event;
  const at = new Date(question.askedAt);
  return {
    title: `Data room question from ${invitee.name}`.slice(0, 300),
    body: [`"${question.body}"`, "", `Asked on ${question.on} at ${fmtTime(at, zone)} ${zoneName(at, zone)}, ${fmtDay(at, zone)}. Reply to ${invitee.email}.`, `Ref ${question.ref}.`].join("\n").slice(0, 4_000),
    dueOn: new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at),
  };
}
