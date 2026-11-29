import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildLibraryFiling, signLibraryFiling, type LibraryFiling } from "@codefox/shared/contracts/library-filing.ts";
import { serveSuiteFile } from "@codefox/shared/files/serve.ts";
import { POST } from "@/app/api/suite/documents/route";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { audit, organisations, pages, spaceMembers, spaces, suiteFilings, users, versions } from "@/lib/db/schema";
import { volumeStore } from "@/lib/files/store";
import { newId } from "@/lib/ids";
import { seedDocPage, type Seeded } from "@/lib/test/factories";
import { typeIdOf } from "@/lib/test/space-types";
import { receiveFiling } from "./filing";

/**
 * The suite's documents filed here, against stand-ins for Corsac and
 * Fennec whose file doors are the shared `serveSuiteFile`, the very handler each product's route calls: a signed
 * document lands in Corsac's own space under "Signed documents", readable by admins; its next version lands on the
 * same page; a resent filing files nothing twice; a Fennec document for a client lands in the client's space; a
 * file that is not what was described is refused; one product's secret cannot file as another.
 */

const SECRETS = vi.hoisted(() => {
  const s = { corsac: "library-corsac-pair-secret-for-filing-0123456789", fennec: "library-fennec-pair-secret-for-filing-0123456789" };
  process.env.LIBRARY_CORSAC_SECRET = s.corsac;
  process.env.CORSAC_ORIGIN = "https://sign.filing.test";
  process.env.LIBRARY_FENNEC_SECRET = s.fennec;
  process.env.FENNEC_ORIGIN = "https://crm.filing.test";
  return s;
});
const ORIGIN = { corsac: "https://sign.filing.test", fennec: "https://crm.filing.test" } as const;

const root = mkdtempSync(path.join(os.tmpdir(), "library-filing-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** A product's file door, as its route serves it: the shared handler, Library its one reader. */
function product(source: "corsac" | "fennec", orgId: string, files: Map<string, Uint8Array>, opts: { privateIds?: Set<string> } = {}) {
  const asked: string[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(String(input), init);
    const objectId = decodeURIComponent(new URL(request.url).pathname.split("/").at(-1)!);
    asked.push(objectId);
    return serveSuiteFile({
      request,
      objectId,
      readers: { library: SECRETS[source] },
      orgId,
      log: () => {},
      resolve: async ({ objectId: id }) => {
        if (opts.privateIds?.has(id)) return { ok: false, code: "not_exportable" };
        const bytes = files.get(id);
        return bytes ? { ok: true, body: bytes, size: bytes.byteLength, contentType: "application/pdf", filename: `${id}.pdf` } : { ok: false, code: "not_found" };
      },
    });
  }) as typeof fetch;
  return { impl, asked };
}

interface Org {
  s: Seeded;
  domain: string;
  memberId: string;
}

async function org(): Promise<Org> {
  const s = await seedDocPage();
  const [{ domain }] = (await getDb().select({ domain: organisations.domain }).from(organisations).where(eq(organisations.id, s.organisationId))) as [{ domain: string }];
  const memberId = newId("usr");
  await getDb().insert(users).values({ id: memberId, organisationId: s.organisationId, email: `rep@${domain}`, name: "Rep One", role: "member" });
  return { s, domain, memberId };
}

function pdf(label: string) {
  return new TextEncoder().encode(`%PDF-1.7 ${label}\n`);
}

function signed(o: Org, files: Map<string, Uint8Array>, over: { documentId?: string; version?: number; label?: string; createdBy?: string | null } = {}): LibraryFiling {
  const documentId = over.documentId ?? "doc_sow";
  const version = over.version ?? 1;
  const objectId = `art_${documentId.slice(4)}_${version}`;
  const bytes = pdf(over.label ?? `${documentId} v${version}`);
  files.set(objectId, bytes);
  return buildLibraryFiling({
    source: "corsac",
    orgId: o.s.organisationId,
    document: { id: documentId, version, title: "SOW, Acme", kind: "signed", url: `${ORIGIN.corsac}/documents/${documentId}`, createdAt: new Date(Date.UTC(2026, 10, version)).toISOString(), note: null },
    visibility: "org",
    client: null,
    file: { orgId: o.s.organisationId, app: "corsac", objectId, filename: "SOW, Acme.pdf", contentType: "application/pdf", bytes: bytes.byteLength, sha256: sha(bytes), href: `${ORIGIN.corsac}/api/files/${objectId}` },
    createdBy: over.createdBy === null ? null : { email: over.createdBy ?? `Rep@${o.domain}`, name: "Rep One" },
    people: [{ email: "cfo@acme.test", name: "Ada CFO" }],
  });
}

async function pageOf(o: Org, key: string) {
  const [page] = await getDb().select().from(pages).where(and(eq(pages.organisationId, o.s.organisationId), eq(pages.importKey, key)));
  return page;
}

describe("filing a Corsac signed document", () => {
  it("lands it in Corsac's own space, readable by managers, under Signed documents, credited and linked back", async () => {
    const o = await org();
    const files = new Map<string, Uint8Array>();
    const corsac = product("corsac", o.s.organisationId, files);
    const got = await receiveFiling(getDb(), signed(o, files), { fetchImpl: corsac.impl, store });

    const page = await pageOf(o, "corsac:doc_sow");
    expect(got).toEqual({ ok: true, answer: { status: "filed", pageId: page!.id, url: new URL(`/p/${page!.id}`, env().BASE_URL).toString(), version: 1 } });
    expect(page).toMatchObject({ kind: "file", title: "SOW, Acme", clientMeta: { kind: "signed" } });

    const [space] = await getDb().select().from(spaces).where(eq(spaces.id, page!.spaceId));
    expect(space).toMatchObject({ kind: "shared", typeId: await typeIdOf(o.s.organisationId, "team"), name: "Corsac", visibility: "admins", createdBy: null, createdChannel: "suite", suiteApp: "corsac" });
    // Managed by the organisation's oldest active admin, as a space Fennec's events make is.
    expect(await getDb().select({ userId: spaceMembers.userId, right: spaceMembers.spaceRight }).from(spaceMembers).where(eq(spaceMembers.spaceId, space!.id))).toEqual([{ userId: o.s.userId, right: "manage" }]);
    const [folder] = await getDb().select().from(pages).where(eq(pages.id, page!.parentId!));
    expect(folder).toMatchObject({ title: "Signed documents", madeAsFolder: true, spaceId: space!.id, importKey: "corsac:dir:signed" });

    const [v] = await getDb().select().from(versions).where(eq(versions.pageId, page!.id));
    expect(v).toMatchObject({ number: 1, channel: "import", fileName: "SOW, Acme.pdf", blobHash: sha(files.get("art_sow_1")!), authorIds: [o.memberId], importedAuthor: null });
    expect(v!.note).toBe(`Signed by Ada CFO.\nFrom Corsac: ${ORIGIN.corsac}/documents/doc_sow`);
    const [trail] = await getDb().select().from(audit).where(and(eq(audit.organisationId, o.s.organisationId), eq(audit.action, "suite.document_filed")));
    expect(trail).toMatchObject({ subjectId: page!.id, actorId: o.memberId, detail: { source: "corsac", documentId: "doc_sow", version: 1, kind: "signed" } });
  });

  it("files nothing twice when a filing is sent again, and asks Corsac for nothing", async () => {
    const o = await org();
    const files = new Map<string, Uint8Array>();
    const first = await receiveFiling(getDb(), signed(o, files), { fetchImpl: product("corsac", o.s.organisationId, files).impl, store });
    const again = product("corsac", o.s.organisationId, files);
    expect(await receiveFiling(getDb(), signed(o, files), { fetchImpl: again.impl, store })).toEqual(first);
    expect(again.asked).toEqual([]);
    const page = await pageOf(o, "corsac:doc_sow");
    expect(await getDb().select().from(versions).where(eq(versions.pageId, page!.id))).toHaveLength(1);
  });

  it("files the next version of the same document on the same page, and a second document beside it in the folder", async () => {
    const o = await org();
    const files = new Map<string, Uint8Array>();
    const corsac = product("corsac", o.s.organisationId, files);
    await receiveFiling(getDb(), signed(o, files), { fetchImpl: corsac.impl, store });
    await receiveFiling(getDb(), signed(o, files, { version: 2, createdBy: "gone@elsewhere.test" }), { fetchImpl: corsac.impl, store });
    await receiveFiling(getDb(), signed(o, files, { documentId: "doc_nda", createdBy: null }), { fetchImpl: corsac.impl, store });

    const sow = await pageOf(o, "corsac:doc_sow");
    const nda = await pageOf(o, "corsac:doc_nda");
    const rows = await getDb().select().from(versions).where(eq(versions.pageId, sow!.id)).orderBy(asc(versions.number));
    expect(rows.map((v) => [v.number, v.blobHash, v.authorIds, v.importedAuthor])).toEqual([
      [1, sha(files.get("art_sow_1")!), [o.memberId], null],
      // Someone who is not a member here is shown by name, marked as filed.
      [2, sha(files.get("art_sow_2")!), [], "Rep One"],
    ]);
    expect(nda).toMatchObject({ parentId: sow!.parentId, spaceId: sow!.spaceId });
    expect((await getDb().select().from(versions).where(eq(versions.pageId, nda!.id)))[0]).toMatchObject({ importedAuthor: "Corsac" });
    // One Corsac space, one folder.
    expect(await getDb().select().from(spaces).where(and(eq(spaces.organisationId, o.s.organisationId), eq(spaces.suiteApp, "corsac")))).toHaveLength(1);
    expect(await getDb().select().from(suiteFilings).where(eq(suiteFilings.organisationId, o.s.organisationId))).toHaveLength(3);
  });

  it("refuses a file that is not the one described, and one Corsac will not hand over, writing nothing", async () => {
    const o = await org();
    const files = new Map<string, Uint8Array>();
    const filing = signed(o, files);
    files.set("art_sow_1", pdf("something else entirely"));
    expect(await receiveFiling(getDb(), filing, { fetchImpl: product("corsac", o.s.organisationId, files).impl, store })).toMatchObject({ ok: true, answer: { status: "refused", code: "hash_mismatch" } });
    const nda = signed(o, files, { documentId: "doc_nda" });
    const privately = product("corsac", o.s.organisationId, files, { privateIds: new Set(["art_nda_1"]) });
    expect(await receiveFiling(getDb(), nda, { fetchImpl: privately.impl, store })).toMatchObject({ ok: true, answer: { status: "refused", code: "not_exportable" } });
    expect(await pageOf(o, "corsac:doc_sow")).toBeUndefined();
    expect(await getDb().select().from(spaces).where(and(eq(spaces.organisationId, o.s.organisationId), eq(spaces.suiteApp, "corsac")))).toHaveLength(0);
  });

  it("puts a filing off, writing nothing, while Corsac is unreachable", async () => {
    const o = await org();
    const files = new Map<string, Uint8Array>();
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await receiveFiling(getDb(), signed(o, files), { fetchImpl: down, store })).toEqual({ ok: false, status: 502, error: "fetch_failed" });
    expect(await pageOf(o, "corsac:doc_sow")).toBeUndefined();
  });

  it("refuses an organisation this install does not have", async () => {
    const o = await org();
    const files = new Map<string, Uint8Array>();
    const f = signed(o, files);
    const elsewhere = { ...f, orgId: "org_nobody-here.test", file: { ...f.file, orgId: "org_nobody-here.test" } };
    expect(await receiveFiling(getDb(), elsewhere, { fetchImpl: product("corsac", o.s.organisationId, files).impl, store })).toEqual({ ok: false, status: 403, error: "unknown_org" });
  });
});

describe("filing into a space that is archived or deleted", () => {
  it("is refused space_unavailable, never an error to retry, writes nothing, and files again once the space is restored", async () => {
    const o = await org();
    const files = new Map<string, Uint8Array>();
    const corsac = () => product("corsac", o.s.organisationId, files).impl;
    expect(await receiveFiling(getDb(), signed(o, files), { fetchImpl: corsac(), store })).toMatchObject({ ok: true, answer: { status: "filed" } });
    const page = (await pageOf(o, "corsac:doc_sow"))!;
    // Its people moved the page into a team space, which was then archived: the next version has nowhere to go.
    await getDb().update(pages).set({ spaceId: o.s.spaceId, parentId: null }).where(eq(pages.id, page.id));
    const counts = async () => ({
      versions: (await getDb().select().from(versions).where(eq(versions.pageId, page.id))).length,
      pages: (await getDb().select().from(pages).where(eq(pages.organisationId, o.s.organisationId))).length,
    });
    const before = await counts();
    for (const closed of [{ archivedAt: new Date() }, { archivedAt: null, deletedAt: new Date() }]) {
      await getDb().update(spaces).set(closed).where(eq(spaces.id, o.s.spaceId));
      const got = await receiveFiling(getDb(), signed(o, files, { version: 2 }), { fetchImpl: corsac(), store });
      expect(got).toEqual({ ok: true, answer: { status: "refused", code: "space_unavailable", message: expect.stringMatching(/archived or deleted in Vulpes/) } });
      expect(await counts()).toEqual(before);
    }
    await getDb().update(spaces).set({ archivedAt: null, deletedAt: null }).where(eq(spaces.id, o.s.spaceId));
    expect(await receiveFiling(getDb(), signed(o, files, { version: 2 }), { fetchImpl: corsac(), store })).toMatchObject({ ok: true, answer: { status: "filed", pageId: page.id, version: 2 } });
  });
});

describe("filing a Fennec document", () => {
  it("lands a document every member reads in its client's space, and an managers only one in Fennec's own space", async () => {
    const o = await org();
    const files = new Map<string, Uint8Array>();
    const fennec = product("fennec", o.s.organisationId, files);
    const doc = (id: string, visibility: "org" | "admins") => {
      const bytes = pdf(id);
      files.set(`dcv_${id}`, bytes);
      return buildLibraryFiling({
        source: "fennec",
        orgId: o.s.organisationId,
        document: { id, version: 1, title: `Proposal ${id}`, kind: "document", url: `${ORIGIN.fennec}/companies/cmp_acme`, createdAt: new Date().toISOString(), note: "After the call" },
        visibility,
        client: { id: "cmp_acme", name: "Acme Analytics" },
        file: { orgId: o.s.organisationId, app: "fennec", objectId: `dcv_${id}`, filename: `${id}.pdf`, contentType: "application/pdf", bytes: bytes.byteLength, sha256: sha(bytes), href: `${ORIGIN.fennec}/api/files/dcv_${id}` },
        createdBy: { email: `rep@${o.domain}`, name: "Rep One" },
      });
    };
    expect(await receiveFiling(getDb(), doc("dcm_open", "org"), { fetchImpl: fennec.impl, store })).toMatchObject({ ok: true, answer: { status: "filed" } });
    expect(await receiveFiling(getDb(), doc("dcm_narrow", "admins"), { fetchImpl: fennec.impl, store })).toMatchObject({ ok: true, answer: { status: "filed" } });

    const open = await pageOf(o, "fennec:dcm_open");
    const [client] = await getDb().select().from(spaces).where(eq(spaces.id, open!.spaceId));
    expect(client).toMatchObject({ kind: "shared", typeId: await typeIdOf(o.s.organisationId, "client"), linkedRecordId: "cmp_acme", name: "Acme Analytics", visibility: "org" });
    expect(open!.parentId).toBeNull();

    // Never wider than the source: an admins-only document does not go where every member reads.
    const narrow = await pageOf(o, "fennec:dcm_narrow");
    const [own] = await getDb().select().from(spaces).where(eq(spaces.id, narrow!.spaceId));
    expect(own).toMatchObject({ kind: "shared", typeId: await typeIdOf(o.s.organisationId, "team"), name: "Fennec", visibility: "admins", suiteApp: "fennec" });
  });
});

describe("POST /api/suite/documents", () => {
  async function post(body: string, headers: Record<string, string>) {
    return POST(new Request("http://library.test/api/suite/documents", { method: "POST", body, headers }));
  }

  it("refuses one product's secret used to file as another before anything is read", async () => {
    const o = await org();
    const body = JSON.stringify(signed(o, new Map()));
    // Signed with Fennec's pair secret, claiming to be Corsac.
    const res = await post(body, signLibraryFiling(body, "corsac", SECRETS.fennec));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("refuses a body that names another product than the pair that signed it", async () => {
    const o = await org();
    const body = JSON.stringify(signed(o, new Map()));
    // Fennec, signing honestly with its own secret, sends Corsac's filing.
    const res = await post(body, signLibraryFiling(body, "fennec", SECRETS.fennec));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_body" });
  });

  it("is off for a request that names no filing product", async () => {
    const res = await post("{}", { "content-type": "application/json" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });
});
