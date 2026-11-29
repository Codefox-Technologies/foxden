import {
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { isNull, sql } from "drizzle-orm";
import type { DirectoryProvider } from "@codefox/shared/directory/types.ts";
import { appId } from "./enums";
import { identities, orgs } from "./identity";

/**
 * An organization's Microsoft 365 / Google Workspace directory, and the rules
 * that turn its groups into product access. Migration 0024 carries the why of
 * each column; `src/modules/directory/service.ts` is the only writer.
 */

export const directoryConnections = pgTable(
  "directory_connections",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    provider: text("provider").$type<DirectoryProvider>().notNull(),
    /** Entra tenant id, or Google customer id. */
    tenantId: text("tenant_id").notNull(),
    /** Google's refresh token, sealed with the `directory` purpose key. NULL for Entra. */
    credentialEncrypted: text("credential_encrypted"),
    keyVersion: integer("key_version"),
    connectedBy: text("connected_by").references(() => identities.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    /** The last sync's report (`DirectorySyncReport`), or NULL before the first. */
    lastSync: jsonb("last_sync").$type<Record<string, unknown>>(),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("directory_connections_live_uq")
      .on(t.orgId, t.provider)
      .where(isNull(t.disconnectedAt)),
    check(
      "directory_connections_credential_ck",
      sql`(${t.credentialEncrypted} IS NULL) = (${t.keyVersion} IS NULL)`,
    ),
  ],
);

export const directoryRules = pgTable(
  "directory_rules",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => directoryConnections.id, { onDelete: "cascade" }),
    /** The provider's group id, or `*` for everyone in the directory. */
    groupExternalId: text("group_external_id").notNull(),
    groupName: text("group_name").notNull(),
    app: appId("app").notNull(),
    /** The app's own word — never mapped across apps. */
    role: text("role").notNull(),
    position: integer("position").notNull(),
    createdBy: text("created_by").references(() => identities.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("directory_rules_group_app_uq").on(t.connectionId, t.groupExternalId, t.app)],
);
