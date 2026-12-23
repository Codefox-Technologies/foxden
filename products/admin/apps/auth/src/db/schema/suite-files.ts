import { bigint, check, customType, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities, orgs } from "./identity";

/**
 * The gateway's file store (`modules/suite-files/service.ts`), so a file moves between products by handle
 * (`codefox-file:fil_…`) without its bytes passing through the model. Only the owner reads, lists or deletes a
 * file. Every file expires (`FILE_TTL_MS`) and the event router's hourly purge deletes it.
 * The bytes live in Library (`productObjectStore("management")`), on `STORAGE_DIR` only standalone. A backup
 * of this database holds the rows; Library's holds the bytes.
 */
export const SUITE_FILE_SOURCES = ["upload", "url", "written", "captured"] as const;
/** `deleted` is a tombstone: gone to every reader and to the quota; the purge deletes the object, then the row. */
export const SUITE_FILE_STATUSES = ["pending", "ready", "deleted"] as const;
export const SUITE_FILE_TOKEN_KINDS = ["upload", "download"] as const;

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const suiteFiles = pgTable(
  "suite_files",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    ownerIdentityId: text("owner_identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    /** Sniffed from the bytes (`suite-mcp/file-content.ts`), never taken from the name alone. */
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    sha256: text("sha256"),
    /** An old file's bytes, in the row. Null for every file whose bytes are in the object store. */
    bytes: bytea("bytes"),
    /**
     * Set once the row has reserved the write: on a `pending` row it is a write in flight, on a `ready` one where
     * the bytes are.
     */
    objectKey: text("object_key"),
    status: text("status", { enum: SUITE_FILE_STATUSES }).notNull().default("ready"),
    source: text("source", { enum: SUITE_FILE_SOURCES }).notNull(),
    sourceProduct: text("source_product"),
    sourceTool: text("source_tool"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("suite_files_owner_idx").on(t.ownerIdentityId, t.createdAt, t.id),
    index("suite_files_org_idx").on(t.orgId),
    index("suite_files_expires_idx").on(t.expiresAt),
    index("suite_files_deleted_idx").on(t.id).where(sql`${t.status} = 'deleted'`),
    check("suite_files_status_ck", sql`${t.status} in ('pending', 'ready', 'deleted')`),
    check("suite_files_source_ck", sql`${t.source} in ('upload', 'url', 'written', 'captured')`),
  ],
);

/**
 * One row per redeemed transfer token, which makes each single-use. The token is signed and never stored; its
 * `jti` is the key, so a second redemption is a unique violation. Kept until the token would have expired
 * anyway.
 */
export const suiteFileTokens = pgTable(
  "suite_file_tokens",
  {
    jti: text("jti").primaryKey(),
    fileId: text("file_id")
      .notNull()
      .references(() => suiteFiles.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: SUITE_FILE_TOKEN_KINDS }).notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("suite_file_tokens_expires_idx").on(t.expiresAt)],
);

export type SuiteFileRow = typeof suiteFiles.$inferSelect;
