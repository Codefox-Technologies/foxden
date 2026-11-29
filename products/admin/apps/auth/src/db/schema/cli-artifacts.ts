import { index, pgTable, text, timestamp, integer } from "drizzle-orm/pg-core";
import { identities, orgs } from "./identity";

/**
 * Install codes — how someone who is not signed in gets the foxden binary.
 *
 * The problem this solves. foxden's releases live in a private GitHub repo,
 * and GitHub has no permission that grants release assets alone: they sit
 * under **Contents**, so the smallest token that can download the binary can
 * also clone the whole monorepo. Every install path used to require handing a
 * person such a token, which is why nobody outside Codefox could be given the
 * CLI at all. A shared install code briefly existed and was removed for the
 * same reason it is being reintroduced properly here: it needs to be a
 * credential *of ours*, minted per recipient, revocable, and worth nothing
 * anywhere else.
 *
 * So: the Admin that serves the CLI holds one GitHub PAT in its own environment, and
 * `/api/cli/download/:asset` streams the bytes to whoever presents either a
 * live CLI token (an operator who has already run `foxden login`) or one of
 * these codes. The PAT never leaves this app; a code grants exactly one thing,
 * the right to download a foxden release asset; and the audit log says who
 * took what and when.
 *
 * The code itself is never stored — only `hashToken(code, 'install_code')`,
 * the same treatment `cli_tokens` gives its bearer token. A database read
 * cannot be replayed as a download.
 */
export const cliInstallCodes = pgTable(
  "cli_install_codes",
  {
    id: text("id").primaryKey(),
    /** `hashToken(code, 'install_code')`. The code is shown once, at mint. */
    codeHash: text("code_hash").notNull().unique(),
    /**
     * Who it was minted for. Not an identity — the recipient usually has no
     * account here yet, which is the entire point of an install code — but the
     * org that vouched for them, so a download is attributable to a customer
     * rather than to a stranger.
     */
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    /** The Codefox person who minted it, and is answerable for it. */
    createdBy: text("created_by")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    /** Free text for the console list — "Acme pilot, Dana". Never a key. */
    label: text("label"),
    /**
     * How many downloads this code is worth, and how many it has spent.
     *
     * Not a boolean `used_at`: one install pulls several assets (the binary,
     * SHA256SUMS, and the two signature files), so single-use in the literal
     * sense would fail halfway through its own verification. The default is
     * sized for one install with room for a retry, and `uses` is incremented
     * atomically so two concurrent redemptions cannot both see the last one.
     */
    maxUses: integer("max_uses").notNull().default(8),
    uses: integer("uses").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Kill switch, house pattern: never DELETE, timestamp instead. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** Best-effort, for the "this code is being shared around" conversation. */
    lastUsedIp: text("last_used_ip"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("cli_install_codes_org_idx").on(t.orgId),
    index("cli_install_codes_expires_idx").on(t.expiresAt),
  ],
);
