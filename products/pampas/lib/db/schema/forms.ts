import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { FormDefinition } from "@codefoxai/pampas-core";
import { users } from "./auth";

export interface FormSettings {
  retention?: { responseDays: number | null; fileDays?: number | null };
  antiSpam?: { captcha: "off" | "always" | "on_signal"; minFillSeconds?: number };
  headHtml?: { mode: "immediate" | "after_welcome" };
  recordIp?: "off" | "hash" | "raw";
  aiEnabled?: boolean;
  reminders?: { cadenceDays: number; cap: number };
  respondentLinkTemplate?: string;
  ogImage?: boolean;
  /** The hosted form's submit button, where it is not the language's "Submit" (a form's own words). */
  submitLabel?: string;
}

export const forms = pgTable("forms", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  status: text("status").notNull().default("draft"),
  workingDefinition: jsonb("working_definition").$type<FormDefinition>().notNull(),
  definitionRevision: integer("definition_revision").notNull().default(1),
  responsesRevision: integer("responses_revision").notNull().default(1),
  publishedVersionId: text("published_version_id"),
  settings: jsonb("settings").$type<FormSettings>().notNull().default({}),
  allowedOrigins: text("allowed_origins").array().notNull().default([]),
  customHeadHtml: text("custom_head_html"),
  customHeadHosts: text("custom_head_hosts").array().notNull().default([]),
  testMode: boolean("test_mode").notNull().default(false),
  createdBy: text("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  passwordHash: text("password_hash"), // appended by 0003
  captchaTrippedAt: timestamp("captcha_tripped_at", { withTimezone: true }), // appended by 0004
});

export const formVersions = pgTable("form_versions", {
  id: text("id").primaryKey(),
  formId: text("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  number: integer("number").notNull(),
  definition: jsonb("definition").$type<FormDefinition>().notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  uploadsClosedAt: timestamp("uploads_closed_at", { withTimezone: true }),
}, (t) => [uniqueIndex("form_versions_form_number_uq").on(t.formId, t.number)]);

/** One stored builder image (migration 0020, lib/forms/assets.ts). No FK: a deleted form's images are still swept. */
export const formAssets = pgTable("form_assets", {
  id: text("id").primaryKey(),
  formId: text("form_id").notNull(),
  storageKey: text("storage_key").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("form_assets_created_idx").on(t.createdAt)]);

/**
 * The unique key makes it once per form there, however often it is asked for. `origins` is kept apart from
 * `forms.allowed_origins`: the framing policy and the embed allow list read both.
 */
export const growthForms = pgTable("growth_forms", {
  growthFormKey: text("growth_form_key").primaryKey(),
  formId: text("form_id").notNull().unique().references(() => forms.id, { onDelete: "cascade" }),
  origins: text("origins").array().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
