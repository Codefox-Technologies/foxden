import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import type { PostDocument } from "@/lib/blog/document";
import type { BlogLook } from "@/lib/blog/look";
import { users } from "./auth";
import { formSignups, forms } from "./forms";
import { guides } from "./guides";
import { pageDomains } from "./pages";

// Mirrors the blog's migrations: change both together.

export type PostAnswer = "published" | "scheduled" | "sent_back" | "closed";
export type BlogChangeAnswer = "released" | "sent_back" | "closed";
export type PostMadeFrom = { kind: "studio"; draft_id: string } | { kind: "copy"; post_id: string };
export type BlogChange = { fields: Record<string, unknown> } | { category: string; fields?: Record<string, unknown>; archive?: true; restore?: true };

export const blog = pgTable("blog", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  domainId: text("domain_id").references(() => pageDomains.id),
  previousDomainIds: text("previous_domain_ids").array().notNull().default(sql`'{}'::text[]`),
  look: jsonb("look").$type<BlogLook>().notNull(),
  endFormId: text("end_form_id").references(() => forms.id),
  // Instead of a form.
  endGuideId: text("end_guide_id").references(() => guides.id),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const blogCategories = pgTable(
  "blog_categories",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description").notNull().default(""),
    inMenu: boolean("in_menu").notNull().default(false),
    position: integer("position").notNull().default(0),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("blog_categories_slug_key").on(t.slug).where(sql`archived_at IS NULL`)],
);

export const blogPosts = pgTable(
  "blog_posts",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    headline: text("headline").notNull().default(""),
    draft: jsonb("draft").$type<PostDocument>().notNull(),
    draftUpdatedAt: timestamp("draft_updated_at", { withTimezone: true }).notNull().defaultNow(),
    draftUpdatedBy: text("draft_updated_by").references(() => users.id, { onDelete: "set null" }),
    liveVersionId: text("live_version_id"),
    liveCategoryIds: text("live_category_ids").array().notNull().default(sql`'{}'::text[]`),
    firstPublishedAt: timestamp("first_published_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: text("published_by").references(() => users.id, { onDelete: "set null" }),
    scheduledVersionId: text("scheduled_version_id"),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    scheduledBy: text("scheduled_by").references(() => users.id, { onDelete: "set null" }),
    unpublishedAt: timestamp("unpublished_at", { withTimezone: true }),
    unpublishedBy: text("unpublished_by").references(() => users.id, { onDelete: "set null" }),
    madeFrom: jsonb("made_from").$type<PostMadeFrom>(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
    /** Two letters. */
    language: text("language").notNull().default("en"),
    /** Null for a base. One translation per language in a group. */
    translationOf: text("translation_of").references((): AnyPgColumn => blogPosts.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex("blog_posts_translation_language_key").on(t.translationOf, t.language).where(sql`translation_of IS NOT NULL`),
    uniqueIndex("blog_posts_slug_key").on(t.slug).where(sql`archived_at IS NULL`),
    index("blog_posts_list_idx").on(t.updatedAt.desc(), t.id.desc()),
  ],
);

export const blogPostVersions = pgTable(
  "blog_post_versions",
  {
    id: text("id").primaryKey(),
    postId: text("post_id")
      .notNull()
      .references(() => blogPosts.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    document: jsonb("document").$type<PostDocument>().notNull(),
    slug: text("slug").notNull(),
    formIds: text("form_ids").array().notNull().default(sql`'{}'::text[]`),
    guideIds: text("guide_ids").array().notNull().default(sql`'{}'::text[]`),
    madeBy: text("made_by").references(() => users.id, { onDelete: "set null" }),
    madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askedFor: timestamp("asked_for", { withTimezone: true }),
    askNote: text("ask_note"),
    answer: text("answer").$type<PostAnswer>(),
    answeredBy: text("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answerNote: text("answer_note"),
  },
  (t) => [
    unique("blog_post_versions_number_key").on(t.postId, t.number),
    unique("blog_post_versions_id_post_key").on(t.id, t.postId),
    uniqueIndex("blog_post_versions_open_ask_key").on(t.postId).where(sql`asked_at IS NOT NULL AND answered_at IS NULL`),
  ],
);

export const blogChanges = pgTable("blog_changes", {
  id: text("id").primaryKey(),
  change: jsonb("change").$type<BlogChange>().notNull(),
  askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
  askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
  askNote: text("ask_note"),
  answer: text("answer").$type<BlogChangeAnswer>(),
  answeredBy: text("answered_by").references(() => users.id, { onDelete: "set null" }),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
  answerNote: text("answer_note"),
});

/** Nothing about anyone. */
export const blogVisits = pgTable(
  "blog_visits",
  {
    target: text("target").notNull(),
    day: date("day").notNull(),
    source: text("source").notNull(),
    views: integer("views").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.target, t.day, t.source] }), index("blog_visits_day_idx").on(t.day)],
);

export const postSignups = pgTable(
  "post_signups",
  {
    signupId: text("signup_id")
      .primaryKey()
      .references(() => formSignups.id, { onDelete: "cascade" }),
    postId: text("post_id")
      .notNull()
      .references(() => blogPosts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("post_signups_post_idx").on(t.postId, t.createdAt)],
);
