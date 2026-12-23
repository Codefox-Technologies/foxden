import { boolean, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { userKind, userRole } from "./enums";

// A row is "SSO-only" exactly when `passwordHash` is NULL, and `modules/auth/service.ts#loginWithPassword`
// refuses a NULL hash outright rather than relying on argon2 to throw.
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: userRole("role").notNull().default("member"),
  kind: userKind("kind").notNull().default("person"),
  passwordHash: text("password_hash"),
  // For click-to-call. NULL until they set it (then the ct+tel: desktop link).
  cloudtalkAgentId: text("cloudtalk_agent_id"),
  // The dashboard /dashboard opens for them; NULL = the workspace's default or the built-in. The foreign key
  // (ON DELETE SET NULL) is in migration 0101, not here: dashboards.ts already imports this file.
  defaultDashboardId: text("default_dashboard_id"),
  // Their own Overview, {order, off} (migration 0113); NULL = the team's starting layout.
  overviewLayout: jsonb("overview_layout").$type<{ order: string[]; off: string[] }>(),
  // Their own sidebar, {order, off} (migration 0123); NULL = the usual one.
  sidebarLayout: jsonb("sidebar_layout").$type<{ order: string[]; off: string[] }>(),
  // Their own columns per list, {leads: {order, off}, ...} (migration 0140); NULL = each list's own.
  listColumns: jsonb("list_columns").$type<Record<string, { order: string[]; off: string[] }>>(),
  /**
   * Their own record page layouts (migration 0180): `record_layout` entries, for the record types they
   * changed.
   */
  recordLayout: jsonb("record_layout").$type<string[]>(),
  // Whether the new-lead pop-ups reach them (migration 0134); the team can be switched off too
  // (`new_lead_alerts`).
  newLeadAlerts: boolean("new_lead_alerts").notNull().default(true),
  // A member who sees the team's numbers and records, a manager (migration 0206): `seesTeam()`.
  seesTeam: boolean("sees_team").notNull().default(false),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// The first owner's one-time setup link (migration 0215): a SHA-256 of the token, at most one row, deleted
// when redeemed or when any first admin is made.
export const setupTokens = pgTable("setup_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ip: text("ip"),
    userAgent: text("user_agent"),
    // The suite session a Codefox sign-in belongs to (migration 0222), so a suite sign-out ends exactly that
    // browser's sessions. Null for a password or Google sign-in.
    codefoxSid: text("codefox_sid"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_sessions_user_idx").on(t.userId)],
);

// The raw key is shown once and only its HMAC hash (keyed by APP_SECRET, `hashToken(_, "mcp-api-key")`) is
// stored. `prefix` is kept so an owner can tell their keys apart. Revoking sets `revokedAt`, kept for
// history.
export const mcpApiKeys = pgTable(
  "mcp_api_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull(),
    prefix: text("prefix").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // Admin's `key.disable` parks the key without revoking it: every MCP call is refused with `key_disabled`
    // until `key.enable` clears it. `revokedAt` is terminal.
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mcp_api_keys_user_idx").on(t.userId)],
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);

export const notificationRules = pgTable("notification_rules", {
  event: text("event").primaryKey(),
  audience: text("audience").notNull(),
  channel: text("channel").notNull().default("push"),
  enabled: boolean("enabled").notNull().default(true),
  params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
});

// A pending fact about an EMAIL ADDRESS, not a user row (migration 0060): an account made early would put
// somebody in the team list who has never agreed to be there. `findOrCreateSsoUser` consumes the
// invitation on first sign-in and applies its role.
export const userInvites = pgTable(
  "user_invites",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    role: userRole("role").notNull().default("member"),
    // Invited as a manager from Codefox Admin (migration 0213): `users.sees_team` once claimed.
    seesTeam: boolean("sees_team").notNull().default(false),
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: text("invited_by").references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // The partial unique and partial pending indexes live in the migration only: drizzle tables carry plain
  // indexes.
  (t) => [index("user_invites_expires_idx").on(t.expiresAt)],
);
