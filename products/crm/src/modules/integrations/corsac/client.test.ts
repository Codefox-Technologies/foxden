import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Fennec → Corsac. What is worth pinning is where requests go, what they
 * carry, and that the key never comes back out in anything a caller can
 * store or show.
 */

const KEY = "csk_live_do_not_leak_0123456789";

const load = async () => {
  vi.resetModules(); // env() caches
  return import("./client");
};

const doc = {
  id: "doc_nda1",
  kind: "document",
  title: "Mutual NDA — Meridian",
  status: "draft",
  sentAt: null,
  completedAt: null,
  recipients: [
    { id: "rcp_1", name: "Thabo Nkosi", email: "thabo@meridian.test", role: "signer", roleName: "Counterparty", orderIndex: 0 },
  ],
  fields: [
    { id: "fld_new", recipientId: "rcp_1", type: "text", page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.03, required: false, readOnly: true, label: "Company", value: "Meridian" },
  ],
};

let calls: Array<{ url: string; init: RequestInit }>;
let reply: () => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  reply = () => Response.json(doc);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return reply();
  });
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
  process.env.CORSAC_API_KEY = KEY;
  process.env.CORSAC_ORIGIN = "https://sign.codefox.ai";
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CORSAC_API_KEY;
  delete process.env.CORSAC_ORIGIN;
});

describe("statusReason", () => {
  it("retries only what another attempt could change", async () => {
    const { statusReason } = await load();
    expect(statusReason(401)).toBe("auth");
    expect(statusReason(403)).toBe("auth");
    expect(statusReason(404)).toBe("not_found");
    expect(statusReason(409)).toBe("conflict");
    expect(statusReason(422)).toBe("invalid");
    expect(statusReason(400)).toBe("invalid");
    expect(statusReason(429)).toBe("retry");
    expect(statusReason(500)).toBe("retry");
    expect(statusReason(503)).toBe("retry");
    // Corsac's idempotency layer: the first request with this key may still land.
    expect(statusReason(409, "Request in flight")).toBe("retry");
    expect(statusReason(409, "Conflict")).toBe("conflict");
  });
});

describe("the Corsac client", () => {
  it("is dark without a key, and asks nobody", async () => {
    delete process.env.CORSAC_API_KEY;
    const { getTemplate } = await load();
    expect(await getTemplate("doc_tpl")).toEqual({ ok: false, reason: "not_configured" });
    expect(calls).toHaveLength(0);
  });

  it("is dark without the origin pin, and asks nobody", async () => {
    delete process.env.CORSAC_ORIGIN;
    const { getTemplate } = await load();
    expect(await getTemplate("doc_tpl")).toEqual({ ok: false, reason: "not_configured" });
    expect(calls).toHaveLength(0);
  });

  it("creates a draft on the pinned origin, with the key in the header and the idempotency key alongside", async () => {
    const { createFromTemplate } = await load();
    const result = await createFromTemplate(
      "doc_tpl",
      {
        bindings: [{ roleName: "Counterparty", name: "Thabo Nkosi", email: "thabo@meridian.test" }],
        source: { app: "fennec", kind: "deal", id: "dl_1" },
      },
      "paper:dl_1:nda",
    );
    expect(result).toMatchObject({ ok: true, value: { id: "doc_nda1", status: "draft" } });
    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls as [{ url: string; init: RequestInit }];
    expect(url).toBe("https://sign.codefox.ai/api/v1/templates/doc_tpl/documents");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    expect(headers["idempotency-key"]).toBe("paper:dl_1:nda");
    expect(url).not.toContain(KEY);
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body))).toEqual({
      bindings: [{ roleName: "Counterparty", name: "Thabo Nkosi", email: "thabo@meridian.test" }],
      source: { app: "fennec", kind: "deal", id: "dl_1" },
    });
  });

  it("keeps a path on the configured origin from redirecting the call under it", async () => {
    process.env.CORSAC_ORIGIN = "https://sign.codefox.ai/some/prefix";
    const { getDocument } = await load();
    await getDocument("doc_nda1");
    expect(calls[0]!.url).toBe("https://sign.codefox.ai/api/v1/documents/doc_nda1");
  });

  it("cannot be steered off the path by an id", async () => {
    const { getDocument, sendDocument, corsacDocumentUrl } = await load();
    for (const hostile of ["..", "../../admin", "doc_1?x=1", "doc_1#y", "doc 1", ""]) {
      expect(await getDocument(hostile)).toMatchObject({ ok: false, reason: "invalid" });
      expect(await sendDocument(hostile, "k")).toMatchObject({ ok: false, reason: "invalid" });
      expect(corsacDocumentUrl(hostile)).toBeNull();
    }
    expect(calls).toHaveLength(0);
  });

  it("turns a refusal into a reason with Corsac's own words, and never the key", async () => {
    reply = () =>
      new Response(JSON.stringify({ type: "about:blank", title: "Invalid state", status: 422, detail: 'no binding for role "Codefox"' }), {
        status: 422,
        headers: { "content-type": "application/problem+json" },
      });
    const { createFromTemplate } = await load();
    const result = await createFromTemplate("doc_tpl", { bindings: [] }, "paper:dl_1:nda");
    expect(result).toEqual({ ok: false, reason: "invalid", status: 422, detail: 'no binding for role "Codefox"' });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("asks for another attempt when Corsac is down or does not answer", async () => {
    const { getDocument } = await load();
    reply = () => new Response("bad gateway", { status: 502 });
    expect(await getDocument("doc_nda1")).toMatchObject({ ok: false, reason: "retry", status: 502 });
    reply = () => {
      throw new TypeError(`fetch failed: https://sign.codefox.ai (Bearer ${KEY})`);
    };
    const dropped = await getDocument("doc_nda1");
    expect(dropped).toMatchObject({ ok: false, reason: "retry" });
    expect(JSON.stringify(dropped)).not.toContain(KEY);
  });

  it("reads the recipients Corsac really returns: no role name, no order", async () => {
    reply = () =>
      Response.json({
        ...doc,
        recipients: [
          { id: "rcp_1", name: "Thabo Nkosi", email: "thabo@meridian.test", role: "signer", roleName: null, orderIndex: null },
          { id: "rcp_2", name: "Legal", email: "legal@meridian.test", role: "cc", roleName: null, orderIndex: null },
        ],
      });
    const { getDocument } = await load();
    expect(await getDocument("doc_nda1")).toMatchObject({ ok: true, value: { recipients: [{ orderIndex: null }, { role: "cc" }] } });
  });

  it("draws the document without its link back when Corsac is older than `source`, under the same key", async () => {
    const old = JSON.stringify({ formErrors: ["Unrecognized key(s) in object: 'source'"], fieldErrors: {} });
    const replies = [
      () => new Response(JSON.stringify({ title: "Validation failed", status: 422, detail: old }), { status: 422 }),
      () => Response.json(doc, { status: 201 }),
    ];
    reply = () => replies.shift()!();
    const { createFromTemplate } = await load();
    const body = { bindings: [], source: { app: "fennec" as const, kind: "deal" as const, id: "dl_1" } };
    expect(await createFromTemplate("doc_tpl", body, "paper:dl_1:nda")).toMatchObject({ ok: true, value: { id: "doc_nda1" } });
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[0]!.init.body))).toHaveProperty("source");
    expect(JSON.parse(String(calls[1]!.init.body))).not.toHaveProperty("source");
    expect((calls[1]!.init.headers as Record<string, string>)["idempotency-key"]).toBe("paper:dl_1:nda");
  });

  it("does not retry a refusal about anything but `source`", async () => {
    const { createFromTemplate, refusesSource } = await load();
    expect(refusesSource(JSON.stringify({ formErrors: ["Unrecognized key(s) in object: 'sources'"] }))).toBe(false);
    expect(refusesSource(JSON.stringify({ formErrors: ["Unrecognized key(s) in object: 'prefill', 'source'"] }))).toBe(true);
    reply = () => new Response(JSON.stringify({ title: "Validation failed", status: 422, detail: "bindings: Required" }), { status: 422 });
    const body = { bindings: [], source: { app: "fennec" as const, kind: "deal" as const, id: "dl_1" } };
    expect(await createFromTemplate("doc_tpl", body, "k")).toMatchObject({ ok: false, status: 422 });
    expect(calls).toHaveLength(1);
  });

  it("treats a request still in flight as worth another attempt", async () => {
    reply = () =>
      new Response(JSON.stringify({ title: "Request in flight", status: 409, detail: "retry with the same key" }), { status: 409 });
    const { createFromTemplate } = await load();
    expect(await createFromTemplate("doc_tpl", { bindings: [] }, "k")).toMatchObject({ ok: false, reason: "retry", status: 409 });
  });

  it("deletes a draft with no body to read", async () => {
    reply = () => new Response(null, { status: 204 });
    const { deleteDraft } = await load();
    expect(await deleteDraft("doc_nda1")).toEqual({ ok: true, value: null });
    expect(calls[0]).toMatchObject({ url: "https://sign.codefox.ai/api/v1/documents/doc_nda1", init: { method: "DELETE" } });
  });

  it("refuses a reply it cannot read rather than passing it on", async () => {
    reply = () => Response.json({ id: "doc_nda1", status: "shredded" });
    const { getDocument } = await load();
    expect(await getDocument("doc_nda1")).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("sends with its own idempotency key and reads the signing link", async () => {
    const { sendDocument, signingUrl } = await load();
    reply = () => Response.json({ ...doc, status: "pending", sentAt: "2026-09-17T09:00:00.000Z" }, { status: 202 });
    expect(await sendDocument("doc_nda1", "paper-send:ppr_1")).toMatchObject({ ok: true, value: { status: "pending" } });
    expect(calls[0]!.url).toBe("https://sign.codefox.ai/api/v1/documents/doc_nda1/send");
    expect((calls[0]!.init.headers as Record<string, string>)["idempotency-key"]).toBe("paper-send:ppr_1");

    reply = () => Response.json({ url: "https://sign.codefox.ai/sign/tok_abc" });
    expect(await signingUrl("rcp_1")).toEqual({ ok: true, value: "https://sign.codefox.ai/sign/tok_abc" });
    expect(calls[1]!.url).toBe("https://sign.codefox.ai/api/v1/recipients/rcp_1/signing-url");
  });

  it("asks whose key it holds, and reads an agent apart from a person", async () => {
    const { whoAmI } = await load();
    reply = () => Response.json({ id: "usr_agent", name: "Service identity", email: "svc@agents.example.test", kind: "agent", role: "member" });
    expect(await whoAmI()).toEqual({
      ok: true,
      value: { id: "usr_agent", name: "Service identity", email: "svc@agents.example.test", kind: "agent", role: "member" },
    });
    expect(calls[0]!.url).toBe("https://sign.codefox.ai/api/v1/me");
    expect(calls[0]!.init.method).toBe("GET");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);

    // A Corsac older than /api/v1/me, and an answer it cannot read.
    reply = () => Response.json({ title: "Not found" }, { status: 404 });
    expect(await whoAmI()).toMatchObject({ ok: false, reason: "not_found" });
    reply = () => Response.json({ id: "usr_x", kind: "robot" });
    expect(await whoAmI()).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("links a person to the document on the pinned origin", async () => {
    const { corsacDocumentUrl } = await load();
    expect(corsacDocumentUrl("doc_nda1")).toBe("https://sign.codefox.ai/documents/doc_nda1");
    delete process.env.CORSAC_ORIGIN;
    const again = await load();
    expect(again.corsacDocumentUrl("doc_nda1")).toBeNull();
  });
});
