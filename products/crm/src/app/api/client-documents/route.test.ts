import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RecordError } from "@/modules/client-record/errors";

/**
 * The Documents card's upload. The card fetches it, so a refused
 * session is a 401, never the sign-in page; a file over the cap is refused
 * with 413 before the service sees it; the client's file name only ever
 * reaches the service as a name; a documentId makes it a new version.
 */

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; name: string; role: string },
  calls: [] as Array<{ fn: string; actor: unknown; input: Record<string, unknown> }>,
  refuse: null as null | Error,
}));

vi.mock("@/lib/session", () => ({ getAllowedUser: async () => state.user }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/client-record/documents", () => ({
  addDocument: async (_db: unknown, actor: unknown, input: Record<string, unknown>) => {
    if (state.refuse) throw state.refuse;
    state.calls.push({ fn: "addDocument", actor, input });
    return { id: "dcm_1", versionId: "dcv_1", version: 1, kind: "proposal", kindInferred: true };
  },
  addDocumentVersion: async (_db: unknown, actor: unknown, input: Record<string, unknown>) => {
    state.calls.push({ fn: "addDocumentVersion", actor, input });
    return { versionId: "dcv_2", version: 2 };
  },
}));

const { POST } = await import("./route");

function post(form: FormData, headers: Record<string, string> = {}) {
  return POST(new NextRequest("https://crm.test/api/client-documents", { method: "POST", body: form, headers }));
}

beforeEach(() => {
  state.user = { id: "usr_rep", email: "rep@example.test", name: "Rep", role: "member" };
  state.calls = [];
  state.refuse = null;
  delete process.env.DISABLED_MODULES;
});

describe("POST /api/client-documents", () => {
  it("refuses without a session, before reading anything", async () => {
    state.user = null;
    const form = new FormData();
    form.set("companyId", "cmp_1");
    form.set("text", "hello");
    const res = await post(form);
    expect(res.status).toBe(401);
    expect(state.calls).toEqual([]);
  });

  it("is not there while the documents module is off", async () => {
    process.env.DISABLED_MODULES = "documents";
    const form = new FormData();
    form.set("companyId", "cmp_1");
    expect((await post(form)).status).toBe(404);
  });

  it("refuses a declared body over the cap with 413, before reading it", async () => {
    const form = new FormData();
    form.set("companyId", "cmp_1");
    const res = await post(form, { "content-length": String(27 * 1024 * 1024) });
    expect(res.status).toBe(413);
    expect(state.calls).toEqual([]);
  });

  it("refuses a file over 25 MB with 413", async () => {
    const form = new FormData();
    form.set("companyId", "cmp_1");
    form.set("file", new File([new Uint8Array(25 * 1024 * 1024 + 1)], "big.pdf", { type: "application/pdf" }));
    const res = await post(form);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "The file is over 25 MB, the most one document version holds." });
    expect(state.calls).toEqual([]);
  });

  it("passes the client's file name on only as a name, titles it from that name and lets the kind be guessed", async () => {
    const form = new FormData();
    form.set("companyId", "cmp_1");
    form.set("dealId", "dl_1");
    form.set("file", new File([new TextEncoder().encode("# Proposal")], "../../secret proposal.md", { type: "text/markdown" }));
    const res = await post(form);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: "dcm_1", kindInferred: true });
    const [call] = state.calls;
    expect(call).toMatchObject({ fn: "addDocument", actor: { userId: "usr_rep", role: "member" } });
    expect(call!.input).toMatchObject({ companyId: "cmp_1", dealId: "dl_1", fileName: "../../secret proposal.md", title: "secret proposal", contentType: "text/markdown" });
    expect(call!.input.kind).toBeUndefined();
    expect(Buffer.isBuffer(call!.input.bytes)).toBe(true);
  });

  it("files pasted text titled by its first line", async () => {
    const form = new FormData();
    form.set("companyId", "cmp_1");
    form.set("text", "Notes from the call\n\nThey want it in a month.");
    await post(form);
    expect(state.calls[0]!.input).toMatchObject({ text: "Notes from the call\n\nThey want it in a month.", title: "Notes from the call" });
    expect(state.calls[0]!.input.bytes).toBeUndefined();
  });

  it("makes a new version when it names a document", async () => {
    const form = new FormData();
    form.set("documentId", "dcm_9");
    form.set("text", "version two");
    const res = await post(form);
    expect(await res.json()).toEqual({ versionId: "dcv_2", version: 2 });
    expect(state.calls[0]).toMatchObject({ fn: "addDocumentVersion", input: { documentId: "dcm_9", text: "version two" } });
  });

  it("answers the service's refusal as a 400 in its words", async () => {
    state.refuse = new RecordError("This company already has a profile (dcm_1): add a version to it.");
    const form = new FormData();
    form.set("companyId", "cmp_1");
    form.set("kind", "profile");
    form.set("text", "about them");
    const res = await post(form);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "This company already has a profile (dcm_1): add a version to it." });
  });

  it("asks for the company a new document belongs to", async () => {
    const form = new FormData();
    form.set("text", "orphan");
    expect((await post(form)).status).toBe(400);
  });
});
