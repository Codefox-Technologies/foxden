import { sql } from "drizzle-orm";
import { bigserial, boolean, customType, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  // Null for an account that signs in only through Codefox Admin.
  passwordHash: text("password_hash"),
  role: text("role").notNull(),
  status: text("status").notNull().default("active"),
  // "person" or "agent" (migration 0032). An agent never signs in and is always a member.
  kind: text("kind").notNull().default("person"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("users_normalized_email_idx").on(table.email)]);

export const staffSessions = pgTable("staff_sessions", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenDigest: text("token_digest").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  // The suite session (Admin's `sid`) a Codefox sign-in belongs to (migration 0036); null on the password door.
  codefoxSid: text("codefox_sid"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("staff_sessions_token_digest_idx").on(table.tokenDigest), index("staff_sessions_user_idx").on(table.userId)]);

export const loginThrottles = pgTable("login_throttles", {
  normalizedEmail: text("normalized_email").primaryKey(),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull().defaultNow(),
});

export const requestLimits = pgTable("request_limits", {
  key: text("key").primaryKey(),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
  requestCount: integer("request_count").notNull(),
});

export const inboxes = pgTable("inboxes", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  knowledgeRevision: integer("knowledge_revision").notNull().default(0),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("inboxes_slug_idx").on(table.slug)]);

export const inboxGrants = pgTable("inbox_grants", {
  inboxId: uuid("inbox_id").notNull().references(() => inboxes.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.inboxId, table.userId] }), index("inbox_grants_user_idx").on(table.userId)]);

export const contacts = pgTable("contacts", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email"),
  emailVerified: boolean("email_verified").notNull().default(false),
  emailNotifications: boolean("email_notifications").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const channelIdentities = pgTable("channel_identities", {
  id: uuid("id").primaryKey(),
  inboxId: uuid("inbox_id").notNull().references(() => inboxes.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  externalId: text("external_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("channel_identities_scope_idx").on(table.inboxId, table.channel, table.externalId)]);

export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey(),
  inboxId: uuid("inbox_id").notNull().references(() => inboxes.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").notNull().references(() => contacts.id),
  subject: text("subject").notNull(),
  preview: text("preview").notNull(),
  status: text("status").notNull().default("open"),
  assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
  handledBy: text("handled_by").notNull().default("people"),
  version: integer("version").notNull().default(0),
  waitingSince: timestamp("waiting_since", { withTimezone: true }),
  agentClarifyUsedAt: timestamp("agent_clarify_used_at", { withTimezone: true }),
  agentConverseStreak: integer("agent_converse_streak").notNull().default(0),
  stillWaitingSentAt: timestamp("still_waiting_sent_at", { withTimezone: true }),
  emailNotifiedThrough: timestamp("email_notified_through", { withTimezone: true }),
  emailNotifiedAt: timestamp("email_notified_at", { withTimezone: true }),
  // When this customer last wrote from WhatsApp (0021). Meta allows free-form text for 24
  // hours after it and only an approved template afterwards, so the outbox reads this.
  whatsappWindowOpenedAt: timestamp("whatsapp_window_opened_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Staff labels on a conversation (migration 0035), stored normalised; the service caps them at ten.
export const conversationTags = pgTable("conversation_tags", {
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  tag: text("tag").notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.conversationId, table.tag] }), index("conversation_tags_tag_idx").on(table.tag)]);

export const visitorSessions = pgTable("visitor_sessions", {
  id: uuid("id").primaryKey(),
  inboxId: uuid("inbox_id").notNull().references(() => inboxes.id, { onDelete: "cascade" }),
  channelIdentityId: uuid("channel_identity_id").notNull().references(() => channelIdentities.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
  tokenDigest: text("token_digest").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("visitor_sessions_token_digest_idx").on(table.tokenDigest)]);

export const messages = pgTable("messages", {
  aiRunId: uuid("ai_run_id").references(() => aiRuns.id),
  id: uuid("id").primaryKey(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  body: text("body").notNull(),
  authorName: text("author_name").notNull(),
  authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
  visitorSessionId: uuid("visitor_session_id").references(() => visitorSessions.id, { onDelete: "set null" }),
  requestId: uuid("request_id").notNull(),
  agentAuthored: boolean("agent_authored").notNull().default(false),
  // The prompt builders never show a model text whose source is "slack".
  source: text("source").notNull().default("culpeo"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const messageAttachments = pgTable("message_attachments", {
  id: uuid("id").primaryKey(),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  storageKey: text("storage_key").notNull(),
  contentType: text("content_type").notNull(),
  filename: text("filename"),
  byteSize: integer("byte_size").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("message_attachments_message_idx").on(table.messageId)]);

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").primaryKey(),
  conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "cascade" }),
  inboxId: uuid("inbox_id").references(() => inboxes.id, { onDelete: "cascade" }),
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  details: jsonb("details").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

export const knowledgeSources = pgTable("knowledge_sources", {
  id: uuid("id").primaryKey(),
  inboxId: uuid("inbox_id").notNull().references(() => inboxes.id),
  revision: integer("revision").notNull(),
  title: text("title").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("knowledge_sources_inbox_idx").on(table.inboxId, table.id)]);

export const knowledgeVersions = pgTable("knowledge_versions", {
  id: uuid("id").primaryKey(),
  sourceId: uuid("source_id").notNull().references(() => knowledgeSources.id),
  number: integer("number").notNull(),
  title: text("title").notNull(),
  audience: text("audience").notNull(),
  state: text("state").notNull().default("draft"),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }),
  effectiveUntil: timestamp("effective_until", { withTimezone: true }),
  filename: text("filename").notNull(),
  mediaType: text("media_type").notNull(),
  byteLength: integer("byte_length").notNull(),
  sha256: text("sha256").notNull(),
  // In exactly one of the two (0042): the store, by its key, or, for a row from before, still here until it is moved.
  original: bytea("original"),
  originalKey: text("original_key"),
  extractedText: text("extracted_text").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
}, (table) => [uniqueIndex("knowledge_versions_source_id_number_key").on(table.sourceId, table.number)]);

export const knowledgeChunks = pgTable("knowledge_chunks", {
  id: uuid("id").primaryKey(),
  versionId: uuid("version_id").notNull().references(() => knowledgeVersions.id),
  ordinal: integer("ordinal").notNull(),
  page: integer("page"),
  text: text("text").notNull(),
  searchVector: tsvector("search_vector"),
}, (table) => [uniqueIndex("knowledge_chunks_version_id_ordinal_key").on(table.versionId, table.ordinal)]);

export const knowledgeEvents = pgTable("knowledge_events", {
  id: uuid("id").primaryKey(),
  sourceId: uuid("source_id").notNull().references(() => knowledgeSources.id),
  versionId: uuid("version_id").notNull().references(() => knowledgeVersions.id),
  actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
  state: text("state").notNull(),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }),
  effectiveUntil: timestamp("effective_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("knowledge_events_source_idx").on(table.sourceId, table.createdAt)]);

export const aiPolicies = pgTable("ai_policies", {
  inboxId: uuid("inbox_id").primaryKey().references(() => inboxes.id),
  mode: text("mode").notNull().default("off"),
  revision: integer("revision").notNull().default(1),
  agentName: text("agent_name").notNull().default("Assistant"),
  handoffMessage: text("handoff_message").notNull().default("Thanks. I am passing this to the team; someone will reply here."),
  autoDailyLimit: integer("auto_daily_limit").notNull().default(50),
  autoConversationGuard: integer("auto_conversation_guard").notNull().default(10),
  socialReply: boolean("social_reply").notNull().default(false),
  socialLine: text("social_line").notNull().default("Hi, I'm {agent}. Ask me a question and I'll answer from the approved sources."),
  clarifyOnce: boolean("clarify_once").notNull().default(false),
  answerAfterHandoff: boolean("answer_after_handoff").notNull().default(false),
  stillWaitingLine: text("still_waiting_line").notNull().default("Someone from the team will reply here. Meanwhile I can answer questions from the approved sources."),
  closerLine: text("closer_line").notNull().default(""),
  conversational: boolean("conversational").notNull().default(false),
});
export const embedSettings = pgTable("embed_settings", {
  inboxId: uuid("inbox_id").primaryKey().references(() => inboxes.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull().default(1),
  allowedOrigins: text("allowed_origins").array().notNull().default([]),
  title: text("title"),
  greeting: text("greeting").notNull().default("Let’s talk."),
  introHeading: text("intro_heading").notNull().default("How can we help?"),
  introBody: text("intro_body").notNull().default("Introduce yourself, then send a message. You can return to this conversation in this browser."),
  startLabel: text("start_label").notNull().default("Start conversation"),
  waitingLine: text("waiting_line").notNull().default("Your message is with the team. Replies appear here."),
  resolvedLine: text("resolved_line").notNull().default("Conversation resolved. Send a message to reopen it."),
  workingLine: text("working_line").notNull().default("The agent is preparing a reply…"),
  emailField: text("email_field").notNull().default("optional"),
  accent: text("accent"),
  launcherPosition: text("launcher_position").notNull().default("right"),
  markImage: text("mark_image"),
  copy: jsonb("copy").notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
// Slack (0017). Written through lib/slack with raw SQL; declared here so the schema names every table.
export const slackInboxSettings = pgTable("slack_inbox_settings", {
  inboxId: uuid("inbox_id").primaryKey().references(() => inboxes.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull().default(1),
  delivery: text("delivery").notNull().default("off"),
  webhookUrlBox: text("webhook_url_box"),
  webhookState: text("webhook_state"),
  content: text("content").notNull().default("full"),
  mention: text("mention").notNull().default("none"),
  mentionGroupId: text("mention_group_id"),
  // One person to notify instead of a group (0025). Exactly one of the two is set, which the table's own
  // constraints hold rather than this type.
  mentionUserId: text("mention_user_id"), mentionUserLabel: text("mention_user_label"),
  // When a chosen user group stopped resolving and notices started going to `@here` instead (0027); null while
  // the mention goes where it was configured.
  mentionFellBackAt: timestamp("mention_fell_back_at", { withTimezone: true }),
  channelId: text("channel_id"), channelUrl: text("channel_url"), channelLabel: text("channel_label"),
  channelState: text("channel_state").notNull().default("unchecked"), openThreadsFor: text("open_threads_for").notNull().default("needs_people"),
  mentionGroupLabel: text("mention_group_label"),
  // Replying from the thread (0020): "off", "visitor" (an unprefixed message reaches the
  // customer, `note:` keeps it in) or "note" (its mirror). Defaults to "off" — nothing
  // starts messaging customers because an install was upgraded.
  threadReplies: text("thread_replies").notNull().default("off"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export const slackDeliveries = pgTable("slack_deliveries", {
  id: uuid("id").primaryKey(), seq: bigserial("seq", { mode: "number" }).notNull(), connectionId: uuid("connection_id"),
  inboxId: uuid("inbox_id").notNull().references(() => inboxes.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "cascade" }),
  target: text("target").notNull(), channelKey: text("channel_key").notNull(), kind: text("kind").notNull(),
  ref: jsonb("ref").notNull().default({}), dedupeKey: text("dedupe_key").unique(), state: text("state").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0), nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp("locked_at", { withTimezone: true }), lockedBy: text("locked_by"), slackTs: text("slack_ts"), lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(), sentAt: timestamp("sent_at", { withTimezone: true }),
}, (table) => [index("slack_deliveries_conversation_idx").on(table.conversationId, table.seq), index("slack_deliveries_inbox_idx").on(table.inboxId, table.state)]);
export const slackPacing = pgTable("slack_pacing", {
  connectionKey: text("connection_key").notNull(), channelKey: text("channel_key").notNull(),
  nextPostAt: timestamp("next_post_at", { withTimezone: true }).notNull(),
}, (table) => [primaryKey({ columns: [table.connectionKey, table.channelKey] })]);
// WhatsApp (0021): one Cloud API sender per instance, its accepted webhooks and its outbox.
export const whatsappConnections = pgTable("whatsapp_connections", {
  id: uuid("id").primaryKey(), backend: text("backend").notNull().default("cloud"), state: text("state").notNull().default("active"),
  phoneNumberId: text("phone_number_id").notNull(), wabaId: text("waba_id"), displayNumber: text("display_number"), verifiedName: text("verified_name"),
  accessTokenBox: text("access_token_box"), appSecretBox: text("app_secret_box"), verifyTokenBox: text("verify_token_box"),
  keyVersion: integer("key_version").notNull().default(1),
  inboxId: uuid("inbox_id").references(() => inboxes.id, { onDelete: "set null" }),
  connectedBy: uuid("connected_by").references(() => users.id, { onDelete: "set null" }),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
  disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }), lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  lastSendAt: timestamp("last_send_at", { withTimezone: true }), lastError: text("last_error"), lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
});
export const whatsappInbound = pgTable("whatsapp_inbound", {
  id: uuid("id").primaryKey(), connectionId: uuid("connection_id").notNull().references(() => whatsappConnections.id, { onDelete: "cascade" }),
  dedupeKey: text("dedupe_key").notNull(), kind: text("kind").notNull(), body: jsonb("body").notNull().default({}),
  state: text("state").notNull().default("pending"), outcome: text("outcome"),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(), processedAt: timestamp("processed_at", { withTimezone: true }),
}, (table) => [uniqueIndex("whatsapp_inbound_dedupe_idx").on(table.connectionId, table.dedupeKey)]);
export const whatsappDeliveries = pgTable("whatsapp_deliveries", {
  id: uuid("id").primaryKey(), seq: bigserial("seq", { mode: "number" }).notNull(),
  connectionId: uuid("connection_id").notNull().references(() => whatsappConnections.id, { onDelete: "cascade" }),
  // 0039: null for a template an outreach product asked for (the person has not written).
  conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "cascade" }),
  messageId: uuid("message_id").references(() => messages.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), recipient: text("recipient").notNull(), state: text("state").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0), nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp("locked_at", { withTimezone: true }), lockedBy: text("locked_by"),
  wamid: text("wamid"), deliveryState: text("delivery_state"), lastError: text("last_error"), dedupeKey: text("dedupe_key").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(), sentAt: timestamp("sent_at", { withTimezone: true }),
  template: jsonb("template"), growthRef: text("growth_ref"), fennecContactId: text("fennec_contact_id"),
}, (table) => [index("whatsapp_deliveries_conversation_idx").on(table.conversationId, table.seq)]);
/** 0039: what an outreach product is told about WhatsApp, waiting until it is delivered, once per key. */
export const growthWhatsappReports = pgTable("growth_whatsapp_reports", {
  id: uuid("id").primaryKey(), dedupeKey: text("dedupe_key").notNull().unique(), kind: text("kind").notNull(),
  growthRef: text("growth_ref"), fennecContactId: text("fennec_contact_id"), code: text("code"), template: text("template"),
  state: text("state").notNull().default("pending"), attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(), sentAt: timestamp("sent_at", { withTimezone: true }),
});
/** 0043: a mention handed over from a marketing product's inbox, and the conversation it opened, once per mention. */
export const growthHandovers = pgTable("growth_handovers", {
  mentionId: text("mention_id").primaryKey(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("growth_handovers_conversation_idx").on(table.conversationId)]);

/** 0046: a conversation waiting for Fennec to say whose client its visitor is; `told_at` once that person has heard. */
export const ownerLookups = pgTable("owner_lookups", {
  conversationId: uuid("conversation_id").primaryKey().references(() => conversations.id, { onDelete: "cascade" }),
  askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(), attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow(), toldAt: timestamp("told_at", { withTimezone: true }),
}, (table) => [index("owner_lookups_due_idx").on(table.nextAttemptAt).where(sql`next_attempt_at is not null`)]);

/** 0049: an item on a work board made from a conversation, and whether the customer has heard that it is finished. */
export const conversationWork = pgTable("conversation_work", {
  id: uuid("id").primaryKey(), conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  itemId: text("item_id").notNull(), title: text("title").notNull(), url: text("url").notNull(),
  madeBy: uuid("made_by").references(() => users.id, { onDelete: "set null" }),
  madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
  doneAt: timestamp("done_at", { withTimezone: true }), toldAt: timestamp("told_at", { withTimezone: true }),
}, (table) => [unique().on(table.conversationId, table.itemId)]);

/** 0050: the page in Library a source's text was read from, and whether it has changed or gone since. */
export const knowledgePages = pgTable("knowledge_pages", {
  sourceId: uuid("source_id").primaryKey().references(() => knowledgeSources.id, { onDelete: "cascade" }),
  pageId: text("page_id").notNull(), url: text("url").notNull(), readAt: timestamp("read_at", { withTimezone: true }).notNull(),
  changedAt: timestamp("changed_at", { withTimezone: true }), goneAt: timestamp("gone_at", { withTimezone: true }), told: text("told"),
}, (table) => [index("knowledge_pages_page_idx").on(table.pageId)]);
/** 0050: the page a person began in Library from the answer they gave here. */
export const conversationPages = pgTable("conversation_pages", {
  conversationId: uuid("conversation_id").primaryKey().references(() => conversations.id, { onDelete: "cascade" }),
  pageId: text("page_id").notNull(), title: text("title").notNull(), url: text("url").notNull(),
  madeBy: uuid("made_by").references(() => users.id, { onDelete: "set null" }), madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
});

// Slack (0018): the app connection, thread mappings and accepted events.
export const slackConnections = pgTable("slack_connections", {
  id: uuid("id").primaryKey(), backend: text("backend").notNull().default("direct"), transport: text("transport").notNull().default("http"),
  state: text("state").notNull().default("active"), teamId: text("team_id").notNull(), teamName: text("team_name").notNull(),
  botUserId: text("bot_user_id").notNull(), botId: text("bot_id").notNull(),
  botTokenBox: text("bot_token_box"), signingSecretBox: text("signing_secret_box"), appTokenBox: text("app_token_box"),
  keyVersion: integer("key_version").notNull().default(1), source: text("source").notNull().default("settings"), envFingerprint: text("env_fingerprint"),
  connectedBy: uuid("connected_by").references(() => users.id, { onDelete: "set null" }),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(), disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
  urlVerifiedAt: timestamp("url_verified_at", { withTimezone: true }), lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  lastPostAt: timestamp("last_post_at", { withTimezone: true }), socketSeenAt: timestamp("socket_seen_at", { withTimezone: true }),
  lastError: text("last_error"), lastErrorAt: timestamp("last_error_at", { withTimezone: true }), revision: integer("revision").notNull().default(1),
});
export const slackThreads = pgTable("slack_threads", {
  conversationId: uuid("conversation_id").primaryKey().references(() => conversations.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").notNull().references(() => slackConnections.id, { onDelete: "cascade" }),
  channelId: text("channel_id").notNull(), threadTs: text("thread_ts"), openedReason: text("opened_reason").notNull(), openedMessageId: uuid("opened_message_id"),
  cardRenderedVersion: integer("card_rendered_version").notNull().default(0), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const slackInbound = pgTable("slack_inbound", {
  id: uuid("id").primaryKey(), connectionId: uuid("connection_id").notNull().references(() => slackConnections.id, { onDelete: "cascade" }),
  dedupeKey: text("dedupe_key").notNull(), kind: text("kind").notNull(), body: jsonb("body").notNull().default({}),
  state: text("state").notNull().default("pending"), outcome: text("outcome"),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(), processedAt: timestamp("processed_at", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(0), nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("slack_inbound_dedupe_idx").on(table.connectionId, table.dedupeKey)]);
// Which Culpeo account a Slack account is (0020). Written on the author's first relayed
// message and dropped when their Slack email changes or the Culpeo account is deactivated,
// so the next message re-resolves instead of trusting a stale row.
export const slackUserLinks = pgTable("slack_user_links", {
  connectionId: uuid("connection_id").notNull().references(() => slackConnections.id, { onDelete: "cascade" }),
  slackUserId: text("slack_user_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.connectionId, table.slackUserId] }),
  uniqueIndex("slack_user_links_user_idx").on(table.connectionId, table.userId),
]);
export const aiRuns = pgTable("ai_runs", {
  id: uuid("id").primaryKey(), inboxId: uuid("inbox_id").notNull().references(() => inboxes.id),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id),
  actorUserId: uuid("actor_user_id").references(() => users.id), requestId: uuid("request_id").notNull(),
  kind: text("kind").notNull(), origin: text("origin").notNull().default("staff"), state: text("state").notNull().default("queued"),
  conversationVersion: integer("conversation_version").notNull(), policyRevision: integer("policy_revision").notNull(), knowledgeRevision: integer("knowledge_revision").notNull(),
  body: text("body"), citations: jsonb("citations").notNull().default([]), messageIds: jsonb("message_ids").notNull().default([]), reason: text("reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }), completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [uniqueIndex("ai_runs_staff_request_idx").on(table.actorUserId, table.requestId).where(sql`actor_user_id is not null`), index("ai_runs_history_idx").on(table.conversationId, table.createdAt, table.id)]);
export const aiDailyBudgets = pgTable("ai_daily_budgets", {
  scope: text("scope").notNull(), day: date("day").notNull(), reserved: integer("reserved").notNull(),
}, (table) => [primaryKey({ columns: [table.scope, table.day] })]);
export const aiUsage = pgTable("ai_usage", {
  runId: uuid("run_id").primaryKey().references(() => aiRuns.id), provider: text("provider").notNull(),
  inputTokens: integer("input_tokens"), outputTokens: integer("output_tokens"), cacheWriteTokens: integer("cache_write_tokens"), cacheReadTokens: integer("cache_read_tokens"),
  latencyMs: integer("latency_ms"), outcome: text("outcome").notNull(), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const aiEvaluations = pgTable("ai_evaluations", {
  id: uuid("id").primaryKey(), ranAt: timestamp("ran_at", { withTimezone: true }).notNull().defaultNow(),
  mode: text("mode").notNull(), provider: text("provider").notNull(),
  cases: integer("cases").notNull(), passed: integer("passed").notNull(), providerCalls: integer("provider_calls").notNull(),
  corpusVersion: integer("corpus_version").notNull(), reportPath: text("report_path"), model: text("model"),
}, (table) => [index("ai_evaluations_recent_idx").on(table.ranAt)]);

// The MCP audit rail's six tables, in a file of their own so the fleet parity test can compare it whole.
export * from "./mcp-audit-schema";
// The suite event feed's outbox, the same way.
export * from "./suite-events-schema";
