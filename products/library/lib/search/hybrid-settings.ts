/**
 * The organisation's switch is an admin's: on for a new organisation, off for one that existed before the
 * feature, so an upgrade never switches it on. A space's is set by a person, never an agent, since it
 * decides what text goes to the embedding model.
 */
import { and, eq, sql } from "drizzle-orm";
import { requireSpaceRight, type Viewer } from "@/lib/spaces/access";
import type { DbOrTx } from "@/lib/db/client";
import { audit, searchEmbedStatus, searchSettings, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { libraryEmbedder, type AiMode, type LibraryEmbedder } from "@/lib/ai/embedder";

/** `o` is `organisations`. On for one made after 0052 ran, so an upgrade never switches it on. */
export const HYBRID_DEFAULT = sql`(o.created_at >= coalesce((SELECT applied_at FROM schema_migrations WHERE name = '0052_hybrid_search.sql'), '-infinity'::timestamptz))`;

class HybridSettingRefused extends Error {}

export type HybridState = "on" | "off" | "no-extension" | "no-embed-model";

/** What each state means, in words a person reads; never a variable's name. */
export const HYBRID_WORDS: Record<HybridState, string> = {
  on: "Search ranks pages by the words searched for and by what they mean, together.",
  off: "Search ranks pages by the words searched for alone.",
  "no-extension":
    "Search ranks pages by the words searched for alone: searching by meaning needs a part of the database this server does not have yet. Whoever looks after the server adds it.",
  "no-embed-model":
    "Search ranks pages by the words searched for alone: searching by meaning needs AI, which comes through Foxden Admin, and this server is not connected to it yet. Whoever looks after the server connects it.",
};

/**
 * Whoever switches it on, an admin's agent included, must be told this. Keep it true to what ./embed.ts
 * and ./hybrid.ts send.
 */
export const HYBRID_SENDS =
  "While it is on, the text of each page (an uploaded file's extracted text too), section by section, in every space not switched off for it, confidential pages and personal spaces included, " +
  "is sent through Foxden Admin's gateway to the embedding provider Admin names, and so is each search made on Search or by an agent. " +
  "Pages in the trash and credential-flagged versions are never sent.";

/** `HYBRID_SENDS` for a person, without the gateway's or the model's names. */
export const HYBRID_SENDS_SCREEN =
  "While it is on, the text of each page (an uploaded file's text too), section by section, in every space not switched off for it, confidential pages and personal spaces included, " +
  "is sent through Foxden Admin to the AI service it uses, and so is each search made on Search or by an agent. " +
  "Pages in the trash, and versions that look as if they hold a password or a key, are never sent.";

let vectorsCache: { ready: boolean; at: number } | null = null;

/** Whether the vectors table exists here (pgvector, 0052's `library_vector_search_schema`). Asked once a minute. */
export async function vectorsReady(db: DbOrTx): Promise<boolean> {
  if (vectorsCache && (vectorsCache.ready || Date.now() - vectorsCache.at < 60_000)) return vectorsCache.ready;
  const [row] = (await db.execute(sql`SELECT to_regclass('public.page_chunks') IS NOT NULL AS ready`)) as unknown as Array<{ ready: boolean }>;
  vectorsCache = { ready: Boolean(row?.ready), at: Date.now() };
  return vectorsCache.ready;
}

export async function hybridOn(db: DbOrTx, organisationId: string): Promise<boolean> {
  const [row] = (await db.execute(sql`
    SELECT coalesce(ss.hybrid_on, ${HYBRID_DEFAULT}) AS on
      FROM organisations o LEFT JOIN search_settings ss ON ss.organisation_id = o.id
     WHERE o.id = ${organisationId}`)) as unknown as Array<{ on: boolean }>;
  return row?.on ?? false;
}

export async function setHybridOn(db: DbOrTx, admin: Viewer, on: boolean): Promise<boolean> {
  if (admin.role !== "admin") throw new HybridSettingRefused("Only a manager can switch hybrid search on or off.");
  return db.transaction(async (tx) => {
    if ((await hybridOn(tx, admin.organisationId)) === on) return false;
    const set = { hybridOn: on, updatedBy: admin.id, updatedAt: new Date() };
    await tx.insert(searchSettings).values({ organisationId: admin.organisationId, ...set }).onConflictDoUpdate({ target: searchSettings.organisationId, set });
    await tx.insert(audit).values({ id: newId("aud"), organisationId: admin.organisationId, actorId: admin.id, action: "search.hybrid", subjectKind: "organisation", subjectId: admin.organisationId, detail: { to: on } });
    return true;
  });
}

/** Whether a space's pages are embedded (unset is on); null when there is no such space. */
export async function spaceHybrid(db: DbOrTx, spaceId: string): Promise<boolean | null> {
  const [row] = await db.select({ on: spaces.hybridSearch }).from(spaces).where(eq(spaces.id, spaceId));
  return row ? (row.on ?? true) : null;
}

/** Removes the vectors of a page, or of every page of a space, and what they were made from, so they are made again. */
export async function forgetVectors(tx: DbOrTx, of: { pageId: string } | { spaceId: string }): Promise<void> {
  const pages = "pageId" in of ? sql`${of.pageId}` : sql`(SELECT id FROM pages WHERE space_id = ${of.spaceId})`;
  const target = "pageId" in of ? sql`= ${pages}` : sql`IN ${pages}`;
  if (await vectorsReady(tx)) await tx.execute(sql`DELETE FROM page_chunks WHERE page_id ${target}`);
  await tx.execute(sql`DELETE FROM page_embeddings WHERE page_id ${target}`);
}

/**
 * Its managers', never an agent's, under the space's row lock. Off removes the space's vectors in the same
 * transaction.
 */
export async function setSpaceHybrid(db: DbOrTx, viewer: Viewer, spaceId: string, on: boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    await requireSpaceRight(tx, viewer, spaceId, "manage");
    const [me] = await tx.select({ kind: users.kind }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId)));
    if (me?.kind !== "person") throw new HybridSettingRefused("Whether a space is searched by meaning is changed by a person who manages it, on its settings.");
    if ((await spaceHybrid(tx, spaceId)) === on) return false;
    await tx.update(spaces).set({ hybridSearch: on }).where(eq(spaces.id, spaceId));
    if (!on) await forgetVectors(tx, { spaceId });
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "space.hybrid_search", subjectKind: "space", subjectId: spaceId, detail: { to: on } });
    return true;
  });
}

/** A page whose vectors came from another model is made again. */
export async function currentModel(db: DbOrTx, organisationId: string, boxModel: string | null): Promise<string | null> {
  if (boxModel) return boxModel;
  const [row] = await db.select({ model: searchEmbedStatus.model }).from(searchEmbedStatus).where(eq(searchEmbedStatus.organisationId, organisationId));
  return row?.model ?? null;
}

export interface HybridStatus {
  state: HybridState;
  /** The organisation's switch, whatever else is missing. */
  on: boolean;
  words: string;
  /** Which way embeddings go on this box: through Admin, or off. */
  embedder: AiMode;
  /** Pages whose vectors are of their latest version, of all the pages that are embedded (none in a space kept out). */
  progress: { embedded: number; pages: number };
  /** The embedder's last refusal, code-shaped, and when; null after a pass that went through. */
  lastError: { code: string; at: Date } | null;
}

/** An embedder refusal that says Admin has no embedding model to serve (`admin_503:embed_not_configured`), not a failed call. */
export const embedNotServed = (code: string): boolean => /not_configured|no_key/.test(code);

/** What hybrid search says while Admin is connected but cannot serve an embedding model yet. */
export const HYBRID_NOT_SERVED_WORDS =
  "Search ranks pages by the words searched for alone: searching by meaning needs AI, and Foxden Admin has no AI set up to prepare pages yet. Whoever looks after the server sets it up there.";

/** A refusal saying Admin has nothing to embed with is the same as no embedding model. */
export function hybridState(at: { on: boolean; vectors: boolean; configured: boolean; lastError: string | null }): { state: HybridState; words: string } {
  if (!at.on) return { state: "off", words: HYBRID_WORDS.off };
  if (!at.vectors) return { state: "no-extension", words: HYBRID_WORDS["no-extension"] };
  if (!at.configured) return { state: "no-embed-model", words: HYBRID_WORDS["no-embed-model"] };
  if (at.lastError && embedNotServed(at.lastError)) return { state: "no-embed-model", words: HYBRID_NOT_SERVED_WORDS };
  return { state: "on", words: HYBRID_WORDS.on };
}

/** Hybrid search for an organisation now: the state, in words, how far the vectors have got, and the last refusal. */
export async function hybridStatus(db: DbOrTx, organisationId: string, embedder: Pick<LibraryEmbedder, "mode" | "model" | "configured"> = libraryEmbedder()): Promise<HybridStatus> {
  const on = await hybridOn(db, organisationId);
  const ready = await vectorsReady(db);
  const model = await currentModel(db, organisationId, embedder.model);
  const [counts] = (await db.execute(sql`
    SELECT count(*)::int AS pages,
           count(*) FILTER (WHERE pe.version = ps.version AND (pe.chunks = 0 OR pe.model = ${model}))::int AS embedded
      FROM page_search ps
      JOIN spaces s ON s.id = ps.space_id
      LEFT JOIN page_embeddings pe ON pe.page_id = ps.page_id
     WHERE ps.organisation_id = ${organisationId} AND NOT ps.trashed AND ps.version IS NOT NULL AND s.hybrid_search IS NOT FALSE`)) as unknown as Array<{ pages: number; embedded: number }>;
  const [status] = await db.select().from(searchEmbedStatus).where(eq(searchEmbedStatus.organisationId, organisationId));
  const { state, words } = hybridState({ on, vectors: ready, configured: embedder.configured, lastError: status?.error ?? null });
  return {
    state,
    on,
    words,
    embedder: embedder.mode,
    progress: { embedded: counts?.embedded ?? 0, pages: counts?.pages ?? 0 },
    lastError: status?.error && status.errorAt ? { code: status.error, at: status.errorAt } : null,
  };
}
