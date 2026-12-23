import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import type { PageDocument } from "@/lib/pages/document";
import { users } from "./auth";
import { forms, formSignups } from "./forms";

// Mirrors the pages migrations: change both together.

export type PageDomainState = "pending" | "ready" | "failing";
/** One of them. */
export type PageDomainServes = "pages" | "blog" | "links";
export type PageAnswer = "published" | "sent_back" | "closed";

export const pageDomains = pgTable(
  "page_domains",
  {
    id: text("id").primaryKey(),
    host: text("host").notNull(),
    state: text("state").notNull().default("pending").$type<PageDomainState>(),
    checkDetail: text("check_detail").notNull().default(""),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    lastServedAt: timestamp("last_served_at", { withTimezone: true }),
    addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: text("removed_by").references(() => users.id, { onDelete: "set null" }),
    serves: text("serves").notNull().default("pages").$type<PageDomainServes>(),
    /** Null, the not-found card. */
    frontDoorLinkId: text("front_door_link_id").references((): AnyPgColumn => shortLinks.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("page_domains_host_key").on(t.host).where(sql`removed_at IS NULL`)],
);

export const pages = pgTable(
  "pages",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    domainId: text("domain_id").references(() => pageDomains.id),
    isHome: boolean("is_home").notNull().default(false),
    draft: jsonb("draft").$type<PageDocument>().notNull(),
    draftUpdatedAt: timestamp("draft_updated_at", { withTimezone: true }).notNull().defaultNow(),
    draftUpdatedBy: text("draft_updated_by").references(() => users.id, { onDelete: "set null" }),
    // One of the page's own (the migration's composite key).
    liveVersionId: text("live_version_id"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: text("published_by").references(() => users.id, { onDelete: "set null" }),
    unpublishedAt: timestamp("unpublished_at", { withTimezone: true }),
    unpublishedBy: text("unpublished_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
    /** Two letters. */
    language: text("language").notNull().default("en"),
    /** Null for a base. One translation per language in a group. */
    translationOf: text("translation_of").references((): AnyPgColumn => pages.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex("pages_translation_language_key").on(t.translationOf, t.language).where(sql`translation_of IS NOT NULL`),
    uniqueIndex("pages_home_key").on(t.domainId).where(sql`is_home AND archived_at IS NULL`),
    index("pages_list_idx").on(t.updatedAt.desc(), t.id.desc()),
    index("pages_domain_idx").on(t.domainId).where(sql`domain_id IS NOT NULL`),
  ],
);

/** Never changed once made. */
export const pageVersions = pgTable(
  "page_versions",
  {
    id: text("id").primaryKey(),
    pageId: text("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    document: jsonb("document").$type<PageDocument>().notNull(),
    formIds: text("form_ids").array().notNull().default(sql`'{}'::text[]`),
    /** Its browser title and link card when the document names none. */
    name: text("name").notNull(),
    madeBy: text("made_by").references(() => users.id, { onDelete: "set null" }),
    madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    answer: text("answer").$type<PageAnswer>(),
    answeredBy: text("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answerNote: text("answer_note"),
  },
  (t) => [
    unique("page_versions_number_key").on(t.pageId, t.number),
    unique("page_versions_id_page_key").on(t.id, t.pageId),
    uniqueIndex("page_versions_open_ask_key").on(t.pageId).where(sql`asked_at IS NOT NULL AND answered_at IS NULL`),
    index("page_versions_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL AND answered_at IS NULL`),
  ],
);


export const pageSignups = pgTable(
  "page_signups",
  {
    signupId: text("signup_id")
      .primaryKey()
      .references(() => formSignups.id, { onDelete: "cascade" }),
    pageId: text("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Null when none. */
    variantId: text("variant_id").references((): AnyPgColumn => pageTestVariants.id, { onDelete: "set null" }),
  },
  (t) => [index("page_signups_page_idx").on(t.pageId, t.createdAt), index("page_signups_variant_idx").on(t.variantId).where(sql`variant_id IS NOT NULL`)],
);

/** Nothing about any visitor. */
export const pageVisits = pgTable(
  "page_visits",
  {
    pageId: text("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    source: text("source").notNull(),
    views: integer("views").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.day, t.source] }), index("page_visits_day_idx").on(t.day)],
);

export type ShortLinkState = "live" | "waiting" | "off";

export const shortLinks = pgTable(
  "short_links",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull().unique("short_links_code_key"),
    name: text("name").notNull(),
    destination: text("destination"),
    pageId: text("page_id").references(() => pages.id, { onDelete: "restrict" }),
    /** Where it is shown, copied and printed; null, Growth's own. Never where the code answers. */
    domainId: text("domain_id").references(() => pageDomains.id),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    state: text("state").notNull().default("off").$type<ShortLinkState>(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    sentBackNote: text("sent_back_note"),
    turnedOnAt: timestamp("turned_on_at", { withTimezone: true }),
    turnedOnBy: text("turned_on_by").references(() => users.id, { onDelete: "set null" }),
    turnedOffAt: timestamp("turned_off_at", { withTimezone: true }),
    turnedOffBy: text("turned_off_by").references(() => users.id, { onDelete: "set null" }),
    /** At most one place people go after. */
    endsAt: timestamp("ends_at", { withTimezone: true }),
    afterEndPageId: text("after_end_page_id").references(() => pages.id, { onDelete: "restrict" }),
    afterEndDestination: text("after_end_destination"),
    /** The suite's argon2id hash only, never shown again. */
    passwordHash: text("password_hash"),
    passwordSetAt: timestamp("password_set_at", { withTimezone: true }),
    passwordSetBy: text("password_set_by").references(() => users.id, { onDelete: "set null" }),
    /** On the day `passwordMissesOn` (UTC), from every address together; 100 close the form until midnight. */
    passwordMisses: integer("password_misses").notNull().default(0),
    passwordMissesOn: date("password_misses_on"),
    /** At most ten, sorted; never in what a person approves. */
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    /** Never look up the country a click's address belongs to. */
    noCountries: boolean("no_countries").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("short_links_list_idx").on(t.createdAt.desc(), t.id.desc()),
    index("short_links_waiting_idx").on(t.askedAt).where(sql`state = 'waiting'`),
    index("short_links_page_idx").on(t.pageId).where(sql`page_id IS NOT NULL`),
    index("short_links_domain_idx").on(t.domainId).where(sql`domain_id IS NOT NULL`),
    index("short_links_tags_idx").using("gin", t.tags),
  ],
);

/** Nothing about who clicked. */
export const shortLinkClicks = pgTable(
  "short_link_clicks",
  {
    linkId: text("link_id")
      .notNull()
      .references(() => shortLinks.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    clicks: integer("clicks").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.day] })],
);

export const shortLinkClickParts = pgTable(
  "short_link_click_parts",
  {
    linkId: text("link_id")
      .notNull()
      .references(() => shortLinks.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    part: text("part").notNull().$type<"from" | "device" | "via" | "country">(),
    value: text("value").notNull(),
    clicks: integer("clicks").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.day, t.part, t.value] })],
);

export type FormChangeAnswer = "released" | "sent_back" | "closed";

export const formChanges = pgTable(
  "form_changes",
  {
    id: text("id").primaryKey(),
    formId: text("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    change: jsonb("change").$type<Record<string, unknown>>().notNull(),
    fields: text("fields").array().notNull(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
    askNote: text("ask_note"),
    answer: text("answer").$type<FormChangeAnswer>(),
    answeredBy: text("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answerNote: text("answer_note"),
  },
  (t) => [
    uniqueIndex("form_changes_open_key").on(t.formId).where(sql`answered_at IS NULL`),
    index("form_changes_waiting_idx").on(t.askedAt).where(sql`answered_at IS NULL`),
  ],
);

export type PageTestState = "draft" | "running" | "ended";
/** `auto`: the clear leader by itself. */
export type PageTestEnd = "kept" | "promoted" | "auto" | "published";
export type PageTestLetter = "A" | "B" | "C" | "D";
export type PageTestAnswer = "released" | "sent_back" | "closed";

export const pageTests = pgTable(
  "page_tests",
  {
    id: text("id").primaryKey(),
    pageId: text("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    name: text("name").notNull().default(""),
    state: text("state").notNull().default("draft").$type<PageTestState>(),
    /** The clear leader becomes the page by itself. */
    autoPromote: boolean("auto_promote").notNull().default(true),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    startedBy: text("started_by").references(() => users.id, { onDelete: "set null" }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: text("ended_by").references(() => users.id, { onDelete: "set null" }),
    endedHow: text("ended_how").$type<PageTestEnd>(),
    winnerVariantId: text("winner_variant_id").references((): AnyPgColumn => pageTestVariants.id, { onDelete: "set null" }),
    /** What Undo puts back. */
    replacedVersionId: text("replaced_version_id").references(() => pageVersions.id, { onDelete: "set null" }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    undoneBy: text("undone_by").references(() => users.id, { onDelete: "set null" }),
    askedAction: text("asked_action").$type<"start" | "promote">(),
    askedLetter: text("asked_letter").$type<PageTestLetter>(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    answer: text("answer").$type<PageTestAnswer>(),
    answeredBy: text("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answerNote: text("answer_note"),
  },
  (t) => [
    uniqueIndex("page_tests_open_key").on(t.pageId).where(sql`state <> 'ended'`),
    index("page_tests_page_idx").on(t.pageId, t.createdAt),
    index("page_tests_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL AND answered_at IS NULL`),
  ],
);

/** A is the page's own draft; B to D their own, frozen into a version at start. */
export const pageTestVariants = pgTable(
  "page_test_variants",
  {
    id: text("id").primaryKey(),
    testId: text("test_id")
      .notNull()
      .references(() => pageTests.id, { onDelete: "cascade" }),
    letter: text("letter").notNull().$type<PageTestLetter>(),
    label: text("label").notNull().default(""),
    draft: jsonb("draft").$type<PageDocument>(),
    versionId: text("version_id").references(() => pageVersions.id, { onDelete: "set null" }),
    weight: integer("weight"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("page_test_variants_letter_key").on(t.testId, t.letter)],
);

export const pageTestDays = pgTable(
  "page_test_days",
  {
    testId: text("test_id")
      .notNull()
      .references(() => pageTests.id, { onDelete: "cascade" }),
    variantId: text("variant_id")
      .notNull()
      .references(() => pageTestVariants.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    views: integer("views").notNull().default(0),
    signups: integer("signups").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.variantId, t.day] }), index("page_test_days_test_idx").on(t.testId, t.day)],
);

export type SiteMenuItem = { kind: "page"; pageId: string; label: string } | { kind: "link"; href: string; label: string };
export type SiteMenuAnswer = "published" | "sent_back" | "closed";

export const siteMenus = pgTable(
  "site_menus",
  {
    id: text("id").primaryKey(),
    domainId: text("domain_id").references(() => pageDomains.id),
    items: jsonb("items").$type<SiteMenuItem[]>().notNull().default([]),
    liveItems: jsonb("live_items").$type<SiteMenuItem[]>().notNull().default([]),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: text("published_by").references(() => users.id, { onDelete: "set null" }),
    askedItems: jsonb("asked_items").$type<SiteMenuItem[]>(),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askNote: text("ask_note"),
    answer: text("answer").$type<SiteMenuAnswer>(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answeredBy: text("answered_by").references(() => users.id, { onDelete: "set null" }),
    answerNote: text("answer_note"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("site_menus_address_key").on(sql`(coalesce(${t.domainId}, ''))`), index("site_menus_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL AND answered_at IS NULL`)],
);
