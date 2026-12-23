import { index, pgTable, text, timestamp, integer } from "drizzle-orm/pg-core";
import { identities, orgs } from "./identity";

/**
 * Install codes: how somebody with no account downloads the foxden CLI. GitHub cannot grant release assets
 * without the repository, so the GitHub token stays in this app and a code grants exactly one thing, a
 * download. Only `hashToken(code, 'install_code')` is stored, so a database read cannot be replayed.
 */
export const cliInstallCodes = pgTable(
  "cli_install_codes",
  {
    id: text("id").primaryKey(),
    /** Shown once, at mint. */
    codeHash: text("code_hash").notNull().unique(),
    /** The org that vouched for the recipient, who usually has no account here. */
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    /** Free text for the console list. Never a key. */
    label: text("label"),
    /**
     * Not single-use: one install pulls several assets. `uses` is incremented atomically, so two concurrent
     * redemptions cannot both take the last one.
     */
    maxUses: integer("max_uses").notNull().default(8),
    uses: integer("uses").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Never DELETE, timestamp instead. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastUsedIp: text("last_used_ip"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("cli_install_codes_org_idx").on(t.orgId),
    index("cli_install_codes_expires_idx").on(t.expiresAt),
  ],
);
