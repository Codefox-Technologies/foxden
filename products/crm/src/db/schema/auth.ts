import { sql } from "drizzle-orm";
import { boolean, index, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { userKind, userRole } from "./enums";

// Identity comes from Google SSO (domain-allowlisted, auto-provisioned) or a
// local password — additive as of migration 0016. `passwordHash` is NULL for
// every account created by the Google path; a row is "SSO-only" exactly when
// it is NULL, and `modules/auth/service.ts#loginWithPassword` refuses a NULL
// hash outright rather than relying on argon2 to throw on it.
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: userRole("role").notNull().default("member"),
  kind: userKind("kind").notNull().default("person"),
  passwordHash: text("password_hash"),
  // The rep's CloudTalk agent id, for click-to-call. NULL until they set it in
  // Settings (then click-to-call falls back to the ct+tel: desktop link).
  cloudtalkAgentId: text("cloudtalk_agent_id"),
  // The dashboard /dashboard opens for them; NULL = the workspace's default or
  // the built-in. The foreign key (ON DELETE SET NULL) is in migration 0101,
  // not here: dashboards.ts already imports this file.
  defaultDashboardId: text("default_dashboard_id"),
  // Their own Overview, {order, off} (migration 0113); NULL = the team's starting layout.
  overviewLayout: jsonb("overview_layout").$type<{ order: string[]; off: string[] }>(),
  // Their own sidebar, {order, off} (migration 0123); NULL = the usual one.
  sidebarLayout: jsonb("sidebar_layout").$type<{ order: string[]; off: string[] }>(),
  // Their own columns per list, {leads: {order, off}, …} (migration 0140); NULL = each list's own.
  listColumns: jsonb("list_columns").$type<Record<string, { order: string[]; off: string[] }>>(),
  /** A person's own record page layouts (Corwin, migration 0180): `record_layout` entries, for the record types they changed. */
  recordLayout: jsonb("record_layout").$type<string[]>(),
  // Whether the new-lead pop-ups reach them (migration 0134); the team can be switched off too (`new_lead_alerts`).
  newLeadAlerts: boolean("new_lead_alerts").notNull().default(true),
  // A member who sees the team's numbers and records, a manager (migration 0206, PLAT-07): `seesTeam()`.
  seesTeam: boolean("sees_team").notNull().default(false),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// The first owner's one-time setup link (migration 0215): a SHA-256 of the
// token, at most one row, deleted when redeemed or when any first admin is made.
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
    // The suite session (Admin's `sid`) a Codefox sign-in belongs to (migration 0222), so a suite sign-out ends
    // exactly that browser's sessions. Null for a password or Google sign-in, and for sessions from before.
    codefoxSid: text("codefox_sid"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_sessions_user_idx").on(t.userId)],
);

// Per-user API keys for the Fennec MCP HTTP server. Same shape as auth_sessions:
// the raw key is shown once at creation and only its HMAC hash (keyed by
// APP_SECRET via hashToken(_, "mcp-api-key")) is stored, so a DB dump never
// yields a usable key. `prefix` is the leading chars of the raw key, kept solely
// so an owner can tell their keys apart. Revoking sets `revokedAt` (kept for
// history, not deleted). Deleting the user cascades their keys.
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
    // Admin's `key.disable` directive parks the key without revoking it — the
    // token stays valid but every MCP call is refused with `key_disabled`.
    // Softer than revoke; a `key.enable` directive clears it. Distinct from
    // `revokedAt`, which the auth path already treats as terminal.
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

// The bell's feed (migration 0220): every notice `notifyUsers` sends is also a
// row here for each person it names, so it is read in the app whether or not
// that person's browser takes pushes. The table is Fennec's; the verbs over it
// (list, unread, mark read, clear, sweep) are the suite's
// (`@codefox/shared/notifications/store`). A notice that carries a `tag`
// replaces that person's unread row with the same tag, as it replaces the
// pop-up on their device.
export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind"),
    title: text("title").notNull(),
    body: text("body"),
    href: text("href"),
    tag: text("tag"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("notifications_user_created_idx").on(t.userId, t.createdAt),
    uniqueIndex("notifications_unread_tag_key").on(t.userId, t.tag).where(sql`${t.readAt} IS NULL AND ${t.tag} IS NOT NULL`),
  ],
);

// Each person's notification choices, per topic (migration 0221): whether the
// topic reaches their bell, and whether it is emailed (`now` or `off`). One row
// per person per topic they changed; a topic with no row is its default in
// modules/notifications/preferences.ts. Read and written through the suite's
// preference store (`@codefox/shared/notifications/preferences`).
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    inbox: boolean("inbox").notNull().default(true),
    emailWhen: text("email_when").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.topic] })],
);

// Who is told what (migration 0176; the configuration plan's Day 4 PR 4): one
// row per automatic behaviour, edited by the bell or switch where it shows and
// by set_notification_rule. See modules/notifications/rules.ts.
export const notificationRules = pgTable("notification_rules", {
  event: text("event").primaryKey(),
  audience: text("audience").notNull(),
  channel: text("channel").notNull().default("push"),
  enabled: boolean("enabled").notNull().default(true),
  params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
});

// Outstanding invitations to join the workspace (migration 0060).
//
// An invite is a pending fact about an EMAIL ADDRESS, not a user row: the
// account does not exist until they sign in, and creating one early would put
// somebody in the team list who has never agreed to be there and cannot be told
// apart from a real colleague. `findOrCreateSsoUser` consumes the invitation on
// first sign-in and applies its role.
//
// Same shape as Corsac's `userInvites` and Arctic's `user_invites`, on purpose.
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
  // The partial unique + partial pending indexes live in the migration only —
  // drizzle tables carry plain indexes, the same convention documents.ts uses.
  (t) => [index("user_invites_expires_idx").on(t.expiresAt)],
);
