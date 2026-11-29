import { boolean, customType, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { LogoType } from "./renders";

/**
 * Rooms (design §11, 0023_rooms): a room, its items and their publications, its invitees,
 * its events, the spaces rooms may draw from, and an organisation's presets. Mirrors 0023's columns and 0044's
 * (lib/db/schema.int.test.ts holds the two together); its constraints live there only.
 */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** The four kinds every organisation is given. */
export type BuiltInRoomPreset = "deal" | "diligence" | "investor" | "custom";
/** A room's kind: one of the four, or one of its organisation's own (0098), `own-` and its id. */
export type RoomPreset = BuiltInRoomPreset | `own-${string}`;
/** Where a room's accent and logo come from: none (Library's own), set by hand, the organisation's brand, or Fennec's brand kit. */
export type LookSource = "none" | "manual" | "org" | "fennec";
/** What a room tells its owner about (0024): a first open, someone reading now, a question. */
export type AlertKind = "opened" | "reading" | "question";
/** The product a reference points into (0041). */
export type ReferenceApp = "fennec" | "corsac";
/** The outsider-delivery item a reference is asked as: a Fennec document version, or a Corsac signed document. */
export type ReferenceType = "document-version" | "signed-document";

export const roomPresets = pgTable(
  "room_presets",
  {
    organisationId: text("organisation_id").notNull(),
    kind: text("kind").notNull().$type<RoomPreset>(),
    name: text("name").notNull(),
    description: text("description"),
    verifyEveryVisit: boolean("verify_every_visit").notNull().default(false),
    downloads: boolean("downloads").notNull().default(true),
    watermark: boolean("watermark").notNull().default(false),
    print: boolean("print").notNull().default(true),
    expiryDays: integer("expiry_days"),
    retentionDays: integer("retention_days"),
    /** The organisation's own NDA for this kind (0044): the doc "opens after the NDA" uses when a room has no NDA step yet. */
    termsPageId: text("terms_page_id"),
    termsVersionId: text("terms_version_id"),
    /** When a manager stopped offering it to new rooms (0098); null is offered. */
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    /** True on the one type a new room starts from unless its maker picks another (0098), else null: `custom` when none is marked. */
    isDefault: boolean("is_default"),
    /** Where one of the organisation's own types is listed among them (0098); null for the four. */
    position: integer("position"),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.kind] })],
);

export const rooms = pgTable("rooms", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  spaceId: text("space_id").notNull(),
  name: text("name").notNull(),
  preset: text("preset").notNull().$type<RoomPreset>(),
  fennecDealId: text("fennec_deal_id"),
  ownerId: text("owner_id").notNull(),
  /** Who the room is for, as its pages say ("Prepared for Willem at Apex"); the space's name when unset. */
  preparedFor: text("prepared_for"),
  /** Whom visitors write to; the owner's address when unset. */
  contactEmail: text("contact_email"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  verifyEveryVisit: boolean("verify_every_visit").notNull().default(false),
  allowedDomains: text("allowed_domains").array().notNull().default([]),
  blockedDomains: text("blocked_domains").array().notNull().default([]),
  selfInvite: boolean("self_invite").notNull().default(false),
  /** Anyone with the room's link may open it, saying who they are; no code, no domain (0090): true, else null. Never with `selfInvite`. */
  openLink: boolean("open_link"),
  /** The most newcomers the open link lets in within an hour (0099, lib/rooms/open-link-limit.ts); null is the default, 100. */
  openJoinsHourly: integer("open_joins_hourly"),
  joinTokenHash: text("join_token_hash"),
  /** The join link's token in a secretbox (0044, lib/rooms/links.ts), so a manager can copy it again; never exported. */
  joinTokenSealed: text("join_token_sealed"),
  /** Days a visit's record is kept; null for the life of the room (§16.7). */
  retentionDays: integer("retention_days"),
  lookSource: text("look_source").notNull().$type<LookSource>().default("org"),
  accent: text("accent"),
  logo: bytea("logo"),
  logoType: text("logo_type").$type<LogoType>(),
  logoSha256: text("logo_sha256"),
  /** Which alerts it sends its owner (0024). */
  alertKinds: text("alert_kinds").array().notNull().$type<AlertKind[]>().default(["opened", "reading", "question"]),
  /** The Slack channel its alerts also go to, while the operator has set a bot token (0024). */
  slackChannel: text("slack_channel"),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  /** Deleted, softly (0044): every link answers as an unknown one; its history stays. Set with `deletedBy`. */
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: text("deleted_by"),
  /** The visitor's arrival card (0044); `{first name}` is filled in for each reader. */
  welcomeNote: text("welcome_note"),
  /** True while prepared over MCP and not yet published (0068, lib/rooms/prepare.ts), else null: it does nothing until a person publishes it. */
  held: boolean("held"),
  /** Who prepared it over MCP, and whether as a draft (they may write in its space) or a suggestion (AI only suggests there). */
  preparedBy: text("prepared_by"),
  preparedAs: text("prepared_as").$type<PreparedAs>(),
  /** On a held room, who can open it once published, as prepare_room's who_can_open asked (0092): applied and cleared by publishing, and no door while held. */
  preparedAccess: text("prepared_access").$type<"named" | "domain" | "open">(),
  /** The person who published a prepared room, and when (set together, once). */
  publishedAt: timestamp("published_at", { withTimezone: true }),
  publishedBy: text("published_by"),
  /** Keeps up with its pages (0091, lib/rooms/keeps-up.ts): each item shows its page's newest saved version that may leave, and a space or folder added whole shows the pages in it now. True, else null: off for every room until its managers switch it on. */
  keepsUp: boolean("keeps_up"),
  /** True for a room made since publishing became the one way out (0096): it answers at no link until it is published (`roomIsOut`). Null for a room from before, which answers as it always did. */
  opensOnPublish: boolean("opens_on_publish"),
  /** A custom front page made on a published room and not yet used (0096, lib/rooms/front-design.ts): no item of the room, so visitors do not get it. */
  frontDraftPageId: text("front_draft_page_id"),
});

/** How a room an MCP caller prepared waits for a person (0068): a draft where it may write, a suggestion where AI only suggests. */
export type PreparedAs = "draft" | "suggestion";

export const roomItems = pgTable("room_items", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  position: integer("position").notNull(),
  /** The open cut's page; null for a reference (0041), which is a document another product keeps. */
  pageId: text("page_id"),
  /** The open cut's pinned version; null once that version has gone. */
  versionId: text("version_id"),
  lockedPageId: text("locked_page_id"),
  lockedVersionId: text("locked_version_id"),
  gated: boolean("gated").notNull().default(false),
  /** The last gate step a gated item needs (0044); null is every live step. A step no longer live counts as null. */
  opensAfterStepId: text("opens_after_step_id"),
  isHome: boolean("is_home").notNull().default(false),
  slug: text("slug").notNull(),
  aliases: text("aliases").array().notNull().default([]),
  title: text("title").notNull(),
  summary: text("summary"),
  /** The heading it is listed under on the visitor's front page (0093, lib/rooms/front-page.ts); null is none. */
  section: text("section"),
  downloadAlias: text("download_alias"),
  downloadName: text("download_name"),
  downloads: boolean("downloads").notNull().default(true),
  watermark: boolean("watermark").notNull().default(false),
  print: boolean("print").notNull().default(true),
  addedBy: text("added_by").notNull(),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedBy: text("removed_by"),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  withdrawnWhy: text("withdrawn_why").$type<"moved" | "purged">(),
  /** A reference (0041): the product, the item it is asked as, the document's id there, Fennec's version id (Corsac has none), the SHA-256 and title it was pinned with. */
  refApp: text("ref_app").$type<ReferenceApp>(),
  refType: text("ref_type").$type<ReferenceType>(),
  refId: text("ref_id"),
  refVersionId: text("ref_version_id"),
  refSha256: text("ref_sha256"),
  refTitle: text("ref_title"),
  /** The space or folder it came in with (0091, `room_entries`); null for a page added by itself. Not a foreign key: an item whose entry is not here is an ordinary item. */
  entryId: text("entry_id"),
  /** True when a view of a room that keeps up brought it in (0096): nobody added it by hand, and `addedBy` is whoever added the space or folder it came with. */
  byKeepingUp: boolean("by_keeping_up"),
});

/**
 * A space, or a page with the pages under it, added to a room whole (0091, lib/rooms/whole.ts). While the room keeps
 * up, the entry decides which of its pages show: those in it now, in the tree's order, at its place in the room.
 */
export const roomEntries = pgTable("room_entries", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  spaceId: text("space_id").notNull(),
  /** The page whose pages it holds, itself included; null for the whole space. */
  rootPageId: text("root_page_id"),
  position: integer("position").notNull(),
  /** What a page that appears later starts with: whether it is gated, and the step it opens after. */
  gated: boolean("gated").notNull().default(false),
  opensAfterStepId: text("opens_after_step_id"),
  addedBy: text("added_by").notNull(),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedBy: text("removed_by"),
});

export const roomPublications = pgTable("room_publications", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  itemId: text("item_id").notNull(),
  action: text("action").notNull().$type<"added" | "published" | "removed">(),
  version: integer("version"),
  lockedVersion: integer("locked_version"),
  publishedBy: text("published_by").notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  /** True for the `added` publication of an item a view brought in by keeping up (0096): `publishedBy` is whoever added the space or folder, not someone who published this page. */
  byKeepingUp: boolean("by_keeping_up"),
});

export const invitees = pgTable("invitees", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  /** The link's token in a secretbox (0044, lib/rooms/links.ts), so a manager can copy it again; null for a link made before. Never exported. */
  tokenSealed: text("token_sealed"),
  legacyToken: boolean("legacy_token").notNull().default(false),
  name: text("name").notNull(),
  email: text("email").notNull(),
  company: text("company"),
  role: text("role"),
  fennecContactId: text("fennec_contact_id"),
  selfInvited: boolean("self_invited").notNull().default(false),
  /** Made by a visitor through an open link (0090): the address is as they gave it, never checked. True, else null. */
  unverified: boolean("unverified"),
  invitedBy: text("invited_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  alertedAt: timestamp("alerted_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: text("revoked_by"),
  /** When their link was last mailed, and last copied by a manager (0044). */
  sentAt: timestamp("sent_at", { withTimezone: true }),
  linkCopiedAt: timestamp("link_copied_at", { withTimezone: true }),
});

export const roomEvents = pgTable("room_events", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  inviteeId: text("invitee_id"),
  itemId: text("item_id"),
  kind: text("kind").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  /** The visit it belongs to, if any (0024): it goes when the room's retention removes the visit. */
  visitId: text("visit_id"),
});

export const roomSources = pgTable(
  "room_sources",
  {
    organisationId: text("organisation_id").notNull(),
    spaceId: text("space_id").notNull(),
    enabledBy: text("enabled_by").notNull(),
    enabledAt: timestamp("enabled_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.spaceId] })],
);

/** A room seen as one invitee sees it (0044, lib/rooms/links.ts): 30 minutes, the token's digest only, and nothing it does is recorded. */
export const roomPreviews = pgTable("room_previews", {
  tokenHash: text("token_hash").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  /** Whose view it shows; null for the room as a visitor who has just arrived sees it (0046). */
  inviteeId: text("invitee_id"),
  viewerId: text("viewer_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/** Who a held room is for (0068): people by name and address, with no link until a person publishes the room. */
export const roomPlannedPeople = pgTable("room_planned_people", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  position: integer("position").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  company: text("company"),
  role: text("role"),
  plannedBy: text("planned_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** What one AI session did to one room it prepared (0068), so reverting the session undoes it. */
export const roomPreparedSessions = pgTable(
  "room_prepared_sessions",
  {
    organisationId: text("organisation_id").notNull(),
    sessionId: text("session_id").notNull(),
    roomId: text("room_id").notNull(),
    actorId: text("actor_id").notNull(),
    madeRoom: boolean("made_room").notNull(),
    before: jsonb("before").$type<unknown>(),
    after: jsonb("after").notNull().$type<unknown>(),
    crossed: boolean("crossed").notNull().default(false),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull().defaultNow(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
    revertedAt: timestamp("reverted_at", { withTimezone: true }),
    revertedBy: text("reverted_by"),
    revertOutcome: text("revert_outcome").$type<"reverted" | "deleted">(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.sessionId, t.roomId] })],
);
