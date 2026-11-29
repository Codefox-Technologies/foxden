/**
 * Export to PDF (design §10): a person asks for a doc's or an artifact's PDF, and the
 * delivery lane has the renderer make it, saved as a new version of a file page beside the source,
 * "<title>.pdf", with its provenance (`renders`).
 *
 * - **Asking** (`requestRender`) needs the edit right where the source lives, since the PDF is a page
 *   there too, and names a version: the one asked for, or the latest, cut from a live session first as
 *   a pin is (§6.6), so the PDF is always of a version that will never change. A render already waiting
 *   for that version is the answer to asking again. The `renders` row and its delivery are written in
 *   one transaction.
 * - **Making** (`runRender`, the lane's `library.deliver.render.pdf`) asks again whether the person
 *   may still write there, prints the version (lib/render/doc-html.ts), sends it to the renderer, and
 *   stores what comes back through the ordinary file upload (quota, the page lock, the extractor's scan)
 *   as channel `render`: onto the page an earlier PDF of the same source made, while it is still there,
 *   else a new page beside the source. The renderer's refusal is the page's own and final; a renderer
 *   that does not answer is tried again, and on the last try the render says so. A doc's PDF on a page the render
 *   makes is marked a rendition of the doc (H8, lib/pages/renditions.ts), so search answers the doc once; a page an
 *   earlier PDF made keeps whatever mark it has, which a person may have changed.
 * - **The flag** (§16.4). A PDF is flagged from the moment it is stored, as every file is, until the
 *   extractor has read it; its scan flags it if the text holds a credential, and a source that was
 *   flagged when it was printed keeps the PDF flagged whatever the scan finds (lib/files/extract.ts).
 */
import { spaceRightIncludes } from "@codefox/shared/access";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { env, renderer, renderSettings } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { pages, renders, spaces, versions, type RenderError, type RenderOptions } from "@/lib/db/schema";
import { artifactVersion, readBytes, readText } from "@/lib/artifacts/read";
import { readablePageImage } from "@/lib/files/read";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { uploadFilePage, uploadFileVersion, type FileUploaded, type InTransaction, type UploadRefusal } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import { markImported } from "@/lib/pages/renditions";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { readableSpace, type Viewer } from "@/lib/spaces/access";
import { pageAccess } from "@/lib/write/access";
import { pinnableVersion } from "@/lib/write/versions";
import { workspaceProfile } from "@/lib/settings/workspace";
import { brandOf, logoDataUrl } from "./brand";
import { companyLogoDataUrl, overCompany } from "./company-brand";
import { renderPdf, RendererUnreachable } from "@codefox/shared/render/client";
import { artifactHtml, artifactPage, docHtml, docPage, OWN_IMAGE, type PrintBrand } from "./doc-html";

export const RENDER_PDF = "library.deliver.render.pdf" as const;

export interface RenderView {
  id: string;
  status: "queued" | "done" | "failed";
  error: RenderError | null;
  message: string | null;
  sourceVersion: number;
  pages: number | null;
  /** The PDF's page, when the viewer can open it. */
  output: { pageId: string; title: string; version: number } | null;
  requestedAt: Date;
  finishedAt: Date | null;
}

export type RenderRequest =
  | { ok: true; render: RenderView; again: boolean }
  | { ok: false; reason: "not-configured" | "not-found" | "forbidden" | "mirrored" | "not-renderable" | "empty" | "no-such-version"; message: string };

const NOT_FOUND = { ok: false as const, reason: "not-found" as const, message: "There is no page with that id that you can open." };

/** A PDF's name beside its source. */
export const pdfTitle = (title: string) => `${title.replace(/\.pdf$/i, "")}.pdf`;

/** A person asks for a PDF of a doc or an artifact: of `version`, or of its latest (a live doc's session cut first). */
export async function requestRender(db: Db, input: { viewer: Viewer; pageId: string; version?: number | null }): Promise<RenderRequest> {
  if (!renderer()) return { ok: false, reason: "not-configured", message: "PDF export is off on this install: its operator has not set up the renderer." };
  const { viewer, pageId } = input;
  const access = await pageAccess(db, { organisationId: viewer.organisationId, actor: { id: viewer.id, kind: "person" }, pageId });
  if (!access) return NOT_FOUND;
  if (access.mirror) return { ok: false, reason: "mirrored", message: "This page is mirrored from git, and nothing is added beside it here: export it where it is written." };
  if (!spaceRightIncludes(access.right, "edit")) return { ok: false, reason: "forbidden", message: "A PDF is saved as a page beside this one, so it needs the edit right here." };
  if (access.page.kind === "file") return { ok: false, reason: "not-renderable", message: "This page is a file already: a doc or an interactive page exports to PDF." };

  const number = input.version ?? (await pinnableVersion(db, pageId, { authorIds: [] }));
  if (number === null) return { ok: false, reason: "empty", message: "Nothing has been saved to this page yet, so there is nothing to print." };
  const [v] = await db
    .select({ id: versions.id, number: versions.number, flagged: versions.credentialFlagged, title: pages.title })
    .from(versions)
    .innerJoin(pages, eq(pages.id, versions.pageId))
    .where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, pageId), eq(versions.number, number)));
  if (!v) return { ok: false, reason: "no-such-version", message: `This page has no version ${number}.` };

  const s = renderSettings();
  const options: RenderOptions = { paper: (await brandOf(db, viewer.organisationId)).paper, timeoutMs: s.timeoutMs, maxPages: s.maxPages };
  const made = await db.transaction(async (tx) => {
    const [waiting] = await tx.select({ id: renders.id }).from(renders).where(and(eq(renders.sourceVersionId, v.id), eq(renders.status, "queued"))).limit(1);
    if (waiting) return { id: waiting.id, again: true };
    const id = newId("rnd");
    await tx.insert(renders).values({
      id,
      organisationId: viewer.organisationId,
      sourcePageId: pageId,
      sourceVersionId: v.id,
      sourceVersion: v.number,
      sourceTitle: v.title,
      sourceKind: access.page.kind as "doc" | "artifact",
      sourceFlagged: v.flagged,
      options,
      requestedBy: viewer.id,
    });
    await enqueueDelivery(tx, RENDER_PDF, { renderId: id }, { idempotencyKey: `render:${id}` });
    return { id, again: false };
  });
  const [view] = await rendersOf(db, viewer, pageId, { ids: [made.id] });
  return { ok: true, render: view!, again: made.again };
}

/** The renders asked for of a page the viewer can read, newest first: each one's state, and its PDF where they can open it. */
export async function rendersOf(db: DbOrTx, viewer: Viewer, pageId: string, opts: { ids?: string[]; limit?: number } = {}): Promise<RenderView[]> {
  const [readable] = await db.select({ id: pages.id }).from(pages).innerJoin(spaces, eq(spaces.id, pages.spaceId)).where(and(eq(pages.id, pageId), readableSpace(viewer)));
  if (!readable) return [];
  const rows = await db
    .select({
      id: renders.id,
      status: renders.status,
      error: renders.error,
      message: renders.message,
      sourceVersion: renders.sourceVersion,
      pages: renders.pages,
      requestedAt: renders.requestedAt,
      finishedAt: renders.finishedAt,
      outputPageId: renders.outputPageId,
      outputVersion: versions.number,
    })
    .from(renders)
    .leftJoin(versions, eq(versions.id, renders.outputVersionId))
    .where(and(eq(renders.organisationId, viewer.organisationId), eq(renders.sourcePageId, pageId), opts.ids ? inArray(renders.id, opts.ids) : undefined))
    .orderBy(desc(renders.requestedAt))
    .limit(opts.limit ?? 5);
  const outputs = [...new Set(rows.map((r) => r.outputPageId).filter((x): x is string => !!x))];
  const open = outputs.length
    ? await db
        .select({ id: pages.id, title: pages.title })
        .from(pages)
        .innerJoin(spaces, eq(spaces.id, pages.spaceId))
        .where(and(inArray(pages.id, outputs), isNull(pages.trashedAt), readableSpace(viewer)))
    : [];
  const titles = new Map(open.map((p) => [p.id, p.title]));
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    error: r.error,
    message: r.message,
    sourceVersion: r.sourceVersion,
    pages: r.pages,
    output: r.status === "done" && r.outputPageId && titles.has(r.outputPageId) && r.outputVersion !== null ? { pageId: r.outputPageId, title: titles.get(r.outputPageId)!, version: r.outputVersion } : null,
    requestedAt: r.requestedAt,
    finishedAt: r.finishedAt,
  }));
}

export interface RunDeps {
  store?: BlobStore;
  fetchImpl?: typeof fetch;
  /** The lane's last try: a renderer that still does not answer fails the render instead of throwing. */
  lastAttempt?: boolean;
}

/** What the source's own images are, as the person who asked may see them, written in as data URLs. */
async function docImages(db: DbOrTx, store: BlobStore, viewer: Viewer, markdown: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const m of markdown.matchAll(/\/api\/pages\/[A-Za-z0-9_-]+\/images\/[0-9a-f]{64}/g)) {
    const src = m[0];
    const at = OWN_IMAGE.exec(src);
    if (!at || out.has(src)) continue;
    const blob = await readablePageImage(db, viewer, at[1]!, at[2]!);
    if (blob) out.set(src, `data:${blob.contentType};base64,${(await readBytes(store, blob.hash)).toString("base64")}`);
  }
  return out;
}

/** The lane's job: make the PDF a render names, or say why not. A render no longer queued is left as it is. */
export async function runRender(db: Db, renderId: string, deps: RunDeps = {}): Promise<void> {
  const store = deps.store ?? blobStore();
  const [r] = await db.select().from(renders).where(eq(renders.id, renderId));
  if (!r || r.status !== "queued") return;
  const fail = async (error: RenderError, message: string, extra: { pages?: number } = {}) => {
    await db
      .update(renders)
      .set({ status: "failed", error, message, finishedAt: new Date(), ...(extra.pages ? { pages: extra.pages } : {}) })
      .where(and(eq(renders.id, renderId), eq(renders.status, "queued")));
  };
  const url = renderer()?.url;
  if (!url) return fail("refused", "PDF export was switched off on this install before it was made.");
  if (!r.sourcePageId || !r.sourceVersionId) return fail("gone", "The page it was to be made from is gone.");

  // Asked again now, not when it was asked for: a right taken away since counts.
  const access = await pageAccess(db, { organisationId: r.organisationId, actor: { id: r.requestedBy, kind: "person" }, pageId: r.sourcePageId });
  if (!access || access.mirror || !spaceRightIncludes(access.right, "edit")) return fail("refused", "Whoever asked for it can no longer add pages beside its source.");
  const viewer: Viewer = { id: r.requestedBy, organisationId: r.organisationId, role: access.actor.role };
  const [source] = await db
    .select({ title: pages.title, parentId: pages.parentId, spaceId: pages.spaceId, markdown: versions.markdown, number: versions.number, savedAt: versions.createdAt, flagged: versions.credentialFlagged })
    .from(versions)
    .innerJoin(pages, eq(pages.id, versions.pageId))
    .where(and(eq(versions.id, r.sourceVersionId), isNull(versions.purgedAt)));
  if (!source) return fail("gone", "The version it was to be made from is gone.");

  const brand = await brandOf(db, r.organisationId);
  // The company's accent and logo from Foxden Admin wherever Library has set none (./company-brand.ts). This is the
  // delivery lane, so a first read of the profile waiting its two seconds holds up no page.
  const company = overCompany(brand, (await workspaceProfile())?.brand ?? null);
  const logo = company.companyLogoUrl ? await companyLogoDataUrl(company.companyLogoUrl) : await logoDataUrl(db, r.organisationId);
  const print: PrintBrand = { name: brand.name, accent: company.accent, logo, paper: brand.paper };
  const s = renderSettings();
  let html: string;
  let page;
  if (r.sourceKind === "doc") {
    const markdown = source.markdown ?? "";
    html = docHtml({ title: source.title, markdown, savedAt: source.savedAt, brand: print, images: await docImages(db, store, viewer, markdown), origin: env().BASE_URL });
    page = docPage({ title: source.title, brand: print });
  } else {
    const a = await artifactVersion(db, { organisationId: r.organisationId, pageId: r.sourcePageId }, { id: r.sourceVersionId });
    if (!a) return fail("gone", "The version it was to be made from is gone.");
    html = await artifactHtml({ html: await readText(store, a.entryHash), assets: a.assets, read: (hash) => readBytes(store, hash), scripts: a.sandboxFlag === null });
    page = artifactPage(print);
  }
  const options: RenderOptions = { paper: brand.paper, timeoutMs: s.timeoutMs, maxPages: s.maxPages };
  // What the source held when it was printed: the PDF keeps that flag (lib/files/extract.ts).
  await db.update(renders).set({ options, sourceFlagged: source.flagged }).where(eq(renders.id, renderId));

  let answer;
  try {
    answer = await renderPdf(url, { html, page, timeoutMs: s.timeoutMs, maxPages: s.maxPages }, { maxBytes: s.maxBytes, fetchImpl: deps.fetchImpl });
  } catch (err) {
    if (err instanceof RendererUnreachable && deps.lastAttempt) return fail("unreachable", "The renderer did not answer, however often it was asked. Its operator can see why in its log.");
    throw err;
  }
  if (!answer.ok) return fail(answer.error, answer.message, { pages: answer.pages });
  const pdf = answer.pdf;

  const earlier = await earlierOutput(db, r.organisationId, r.sourcePageId, source.spaceId);
  const done: InTransaction = async (tx, made) => {
    const [out] = await tx.select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, made.pageId), eq(versions.number, made.version)));
    if (!earlier && r.sourceKind === "doc") await markImported(tx, r.organisationId, [{ file: made.pageId, doc: r.sourcePageId! }]);
    await tx
      .update(renders)
      .set({ status: "done", outputPageId: made.pageId, outputVersionId: out!.id, pages: answer.pages, renderer: answer.renderer, finishedAt: new Date() })
      .where(eq(renders.id, renderId));
  };
  const actor = { ...viewer, kind: "person" as const };
  const fileName = pdfTitle(source.title);
  const note = `Made from ${source.title}, version ${source.number}`;
  const body = (async function* () {
    yield pdf;
  })();
  const saved: FileUploaded | UploadRefusal = earlier
    ? await uploadFileVersion({ actor, organisationId: r.organisationId, pageId: earlier, fileName, body, channel: "render", note, inTransaction: done }, { db, store })
    : await uploadFilePage({ actor, spaceId: source.spaceId, parentId: source.parentId, fileName, title: fileName, body, channel: "render", note, inTransaction: done }, { db, store });
  if (!saved.ok) return fail(saved.reason === "over-quota" ? "over-quota" : "refused", saved.message);
}

/** The page an earlier PDF of this source went to, while it is a live file page in the same space. */
async function earlierOutput(db: DbOrTx, organisationId: string, sourcePageId: string, spaceId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: pages.id })
    .from(renders)
    .innerJoin(pages, and(eq(pages.organisationId, renders.organisationId), eq(pages.id, renders.outputPageId)))
    .where(and(eq(renders.organisationId, organisationId), eq(renders.sourcePageId, sourcePageId), eq(renders.status, "done"), eq(pages.spaceId, spaceId), eq(pages.kind, "file"), isNull(pages.trashedAt)))
    .orderBy(desc(renders.finishedAt))
    .limit(1);
  return row?.id ?? null;
}

