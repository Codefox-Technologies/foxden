import { bigint, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Artifacts and their sandbox (design §10, 0019_artifacts). An artifact's version is
 * an ordinary version whose blob is its HTML entry file; these tables hold what it adds.
 */

/** A file an artifact's version uses besides its HTML, by the path the HTML names it with. Each is also a `blob_refs` row. */
export const artifactAssets = pgTable(
  "artifact_assets",
  {
    organisationId: text("organisation_id").notNull(),
    versionId: text("version_id").notNull(),
    path: text("path").notNull(),
    blobHash: text("blob_hash").notNull(),
    contentType: text("content_type").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.path] })],
);

export interface ArtifactSection {
  id: string;
  title: string;
}

/** Why a reference in the HTML was left out of what is served (the author is told at save time). */
export interface DroppedReference {
  ref: string;
  why: "other-origin" | "missing" | "unsupported";
}

export type SandboxFlag = "navigated";

/** What the save read from a version's HTML, and whether a reader's browser saw it try to leave its frame. */
export const artifactMeta = pgTable("artifact_meta", {
  organisationId: text("organisation_id").notNull(),
  versionId: text("version_id").primaryKey(),
  sections: jsonb("sections").$type<ArtifactSection[]>().notNull().default([]),
  readerFields: text("reader_fields").array().notNull().default([]),
  dropped: jsonb("dropped").$type<DroppedReference[]>().notNull().default([]),
  sandboxFlag: text("sandbox_flag").$type<SandboxFlag>(),
  sandboxFlaggedAt: timestamp("sandbox_flagged_at", { withTimezone: true }),
});

export type Cut = "open" | "locked";

/** What a generator said a version is for, over MCP: which cut, for whom, and the page with the other cut. */
export const versionCuts = pgTable("version_cuts", {
  organisationId: text("organisation_id").notNull(),
  versionId: text("version_id").primaryKey(),
  cut: text("cut").$type<Cut>(),
  audience: text("audience"),
  otherCutPageId: text("other_cut_page_id"),
});

export type FramePurpose = "frame" | "media";
export type FrameAudience = "member" | "share" | "room";
export type FrameBase = "app" | "rooms";
export type FrameMode = "scripts" | "static";

/** The way into an artifact's frame and its media (lib/artifacts/frame-token.ts); the row holds the token's digest only. */
export const frameTokens = pgTable("frame_tokens", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  purpose: text("purpose").notNull().$type<FramePurpose>(),
  pageId: text("page_id").notNull(),
  versionId: text("version_id"),
  draftHtml: text("draft_html"),
  audience: text("audience").notNull().$type<FrameAudience>(),
  userId: text("user_id"),
  subjectId: text("subject_id"),
  base: text("base").notNull().$type<FrameBase>(),
  mode: text("mode").notNull().$type<FrameMode>(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
