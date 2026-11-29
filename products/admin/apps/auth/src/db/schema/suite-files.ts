import { bigint, check, customType, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities, orgs } from "./identity";

/**
 * The `codefox` gateway's file store (migration `0040_suite_files`,
 * `modules/suite-files/service.ts`, `suite-mcp/files.ts`).
 *
 * A person's agent uploads, writes or downloads a file through the gateway, and
 * a file a product returns is kept here too (`captured`), so it can be handed to
 * another product by handle (`codefox-file:fil_…`) without its bytes passing
 * through the model. Only the owner reads, lists or deletes a file; an agent
 * identity owns its own. Every file expires (`FILE_TTL_MS`, seven days) and the
 * suite events router's hourly purge deletes it.
 *
 * The bytes live in Vulpes Library (migration `0041_suite_files_library`):
 * written through
 * `productObjectStore("management")` under `object_key` (`suite-files/<id>`),
 * on Admin's own `STORAGE_DIR` volume only standalone. At most `MAX_FILE_BYTES`
 * (50 MB) each and `ORG_QUOTA_BYTES` (1 GB) per organisation. A file written
 * before 0041 keeps its bytes in the row (`bytea`) until it expires or
 * `scripts/move-files-to-library.mjs` moves it. So a backup of this database
 * holds the rows, and Library's backup holds the bytes.
 */
export const SUITE_FILE_SOURCES = ["upload", "url", "written", "captured"] as const;
/**
 * `deleted` is a tombstone: the file is gone to every reader and to the quota, and the
 * purge deletes its object, then the row (`modules/suite-files/service.ts`).
 */
export const SUITE_FILE_STATUSES = ["pending", "ready", "deleted"] as const;
export const SUITE_FILE_TOKEN_KINDS = ["upload", "download"] as const;

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const suiteFiles = pgTable(
  "suite_files",
  {
    /** `fil_…` */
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
    /**
     * A file written before 0041: its bytes, in the row. Null for every file since, whose bytes
     * are the object store's under `objectKey`.
     */
    bytes: bytea("bytes"),
    /**
     * `suite-files/<id>` in the object store, set once the row has reserved the write: on a
     * `pending` row it is a write in flight, on a `ready` one where the bytes are.
     */
    objectKey: text("object_key"),
    status: text("status", { enum: SUITE_FILE_STATUSES }).notNull().default("ready"),
    source: text("source", { enum: SUITE_FILE_SOURCES }).notNull(),
    /** For `captured`: the product and the gateway's name for the tool that returned it. */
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
 * One row per redeemed upload or download token: the record that makes each
 * single-use. The token itself is signed (`modules/suite-files/token.ts`) and
 * never stored; its `jti` is the key here, so a second redemption is a unique
 * violation. Kept until the token would have expired anyway, then purged.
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
