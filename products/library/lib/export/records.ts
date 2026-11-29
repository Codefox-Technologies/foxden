/**
 * The archive's records (`library-export.v4`, design §5.5): every phase 2, phase 3 and phase 4 table an export
 * carries beside its pages, described once for both sides. The exporter reads each table's rows in scope and
 * writes them as `records/<name>.ndjson`, one row a line, in this order; the importer writes them back
 * in the same order, so a row's parents are always here before it.
 *
 * A line is the table's row as drizzle reads it, without `organisationId` (the importing organisation
 * is the one it lands in): timestamps as ISO strings, `bytea` (a logo) as base64, people as the archive's
 * ids (`people.json`), and every other id as it was, so links and their history keep their names.
 *
 * Each spec says, for the importer, which columns name a person (mapped to who they are here) and which
 * name another row (`refs`): a row whose required parent is not here is left out and reported, and an
 * optional one that is not here is cleared, as the database's own `ON DELETE SET NULL` would.
 *
 * Phase 3's (v3): comments, their mentions, proposals with their changes and review threads, watches, AI
 * sessions and their reverts, and, in a whole-organisation export, each person's notice settings and
 * choices and the organisation's defaults. What may not leave (§16.4) is withheld as a flagged version is
 * (`withheldTogether`): a flagged comment, a thread whose quote is flagged (its comments with it), and a
 * proposal holding a credential (its changes and review threads with it), each listed in the manifest. A
 * text thread's live positions are cleared (`drop`): they name items of the live doc's Yjs state, which no
 * archive carries, and its quote finds the passage again, as after a purge.
 *
 * Phase 4's (v4): in a whole-organisation export, Ask's switch (`ask_settings`) and each product's suite links
 * switch (`suite_settings`), the organisation's own as the brand is. A room's references (0041) are columns of its
 * items and a visit's hash one of its items', so they ride in `room-items` and `visit-items` (an item is a page or
 * a reference, `unlessSet`), never the document itself.
 *
 * Release 2's (in v5, 0050): which versions brought outside text in (`untrusted_sources`), so a page moved to
 * another install still tells an agent its text is data. And (in v5, 0073) the versions a person recorded as sent
 * another way (`outside_sends`), so a page keeps what it signed off.
 *
 * What is never a record, on purpose: an admin's release of a file (`version_releases`: the install that
 * imports it scans the file again, and its own admin decides), verification codes (`share_codes`), visitors' sessions
 * (`share_sessions`), a room's previews (`room_previews`) and its links' sealed tokens (0044), frame tokens, rate limits (`outsider_attempts`), the job queue, anyone's inbox
 * (`notifications`) and the digests sent (`digests`), who was told of a mention in a page's text
 * (`text_mentions`: delivery bookkeeping, and an import tells nobody, lib/import/archive.ts), receipts
 * (`write_receipts`, `space_receipts`), what an AI session did to the rooms it prepared (`room_prepared_sessions`, 0068:
 * its undo, which names this install's sessions) and the people a held room was prepared for (`room_planned_people`: a
 * plan with no link, which its manager publishes before moving it), Fennec's delivery dedupe (`fennec_events_seen`) and what
 * Library last heard of a Fennec company (`fennec_companies`, read again from Fennec once paired), and
 * the Fennec pairing's settings (`fennec_settings`, an admin's to make again with the pair's secret), and Ask's
 * log (`ask_answers`: who asked what of the AI and which versions went to it, the install's record and not the
 * organisation's content; it holds no text, and an answer someone saved is a page).
 */
import { findCredentials } from "@codefox/shared/files/credentials.ts";
import { getTableColumns, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Tx } from "@/lib/db/client";
import {
  aiSessions,
  askSettings,
  brands,
  commentMentions,
  comments,
  commentThreads,
  corsacDocuments,
  dataRoomImports,
  dataRoomLedger,
  fennecDocuments,
  fennecGateDocuments,
  fennecRooms,
  gateAcceptances,
  gateAnswers,
  gateApprovals,
  gateEvents,
  gateStates,
  gateSteps,
  gateVerifications,
  invitees,
  noticeDefaultChoices,
  noticeDefaults,
  noticeSettings,
  notificationChoices,
  outsideSends,
  proposalChanges,
  proposals,
  proposalThreads,
  renders,
  roomEvents,
  roomItems,
  roomPresets,
  roomPublications,
  roomQuestions,
  roomReplies,
  rooms,
  roomSources,
  sessionRevertPages,
  sessionReverts,
  shares,
  shareViews,
  spaceWatches,
  suiteFilings,
  suiteSettings,
  versionCuts,
  versionSources,
  untrustedSources,
  visitItems,
  visitPages,
  visits,
  watches,
} from "@/lib/db/schema";
import type { FormatName, WithheldItem } from "./archive";

/** What a column of a record names: another record here, by its id (or, for two, by a pair). */
export type RefKind =
  | "page"
  | "version"
  | "space"
  | "room"
  | "item"
  | "invitee"
  | "visit"
  | "question"
  | "visit-item"
  | "step"
  | "share"
  | "data-room-import"
  | "thread"
  | "comment"
  | "proposal"
  | "revert";

export interface RecordRef {
  /** The column, or for `visit-item` the two that make its key. */
  cols: string[];
  kind: RefKind;
  /** `leave`: the row cannot be without it (a NOT NULL or cascading key). `clear`: set to null, as `ON DELETE SET NULL` would. */
  missing: "leave" | "clear";
  /** A nullable column the row still cannot be without unless this other column is set (a room item's page, unless it is a reference, 0041). */
  unlessSet?: string;
}

export interface Scope {
  organisationId: string;
  spaceIds: string[];
  /** The whole organisation, not one space: what belongs to the organisation itself is in it. */
  wholeOrg: boolean;
  /** What stays behind (`withheldTogether`): these rows, and the rows that hang from them, are not written. */
  withheld?: Withheld;
}

/** The comments, threads and proposals an export leaves behind (§16.4). */
export interface Withheld {
  threads: string[];
  comments: string[];
  proposals: string[];
}

/** A person a row names: `required` maps someone not here to the importer; `own` leaves the row out unless they are here as themselves. */
export interface PersonRef {
  col: string;
  required: boolean;
  /** The row is that person's own (a watch, their settings): never someone else's, the importer's included. */
  own?: boolean;
}

export interface RecordSpec {
  /** `records/<name>.ndjson`. */
  name: string;
  table: PgTable;
  /** Its primary key's columns, without `organisationId`. */
  key: string[];
  /** The kind other records name it by (its `key`), if any names it. */
  is?: RefKind;
  people: PersonRef[];
  /** A person named inside a JSON column, by its key there (an owner-approval step's approver); cleared when not found. */
  peopleInJson?: Array<{ col: string; key: string }>;
  refs: RecordRef[];
  /** Columns the export clears: what means something only on the install that wrote it. */
  drop?: string[];
  /** The first format that carries it (absent: v2, the first with records). */
  since?: FormatName;
  /** The rows of the organisation this scope holds; null when it holds none. */
  scope(s: Scope): SQL | null;
}

const ref = (col: string, kind: RefKind, missing: RecordRef["missing"] = "leave"): RecordRef => ({ cols: [col], kind, missing });
const person = (col: string, required = false): PersonRef => ({ col, required });
const own = (col: string): PersonRef => ({ col, required: true, own: true });

/** The scope's sets, as SQL a spec's predicate puts its column into. */
const inSpaces = (s: Scope) => sql`(SELECT unnest(${sql.param(s.spaceIds)}::text[]))`;
const inPages = (s: Scope) => sql`(SELECT id FROM pages WHERE organisation_id = ${s.organisationId} AND space_id = ANY(${sql.param(s.spaceIds)}::text[]))`;
const inRooms = (s: Scope) => sql`(SELECT id FROM rooms WHERE organisation_id = ${s.organisationId} AND space_id = ANY(${sql.param(s.spaceIds)}::text[]))`;
const inVisits = (s: Scope) => sql`(SELECT id FROM visits WHERE organisation_id = ${s.organisationId} AND room_id IN ${inRooms(s)})`;
const inShares = (s: Scope) => sql`(SELECT id FROM shares WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)})`;
const ofOrg = (s: Scope, col: unknown) => sql`${col} = ${s.organisationId}`;
const inThreads = (s: Scope) => sql`(SELECT id FROM comment_threads WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)})`;
const inProposals = (s: Scope) => sql`(SELECT id FROM proposals WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)})`;
/** Not among `ids`: what `withheldTogether` keeps back. */
const notIn = (col: unknown, ids: string[] | undefined) => (ids?.length ? sql` AND NOT (${col} = ANY(${sql.param(ids)}::text[]))` : sql``);
const V3 = "library-export.v3" as const;
const V4 = "library-export.v4" as const;
const V5 = "library-export.v5" as const;

type Cols<T extends PgTable> = T["_"]["columns"];
function spec<T extends PgTable>(name: string, table: T, rest: Omit<RecordSpec, "name" | "table" | "scope"> & { scope(s: Scope, c: Cols<T>): SQL | null }): RecordSpec {
  return { name, table, ...rest, scope: (s) => rest.scope(s, getTableColumns(table) as Cols<T>) };
}

/** In the order they are written and read: every row's parents before it. */
export const RECORDS: RecordSpec[] = [
  // The organisation's own: its brand (§10) and its room presets (§11.2), in a whole-organisation export only.
  spec("brand", brands, { key: ["organisationId"], people: [person("updatedBy")], refs: [], scope: (s, c) => (s.wholeOrg ? ofOrg(s, c.organisationId) : null) }),
  spec("room-presets", roomPresets, { key: ["kind"], people: [person("updatedBy")], refs: [ref("termsPageId", "page", "clear"), ref("termsVersionId", "version", "clear")], scope: (s, c) => (s.wholeOrg ? ofOrg(s, c.organisationId) : null) }),
  // A space's "rooms may show its pages" (open question 3).
  spec("room-sources", roomSources, {
    key: ["spaceId"],
    people: [person("enabledBy", true)],
    refs: [ref("spaceId", "space")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.spaceId} IN ${inSpaces(s)}`,
  }),
  // What a generator said a version is for (§10).
  spec("version-cuts", versionCuts, {
    key: ["versionId"],
    people: [],
    refs: [ref("versionId", "version"), ref("otherCutPageId", "page", "clear")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.versionId} IN (SELECT id FROM versions WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)})`,
  }),
  // What a version was made from (0058, save_page's made_from): a source outside the archive keeps its title and number.
  spec("version-sources", versionSources, {
    key: ["versionId", "position"],
    people: [],
    refs: [ref("versionId", "version"), ref("sourcePageId", "page", "clear"), ref("sourceVersionId", "version", "clear"), ref("sourceSpaceId", "space", "clear")],
    since: V5,
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.versionId} IN (SELECT id FROM versions WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)})`,
  }),
  // The versions saved from outside text (0050).
  spec("untrusted-sources", untrustedSources, {
    key: ["versionId"],
    since: V5,
    people: [],
    refs: [ref("versionId", "version")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.versionId} IN (SELECT id FROM versions WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)})`,
  }),
  // Render provenance (§10): what each PDF was made from. A render still queued is work, not history.
  spec("renders", renders, {
    key: ["id"],
    people: [person("requestedBy", true)],
    refs: [ref("sourcePageId", "page", "clear"), ref("sourceVersionId", "version", "clear"), ref("outputPageId", "page", "clear"), ref("outputVersionId", "version")],
    scope: (s, c) =>
      sql`${ofOrg(s, c.organisationId)} AND ${c.status} <> 'queued' AND (${c.outputPageId} IN ${inPages(s)} OR (${c.outputPageId} IS NULL AND ${c.sourcePageId} IN ${inPages(s)}))`,
  }),
  // Each Fennec document moved in, and its page (§8.6), so a move run again here moves nothing twice.
  spec("fennec-documents", fennecDocuments, {
    key: ["documentId"],
    people: [person("movedBy")],
    refs: [ref("pageId", "page")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.pageId} IN ${inPages(s)}`,
  }),
  // Each version a product filed here, and its page, so a filing sent again here files nothing twice.
  spec("suite-filings", suiteFilings, {
    key: ["source", "documentId", "version"],
    people: [],
    refs: [ref("pageId", "page")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.pageId} IN ${inPages(s)}`,
  }),
  // Shares (§8.4): a link's token and password only as their hashes, so links keep working.
  spec("shares", shares, {
    key: ["id"],
    is: "share",
    people: [person("userId"), person("createdBy", true), person("revokedBy")],
    refs: [ref("pageId", "page"), ref("versionId", "version", "clear")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.pageId} IN ${inPages(s)}`,
  }),
  spec("share-views", shareViews, {
    key: ["id"],
    people: [person("viewerId")],
    refs: [ref("shareId", "share")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.shareId} IN ${inShares(s)}`,
  }),
  // Versions a person recorded as sent another way (0073), so the page keeps what it signed off on another install.
  spec("outside-sends", outsideSends, {
    key: ["id"],
    since: V5,
    people: [person("recordedBy", true), person("withdrawnBy")],
    refs: [ref("pageId", "page"), ref("versionId", "version")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.pageId} IN ${inPages(s)}`,
  }),
  // Rooms (§11) and everything that happened in them.
  spec("rooms", rooms, {
    key: ["id"],
    is: "room",
    people: [person("ownerId", true), person("createdBy", true), person("deletedBy"), person("preparedBy", true), person("publishedBy", true)],
    refs: [ref("spaceId", "space")],
    // A link's sealed token opens only with this install's secret, and is never written out (0044).
    drop: ["joinTokenSealed"],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.spaceId} IN ${inSpaces(s)}`,
  }),
  spec("fennec-rooms", fennecRooms, { key: ["roomId"], people: [], refs: [ref("roomId", "room")], scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}` }),
  // Before the items: an item names the step it opens after (0044).
  spec("gate-steps", gateSteps, {
    key: ["id"],
    is: "step",
    people: [person("createdBy", true), person("updatedBy"), person("removedBy")],
    // An owner-approval step's approver (null: the room's owner).
    peopleInJson: [{ col: "config", key: "approverId" }],
    refs: [ref("roomId", "room")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  spec("room-items", roomItems, {
    key: ["id"],
    is: "item",
    people: [person("addedBy", true), person("removedBy")],
    refs: [ref("roomId", "room"), { ...ref("pageId", "page"), unlessSet: "refApp" }, ref("versionId", "version", "clear"), ref("lockedPageId", "page", "clear"), ref("lockedVersionId", "version", "clear"), ref("opensAfterStepId", "step", "clear")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  spec("room-publications", roomPublications, {
    key: ["id"],
    people: [person("publishedBy", true)],
    refs: [ref("roomId", "room"), ref("itemId", "item")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  spec("invitees", invitees, {
    key: ["id"],
    is: "invitee",
    people: [person("invitedBy"), person("revokedBy")],
    refs: [ref("roomId", "room")],
    drop: ["tokenSealed"],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  spec("fennec-gate-documents", fennecGateDocuments, {
    key: ["stepId"],
    people: [],
    refs: [ref("stepId", "step"), ref("roomId", "room")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  spec("corsac-documents", corsacDocuments, {
    key: ["id"],
    people: [person("createdBy")],
    refs: [ref("roomId", "room"), ref("stepId", "step"), ref("inviteeId", "invitee"), ref("signatoryInviteeId", "invitee", "clear"), ref("nominatedBy", "invitee", "clear")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  spec("visits", visits, {
    key: ["id"],
    is: "visit",
    people: [],
    refs: [ref("roomId", "room"), ref("inviteeId", "invitee")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  spec("visit-items", visitItems, {
    key: ["visitId", "itemKey"],
    is: "visit-item",
    people: [],
    refs: [ref("visitId", "visit"), ref("itemId", "item", "clear")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.visitId} IN ${inVisits(s)}`,
  }),
  spec("visit-pages", visitPages, {
    key: ["visitId", "itemKey", "part"],
    people: [],
    refs: [{ cols: ["visitId", "itemKey"], kind: "visit-item", missing: "leave" }],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.visitId} IN ${inVisits(s)}`,
  }),
  spec("room-questions", roomQuestions, {
    key: ["id"],
    is: "question",
    // Who marked it answered (0045): someone not here is the importer, as answered stays answered.
    people: [person("answeredBy", true)],
    refs: [ref("roomId", "room"), ref("inviteeId", "invitee"), ref("visitId", "visit"), ref("itemId", "item", "clear")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  // The answers to them (0045), with their questions.
  spec("room-replies", roomReplies, {
    key: ["id"],
    since: V5,
    people: [person("authorId", true)],
    refs: [ref("roomId", "room"), ref("questionId", "question")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  spec("room-events", roomEvents, {
    key: ["id"],
    people: [],
    refs: [ref("roomId", "room"), ref("inviteeId", "invitee"), ref("visitId", "visit"), ref("itemId", "item", "clear")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  // The gate (§11.4): what each person did at each step, and what a source outside Library said.
  ...([
    ["gate-states", gateStates],
    ["gate-verifications", gateVerifications],
    ["gate-answers", gateAnswers],
    ["gate-events", gateEvents],
  ] as const).map(([name, table]) =>
    spec(name, table, {
      key: ["id"],
      people: [],
      refs: [ref("roomId", "room"), ref("stepId", "step"), ref("inviteeId", "invitee")],
      scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
    }),
  ),
  spec("gate-acceptances", gateAcceptances, {
    key: ["id"],
    people: [],
    refs: [ref("roomId", "room"), ref("stepId", "step"), ref("inviteeId", "invitee"), ref("pageId", "page", "clear"), ref("versionId", "version", "clear")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  spec("gate-approvals", gateApprovals, {
    key: ["id"],
    people: [person("approverId", true), person("decidedBy")],
    refs: [ref("roomId", "room"), ref("stepId", "step"), ref("inviteeId", "invitee")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.roomId} IN ${inRooms(s)}`,
  }),
  // The old data room moved in (WS13): each old service and the ledger of every old row read.
  spec("data-room-imports", dataRoomImports, {
    key: ["source"],
    is: "data-room-import",
    people: [person("importedBy", true)],
    refs: [],
    scope: (s, c) =>
      s.wholeOrg
        ? ofOrg(s, c.organisationId)
        : sql`${ofOrg(s, c.organisationId)} AND ${c.source} IN (SELECT source FROM data_room_ledger WHERE organisation_id = ${s.organisationId} AND room_id IN ${inRooms(s)})`,
  }),
  spec("data-room-ledger", dataRoomLedger, {
    key: ["source", "oldTable", "oldKey"],
    people: [],
    refs: [ref("source", "data-room-import"), ref("roomId", "room")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${s.wholeOrg ? sql`(${c.roomId} IS NULL OR ${c.roomId} IN ${inRooms(s)})` : sql`${c.roomId} IN ${inRooms(s)}`}`,
  }),

  // ---- Phase 3 (v3): working together. ----
  // Comments (§6.8): threads, their comments and whom each mentions; a thread's live positions stay behind.
  spec("comment-threads", commentThreads, {
    key: ["id"],
    is: "thread",
    since: V3,
    people: [person("createdBy", true), person("resolvedBy", true)],
    refs: [ref("pageId", "page")],
    drop: ["anchorStart", "anchorEnd", "anchorEpoch"],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.pageId} IN ${inPages(s)}${notIn(c.id, s.withheld?.threads)}`,
  }),
  spec("comments", comments, {
    key: ["id"],
    is: "comment",
    since: V3,
    people: [person("authorId", true)],
    refs: [ref("threadId", "thread")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.threadId} IN ${inThreads(s)}${notIn(c.threadId, s.withheld?.threads)}${notIn(c.id, s.withheld?.comments)}`,
  }),
  spec("comment-mentions", commentMentions, {
    key: ["commentId", "userId"],
    since: V3,
    people: [person("userId", true)],
    refs: [ref("commentId", "comment")],
    scope: (s, c) =>
      sql`${ofOrg(s, c.organisationId)} AND ${c.commentId} IN (SELECT id FROM comments WHERE organisation_id = ${s.organisationId} AND thread_id IN ${inThreads(s)}${notIn(sql`thread_id`, s.withheld?.threads)})${notIn(c.commentId, s.withheld?.comments)}`,
  }),
  // Proposals (§6.7): the suggestion, its changes as decided, and its review threads.
  spec("proposals", proposals, {
    key: ["id"],
    is: "proposal",
    since: V3,
    people: [person("proposerId", true), person("decidedBy", true)],
    refs: [ref("pageId", "page")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.pageId} IN ${inPages(s)}${notIn(c.id, s.withheld?.proposals)}`,
  }),
  spec("proposal-changes", proposalChanges, {
    key: ["proposalId", "number"],
    since: V3,
    people: [person("decidedBy", true)],
    refs: [ref("proposalId", "proposal")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.proposalId} IN ${inProposals(s)}${notIn(c.proposalId, s.withheld?.proposals)}`,
  }),
  spec("proposal-threads", proposalThreads, {
    key: ["threadId"],
    since: V3,
    people: [],
    refs: [ref("threadId", "thread"), ref("proposalId", "proposal")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.proposalId} IN ${inProposals(s)}${notIn(c.proposalId, s.withheld?.proposals)}${notIn(c.threadId, s.withheld?.threads)}`,
  }),
  // Watching (§9): each person's own, on the pages and spaces in the archive.
  spec("watches", watches, {
    key: ["userId", "pageId"],
    since: V3,
    people: [own("userId")],
    refs: [ref("pageId", "page")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.pageId} IN ${inPages(s)}`,
  }),
  spec("space-watches", spaceWatches, {
    key: ["userId", "spaceId"],
    since: V3,
    people: [own("userId")],
    refs: [ref("spaceId", "space")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.spaceId} IN ${inSpaces(s)}`,
  }),
  // AI sessions (§6.4, §8.3): the sessions what is in the archive names, and their reverts. A revert's
  // `afterPageId` is only how far it got: one naming a page not here starts again, skipping what it did.
  spec("ai-sessions", aiSessions, {
    key: ["id"],
    since: V3,
    people: [person("userId", true)],
    refs: [],
    scope: (s, c) =>
      s.wholeOrg
        ? ofOrg(s, c.organisationId)
        : sql`${ofOrg(s, c.organisationId)} AND ${c.id} IN (
            SELECT mcp_session_id FROM versions WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)} AND mcp_session_id IS NOT NULL
            UNION SELECT mcp_session_id FROM comment_threads WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)} AND mcp_session_id IS NOT NULL
            UNION SELECT mcp_session_id FROM comments WHERE organisation_id = ${s.organisationId} AND thread_id IN ${inThreads(s)} AND mcp_session_id IS NOT NULL
            UNION SELECT mcp_session_id FROM proposals WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)} AND mcp_session_id IS NOT NULL
            UNION SELECT r.session_id FROM session_reverts r JOIN session_revert_pages p ON p.revert_id = r.id WHERE r.organisation_id = ${s.organisationId} AND p.page_id IN ${inPages(s)})`,
  }),
  spec("session-reverts", sessionReverts, {
    key: ["id"],
    is: "revert",
    since: V3,
    people: [person("byId", true)],
    refs: [ref("afterPageId", "page", "clear")],
    scope: (s, c) =>
      s.wholeOrg
        ? ofOrg(s, c.organisationId)
        : sql`${ofOrg(s, c.organisationId)} AND ${c.id} IN (SELECT revert_id FROM session_revert_pages WHERE organisation_id = ${s.organisationId} AND page_id IN ${inPages(s)})`,
  }),
  spec("session-revert-pages", sessionRevertPages, {
    key: ["revertId", "pageId"],
    since: V3,
    people: [],
    refs: [ref("revertId", "revert"), ref("pageId", "page")],
    scope: (s, c) => sql`${ofOrg(s, c.organisationId)} AND ${c.pageId} IN ${inPages(s)}`,
  }),
  // Each person's notice settings and choices, and the organisation's defaults (§9): the organisation's
  // people's and the organisation's own, so in a whole-organisation export only.
  spec("notice-settings", noticeSettings, { key: ["userId"], since: V3, people: [own("userId")], refs: [], scope: (s, c) => (s.wholeOrg ? ofOrg(s, c.organisationId) : null) }),
  spec("notification-choices", notificationChoices, { key: ["userId", "topic"], since: V3, people: [own("userId")], refs: [], scope: (s, c) => (s.wholeOrg ? ofOrg(s, c.organisationId) : null) }),
  spec("notice-defaults", noticeDefaults, { key: ["organisationId"], since: V3, people: [person("updatedBy")], refs: [], scope: (s, c) => (s.wholeOrg ? ofOrg(s, c.organisationId) : null) }),
  spec("notice-default-choices", noticeDefaultChoices, { key: ["topic"], since: V3, people: [], refs: [], scope: (s, c) => (s.wholeOrg ? ofOrg(s, c.organisationId) : null) }),

  // ---- Phase 4 (v4): Ask and the suite. ----
  // Ask on or off, and each product's links (§13.2, §7.6): an admin's switches, the organisation's own, so in a
  // whole-organisation export only. No row is the default (Ask on, links off), and an archive without one leaves it so.
  spec("ask-settings", askSettings, { key: ["organisationId"], since: V4, people: [person("updatedBy")], refs: [], scope: (s, c) => (s.wholeOrg ? ofOrg(s, c.organisationId) : null) }),
  spec("suite-settings", suiteSettings, { key: ["app"], since: V4, people: [person("updatedBy")], refs: [], scope: (s, c) => (s.wholeOrg ? ofOrg(s, c.organisationId) : null) }),
];

export const RECORD_NAMES = RECORDS.map((r) => r.name);

/**
 * What may not leave of phase 3's records (§16.4), as a flagged version may not: a flagged comment; a
 * thread whose quote is flagged, with every comment in it; and a proposal holding a credential, with its
 * changes and review threads. A proposal's own flag reads its whole text only, and a change's base side
 * is the base version's text, so a proposal that takes a key out carries it there: every change and the
 * note are scanned again here. Each is listed in the manifest (a thread on a proposal left behind goes
 * with it, unlisted; a comment in a thread left behind is the thread's).
 */
export async function withheldTogether(tx: Tx, s: Scope): Promise<{ withheld: Withheld; items: WithheldItem[] }> {
  const pagesIn = inPages(s);
  const holds = (text: string | null) => !!text && findCredentials(text).length > 0;
  const proposalRows = (await tx.execute(sql`
    SELECT id, page_id AS "pageId", credential_flagged AS flagged, note FROM proposals
     WHERE organisation_id = ${s.organisationId} AND page_id IN ${pagesIn} ORDER BY id`)) as unknown as Array<{ id: string; pageId: string; flagged: boolean; note: string | null }>;
  const held = new Set(proposalRows.filter((p) => p.flagged || holds(p.note)).map((p) => p.id));
  // The changes' texts a batch at a time: a whole organisation's suggestions need not fit in memory.
  let after = { proposalId: "", number: 0 };
  for (;;) {
    const rows = (await tx.execute(sql`
      SELECT c.proposal_id AS "proposalId", c.number, c.base_markdown AS base, c.proposed_markdown AS proposed
        FROM proposal_changes c JOIN proposals p ON p.id = c.proposal_id
       WHERE p.organisation_id = ${s.organisationId} AND p.page_id IN ${pagesIn} AND (c.proposal_id, c.number) > (${after.proposalId}, ${after.number})
       ORDER BY c.proposal_id, c.number LIMIT 500`)) as unknown as Array<{ proposalId: string; number: number; base: string | null; proposed: string | null }>;
    for (const c of rows) if (!held.has(c.proposalId) && (holds(c.base) || holds(c.proposed))) held.add(c.proposalId);
    if (rows.length < 500) break;
    after = rows[rows.length - 1]!;
  }
  const heldProposals = proposalRows.filter((p) => held.has(p.id));
  const ids = heldProposals.map((p) => p.id);
  const threadRows = (await tx.execute(sql`
    SELECT t.id, t.page_id AS "pageId", t.credential_flagged AS flagged, pt.proposal_id AS "proposalId"
      FROM comment_threads t LEFT JOIN proposal_threads pt ON pt.thread_id = t.id
     WHERE t.organisation_id = ${s.organisationId} AND t.page_id IN ${pagesIn}
       AND (t.credential_flagged OR pt.proposal_id = ANY(${sql.param(ids)}::text[]))
     ORDER BY t.id`)) as unknown as Array<{ id: string; pageId: string; flagged: boolean; proposalId: string | null }>;
  const threads = threadRows.map((t) => t.id);
  const commentRows = (await tx.execute(sql`
    SELECT c.id, t.page_id AS "pageId" FROM comments c JOIN comment_threads t ON t.id = c.thread_id
     WHERE c.organisation_id = ${s.organisationId} AND t.page_id IN ${pagesIn} AND c.credential_flagged
       AND NOT (c.thread_id = ANY(${sql.param(threads)}::text[]))
     ORDER BY c.id`)) as unknown as Array<{ id: string; pageId: string }>;
  const item = (pageId: string, at: Pick<WithheldItem, "comment" | "thread" | "proposal">): WithheldItem => ({ pageId, versionId: null, number: null, ...at, reason: "credential-flagged", detail: null });
  return {
    withheld: { threads, comments: commentRows.map((c) => c.id), proposals: ids },
    items: [
      ...heldProposals.map((p) => item(p.pageId, { proposal: p.id })),
      ...threadRows.filter((t) => !t.proposalId || !ids.includes(t.proposalId)).map((t) => item(t.pageId, { thread: t.id })),
      ...commentRows.map((c) => item(c.pageId, { comment: c.id })),
    ],
  };
}

/** The columns that are timestamps and bytes, which JSON carries as ISO strings and base64. */
function codec(table: PgTable): { dates: string[]; bytes: string[] } {
  const cols = Object.entries(getTableColumns(table));
  return {
    dates: cols.filter(([, c]) => c.columnType === "PgTimestamp").map(([k]) => k),
    bytes: cols.filter(([, c]) => c.columnType === "PgCustomColumn").map(([k]) => k),
  };
}

/** A row as its archive line: no organisation, timestamps and bytes as text. */
export function encodeRecord(spec: RecordSpec, row: Record<string, unknown>): Record<string, unknown> {
  const { dates, bytes } = codec(spec.table);
  const { organisationId: _, ...rest } = row;
  for (const k of dates) if (rest[k] instanceof Date) rest[k] = (rest[k] as Date).toISOString();
  for (const k of bytes) if (Buffer.isBuffer(rest[k])) rest[k] = (rest[k] as Buffer).toString("base64");
  return rest;
}

/** An archive line as the row it was, for the organisation it lands in. */
export function decodeRecord(spec: RecordSpec, line: Record<string, unknown>, organisationId: string): Record<string, unknown> {
  const { dates, bytes } = codec(spec.table);
  const row: Record<string, unknown> = { ...line, organisationId };
  for (const k of dates) if (typeof row[k] === "string") row[k] = new Date(row[k] as string);
  for (const k of bytes) if (typeof row[k] === "string") row[k] = Buffer.from(row[k] as string, "base64");
  return row;
}

/** A record's key as one string, for the kind other records name it by. */
export const keyOf = (row: Record<string, unknown>, cols: readonly string[]) => cols.map((c) => String(row[c])).join("\u0000");
