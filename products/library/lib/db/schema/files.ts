import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { Cut } from "./artifacts";
import type { UntrustedSource } from "./versions";

export type FileTextStatus = "scanned" | "not-scanned";
/** Why a file was not read: over the extractor's 10 MB, a PDF with no text layer (a scan), a type it does not read, or a reader that failed. */
export type NotScannedReason = "too-large" | "no-text-layer" | "unsupported-type" | "failed";

/** Each file version's extracted text, written by the extractor (lib/files/extract.ts); no row yet means not run yet. */
export const fileTexts = pgTable("file_texts", {
  organisationId: text("organisation_id").notNull(),
  versionId: text("version_id").primaryKey(),
  status: text("status").notNull().$type<FileTextStatus>(),
  /** Set exactly when `not-scanned`. */
  reason: text("reason").$type<NotScannedReason>(),
  /** Set exactly when `scanned`: the text, with a marker wherever a credential was. */
  text: text("text"),
  extractedAt: timestamp("extracted_at", { withTimezone: true }).notNull().defaultNow(),
});

export type TransferDirection = "upload" | "download";

/** A single-use upload or download link (lib/files/transfer.ts); the row holds the token's digest only. */
export const transferLinks = pgTable("transfer_links", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  userId: text("user_id").notNull(),
  pageId: text("page_id").notNull(),
  direction: text("direction").notNull().$type<TransferDirection>(),
  version: integer("version"),
  fileName: text("file_name"),
  /** An upload link's: what the `save_page` call that minted it said, given to the version its bytes become (0029). */
  mcpSessionId: text("mcp_session_id"),
  note: text("note"),
  sourceCommit: text("source_commit"),
  cut: text("cut").$type<Cut>(),
  audience: text("audience"),
  otherCutPageId: text("other_cut_page_id"),
  /** Where the bytes' text came from, when it came from outside (0050). */
  untrustedSource: text("untrusted_source").$type<UntrustedSource>(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** What a released version was held for: a credential found in it, or a file Vulpes could not scan. */
export type ReleaseHeld = "credential" | "not-scanned";

/** An admin's release of a file version (§16.4; lib/files/release.ts, 0050): it cleared the version's flag. */
export const versionReleases = pgTable("version_releases", {
  organisationId: text("organisation_id").notNull(),
  versionId: text("version_id").primaryKey(),
  releasedBy: text("released_by").notNull(),
  reason: text("reason").notNull(),
  held: text("held").notNull().$type<ReleaseHeld>(),
  releasedAt: timestamp("released_at", { withTimezone: true }).notNull().defaultNow(),
});
