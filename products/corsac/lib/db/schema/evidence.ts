import { customType, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { documents } from "./documents";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const auditEvents = pgTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "restrict" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    canonicalBytes: bytea("canonical_bytes").notNull(), // RFC 8785 source of truth (spec §7)
    actorName: text("actor_name"),
    actorEmail: text("actor_email"),
    authMethod: text("auth_method"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    presentedStateHash: text("presented_state_hash"),
    prevHash: text("prev_hash").notNull(), // hex
    eventHash: text("event_hash").notNull(), // hex
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("audit_doc_seq_uq").on(t.documentId, t.seq)],
);

export const accessLog = pgTable(
  "access_log",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull(),
    type: text("type").notNull(), // 'downloaded' | 'verified'
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("access_log_document_idx").on(t.documentId)],
);

// RFC 3161 timestamps over the audit-chain head (spec §6): each anchor binds
// the chain state at `seq` (head_hash) to a TSA token (DER, bytea).
export const chainAnchors = pgTable(
  "chain_anchors",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "restrict" }),
    seq: integer("seq").notNull(),
    headHash: text("head_hash").notNull(),
    tsaUrl: text("tsa_url").notNull(),
    tst: bytea("tst").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("chain_anchors_doc_seq_uq").on(t.documentId, t.seq)],
);

export const artifactRevisions = pgTable(
  "artifact_revisions",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "restrict" }),
    revision: integer("revision").notNull(),
    kind: text("kind").notNull(), // 'sealed' | 'timestamped' | 'dss'
    sha256: text("sha256").notNull(),
    fileKey: text("file_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("artifact_doc_rev_uq").on(t.documentId, t.revision)],
);
