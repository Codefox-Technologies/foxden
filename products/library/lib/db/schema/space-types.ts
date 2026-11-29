import type { Visibility } from "@codefox/shared/access";
import { boolean, integer, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";
import { bytea } from "./types";

/** How a type's spaces are drawn when they wear nothing of their own (0043): a face, an icon from Library's own set, or one emoji. */
export type SpaceTypeLook = "face" | "icon" | "emoji";
/** The words every pre-0043 reader spoke (MCP's `kind`, archives v1 to v4, git maps): a type may answer to one. */
export type LegacySpaceKind = "team" | "company" | "client";
/** What AI may do in a type's spaces (0049, ruling D3): read, suggest a change, or write (lib/spaces/types.ts). */
export type AgentReach = "read" | "suggest" | "write";
/** What a write over MCP does with known pages it names without a link (0079): nothing, say so, or link them (lib/spaces/types.ts). */
export type LinkMentions = "off" | "suggest" | "on";

/** An organisation's kind of space, an admin's to define (0043, lib/spaces/types.ts). Migration 0043 is normative. */
export const spaceTypes = pgTable("space_types", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  /** A fixed slug: the collection page's URL, MCP's `type`, a git map's `type`. Never changes. */
  key: text("key").notNull(),
  singular: text("singular").notNull(),
  plural: text("plural").notNull(),
  position: integer("position").notNull(),
  /** NULL shows every space in the sidebar; N shows that many (pinned, then recent), then "All <plural>". */
  railCap: smallint("rail_cap"),
  goLetters: boolean("go_letters").notNull().default(true),
  look: text("look").notNull().default("icon").$type<SpaceTypeLook>(),
  icon: text("icon"),
  emoji: text("emoji"),
  /** The record in another suite product each space stands for (`SPACE_LINK_TARGETS`), or NULL. */
  linkApp: text("link_app").$type<"fennec">(),
  linkRecordType: text("link_record_type").$type<"company" | "deal">(),
  holdsRooms: boolean("holds_rooms").notNull().default(true),
  outsideSharing: boolean("outside_sharing").notNull().default(true),
  /** A space's name is an outside party's (a client's): rooms and Corsac read it as who the work is for. */
  forOneParty: boolean("for_one_party").notNull().default(false),
  defaultVisibility: text("default_visibility").notNull().default("private").$type<Visibility>(),
  graphSlot: smallint("graph_slot").notNull().default(1),
  columns: text("columns").array().notNull().default([]),
  legacyKind: text("legacy_kind").$type<LegacySpaceKind>(),
  /** What AI may do in its spaces (0049): NULL for a type made before 0049, read as `suggest` (`typeOf`); a new one starts on `write`. */
  agents: text("agents").default("write").$type<AgentReach>(),
  /** The organisation template a new space of the type starts from (0062, lib/templates/starting.ts), or NULL for none. */
  startingTemplateId: text("starting_template_id"),
  /** How many days a page of its spaces may go unchanged and unreviewed before lint calls it stale (0062); NULL is 180. */
  staleAfterDays: integer("stale_after_days"),
  /** The organisation template every space of the type follows as its instructions for agents, unless it has its own (0077); NULL for none. */
  instructionsTemplateId: text("instructions_template_id"),
  /** What a write over MCP does with known pages its text names without a link (0079): off, suggest or on; NULL is `suggest`. */
  linkMentions: text("link_mentions").$type<LinkMentions>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A space's logo (0043): uploaded by a manager, or Fennec's brand kit for its linked record. */
export const spaceLogos = pgTable(
  "space_logos",
  {
    organisationId: text("organisation_id").notNull(),
    spaceId: text("space_id").notNull(),
    source: text("source").notNull().$type<"upload" | "record">(),
    bytes: bytea("bytes").notNull(),
    type: text("type").notNull().$type<"image/png" | "image/jpeg" | "image/webp">(),
    sha256: text("sha256").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.source] })],
);

/** A person's pinned spaces (0043): a capped sidebar section shows them first. */
export const spacePins = pgTable(
  "space_pins",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    spaceId: text("space_id").notNull(),
    pinnedAt: timestamp("pinned_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.spaceId] })],
);

/** `define_space_type`'s idempotency receipts (0043), as `space_receipts` are `create_space`'s. */
export const spaceTypeReceipts = pgTable(
  "space_type_receipts",
  {
    organisationId: text("organisation_id").notNull(),
    actorId: text("actor_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    typeId: text("type_id").notNull(),
    requestHash: text("request_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.actorId, t.idempotencyKey] })],
);
