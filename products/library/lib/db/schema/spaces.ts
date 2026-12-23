import type { SpaceRight, Visibility } from "@codefox/shared/access";
import type { PersonHue } from "@/packages/brand/react/person-hues";
import { boolean, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";

/**
 * How a space came to be: made at sign-in (`personal`), made by people (`shared`), or its pages come from
 * git (`mirrored`). What it is to the organisation is its type (`space_types`).
 */
export type SpaceKind = "personal" | "shared" | "mirrored";
/**
 * The door a space came in through; `fennec` for one Fennec's events make, `suite` for a product's own,
 * made by its first filing.
 */
export type SpaceChannel = "editor" | "mcp" | "import" | "fennec" | "suite";
export type PageKind = "doc" | "artifact" | "file";
/** Who may comment on a space's pages, and who may suggest changes to them (0030). */
export type CollaborationFrom = "readers" | "editors";
/** Who is asked to review a suggestion (0030): the page's editors who watch it (else the managers), every editor, or the managers. */
export type ReviewAsks = "watchers" | "editors" | "managers";
/** Whom a template is for (0035): its own space (its editors mark it), or the whole organisation (an admin marks it). */
export type TemplateScope = "space" | "organisation";

export const spaces = pgTable("spaces", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  kind: text("kind").notNull().$type<SpaceKind>(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  visibility: text("visibility").notNull().$type<Visibility>(),
  /** A personal space's owner; NULL for every other kind. */
  ownerId: text("owner_id"),
  /** Who made it, a person or an agent; NULL when the system did (0002). */
  createdBy: text("created_by"),
  /** No default: every insert says which door it came through. */
  createdChannel: text("created_channel").notNull().$type<SpaceChannel>(),
  /** MCP writes land as versions rather than proposals. Library sets it for a space made through MCP. */
  aiWritesDirectly: boolean("ai_writes_directly").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Its type (0043); NULL only for a personal space. */
  typeId: text("type_id"),
  /** The record its type links to (a Fennec company, a Fennec deal), at most one space per record and type (0043; was `fennec_company_id`, 0004). */
  linkedRecordId: text("linked_record_id"),
  /** Its own look, a manager's: an icon from `SPACE_ICON_NAMES` or one emoji, at most one (0043). */
  icon: text("icon"),
  emoji: text("emoji"),
  /** One of `PERSON_HUES`; NULL is `hueFor(linked_record_id ?? id)` (0043). */
  hue: text("hue").$type<PersonHue>(),
  /** The space's own upload quota in MB, an admin's; NULL is the operator's default, 0 none (0015). */
  uploadQuotaMb: integer("upload_quota_mb"),
  /** Its editors may share its pages outside the organisation (by email, by link). Only managers switch it on (0021). */
  allowOutsideSharing: boolean("allow_outside_sharing").notNull().default(false),
  /** The space's colour in the graph, a manager's: 1 to 3 the graph palette's slots, 0 none, NULL by its type (0018, 0043). */
  graphColour: smallint("graph_colour"),
  /** Who may comment on its pages, its managers' choice (0030). */
  commentsFrom: text("comments_from").notNull().default("readers").$type<CollaborationFrom>(),
  /** Who may suggest changes to its docs (0030). */
  suggestionsFrom: text("suggestions_from").notNull().default("readers").$type<CollaborationFrom>(),
  /** Who is asked to review a suggestion (0030). */
  reviewAsks: text("review_asks").notNull().default("watchers").$type<ReviewAsks>(),
  /** Whether "New from template" here offers the organisation's templates beside its own, its managers' switch (0035). */
  offerOrganisationTemplates: boolean("offer_organisation_templates").notNull().default(true),
  /** Whether Ask may read its pages, its managers' switch, set on screen only (0039). */
  askReads: boolean("ask_reads").notNull().default(true),
  /** Whether its pages are embedded for hybrid search, its managers' switch, set on screen only (0052); unset is on. */
  hybridSearch: boolean("hybrid_search"),
  /** The product whose filed documents this space holds, at most one per product in an organisation (0042). */
  suiteApp: text("suite_app"),
  /** Archived (0094, lib/spaces/lifecycle.ts): out of every sidebar and list, and read only, until its managers restore it. */
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  archivedBy: text("archived_by"),
  /** Deleted (0094): gone for everyone, and its managers can bring it back for `TRASH_DAYS`. */
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: text("deleted_by"),
  /** Its pages and files were removed for good after that period (0094); the row stays for its rooms' history. */
  removedAt: timestamp("removed_at", { withTimezone: true }),
});

/** An address a space had before its managers changed it (0094, lib/spaces/slug.ts): it still opens the space. */
export const spaceSlugAliases = pgTable(
  "space_slug_aliases",
  {
    organisationId: text("organisation_id").notNull(),
    slug: text("slug").notNull(),
    spaceId: text("space_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.slug] })],
);

export const spaceMembers = pgTable(
  "space_members",
  {
    organisationId: text("organisation_id").notNull(),
    spaceId: text("space_id").notNull(),
    userId: text("user_id").notNull(),
    // One of the suite's space rights (`SPACE_RIGHTS`, packages/shared/src/access/), held to them
    // by a CHECK in 0001; never spelled here.
    spaceRight: text("space_right").notNull().$type<SpaceRight>(),
    /** NULL: a person gave it. `fennec`: it follows who owns the client or a deal with it in Fennec (0109, lib/integrations/fennec/accounts.ts). */
    via: text("via").$type<"fennec">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.userId] })],
);

export const pages = pgTable("pages", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  spaceId: text("space_id").notNull(),
  parentId: text("parent_id"),
  /** A fractional index, compared byte by byte (COLLATE "C"). */
  sortKey: text("sort_key").notNull(),
  kind: text("kind").notNull().$type<PageKind>(),
  title: text("title").notNull(),
  aliases: text("aliases").array().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  trashedAt: timestamp("trashed_at", { withTimezone: true }),
  /** Where an imported page came from, so an importer run again finds it; unique per organisation (0010). */
  importKey: text("import_key"),
  /** What the client import plan knew about a piece of client material (0010): rooms read its cut; its audience and confidential are the page's own columns since 0059. */
  clientMeta: jsonb("client_meta").$type<ClientMeta>(),
  /** Made to hold pages (New folder, an importer's folder): a folder while it has no text, even holding nothing (0017). `isFolder` decides. */
  madeAsFolder: boolean("made_as_folder").notNull().default(false),
  /** A template, and for whom (0035); NULL for an ordinary page. Its pages inside come with it when it is copied. */
  templateScope: text("template_scope").$type<TemplateScope>(),
  /** A caller's stable address for the page in its space (0047, lib/pages/keys.ts): unique among live pages, or NULL. */
  key: text("key"),
  /** What the page is marked (0059, lib/pages/classification.ts): internal, for clients, or NULL for not marked. Rooms refuse internal. */
  audience: text("audience").$type<PageAudience>(),
  /** Marked confidential (0059): rooms refuse it, as an internal page. NULL (never marked) and false are not. */
  confidential: boolean("confidential"),
  /** A file page that is another format of a doc (its PDF, its Word copy): that doc's id, or NULL (0078, lib/pages/renditions.ts). */
  renditionOf: text("rendition_of"),
});

/** Who a page is for, as its editors mark it (0059). */
export type PageAudience = "internal" | "client";

/** A client space's material, as the plan described it (0010). */
export interface ClientMeta {
  fennecDealId?: string | null;
  kind?: string | null;
  audience?: "internal" | "client";
  confidential?: boolean;
  cut?: "open" | "locked";
  /** The same document in its other format (a Markdown file and its PDF), as a page id. */
  pairedWith?: string | null;
}
