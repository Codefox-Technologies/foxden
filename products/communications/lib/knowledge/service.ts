import { createHash, randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { knowledgeChunks, knowledgeVersions } from "@/lib/db/schema";
import type { StaffUser } from "@/lib/auth/types";
import { canAccessInbox, notFound, requireLiveActor } from "@/lib/domain/access";
import { AppError } from "@/lib/errors";
import { chunkKnowledge, extractKnowledge } from "./import";
import { discardOriginal, readOriginal, storeOriginal } from "./originals";
import type { ImportKnowledgeInput, KnowledgeChunk, KnowledgeSource, KnowledgeSourceSummary, KnowledgeVersion, KnowledgeVersionEvent } from "./types";

const versionColumns = sql`v.id, v.source_id as "sourceId", v.number, v.title, v.audience, v.state,
  v.effective_from as "effectiveFrom", v.effective_until as "effectiveUntil", v.filename,
  v.media_type as "mediaType", v.byte_length as "byteLength", v.sha256,
  v.created_at as "createdAt", v.published_at as "publishedAt"`;
type VersionRow = Omit<KnowledgeVersion, "createdAt" | "publishedAt" | "effectiveFrom" | "effectiveUntil"> & {
  createdAt: Date | string; publishedAt: Date | string | null; effectiveFrom: Date | string | null; effectiveUntil: Date | string | null;
};
type SourceRow = Omit<KnowledgeSource, "versions" | "nextVersionBefore" | "publishedVersion">;
const iso = (date: Date | string | null): string | null => date === null ? null : new Date(date).toISOString();
const projectVersion = (v: VersionRow): KnowledgeVersion => ({ ...v, createdAt: iso(v.createdAt)!, publishedAt: iso(v.publishedAt), effectiveFrom: iso(v.effectiveFrom), effectiveUntil: iso(v.effectiveUntil) });
// What the worker heard is said once it has held for ten minutes: a page still being written, or a file still being
// scanned, is not news (lib/knowledge/pages.ts).
export const HELD = sql`now() - interval '10 minutes'`;
const pageColumn = (source: SQL) => sql`(select json_build_object('id', p.page_id, 'url', p.url,
  'state', case when p.gone_at < ${HELD} then 'gone' when p.changed_at < ${HELD} then 'changed' else 'current' end)
  from knowledge_pages p where p.source_id = ${source}) as page`;
function invalid(message: string): AppError { return new AppError("invalid_knowledge", 400, message); }
function changed(): AppError { return new AppError("knowledge_changed", 409, "Knowledge changed. Reload before trying again."); }
function checkRevision(actual: number, expected: number | undefined): void { if (actual !== expected) throw changed(); }
function checkId(id: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw invalid("Invalid knowledge identifier.");
}

export async function requireKnowledgeInbox(db: Database, actor: StaffUser, inboxId: string, adminOnly = false): Promise<StaffUser> {
  checkId(inboxId);
  const live = await requireLiveActor(db, actor);
  if (adminOnly && live.role !== "admin") throw new AppError("forbidden", 403, "Only active managers can manage knowledge.");
  if (!(await canAccessInbox(db, live, inboxId))) throw notFound();
  if (!(await db.execute(sql`select id from inboxes where id = ${inboxId} limit 1`)).length) throw notFound();
  return live;
}

async function readSource(db: Database, sourceId: string, beforeVersion?: number): Promise<KnowledgeSource> {
  const sources = await db.execute(sql`select id, inbox_id as "inboxId", revision, title, ${pageColumn(sql`knowledge_sources.id`)} from knowledge_sources where id = ${sourceId} limit 1`);
  const source = sources[0] as SourceRow | undefined;
  if (!source) throw notFound();
  const rows = await db.execute(sql`select ${versionColumns} from knowledge_versions v
    where v.source_id = ${sourceId} ${beforeVersion === undefined ? sql`` : sql`and v.number < ${beforeVersion}`}
    order by v.number desc limit 21`);
  const versions = (rows.slice(0, 20) as unknown as VersionRow[]).map(projectVersion);
  const published = await db.execute(sql`select ${versionColumns} from knowledge_versions v where v.source_id = ${sourceId} and v.state = 'published' limit 1`);
  return { ...source, publishedVersion: published[0] ? projectVersion(published[0] as unknown as VersionRow) : null, versions, nextVersionBefore: rows.length > 20 ? versions.at(-1)!.number : null };
}

export async function listKnowledge(db: Database, actor: StaffUser, input: { inboxId?: string; cursor?: string }): Promise<{ items: KnowledgeSourceSummary[]; nextCursor: string | null }> {
  if (input.cursor) checkId(input.cursor);
  if (input.inboxId) checkId(input.inboxId);
  const live = await requireLiveActor(db, actor);
  const rows = await db.execute(sql`
    with page as materialized (
      select s.id, s.inbox_id as "inboxId", s.revision, s.title from knowledge_sources s
      where (${live.role === "admin"} or exists (select 1 from inbox_grants g where g.inbox_id = s.inbox_id and g.user_id = ${live.id}))
      ${input.inboxId ? sql`and s.inbox_id = ${input.inboxId}` : sql``}
      ${input.cursor ? sql`and s.id > ${input.cursor}::uuid` : sql``}
      order by s.id limit 51
    )
    select page.id, page."inboxId", page.revision, page.title, ${pageColumn(sql`page.id`)},
      row_to_json(latest) as "latestVersion", row_to_json(published) as "publishedVersion"
    from page
    left join lateral (select ${versionColumns} from knowledge_versions v
      where v.source_id = page.id order by v.number desc limit 1) latest on true
    left join lateral (select ${versionColumns} from knowledge_versions v
      where v.source_id = page.id and v.state = 'published' limit 1) published on true
    order by page.id
  `);
  const items = (rows.slice(0, 50) as unknown as (SourceRow & { latestVersion: VersionRow | null; publishedVersion: VersionRow | null })[])
    .map((row) => ({ ...row, latestVersion: row.latestVersion ? projectVersion(row.latestVersion) : null,
      publishedVersion: row.publishedVersion ? projectVersion(row.publishedVersion) : null }));
  return { items, nextCursor: rows.length > 50 ? items.at(-1)!.id : null };
}

export async function getKnowledgeSource(db: Database, actor: StaffUser, sourceId: string, beforeVersion?: number): Promise<KnowledgeSource> {
  checkId(sourceId);
  if (beforeVersion !== undefined && (!Number.isInteger(beforeVersion) || beforeVersion < 1)) throw invalid("Invalid version cursor.");
  return db.transaction(async (tx) => {
    const live = await requireLiveActor(tx, actor);
    const rows = await tx.execute(sql`select inbox_id from knowledge_sources where id = ${sourceId} limit 1`);
    if (!rows[0] || !(await canAccessInbox(tx, live, String(rows[0].inbox_id)))) throw notFound();
    return readSource(tx, sourceId, beforeVersion);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function getKnowledgeVersion(db: Database, actor: StaffUser, input: { versionId: string; offset?: number }): Promise<{ version: KnowledgeVersion; chunks: KnowledgeChunk[]; nextOffset: number | null; history: KnowledgeVersionEvent[] }> {
  checkId(input.versionId);
  const offset = input.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > 2147483647) throw invalid("Invalid chunk offset.");
  return db.transaction(async (tx) => {
    const live = await requireLiveActor(tx, actor);
    const rows = await tx.execute(sql`select ${versionColumns}, s.inbox_id from knowledge_versions v
      join knowledge_sources s on s.id = v.source_id where v.id = ${input.versionId} limit 1`);
    const row = rows[0] as (VersionRow & { inbox_id: string }) | undefined;
    if (!row || !(await canAccessInbox(tx, live, row.inbox_id))) throw notFound();
    const { inbox_id: _inboxId, ...metadata } = row;
    const chunks = await tx.execute(sql`select id, version_id as "versionId", ordinal, page, text from knowledge_chunks
      where version_id = ${input.versionId} and ordinal >= ${offset} order by ordinal limit 11`);
    const events = await tx.execute(sql`select e.state, u.name as "actorName", e.created_at as "at", e.effective_from as "effectiveFrom", e.effective_until as "effectiveUntil"
      from knowledge_events e join users u on u.id = e.actor_user_id where e.version_id = ${input.versionId} order by e.created_at, e.id`);
    const history = events.map((e) => ({ state: e.state, actorName: e.actorName, at: iso(e.at as string)!, effectiveFrom: iso(e.effectiveFrom as string | null), effectiveUntil: iso(e.effectiveUntil as string | null) })) as KnowledgeVersionEvent[];
    return { version: projectVersion(metadata), chunks: chunks.slice(0, 10) as unknown as KnowledgeChunk[], nextOffset: chunks.length > 10 ? Number(chunks[9].ordinal) + 1 : null, history };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

/** The stored original bytes of a version, scoped like getKnowledgeVersion: an admin, or a member granted the source's inbox. */
export async function getKnowledgeVersionOriginal(db: Database, actor: StaffUser, versionId: string): Promise<{ original: Uint8Array; mediaType: string; filename: string }> {
  checkId(versionId);
  const row = await db.transaction(async (tx) => {
    const live = await requireLiveActor(tx, actor);
    const rows = await tx.execute(sql`select v.original, v.original_key as "originalKey", v.media_type as "mediaType", v.filename, s.inbox_id from knowledge_versions v
      join knowledge_sources s on s.id = v.source_id where v.id = ${versionId} limit 1`);
    const row = rows[0] as { original: Uint8Array | null; originalKey: string | null; mediaType: string; filename: string; inbox_id: string } | undefined;
    if (!row || !(await canAccessInbox(tx, live, row.inbox_id))) throw notFound();
    return row;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  // Outside the snapshot: the store may be another service (lib/knowledge/originals.ts).
  return { original: await readOriginal(row), mediaType: row.mediaType, filename: row.filename };
}

async function lockInbox(db: Database, inboxId: string): Promise<void> {
  const rows = await db.execute(sql`select id from inboxes where id = ${inboxId} for update`);
  if (!rows.length) throw notFound();
}

async function audit(db: Database, sourceId: string, versionId: string, actorId: string): Promise<void> {
  await db.execute(sql`insert into knowledge_events (id, source_id, version_id, actor_user_id, state, effective_from, effective_until)
    select ${randomUUID()}, ${sourceId}, id, ${actorId}, state, effective_from, effective_until from knowledge_versions where id = ${versionId}`);
}

export async function importKnowledge(db: Database, actor: StaffUser, input: ImportKnowledgeInput): Promise<KnowledgeSource> {
  const request = { ...input };
  await requireKnowledgeInbox(db, actor, request.inboxId, true);
  const title = request.title.trim();
  if (!title || title.length > 200) throw invalid("Title must contain between 1 and 200 characters.");
  if (!["external", "internal"].includes(request.audience)) throw invalid("Choose an external or internal audience.");
  if (request.sourceId) checkId(request.sourceId);
  if (!request.filename || request.filename.length > 255) throw invalid("Filename must contain between 1 and 255 characters.");
  if (request.bytes.byteLength < 1 || request.bytes.byteLength > 5 * 1024 * 1024) throw invalid("Upload a non-empty file of at most 5 MiB.");
  const original = Buffer.from(request.bytes);
  const pages = await extractKnowledge({ ...request, bytes: original });
  const chunks = chunkKnowledge(pages);
  const sha256 = createHash("sha256").update(original).digest("hex");
  // The original goes to the store first, under the version's own key, and is taken back if the version is not
  // saved: never inside the transaction, which holds the inbox's row.
  const versionId = randomUUID();
  const originalKey = await storeOriginal(versionId, original);
  return db.transaction(async (tx) => {
    await lockInbox(tx, request.inboxId);
    const live = await requireKnowledgeInbox(tx, actor, request.inboxId, true);
    const sourceId = request.sourceId ?? randomUUID();
    let number = 1;
    if (request.sourceId) {
      const rows = await tx.execute(sql`select revision from knowledge_sources where id = ${sourceId} and inbox_id = ${request.inboxId} for update`);
      if (!rows[0]) throw notFound();
      checkRevision(Number(rows[0].revision), request.expectedRevision);
      const latest = await tx.execute(sql`select number from knowledge_versions where source_id = ${sourceId} order by number desc limit 1`);
      number = Number(latest[0].number) + 1;
      await tx.execute(sql`update knowledge_sources set revision = revision + 1, title = ${title} where id = ${sourceId}`);
    } else {
      await tx.execute(sql`insert into knowledge_sources (id, inbox_id, revision, title) values (${sourceId}, ${request.inboxId}, 1, ${title})`);
    }
    await tx.insert(knowledgeVersions).values({ id: versionId, sourceId, number, title, audience: request.audience,
      filename: request.filename, mediaType: request.mediaType, byteLength: original.length, sha256, originalKey,
      extractedText: pages.map((page) => page.text).join("") });
    // A file put in a page's place ends the link: the source no longer says what the page says.
    if (!request.page) await tx.execute(sql`delete from knowledge_pages where source_id = ${sourceId}`);
    else {
      const [other] = await tx.execute(sql`select 1 from knowledge_pages p join knowledge_sources s on s.id = p.source_id
        where p.page_id = ${request.page.id} and s.inbox_id = ${request.inboxId} and s.id <> ${sourceId} limit 1`);
      if (other) throw new AppError("page_is_a_source", 409, "This page is a source for this inbox already.");
      await tx.execute(sql`insert into knowledge_pages (source_id, page_id, url, read_at) values (${sourceId}, ${request.page.id}, ${request.page.url}, ${request.page.at})
        on conflict (source_id) do update set page_id = excluded.page_id, url = excluded.url, read_at = excluded.read_at, changed_at = null, gone_at = null, told = null`);
    }
    await tx.insert(knowledgeChunks).values(chunks.map((chunk) => ({ ...chunk, id: randomUUID(), versionId })));
    await audit(tx, sourceId, versionId, live.id);
    return readSource(tx, sourceId);
  }).catch(async (error) => {
    await discardOriginal(db, versionId);
    throw error;
  });
}

type VersionIdentity = { source_id: string; inbox_id: string };
async function versionIdentity(db: Database, actor: StaffUser, versionId: string): Promise<VersionIdentity> {
  checkId(versionId);
  const live = await requireLiveActor(db, actor);
  if (live.role !== "admin") throw new AppError("forbidden", 403, "Only active managers can manage knowledge.");
  const rows = await db.execute(sql`select v.source_id, s.inbox_id from knowledge_versions v
    join knowledge_sources s on s.id = v.source_id where v.id = ${versionId} limit 1`);
  if (!rows[0]) throw notFound();
  return rows[0] as VersionIdentity;
}

export async function publishKnowledge(db: Database, actor: StaffUser, input: { versionId: string; expectedRevision: number; effectiveFrom: string; effectiveUntil: string | null; supersedesVersionId: string | null }): Promise<KnowledgeSource> {
  const identity = await versionIdentity(db, actor, input.versionId);
  const start = new Date(input.effectiveFrom);
  const end = input.effectiveUntil === null ? null : new Date(input.effectiveUntil);
  if (!input.effectiveFrom || !Number.isFinite(start.getTime()) || (end && (!Number.isFinite(end.getTime()) || end <= start))) throw invalid("Choose an effective start and an optional end later than the start.");
  if (input.supersedesVersionId !== null) checkId(input.supersedesVersionId);
  return db.transaction(async (tx) => {
    await lockInbox(tx, identity.inbox_id);
    const live = await requireKnowledgeInbox(tx, actor, identity.inbox_id, true);
    const sources = await tx.execute(sql`select revision from knowledge_sources where id = ${identity.source_id} for update`);
    checkRevision(Number(sources[0].revision), input.expectedRevision);
    const versions = await tx.execute(sql`select state, audience from knowledge_versions where id = ${input.versionId} limit 1`);
    if (versions[0].state !== "draft") throw changed();
    const prior = await tx.execute(sql`select id from knowledge_versions where source_id = ${identity.source_id} and state = 'published' limit 1`);
    if ((prior[0]?.id ?? null) !== input.supersedesVersionId) throw new AppError("knowledge_changed", 409, "Explicitly name the current published version to supersede it.");
    if (prior[0]) {
      await tx.execute(sql`update knowledge_versions set state = 'superseded' where id = ${prior[0].id}`);
      await audit(tx, identity.source_id, String(prior[0].id), live.id);
    }
    await tx.execute(sql`update knowledge_versions set state = 'published', effective_from = ${start.toISOString()},
      effective_until = ${end?.toISOString() ?? null}, published_at = now() where id = ${input.versionId}`);
    await audit(tx, identity.source_id, input.versionId, live.id);
    // Admin's Activity log reads audit_events; knowledge_events stays the version history.
    await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
      values (${randomUUID()}, ${identity.inbox_id}, ${live.id}, 'knowledge_published', ${JSON.stringify({ sourceId: identity.source_id, versionId: input.versionId, audience: versions[0].audience })}::jsonb)`);
    await tx.execute(sql`update knowledge_sources set revision = revision + 1 where id = ${identity.source_id}`);
    await tx.execute(sql`update inboxes set knowledge_revision = knowledge_revision + 1 where id = ${identity.inbox_id}`);
    return readSource(tx, identity.source_id);
  });
}

export async function withdrawKnowledge(db: Database, actor: StaffUser, input: { versionId: string; expectedRevision: number }): Promise<KnowledgeSource> {
  const identity = await versionIdentity(db, actor, input.versionId);
  return db.transaction(async (tx) => {
    await lockInbox(tx, identity.inbox_id);
    const live = await requireKnowledgeInbox(tx, actor, identity.inbox_id, true);
    const sources = await tx.execute(sql`select revision from knowledge_sources where id = ${identity.source_id} for update`);
    checkRevision(Number(sources[0].revision), input.expectedRevision);
    const versions = await tx.execute(sql`select state from knowledge_versions where id = ${input.versionId} limit 1`);
    if (versions[0].state === "superseded") throw changed();
    if (versions[0].state === "withdrawn") return readSource(tx, identity.source_id);
    await tx.execute(sql`update knowledge_versions set state = 'withdrawn' where id = ${input.versionId}`);
    await audit(tx, identity.source_id, input.versionId, live.id);
    await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
      values (${randomUUID()}, ${identity.inbox_id}, ${live.id}, 'knowledge_withdrawn', ${JSON.stringify({ sourceId: identity.source_id, versionId: input.versionId })}::jsonb)`);
    await tx.execute(sql`update knowledge_sources set revision = revision + 1 where id = ${identity.source_id}`);
    await tx.execute(sql`update inboxes set knowledge_revision = knowledge_revision + 1 where id = ${identity.inbox_id}`);
    return readSource(tx, identity.source_id);
  });
}
