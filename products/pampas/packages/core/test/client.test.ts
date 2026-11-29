import { describe, expect, it, vi } from "vitest";
import { createClient } from "../src/index";
const mk = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
describe("client", () => {
  it("POSTs JSON and raises ApiError with the server code", async () => {
    const fetch = mk(409, { code: "form_closed" });
    const c = createClient({ baseUrl: "https://go.example/", fetch: fetch as unknown as typeof globalThis.fetch });
    await expect(c.submit("tok", { answers: {} })).rejects.toMatchObject({ code: "form_closed", status: 409 });
    expect(((fetch.mock.calls[0] as unknown[])[1] as RequestInit).headers).toMatchObject({ "content-type": "application/json" });
  });
  it("sends the password proof to getForm as the x-pampas-pw header — never a query param", async () => {
    const fetch = mk(200, { key: "gated", versionNumber: 1, definition: {}, closed: false, passwordProtected: true });
    const c = createClient({ baseUrl: "https://go.example", fetch: fetch as unknown as typeof globalThis.fetch });

    await expect(c.getForm("gated", { pw: "123.abc" })).resolves.toMatchObject({ passwordProtected: true });
    expect(((fetch.mock.calls[0] as unknown[])[0])).toBe("https://go.example/api/public/forms/gated");
    const init = (fetch.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(init.headers).toMatchObject({ "x-pampas-pw": "123.abc" });
  });
});

describe("client — plan 5 (recipients, otp, session, resume, edit)", () => {
  const hdrs = (fetch: ReturnType<typeof mk>, n = 0) => ((fetch.mock.calls[n] as unknown[])[1] as RequestInit).headers as Record<string, string>;
  it("attaches authorization: Respondent <token> to every request while set, and clearing stops it", async () => {
    const fetch = mk(200, { updatedAt: "now" });
    const c = createClient({ baseUrl: "https://go.example", fetch: fetch as unknown as typeof globalThis.fetch });
    c.setRespondentSession("t");
    await c.saveDraft("tok", { answers: {}, currentPageId: "p1", updatedAt: "now" });
    expect(hdrs(fetch, 0)).toMatchObject({ authorization: "Respondent t" });
    c.setRespondentSession(null);
    await c.saveDraft("tok", { answers: {}, currentPageId: "p1", updatedAt: "now" });
    expect(hdrs(fetch, 1).authorization).toBeUndefined();
  });
  it("accepts respondentSession at construction and carries it on uploads and rights too", async () => {
    const fetch = mk(200, { received: 1, nextPart: 1 });
    const c = createClient({ baseUrl: "https://go.example", fetch: fetch as unknown as typeof globalThis.fetch, respondentSession: "s0" });
    await c.uploadPart("u1", "resume-tok", 0, new Blob([new Uint8Array([1])]));
    expect(hdrs(fetch, 0)).toMatchObject({ authorization: "Respondent s0", "x-pampas-upload-token": "resume-tok" });
    await c.getRights("rt");
    expect(hdrs(fetch, 1)).toMatchObject({ authorization: "Respondent s0" });
  });
});

describe("client: deleteUpload", () => {
  it("sends DELETE /uploads/:id with the upload token and resolves on 204", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const c = createClient({ baseUrl: "https://go.example", fetch: fetch as unknown as typeof globalThis.fetch });
    await expect(c.deleteUpload("fil_1", "resume-tok")).resolves.toBeUndefined();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://go.example/api/public/uploads/fil_1");
    expect(init.method).toBe("DELETE");
    expect(init.headers).toMatchObject({ "x-pampas-upload-token": "resume-tok" });
  });

  it("rejects with the server's ApiError code", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ code: "already_submitted" }), { status: 409, headers: { "content-type": "application/json" } }));
    const c = createClient({ baseUrl: "https://go.example", fetch: fetch as unknown as typeof globalThis.fetch });
    await expect(c.deleteUpload("fil_1", "t")).rejects.toMatchObject({ code: "already_submitted", status: 409 });
  });
});

describe("client — bound keys (ruling 15)", () => {
  it("an unbound client called without arguments rejects with client_not_bound — no request is made", async () => {
    const fetch = mk(200, {});
    const c = createClient({ baseUrl: "https://go.example", fetch: fetch as unknown as typeof globalThis.fetch });
    await expect(c.getForm()).rejects.toMatchObject({ code: "client_not_bound" });
    await expect(c.createDraft()).rejects.toMatchObject({ code: "client_not_bound" });
    await expect(c.getRecipient()).rejects.toMatchObject({ code: "client_not_bound" });
    await expect(c.createRecipientDraft()).rejects.toMatchObject({ code: "client_not_bound" });
    expect(fetch).not.toHaveBeenCalled();
  });
});
