import { mkdirSync, rmSync } from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";

// Before any module reads the environment: PDF export is on, against a renderer that is never dialled
// (every test hands its own fetch), and the file store is this test's own.
const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? "/tmp"}/library-render-int-${process.pid}`;
  process.env.LIBRARY_RENDERER_URL = "http://renderer.invalid:3482";
  process.env.LIBRARY_FILES_DIR = dir;
  return dir;
});
mkdirSync(root, { recursive: true });

import { getDb } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { audit, brands, fileTexts, jobOutbox, pages, renders, spaceMembers, versions } from "@/lib/db/schema";
import { extractVersion } from "@/lib/files/extract";
import { volumeStore } from "@/lib/files/store";
import { uploadDocImage } from "@/lib/files/upload";
import { createDeliveryLane } from "@/lib/outbox/worker";
import * as renderHandlers from "@/lib/outbox/handlers/render";
import { chunks, makePdf, PNG } from "@/lib/test/pdf";
import { seedArtifact } from "@/lib/test/artifacts";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { insertVersion } from "@/lib/write/versions";
import { setBrand, setBrandLogo } from "./brand";
import { madeFrom, madeFromWords } from "./provenance";
import { RENDER_PDF, rendersOf, requestRender, runRender } from "./jobs";

/**
 * PDF export (design §10, §16.4; docs/renderer.md) against a fake renderer: what it is sent, the version
 * and the provenance that come of its answer, its refusals, and the extractor's scan of the PDF. The fake
 * prints the page's visible text into a real PDF, so the real reader reads back what the page said.
 */
const db = () => getDb();
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const SECRET = "Zebra-Lamp-4471";

interface Sent {
  html: string;
  page: { size: string; footer?: string; cssPageSize?: boolean };
  timeoutMs: number;
  maxPages: number;
}

/** A renderer that answers as the real one does: a PDF of the page's visible text, or the refusal it is told to give. */
function fakeRenderer(answer: { refuse?: { status: number; error: string; message: string; pages?: number }; down?: boolean } = {}) {
  const sent: Sent[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const job = JSON.parse(String(init.body)) as Sent;
    sent.push(job);
    if (answer.down) throw new TypeError("fetch failed");
    if (answer.refuse) return new Response(JSON.stringify(answer.refuse), { status: answer.refuse.status, headers: { "content-type": "application/json" } });
    const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(job.html)?.[1] ?? job.html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, "");
    const text = main.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    return new Response(new Uint8Array(makePdf([text])), {
      status: 200,
      headers: { "content-type": "application/pdf", "x-render-pages": "1", "x-render-blocked": "0", "x-renderer-build": "fake-build", "x-renderer-chromium": "Fake Chromium 1", "x-renderer-image": "codefox-library-renderer:fake" },
    });
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}

async function seedDoc(markdown: string) {
  const org = await seedOrg();
  const admin = await seedPerson(org, { role: "admin" });
  const person = await seedPerson(org);
  const reader = await seedPerson(org);
  const space = await seedSpace(org, { members: [[person.id, "edit"], [reader.id, "read"], [admin.id, "manage"]] });
  const folder = await seedPage(org, space.id, { authorId: person.id, title: "Proposals" });
  const page = await seedPage(org, space.id, { authorId: person.id, title: "Apex terms", parentId: folder.id, markdown: "First draft." });
  const write = (md: string) => withPageLock(db(), page.id, (tx) => insertVersion(tx, { organisationId: org.id, pageId: page.id, markdown: md, authorIds: [person.id], channel: "editor" }));
  if (markdown) await write(markdown);
  return { org, admin, person, reader, space, folder, page, write };
}

const renderRow = async (id: string) => (await db().select().from(renders).where(eq(renders.id, id)))[0]!;
const versionRow = async (id: string) => (await db().select().from(versions).where(eq(versions.id, id)))[0]!;

describe("export to PDF", () => {
  it("saves the PDF as a version of a file page beside the doc, with where it came from", async () => {
    const s = await seedDoc("# Terms\n\nWe deliver in **four** weeks.\n\n![their pixel](https://tracker.example/p.gif)");
    const img = await uploadDocImage({ actor: { id: s.person.id, kind: "person" }, organisationId: s.org.id, pageId: s.page.id, body: chunks(PNG) }, { store });
    if (!img.ok) throw new Error(img.message);
    await s.write(`# Terms\n\nWe deliver in **four** weeks.\n\n![chart](${img.url})\n\n![their pixel](https://tracker.example/p.gif)`);
    await setBrand(db(), s.admin, { name: "Acme Studio", accent: "#2F7A6C", paper: "Letter" });
    await setBrandLogo(db(), s.admin, PNG);

    const asked = await requestRender(db(), { viewer: s.person, pageId: s.page.id });
    if (!asked.ok) throw new Error(asked.message);
    expect(asked.render).toMatchObject({ status: "queued", sourceVersion: 3, output: null });
    // Asked again while it waits: the same render, and one delivery.
    const again = await requestRender(db(), { viewer: s.person, pageId: s.page.id });
    expect(again.ok && again.render.id).toBe(asked.render.id);
    expect(again.ok && again.again).toBe(true);
    const queued = await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, RENDER_PDF), sql`${jobOutbox.payload}->>'renderId' = ${asked.render.id}`));
    expect(queued).toHaveLength(1);

    const fake = fakeRenderer();
    await runRender(db(), asked.render.id, { store, fetchImpl: fake.fetchImpl });

    // What the renderer was sent: the brand, the doc's own image written in, the other site's as words, nothing to fetch.
    const [job] = fake.sent;
    expect(job!.html).toContain("Acme Studio");
    expect(job!.html).toContain("--fx-accent: #2f7a6c");
    expect(job!.html).toContain(`src="data:image/png;base64,${PNG.toString("base64")}" alt="chart"`);
    expect(job!.html).toContain("Image from tracker.example, not included");
    expect(job!.html).not.toMatch(/(src|href)="(https?:)?\/\/(?!library)/);
    expect(job!.page.size).toBe("Letter");
    // The printed page names the doc, not a version number (the reader never sees the version list).
    expect(job!.page.footer).toContain("Apex terms</span>");
    expect(job!.page.footer).not.toContain("version");
    expect(job!.html).toMatch(/Saved \d{1,2} \w+ \d{4}/);
    expect(job!.maxPages).toBe(500);
    expect(job!.timeoutMs).toBe(60_000);

    const done = await renderRow(asked.render.id);
    expect(done).toMatchObject({ status: "done", sourcePageId: s.page.id, sourceVersion: 3, sourceKind: "doc", pages: 1, requestedBy: s.person.id, error: null });
    expect(done.renderer).toEqual({ build: "fake-build", chromium: "Fake Chromium 1", image: "codefox-library-renderer:fake" });
    expect(done.options).toEqual({ paper: "Letter", timeoutMs: 60_000, maxPages: 500 });
    const out = await versionRow(done.outputVersionId!);
    expect(out).toMatchObject({ channel: "render", number: 1, fileName: "Apex terms.pdf", note: "Made from Apex terms, version 3", authorIds: [s.person.id] });
    const [pdfPage] = await db().select().from(pages).where(eq(pages.id, done.outputPageId!));
    // The doc's PDF is its rendition (H8): search answers the doc once.
    expect(pdfPage).toMatchObject({ kind: "file", title: "Apex terms.pdf", spaceId: s.space.id, parentId: s.folder.id, renditionOf: s.page.id });

    // History, the file's versions and read_page say where it came from.
    const made = await madeFrom(db(), s.reader, done.outputPageId!);
    expect(made.get(1)).toMatchObject({ pageId: s.page.id, title: "Apex terms", version: 3, kind: "doc", state: "here" });
    expect(madeFromWords(made.get(1)!)).toBe("Made from Apex terms, version 3");
    const views = await rendersOf(db(), s.reader, s.page.id);
    expect(views[0]).toMatchObject({ id: asked.render.id, status: "done", output: { pageId: done.outputPageId, title: "Apex terms.pdf", version: 1 } });

    // The PDF is scanned like any file: clean, it is unflagged.
    expect(out.credentialFlagged).toBe(true);
    await extractVersion(db(), store, out.id);
    expect((await db().select().from(fileTexts).where(eq(fileTexts.versionId, out.id)))[0]).toMatchObject({ status: "scanned" });
    expect((await versionRow(out.id)).credentialFlagged).toBe(false);

    // A later version's PDF is the next version of the same file page.
    await s.write("# Terms\n\nWe deliver in **three** weeks.");
    const second = await requestRender(db(), { viewer: s.person, pageId: s.page.id });
    if (!second.ok) throw new Error(second.message);
    await runRender(db(), second.render.id, { store, fetchImpl: fakeRenderer().fetchImpl });
    const next = await renderRow(second.render.id);
    expect(next.outputPageId).toBe(done.outputPageId);
    expect((await versionRow(next.outputVersionId!)).number).toBe(2);
    expect((await madeFrom(db(), s.person, done.outputPageId!)).get(2)).toMatchObject({ version: 4 });
    // A person who took the mark off keeps it off: a later PDF onto the same page changes no mark.
    await db().update(pages).set({ renditionOf: null }).where(eq(pages.id, done.outputPageId!));
    await s.write("# Terms\n\nWe deliver in **two** weeks.");
    const third = await requestRender(db(), { viewer: s.person, pageId: s.page.id });
    if (!third.ok) throw new Error(third.message);
    await runRender(db(), third.render.id, { store, fetchImpl: fakeRenderer().fetchImpl });
    expect((await renderRow(third.render.id)).outputPageId).toBe(done.outputPageId);
    expect((await db().select().from(pages).where(eq(pages.id, done.outputPageId!)))[0]!.renditionOf).toBeNull();

    // Brand changes are audited, and only an admin's.
    expect((await db().select().from(audit).where(and(eq(audit.organisationId, s.org.id), eq(audit.action, "brand.set")))).length).toBe(1);
    await expect(setBrand(db(), s.person, { name: "Mine", accent: null, paper: "A4" })).rejects.toThrow("Only a manager");
    expect((await db().select().from(brands).where(eq(brands.organisationId, s.org.id)))[0]).toMatchObject({ name: "Acme Studio", accent: "#2f7a6c", logoType: "image/png" });
  });

  it("a source holding a credential yields a flagged PDF: by the PDF's own scan, and by the source's flag where the text does not show it", async () => {
    const s = await seedDoc(`Staging login password: ${SECRET}`);
    const asked = await requestRender(db(), { viewer: s.person, pageId: s.page.id });
    if (!asked.ok) throw new Error(asked.message);
    expect((await renderRow(asked.render.id)).sourceFlagged).toBe(true);
    await runRender(db(), asked.render.id, { store, fetchImpl: fakeRenderer().fetchImpl });
    const out = (await renderRow(asked.render.id)).outputVersionId!;
    await extractVersion(db(), store, out);
    const text = (await db().select().from(fileTexts).where(eq(fileTexts.versionId, out)))[0]!;
    expect(text.status).toBe("scanned");
    expect(text.text).not.toContain(SECRET);
    expect((await versionRow(out)).credentialFlagged).toBe(true);

    // An artifact whose credential is in a script: the PDF's text never shows it, the flag stays.
    const art = await seedArtifact(s.person, s.space.id, { title: "Dashboard", html: `<!doctype html><html><body><h1>Pipeline</h1><script>const login = "password: ${SECRET}";</script></body></html>` }, { store });
    expect(art.credentialFlagged).toBe(true);
    const fake = fakeRenderer();
    const askedArt = await requestRender(db(), { viewer: s.person, pageId: art.pageId });
    if (!askedArt.ok) throw new Error(askedArt.message);
    await runRender(db(), askedArt.render.id, { store, fetchImpl: fake.fetchImpl });
    expect(fake.sent[0]!.html).toContain('http-equiv="Content-Security-Policy"');
    expect(fake.sent[0]!.page.cssPageSize).toBe(true);
    const artOut = (await renderRow(askedArt.render.id)).outputVersionId!;
    await extractVersion(db(), store, artOut);
    const artText = (await db().select().from(fileTexts).where(eq(fileTexts.versionId, artOut)))[0]!;
    expect(artText).toMatchObject({ status: "scanned" });
    expect(artText.text).toContain("Pipeline");
    expect(artText.text).not.toContain(SECRET);
    expect((await versionRow(artOut)).credentialFlagged).toBe(true);
  });

  it("records the renderer's refusal, makes no page, and is never tried again", async () => {
    const s = await seedDoc("Six hundred pages.");
    for (const [error, status] of [["too-many-pages", 422], ["deadline", 422], ["out-of-memory", 422]] as const) {
      const asked = await requestRender(db(), { viewer: s.person, pageId: s.page.id });
      if (!asked.ok) throw new Error(asked.message);
      await runRender(db(), asked.render.id, { store, fetchImpl: fakeRenderer({ refuse: { status, error, message: `refused: ${error}`, ...(error === "too-many-pages" ? { pages: 600 } : {}) } }).fetchImpl });
      expect(await renderRow(asked.render.id)).toMatchObject({ status: "failed", error, message: `refused: ${error}`, outputVersionId: null, outputPageId: null, ...(error === "too-many-pages" ? { pages: 600 } : {}) });
    }
    expect(await db().select().from(pages).where(and(eq(pages.spaceId, s.space.id), eq(pages.kind, "file")))).toHaveLength(0);
  });

  it("tries an unreachable renderer again, and says so on the last try", async () => {
    const s = await seedDoc("Waiting.");
    const asked = await requestRender(db(), { viewer: s.person, pageId: s.page.id });
    if (!asked.ok) throw new Error(asked.message);
    await expect(runRender(db(), asked.render.id, { store, fetchImpl: fakeRenderer({ down: true }).fetchImpl })).rejects.toThrow("did not answer");
    expect((await renderRow(asked.render.id)).status).toBe("queued");
    await expect(runRender(db(), asked.render.id, { store, fetchImpl: fakeRenderer({ refuse: { status: 503, error: "draining", message: "stopping" } }).fetchImpl })).rejects.toThrow("503");
    await runRender(db(), asked.render.id, { store, fetchImpl: fakeRenderer({ down: true }).fetchImpl, lastAttempt: true });
    expect(await renderRow(asked.render.id)).toMatchObject({ status: "failed", error: "unreachable" });
  });

  it("refuses who may not ask, and a right taken away before it runs", async () => {
    const s = await seedDoc("Terms.");
    expect(await requestRender(db(), { viewer: s.reader, pageId: s.page.id })).toMatchObject({ ok: false, reason: "forbidden" });
    const outsider = await seedPerson(await seedOrg());
    expect(await requestRender(db(), { viewer: outsider, pageId: s.page.id })).toMatchObject({ ok: false, reason: "not-found" });
    expect(await rendersOf(db(), outsider, s.page.id)).toEqual([]);
    expect(await requestRender(db(), { viewer: s.person, pageId: s.page.id, version: 9 })).toMatchObject({ ok: false, reason: "no-such-version" });

    const asked = await requestRender(db(), { viewer: s.person, pageId: s.page.id });
    if (!asked.ok) throw new Error(asked.message);
    await db().update(spaceMembers).set({ spaceRight: "read" }).where(and(eq(spaceMembers.spaceId, s.space.id), eq(spaceMembers.userId, s.person.id)));
    const fake = fakeRenderer();
    await runRender(db(), asked.render.id, { store, fetchImpl: fake.fetchImpl });
    expect(fake.sent).toHaveLength(0);
    expect(await renderRow(asked.render.id)).toMatchObject({ status: "failed", error: "refused" });
  });

  it("is the delivery lane's job: the handler leases it and the PDF is made", async () => {
    const s = await seedDoc("Through the lane.");
    const asked = await requestRender(db(), { viewer: s.person, pageId: s.page.id });
    if (!asked.ok) throw new Error(asked.message);
    vi.stubGlobal("fetch", fakeRenderer().fetchImpl);
    try {
      const lane = createDeliveryLane(db(), { handlers: [renderHandlers] });
      expect(lane.kinds).toEqual([RENDER_PDF]);
      for (let i = 0; i < 5 && (await renderRow(asked.render.id)).status === "queued"; i++) await lane.tick("render-test");
    } finally {
      vi.unstubAllGlobals();
    }
    expect((await renderRow(asked.render.id)).status).toBe("done");
  });
});
