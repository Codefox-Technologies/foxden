import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Viewer } from "@/lib/spaces/access";

/**
 * `GET /api/artifacts/<pageId>/<version>`, and the same folder by a transfer link (`GET /api/transfer/<token>`): a
 * download for whoever reads the page, and one 404 for everything else (§7.5): a page they cannot read, a version it
 * does not have, a page of another kind, the trash, and for an agent a version it is held from (§16.4).
 */
const filesDir = mkdtempSync(path.join(os.tmpdir(), "library-artifact-route-"));
process.env.LIBRARY_FILES_DIR = filesDir;
afterAll(() => rmSync(filesDir, { recursive: true, force: true }));

const who = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth/require", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/require")>()), routeUser: async () => who.user }));

const { GET } = await import("./route");
const transfer = await import("@/app/api/transfer/[token]/route");
const { unpackArtifact } = await import("@/lib/artifacts/zip");
const { getDb } = await import("@/lib/db/client");
const { pages } = await import("@/lib/db/schema");
const { mintDownload } = await import("@/lib/files/transfer");
const { PNG_BYTES, seedArtifact } = await import("@/lib/test/artifacts");
const { page: docPage } = await import("@/lib/links/test-fixtures");
const { seedOrg, seedPerson, seedSpace } = await import("@/lib/test/shell-factories");

const TOKEN = "ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U"; // a GitHub token's shape, flagged by the shared scanner
const HTML = '<!doctype html><h1>Hello</h1><img src="logo.png">';
const ask = (pageId: string, version: string | number) => GET(new Request(`http://x/api/artifacts/${pageId}/${version}`), { params: Promise.resolve({ pageId, version: String(version) }) });
const unzip = async (res: Response) => {
  const back = await unpackArtifact(Buffer.from(await res.arrayBuffer()), { maxBytes: 10 * 1024 * 1024, maxFiles: 500 });
  if ("ok" in back) throw new Error(back.message);
  return back;
};

let owner: Viewer;
let reader: Viewer;
let agent: Viewer;
let stranger: Viewer;
let spaceId: string;
let pageId: string;

beforeAll(async () => {
  const org = await seedOrg();
  owner = await seedPerson(org);
  reader = await seedPerson(org);
  agent = await seedPerson(org, { kind: "agent" });
  stranger = await seedPerson(org);
  const space = await seedSpace(org, { visibility: "private", members: [[owner.id, "manage"], [reader.id, "read"], [agent.id, "read"]] });
  spaceId = space.id;
  pageId = (await seedArtifact(owner, space.id, { title: "A shop", html: HTML, files: [{ path: "logo.png", bytes: PNG_BYTES }] })).pageId;
});
beforeEach(() => {
  who.user = null;
});

describe("GET /api/artifacts/<pageId>/<version>", () => {
  it("hands the folder to whoever reads the page, as a download, and is one 404 otherwise", async () => {
    expect((await ask(pageId, 1)).status).toBe(401);

    who.user = { ...reader, kind: "person" };
    const ok = await ask(pageId, 1);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/zip");
    expect(ok.headers.get("content-disposition")).toBe("attachment; filename=\"A shop v1.zip\"; filename*=UTF-8''A%20shop%20v1.zip");
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    const back = await unzip(ok);
    expect(back.html).toBe(HTML);
    expect(back.files.map((f) => f.path)).toEqual(["logo.png"]);

    const missing = await ask("pge_nope", 1);
    expect(missing.status).toBe(404);
    const body = await missing.json();
    // A version it does not have, a number that is not one, and a doc.
    for (const res of [await ask(pageId, 2), await ask(pageId, "x"), await ask(await docPage(owner, spaceId, "A doc"), 1)]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(body);
    }
    who.user = { ...stranger, kind: "person" };
    const unreadable = await ask(pageId, 1);
    expect(unreadable.status).toBe(404);
    expect(await unreadable.json()).toEqual(body);
  });

  it("holds from an agent a flagged version, and one with a file no scan read", async () => {
    const flagged = (await seedArtifact(owner, spaceId, { html: `<p>${TOKEN}</p>` })).pageId;
    const disguised = (await seedArtifact(owner, spaceId, { html: '<img src="notes.png">', files: [{ path: "notes.png", bytes: Buffer.from(`key: ${TOKEN}`) }] })).pageId;
    who.user = { ...agent, kind: "agent" };
    expect((await ask(pageId, 1)).status).toBe(200);
    expect((await ask(flagged, 1)).status).toBe(404);
    expect((await ask(disguised, 1)).status).toBe(404);
    who.user = { ...reader, kind: "person" };
    expect((await ask(flagged, 1)).status).toBe(200);
    expect((await ask(disguised, 1)).status).toBe(200);
  });

  it("travels by a transfer link once, and is nothing from the trash", async () => {
    const minted = await mintDownload(getDb(), { actor: { id: reader.id, kind: "person" }, organisationId: reader.organisationId, pageId, version: 1 });
    if (!minted.ok) throw new Error(minted.message);
    const token = minted.url.split("/api/transfer/")[1]!;
    const use = () => transfer.GET(new Request(minted.url), { params: Promise.resolve({ token }) });
    const got = await use();
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/zip");
    expect(got.headers.get("content-disposition")).toMatch(/^attachment; filename="A shop v1\.zip"/);
    expect((await unzip(got)).html).toBe(HTML);
    expect((await use()).status).toBe(404);

    await getDb().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, pageId));
    who.user = { ...owner, kind: "person" };
    expect((await ask(pageId, 1)).status).toBe(404);
  });
});
