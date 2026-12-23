/**
 * Never sent to a model: a page in an organisation with hybrid search off, in a space its managers keep
 * out, or in the trash; and a credential-flagged version, taken again once the flag clears. A
 * `bad_request` about one page is recorded on it, so it is not sent again until it changes; any other
 * refusal ends the pass.
 */
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { AiError, libraryEmbedder, type LibraryEmbedder } from "@/lib/ai/embedder";
import { chunkDoc, chunkText, type Chunk } from "./chunks";
import { currentModel, HYBRID_DEFAULT, vectorsReady } from "./hybrid-settings";

/** Pages one pass takes, and texts one call to the model carries. */
const PASS_PAGES = 24;
const CALL_TEXTS = 32;

export interface EmbedPass {
  embedded: number;
  sent: number;
  kept: number;
  /** A refusal that ended the pass, code-shaped. */
  stopped: string | null;
}

interface Candidate {
  page_id: string;
  organisation_id: string;
  version: number;
  kind: string;
  markdown: string | null;
  flagged: boolean;
  file_status: string | null;
  file_text: string | null;
}

type Plan = { page: Candidate; chunks: Chunk[]; vectors: Map<string, string>; kept: number; note: null | "flagged" | "pending" };

const errorCode = (err: unknown): string => (err instanceof Error && /^[\w.:-]{1,80}$/.test(err.message) ? err.message : "embed_failed");

async function candidates(db: Db, organisationId: string, model: string | null, limit: number): Promise<Candidate[]> {
  return (await db.execute(sql`
    SELECT ps.page_id, ps.organisation_id, ps.version, ps.kind, v.markdown, v.credential_flagged AS flagged,
           ft.status AS file_status, left(ft.text, 400000) AS file_text
      FROM page_search ps
      JOIN spaces s ON s.id = ps.space_id
      JOIN versions v ON v.page_id = ps.page_id AND v.number = ps.version
      LEFT JOIN file_texts ft ON ft.organisation_id = v.organisation_id AND ft.version_id = v.id
      LEFT JOIN page_embeddings pe ON pe.page_id = ps.page_id
     WHERE ps.organisation_id = ${organisationId} AND NOT ps.trashed AND s.hybrid_search IS NOT FALSE
       AND (pe.page_id IS NULL OR pe.version <> ps.version
            OR (pe.error = 'flagged' AND NOT v.credential_flagged)
            OR (pe.error = 'pending' AND ft.version_id IS NOT NULL)
            OR (${model}::text IS NOT NULL AND pe.model IS NOT NULL AND pe.model <> ${model}::text))
     ORDER BY ps.changed_at DESC, ps.page_id
     LIMIT ${limit}`)) as unknown as Candidate[];
}

async function plan(db: Db, page: Candidate, model: string | null): Promise<Plan> {
  if (page.flagged) return { page, chunks: [], vectors: new Map(), kept: 0, note: "flagged" };
  let chunks: Chunk[];
  if (page.markdown !== null) chunks = chunkDoc(page.markdown);
  else if (page.file_status === null) return { page, chunks: [], vectors: new Map(), kept: 0, note: "pending" };
  else chunks = page.file_status === "scanned" ? chunkText(page.file_text ?? "") : [];
  const vectors = new Map<string, string>();
  if (chunks.length && model) {
    const rows = (await db.execute(sql`
      SELECT text_hash, embedding::text AS embedding FROM page_chunks WHERE page_id = ${page.page_id} AND model = ${model}`)) as unknown as Array<{ text_hash: string; embedding: string }>;
    for (const r of rows) vectors.set(r.text_hash, r.embedding);
  }
  return { page, chunks, vectors, kept: chunks.filter((c) => vectors.has(c.hash)).length, note: null };
}

async function write(db: Db, p: Plan, model: string | null, error: string | null = null): Promise<void> {
  const { page } = p;
  const rows = error || p.note ? [] : p.chunks;
  await db.transaction(async (tx) => {
    await tx.execute(sql`DELETE FROM page_chunks WHERE page_id = ${page.page_id}`);
    for (const c of rows) {
      await tx.execute(sql`
        INSERT INTO page_chunks (page_id, organisation_id, ordinal, heading, excerpt, text_hash, model, embedding)
        VALUES (${page.page_id}, ${page.organisation_id}, ${c.ordinal}, ${c.heading}, ${c.excerpt}, ${c.hash}, ${model}, ${p.vectors.get(c.hash)!}::vector)`);
    }
    const embeddedModel = rows.length ? model : null;
    await tx.execute(sql`
      INSERT INTO page_embeddings (page_id, organisation_id, version, model, chunks, error, embedded_at)
      VALUES (${page.page_id}, ${page.organisation_id}, ${page.version}, ${embeddedModel}, ${rows.length}, ${error ?? p.note}, now())
      ON CONFLICT (page_id) DO UPDATE SET version = EXCLUDED.version, model = EXCLUDED.model, chunks = EXCLUDED.chunks,
        error = EXCLUDED.error, embedded_at = EXCLUDED.embedded_at`);
  });
}

async function recordStatus(db: Db, organisationId: string, said: { error: string | null; model?: string }): Promise<void> {
  const model = said.model ?? null;
  await db.execute(sql`
    INSERT INTO search_embed_status (organisation_id, model, error, error_at, updated_at)
    VALUES (${organisationId}, ${model}, ${said.error}, ${said.error ? sql`now()` : null}, now())
    ON CONFLICT (organisation_id) DO UPDATE SET model = coalesce(EXCLUDED.model, search_embed_status.model), error = EXCLUDED.error,
      error_at = coalesce(EXCLUDED.error_at, search_embed_status.error_at), updated_at = now()`);
}

type Item = { p: Plan; c: Chunk };

function calls(plans: Plan[]): Item[][] {
  const out: Item[][] = [];
  let current: Item[] = [];
  for (const p of plans) {
    const items = p.chunks.filter((c) => !p.vectors.has(c.hash)).map((c) => ({ p, c }));
    if (!items.length) continue;
    if (current.length && current.length + items.length > CALL_TEXTS) {
      out.push(current);
      current = [];
    }
    for (let i = 0; i < items.length; i += CALL_TEXTS) {
      const slice = items.slice(i, i + CALL_TEXTS);
      if (slice.length === CALL_TEXTS) out.push(slice);
      else current.push(...slice);
    }
  }
  if (current.length) out.push(current);
  return out;
}

/** One organisation's next pages. Throws nothing: a refusal is in the answer. */
async function passFor(db: Db, organisationId: string, embedder: LibraryEmbedder, pages: number): Promise<EmbedPass> {
  const out: EmbedPass = { embedded: 0, sent: 0, kept: 0, stopped: null };
  const model = await currentModel(db, organisationId, embedder.model);
  const plans = await Promise.all((await candidates(db, organisationId, model, pages)).map((c) => plan(db, c, model)));
  if (!plans.length) return out;
  out.kept = plans.reduce((n, p) => n + p.kept, 0);

  const refused = new Map<string, string>();
  const heard: { model: string | null } = { model: null };
  const send = async (items: Item[]): Promise<"ok" | "refused" | "stop"> => {
    try {
      const answer = await embedder.embed(items.map((i) => i.c.input), "document");
      answer.vectors.forEach((v, j) => items[j]!.p.vectors.set(items[j]!.c.hash, `[${v.join(",")}]`));
      heard.model = answer.model;
      out.sent += items.length;
      return "ok";
    } catch (err) {
      const code = errorCode(err);
      if (err instanceof AiError && err.kind === "bad_request") {
        if (new Set(items.map((i) => i.p.page.page_id)).size === 1) refused.set(items[0]!.p.page.page_id, code);
        return "refused";
      }
      out.stopped = code;
      return "stop";
    }
  };
  for (const call of calls(plans)) {
    const said = await send(call);
    if (said === "stop") break;
    if (said === "refused" && !refused.has(call[0]!.p.page.page_id)) {
      // A call of several pages the model will not take: each page alone, so only the one it refuses is marked.
      let stopped = false;
      for (const id of new Set(call.map((i) => i.p.page.page_id))) {
        if ((await send(call.filter((i) => i.p.page.page_id === id))) === "stop") {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
    }
  }

  const answered = heard.model;
  if (out.stopped) {
    await recordStatus(db, organisationId, { error: out.stopped, ...(answered ? { model: answered } : {}) });
    if (!answered) return out;
  }
  // Admin routed the embed tier to another model since the last pass: what was kept is of the old one, so only pages
  // made wholly now are written, the new model is recorded, and the rest are embedded again with it next pass.
  const switched = answered !== null && model !== null && answered !== model;
  const writeModel = answered ?? model;
  for (const p of plans) {
    const refusedCode = refused.get(p.page.page_id);
    if (refusedCode) {
      await write(db, p, null, refusedCode);
      continue;
    }
    if (!p.note && p.chunks.some((c) => !p.vectors.has(c.hash))) continue;
    if (switched && p.kept > 0) continue;
    await write(db, p, writeModel);
    out.embedded++;
  }
  if (!out.stopped) await recordStatus(db, organisationId, { error: null, ...(writeModel ? { model: writeModel } : {}) });
  return out;
}

/** A page moved into a space kept out loses its vectors first. */
export async function embedPending(db: Db, embedder: LibraryEmbedder = libraryEmbedder(), opts: { pages?: number; organisationId?: string } = {}): Promise<EmbedPass> {
  const total: EmbedPass = { embedded: 0, sent: 0, kept: 0, stopped: null };
  if (!embedder.configured || !(await vectorsReady(db))) return total;
  const only = opts.organisationId ? sql`AND ps.organisation_id = ${opts.organisationId}` : sql``;
  await db.execute(sql`
    DELETE FROM page_chunks c USING page_search ps, spaces s
     WHERE c.page_id = ps.page_id AND s.id = ps.space_id AND s.hybrid_search IS FALSE ${only}`);
  const orgs = (await db.execute(sql`
    SELECT o.id FROM organisations o LEFT JOIN search_settings ss ON ss.organisation_id = o.id
     WHERE coalesce(ss.hybrid_on, ${HYBRID_DEFAULT}) ${opts.organisationId ? sql`AND o.id = ${opts.organisationId}` : sql``} ORDER BY o.id`)) as unknown as Array<{ id: string }>;
  for (const { id } of orgs) {
    const pass = await passFor(db, id, embedder, opts.pages ?? PASS_PAGES);
    total.embedded += pass.embedded;
    total.sent += pass.sent;
    total.kept += pass.kept;
    if (pass.stopped) {
      total.stopped = pass.stopped;
      break;
    }
  }
  return total;
}
