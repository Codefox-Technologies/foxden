import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { requireLiveActor } from "./access";
import { organisationName } from "@/lib/org";

// A full, self-contained dump of everything an operator needs to read their
// history and knowledge base outside this product, or rebuild it elsewhere.
// Deliberately excludes: users.password_hash (never selected below — messages
// carry their own denormalized author_name, so authorship never requires
// touching that column), staff_sessions, read_keys, login_throttles and
// channel_identities (an internal, random-UUID correlation id with no meaning
// outside this instance).

export type ExportAttachment = { id: string; contentType: string; byteSize: number; url: string };
export type ExportMessage = {
  id: string; kind: "incoming" | "outgoing" | "note"; body: string; authorName: string;
  agentAuthored: boolean; createdAt: string; attachments: ExportAttachment[];
  /** Where it was written: "culpeo", or "slack" for a staff reply relayed from a thread (spec §9.4). */
  source: "culpeo" | "slack";
};
export type ExportConversation = {
  id: string; inboxId: string; contactId: string; subject: string; status: string;
  assigneeId: string | null; assigneeName: string | null; handledBy: string;
  createdAt: string; updatedAt: string; tags: string[]; messages: ExportMessage[];
};
export type ExportContact = { id: string; name: string; email: string | null; emailVerified: boolean; emailNotifications: boolean; createdAt: string };
export type ExportKnowledgeChunk = { ordinal: number; page: number | null; text: string };
export type ExportKnowledgeVersion = {
  id: string; number: number; title: string; audience: string; state: string;
  effectiveFrom: string | null; effectiveUntil: string | null;
  filename: string; mediaType: string; byteLength: number; sha256: string;
  extractedText: string; originalBase64: string;
  createdAt: string; publishedAt: string | null; chunks: ExportKnowledgeChunk[];
};
export type ExportKnowledgeSource = { id: string; inboxId: string; title: string; revision: number; versions: ExportKnowledgeVersion[] };
export type ExportBundle = {
  exportedAt: string;
  organisationName: string;
  inboxes: { id: string; name: string; slug: string }[];
  contacts: ExportContact[];
  conversations: ExportConversation[];
  knowledge: ExportKnowledgeSource[];
};

const iso = (value: Date | string): string => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null): string | null => (value === null ? null : iso(value));

export async function exportData(db: Database, actor: StaffUser): Promise<ExportBundle> {
  const live = await requireLiveActor(db, actor);
  if (live.role !== "admin") throw new AppError("forbidden", 403, "Only active managers can export instance data.");

  const inboxRows = await db.execute(sql`select id, name, slug from inboxes order by name, id`);

  const contactRows = await db.execute(sql`
    select id, name, email, email_verified as "emailVerified", email_notifications as "emailNotifications", created_at as "createdAt"
    from contacts order by created_at, id
  `);

  const conversationRows = await db.execute(sql`
    select c.id, c.inbox_id as "inboxId", c.contact_id as "contactId", c.subject, c.status,
      c.assignee_id as "assigneeId", assignee.name as "assigneeName", c.handled_by as "handledBy",
      c.created_at as "createdAt", c.updated_at as "updatedAt",
      coalesce((select array_agg(t.tag order by t.tag) from conversation_tags t where t.conversation_id = c.id), '{}') as tags
    from conversations c
    left join users assignee on assignee.id = c.assignee_id
    order by c.created_at, c.id
  `);

  const messageRows = await db.execute(sql`
    select m.id, m.conversation_id as "conversationId", m.kind, m.body, m.author_name as "authorName",
      m.agent_authored as "agentAuthored", m.source as "source", m.created_at as "createdAt",
      coalesce((
        select json_agg(json_build_object('id', a.id, 'contentType', a.content_type, 'byteSize', a.byte_size) order by a.created_at)
        from message_attachments a where a.message_id = m.id
      ), '[]'::json) as attachments
    from messages m
    order by m.created_at, m.id
  `);

  const sourceRows = await db.execute(sql`select id, inbox_id as "inboxId", revision, title from knowledge_sources order by created_at, id`);

  const versionRows = await db.execute(sql`
    select id, source_id as "sourceId", number, title, audience, state,
      effective_from as "effectiveFrom", effective_until as "effectiveUntil",
      filename, media_type as "mediaType", byte_length as "byteLength", sha256,
      extracted_text as "extractedText", original, created_at as "createdAt", published_at as "publishedAt"
    from knowledge_versions order by number, id
  `);

  const chunkRows = await db.execute(sql`select version_id as "versionId", ordinal, page, text from knowledge_chunks order by ordinal`);

  const messagesByConversation = new Map<string, ExportMessage[]>();
  for (const row of messageRows as unknown as { id: string; conversationId: string; kind: ExportMessage["kind"]; body: string; authorName: string; agentAuthored: boolean; source: ExportMessage["source"]; createdAt: string; attachments: { id: string; contentType: string; byteSize: number }[] }[]) {
    const list = messagesByConversation.get(row.conversationId) ?? [];
    list.push({
      id: row.id, kind: row.kind, body: row.body, authorName: row.authorName,
      agentAuthored: row.agentAuthored, source: row.source, createdAt: iso(row.createdAt),
      attachments: row.attachments.map((a) => ({ ...a, url: `/api/attachments/${a.id}` })),
    });
    messagesByConversation.set(row.conversationId, list);
  }

  const conversations: ExportConversation[] = (conversationRows as unknown as { id: string; inboxId: string; contactId: string; subject: string; status: string; assigneeId: string | null; assigneeName: string | null; handledBy: string; createdAt: string; updatedAt: string; tags: string[] }[]).map((row) => ({
    ...row, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt), messages: messagesByConversation.get(row.id) ?? [],
  }));

  const chunksByVersion = new Map<string, ExportKnowledgeChunk[]>();
  for (const row of chunkRows as unknown as { versionId: string; ordinal: number; page: number | null; text: string }[]) {
    const list = chunksByVersion.get(row.versionId) ?? [];
    list.push({ ordinal: row.ordinal, page: row.page, text: row.text });
    chunksByVersion.set(row.versionId, list);
  }

  const versionsBySource = new Map<string, ExportKnowledgeVersion[]>();
  for (const row of versionRows as unknown as { id: string; sourceId: string; number: number; title: string; audience: string; state: string; effectiveFrom: string | null; effectiveUntil: string | null; filename: string; mediaType: string; byteLength: number; sha256: string; extractedText: string; original: Uint8Array; createdAt: string; publishedAt: string | null }[]) {
    const list = versionsBySource.get(row.sourceId) ?? [];
    list.push({
      id: row.id, number: row.number, title: row.title, audience: row.audience, state: row.state,
      effectiveFrom: isoOrNull(row.effectiveFrom), effectiveUntil: isoOrNull(row.effectiveUntil),
      filename: row.filename, mediaType: row.mediaType, byteLength: row.byteLength, sha256: row.sha256,
      extractedText: row.extractedText, originalBase64: Buffer.from(row.original).toString("base64"),
      createdAt: iso(row.createdAt), publishedAt: isoOrNull(row.publishedAt),
      chunks: chunksByVersion.get(row.id) ?? [],
    });
    versionsBySource.set(row.sourceId, list);
  }

  const knowledge: ExportKnowledgeSource[] = (sourceRows as unknown as { id: string; inboxId: string; revision: number; title: string }[]).map((row) => ({
    ...row, versions: versionsBySource.get(row.id) ?? [],
  }));

  return {
    exportedAt: new Date().toISOString(),
    organisationName: organisationName(),
    inboxes: inboxRows as unknown as { id: string; name: string; slug: string }[],
    contacts: (contactRows as unknown as (Omit<ExportContact, "createdAt"> & { createdAt: string })[]).map((row) => ({ ...row, createdAt: iso(row.createdAt) })),
    conversations,
    knowledge,
  };
}

/**
 * The export handed out, as Settings' Download (`GET /api/export`) and `export_data` both hand it: the same bundle,
 * plus one `data_exported` row for Admin's Activity log. `get_export_summary` builds the bundle without this row,
 * because it hands none of it out.
 */
export async function exportDataRecorded(db: Database, actor: StaffUser): Promise<ExportBundle> {
  const bundle = await exportData(db, actor);
  await db.execute(sql`insert into audit_events (id, actor_user_id, action) values (${randomUUID()}, ${actor.id}, 'data_exported')`);
  return bundle;
}
