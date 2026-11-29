import { beforeEach, describe, expect, it, vi } from "vitest";
import { RecordError } from "@/modules/client-record/errors";

/**
 * A client document's download: always an attachment, never
 * inline, nosniff, no-store and a sandboxing CSP, because a stored HTML or SVG
 * file opened in the page would run as Fennec. A refusal (missing, or
 * confidential to this person) is one bare 404.
 */

const state = vi.hoisted(() => ({
  file: null as null | { fileName: string; contentType: string; sizeBytes: number; bytes: Buffer | null; storeKey: string | null },
  refuse: false,
  actor: null as unknown,
}));

vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "usr_rep", email: "rep@example.test", name: "Rep", role: "member" }) }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/client-record/documents", () => ({
  versionDownload: async (_db: unknown, actor: unknown) => {
    state.actor = actor;
    if (state.refuse) throw new RecordError("This document is confidential, and this workspace shows confidential documents to managers only.");
    return state.file;
  },
}));
vi.mock("@/modules/client-record/store", () => ({
  documentStore: {
    objectSize: async () => 4,
    getObjectStream: () => new Blob([new Uint8Array([37, 80, 68, 70])]).stream(),
  },
}));

const { GET } = await import("./route");
const open = () => GET(new Request("https://crm.test/api/client-documents/dcv_1/file"), { params: Promise.resolve({ versionId: "dcv_1" }) });

beforeEach(() => {
  state.refuse = false;
  delete process.env.DISABLED_MODULES;
});

describe("GET /api/client-documents/[versionId]/file", () => {
  it("serves text given inline as an attachment, never inline", async () => {
    state.file = { fileName: "Call notes v1.md", contentType: "text/markdown", sizeBytes: 5, bytes: Buffer.from("hello"), storeKey: null };
    const res = await open();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="Call notes v1.md"; filename*=UTF-8''Call%20notes%20v1.md`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("content-type")).toBe("text/markdown");
    expect(await res.text()).toBe("hello");
    expect(state.actor).toEqual({ userId: "usr_rep", role: "member" });
  });

  it("streams a stored file, and sends a stored page as plain bytes", async () => {
    state.file = { fileName: "landing.html", contentType: "text/html", sizeBytes: 4, bytes: null, storeKey: "documents/dcm_1/dcv_1" };
    const res = await open();
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-length")).toBe("4");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]));
  });

  it("answers a refusal with a bare 404 that says nothing about why", async () => {
    state.refuse = true;
    const res = await open();
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found\n");
  });

  it("is not there while the documents module is off", async () => {
    process.env.DISABLED_MODULES = "documents";
    state.file = { fileName: "a.md", contentType: "text/markdown", sizeBytes: 1, bytes: Buffer.from("a"), storeKey: null };
    expect((await open()).status).toBe(404);
  });
});
