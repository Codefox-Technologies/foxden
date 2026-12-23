import { and, desc, eq, ilike, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import type { ReaderTokenVerifier } from "@codefox/shared/auth/reader-token.ts";
import { SUITE_MATERIAL_LIMITS, type SuiteMaterial, type SuiteMaterialFindRequest, type SuiteRecord } from "@codefox/shared/contracts/suite-graph.ts";
import { answerSuiteMaterial, readerVerifierFor } from "@codefox/shared/contracts/suite-read-route.ts";
import { decideAccess } from "@/lib/access/feed";
import { versionText } from "@/lib/ask/context";
import { env, type Env } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { pages, spaces, untrustedSources, users, versions } from "@/lib/db/schema";
import { deliverable, type DeliveredVersion } from "@/lib/outsiders/deliver";
import { keptFromRooms } from "@/lib/pages/classification";
import { activeSpace, type Viewer } from "@/lib/spaces/access";
import { LIBRARY_APP_ID } from "./app";

/**
 * The reader is the person the Admin-minted token names, active and allowed by the access feed. Material
 * is only what they read, in a space Ask may read, not marked internal or confidential, and only a version
 * that `deliverable()` lets leave. `offered` decides for both find and material, so they cannot disagree.
 * `outside_words` tells the studio to take no link from it. A refusal says nothing about why.
 */

const L = SUITE_MATERIAL_LIMITS;

const verifierFor = readerVerifierFor(LIBRARY_APP_ID);

/** The process's verifier, or null when this box has no central issuer. */
export function suiteReadVerifier(e: Pick<Env, "CODEFOX_AUTH_ISSUER"> = env()): ReaderTokenVerifier | null {
  return verifierFor(e.CODEFOX_AUTH_ISSUER?.trim().replace(/\/+$/, ""));
}

/** The person a verified token names, or null: unknown, switched off, or denied by the access feed. */
async function readerOf(dbx: DbOrTx, appUserId: string): Promise<Viewer | null> {
  const [row] = await dbx
    .select({ id: users.id, organisationId: users.organisationId, role: users.role, kind: users.kind })
    .from(users)
    .where(and(eq(users.id, appUserId), isNull(users.deactivatedAt)))
    .limit(1);
  if (!row || !logAccessDecision(row.id, await decideAccess(row.id))) return null;
  return { id: row.id, organisationId: row.organisationId, role: row.role, kind: row.kind };
}

const pageUrl = (base: string, id: string) => `${base}/p/${encodeURIComponent(id)}`;

const latest = sql<Date>`(SELECT max(v.created_at) FROM versions v WHERE v.page_id = ${pages.id} AND v.organisation_id = ${pages.organisationId})`;

/**
 * The one decision find and material share, so find never lists a page material would refuse. `open` is the spaces that
 * may be read: the viewer's own (`activeSpace`), or any not closed where nobody is looking and times alone are said.
 */
async function offered(dbx: DbOrTx, open: SQL, where: SQL | undefined, limit: number) {
  const rows = await dbx
    .select({
      id: pages.id,
      organisationId: pages.organisationId,
      title: pages.title,
      kind: pages.kind,
      audience: pages.audience,
      confidential: pages.confidential,
      space: { id: spaces.id, slug: spaces.slug, name: spaces.name },
      at: latest,
    })
    .from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(open, eq(spaces.askReads, true), isNull(pages.trashedAt), where))
    .orderBy(desc(latest), pages.id)
    // Twice the limit: a page marked so or whose latest version may not leave is dropped below, and the answer keeps the limit.
    .limit(limit * 2);
  const out: Array<(typeof rows)[number] & { version: DeliveredVersion }> = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    if (keptFromRooms(r)) continue;
    const delivered = await deliverable(dbx, { organisationId: r.organisationId, pageId: r.id }, "latest");
    if (!delivered.ok) continue;
    out.push({ ...r, version: delivered.version });
  }
  return out;
}

/** Pages the reader may have as material, by title and/or written since, newest first; each its latest version's time. */
async function findPages(dbx: DbOrTx, viewer: Viewer, request: SuiteMaterialFindRequest, base: string): Promise<SuiteRecord[]> {
  const rows = await offered(
    dbx,
    activeSpace(viewer),
    and(
      request.q ? ilike(pages.title, `%${request.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) : undefined,
      request.since ? sql`${latest} >= ${request.since}::timestamptz` : undefined,
    ),
    request.limit,
  );
  return rows.map((r) => ({
    ref: `page/${r.id}`,
    title: (r.title.trim() || "Untitled page").slice(0, 300),
    detail: r.space.name.slice(0, 300) || null,
    url: pageUrl(base, r.id),
    at: new Date(r.at ?? r.version.createdAt).toISOString(),
  }));
}

/**
 * When each of these pages last changed, for an app that took a page's text and asks whether it still holds, with
 * nobody at the screen (`pageTimes`). Times alone, by ids the app was given when a person chose the page. A page that
 * is not material for anybody now is left out.
 */
export async function pageTimesOf(dbx: DbOrTx, ids: string[]): Promise<Array<{ id: string; at: string }>> {
  const rows = await offered(dbx, and(isNull(spaces.deletedAt), isNull(spaces.archivedAt))!, inArray(pages.id, ids), ids.length);
  return rows.map((r) => ({ id: r.id, at: r.version.createdAt.toISOString() }));
}

/** One page as the reader may have it as material now, or null. */
async function readPage(dbx: DbOrTx, viewer: Viewer, pageId: string, base: string): Promise<SuiteMaterial | null> {
  const [page] = await offered(dbx, activeSpace(viewer), eq(pages.id, pageId), 1);
  if (!page) return null;
  const { version } = page;
  // A doc's paragraphs one by one, each as a reader reads it (the whole doc's text runs its blocks together); a file's
  // or an artifact's text as its extractor read it, by its blank lines.
  const end = { id: page.id, title: page.title, kind: page.kind, space: page.space };
  const chunks =
    page.kind === "doc" && version.markdown !== null
      ? await Promise.all(version.markdown.split(/\n\s*\n/).map((md) => versionText(dbx, viewer.organisationId, end, { id: version.id, markdown: md })))
      : [await versionText(dbx, viewer.organisationId, end, version)];
  if (chunks.every((c) => c === null)) return null;
  // In a doc every line of that is a block of its own (a list's item, a table's cell), so each stays a line here.
  const text = chunks.filter((c): c is string => c !== null).map((c) => (page.kind === "doc" ? c.replaceAll("\n", "\n\n") : c)).join("\n\n");
  const [outside] = await dbx
    .select({ n: sql<number>`count(*)::int` })
    .from(untrustedSources)
    .innerJoin(versions, and(eq(versions.organisationId, untrustedSources.organisationId), eq(versions.id, untrustedSources.versionId)))
    .where(and(eq(untrustedSources.organisationId, viewer.organisationId), eq(versions.pageId, pageId), lte(versions.number, version.number)));
  const lines: SuiteMaterial["lines"] = [];
  let total = 0;
  let cut = false;
  for (const para of text.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean)) {
    const words = para.slice(0, L.lineChars);
    if (lines.length >= L.lines || total + words.length > L.totalChars) {
      cut = true;
      break;
    }
    total += words.length;
    lines.push({ n: lines.length + 1, text: words });
  }
  return {
    ref: `page/${page.id}`,
    kind: "page",
    title: (page.title.trim() || "Untitled page").slice(0, L.title),
    at: version.createdAt.toISOString(),
    url: pageUrl(base, page.id),
    summary: [],
    speakers: [],
    lines,
    outside_words: (outside?.n ?? 0) > 0,
    cut,
  };
}

export function serveSuiteRead(req: Request, verify: ReaderTokenVerifier | null = suiteReadVerifier(), opts: { dbx?: DbOrTx; base?: string } = {}): Promise<Response> {
  const dbx = () => opts.dbx ?? getDb();
  const base = () => (opts.base ?? env().BASE_URL).replace(/\/+$/, "");
  return answerSuiteMaterial(req, {
    app: LIBRARY_APP_ID,
    verify,
    reader: (claims) => readerOf(dbx(), claims.app_user_id),
    find: (viewer, request) => findPages(dbx(), viewer, request, base()),
    read: (viewer, ref) => readPage(dbx(), viewer, ref.id, base()),
    onTokenRefused: (code) => console.warn(`[suite-read] token refused: ${code}`),
  });
}
