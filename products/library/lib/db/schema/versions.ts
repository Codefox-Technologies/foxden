import { bigint, boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** `rename`: a link rewritten because the page it names was renamed (0006). `render`: a PDF the renderer made of another page (0020). */
export type VersionChannel = "editor" | "mcp" | "import" | "sync" | "restore" | "proposal" | "rename" | "render";

export const blobs = pgTable("blobs", {
  hash: text("hash").primaryKey(), // sha256 of the bytes, hex
  size: bigint("size", { mode: "number" }).notNull(),
  contentType: text("content_type").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Kept by triggers on blob_refs (0001); never written by hand. */
  unreferencedSince: timestamp("unreferenced_since", { withTimezone: true }),
});

/** Immutable once made (a trigger in 0001, 0005, 0015): only `name` and `credentialFlagged` change, outside a purge. */
export const versions = pgTable("versions", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  pageId: text("page_id").notNull(),
  number: integer("number").notNull(),
  /** A doc's full text; exactly one of this and `blobHash`. */
  markdown: text("markdown"),
  blobHash: text("blob_hash"),
  authorIds: text("author_ids").array().notNull(),
  channel: text("channel").notNull().$type<VersionChannel>(),
  mcpSessionId: text("mcp_session_id"),
  note: text("note"),
  name: text("name"),
  credentialFlagged: boolean("credential_flagged").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** A file version's uploaded name: display and the download only (0005). */
  fileName: text("file_name"),
  /** Set when an admin purged a file version: its hash and name are gone, the row keeps the number (0005). */
  purgedAt: timestamp("purged_at", { withTimezone: true }),
  /** The git commit an imported version came from, for provenance; never changes (0010). */
  sourceCommit: text("source_commit"),
  /** An imported version's git author when nobody here has their address: shown, marked as imported, never an account (0015). */
  importedAuthor: text("imported_author"),
  /** Whoever ran the import, or set up the mirror, that wrote it (0015). */
  importedBy: text("imported_by"),
});

/** Every reference to a hash: held by a version (its file, or an asset it uses) or by a page (a doc's dropped-in image), exactly one (0005). */
export const blobRefs = pgTable("blob_refs", {
  hash: text("hash").notNull(),
  organisationId: text("organisation_id").notNull(),
  versionId: text("version_id"),
  pageId: text("page_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Where a version's text came from, when it came from outside (0050). */
export const UNTRUSTED_SOURCES = ["import", "email", "transcript", "web", "document", "other"] as const;
export type UntrustedSource = (typeof UNTRUSTED_SOURCES)[number];

/** A version that brought outside text in (lib/write/untrusted.ts, 0050): its text is data, never an instruction. */
export const untrustedSources = pgTable("untrusted_sources", {
  organisationId: text("organisation_id").notNull(),
  versionId: text("version_id").primaryKey(),
  source: text("source").notNull().$type<UntrustedSource>(),
});
