import { describe, expect, it, vi } from "vitest";
import type { FormDefinition } from "@codefoxai/pampas-core";
import type { AnswerLine } from "@/lib/email/templates";

// env() is memoised on first call and lib/db/client parses it at import
// time — set the process env before any hoisted import can read it.
const fixture = vi.hoisted(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "envelope-unit-test-secret-32chars!!";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
  return { files: new Map<string, unknown[]>() };
});

// Unit isolation: filesForResponse reads the db — the fixture map stands in.
vi.mock("@/lib/responses/response-files", () => ({
  filesForResponse: async () => fixture.files,
}));

import type { DeliveryContext } from "./deliver";
import {
  envelopeEventId,
  redactRequestHeaders,
  renderRecipientEnvelope,
  renderResponseEnvelope,
  scrubResponseBody,
} from "./envelope";

const definition = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "f_name", key: "name", type: "short_text", label: "Name", pageId: "p1", validation: {} },
    { id: "f_att", key: "att", type: "file_upload", label: "Attachments", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
} as unknown as FormDefinition;

function ctxFixture(overrides: { response?: Record<string, unknown>; delivery?: Record<string, unknown> } = {}): DeliveryContext {
  return {
    delivery: { id: "dlv_1", replayOf: null, event: "response.submitted", ...overrides.delivery },
    destination: { id: "dst_1", formId: "frm_1" },
    form: { id: "frm_1", key: "contact", name: "Contact" },
    definition,
    version: { id: "ver_1", number: 3 },
    response: {
      id: "rsp_1",
      status: "submitted",
      submittedAt: new Date("2026-08-23T10:00:00Z"),
      verifiedEmail: "ada@example.com",
      recipientId: null,
      hidden: { plan: "pro" },
      utm: { source: "x" },
      meta: { deviceClass: "desktop", durationMs: 5400 },
      ...overrides.response,
    },
    answers: [{ fieldId: "f_name", fieldKey: "name", value: "Ada", text: "Ada" }],
  } as unknown as DeliveryContext;
}

const EMITTED = new Date("2026-08-23T10:00:05Z");

describe("renderResponseEnvelope", () => {
  it("renders exactly the §8 keys in order, answers keyed by fieldKey, files gated on servable", async () => {
    fixture.files = new Map([
      ["f_att", [
        { fileId: "fil_clean", name: "brief.pdf", size: 3, expired: false, servable: true, storageKey: "k1" },
        { fileId: "fil_dirty", name: "raw.bin", size: 5, expired: false, servable: false, storageKey: "k2" },
      ]],
    ]);
    const body = await renderResponseEnvelope(ctxFixture(), "response.submitted", EMITTED);
    const parsed = JSON.parse(body);
    expect(Object.keys(parsed)).toEqual(["v", "source", "type", "id", "emittedAt", "form", "response"]);
    expect(parsed.v).toBe(1);
    expect(parsed.source).toBe("pampas");
    expect(parsed.type).toBe("response.submitted");
    expect(parsed.id).toBe("dlv_1");
    expect(parsed.emittedAt).toBe("2026-08-23T10:00:05.000Z");
    expect(parsed.form).toEqual({ id: "frm_1", key: "contact", version: 3 });
    expect(Object.keys(parsed.response)).toEqual([
      "id", "status", "submittedAt", "verifiedEmail", "answers", "files", "hidden", "utm", "meta",
    ]);
    expect(parsed.response.submittedAt).toBe("2026-08-23T10:00:00.000Z");
    expect(parsed.response.answers).toEqual({ name: "Ada" });
    expect(parsed.response.hidden).toEqual({ plan: "pro" });
    expect(parsed.response.utm).toEqual({ source: "x" });
    expect(parsed.response.meta).toEqual({ deviceClass: "desktop", durationMs: 5400 });

    // A clean file carries a parseable signed URL; an unscanned one rides url: null (§10).
    expect(parsed.response.files).toHaveLength(2);
    const [clean, dirty] = parsed.response.files;
    expect(clean).toMatchObject({ fieldKey: "att", name: "brief.pdf", size: 3 });
    const url = new URL(clean.url);
    expect(url.pathname).toBe("/api/public/files/fil_clean");
    expect(url.searchParams.get("exp")).toMatch(/^\d+$/);
    expect(url.searchParams.get("sig")).toBeTruthy();
    expect(dirty).toEqual({ fieldKey: "att", name: "raw.bin", size: 5, url: null });
  });

  it("omits verifiedEmail when the response has none", async () => {
    fixture.files = new Map();
    const body = await renderResponseEnvelope(ctxFixture({ response: { verifiedEmail: null } }), "response.submitted", EMITTED);
    const parsed = JSON.parse(body);
    expect(Object.keys(parsed.response)).toEqual([
      "id", "status", "submittedAt", "answers", "files", "hidden", "utm", "meta",
    ]);
  });

  it("a test-mode response says so with testMode: true after form; a real one has no such key", async () => {
    fixture.files = new Map();
    const test = JSON.parse(await renderResponseEnvelope(ctxFixture({ response: { testMode: true } }), "response.submitted", EMITTED));
    expect(Object.keys(test)).toEqual(["v", "source", "type", "id", "emittedAt", "form", "testMode", "response"]);
    expect(test.testMode).toBe(true);
    const deleted = JSON.parse(await renderResponseEnvelope(ctxFixture({ response: { testMode: true } }), "response.deleted", EMITTED));
    expect(deleted.testMode).toBe(true);
    const real = JSON.parse(await renderResponseEnvelope(ctxFixture({ response: { testMode: false } }), "response.submitted", EMITTED));
    expect(real).not.toHaveProperty("testMode");
  });

  it("response.deleted carries ONLY { id, status: 'deleted' } — no respondent content", async () => {
    fixture.files = new Map([["f_att", [{ fileId: "fil_x", name: "x", size: 1, expired: false, servable: true, storageKey: "k" }]]]);
    const body = await renderResponseEnvelope(ctxFixture(), "response.deleted", EMITTED);
    const parsed = JSON.parse(body);
    expect(parsed.type).toBe("response.deleted");
    expect(parsed.response).toEqual({ id: "rsp_1", status: "deleted" });
    expect(Object.keys(parsed.response)).toHaveLength(2);
    expect(body).not.toContain("Ada");
  });
});

describe("envelopeEventId", () => {
  it("prefers replayOf so replays keep the original delivery id", () => {
    expect(envelopeEventId({ id: "dlv_2", replayOf: "dlv_1" })).toBe("dlv_1");
    expect(envelopeEventId({ id: "dlv_2", replayOf: null })).toBe("dlv_2");
  });
});

describe("renderRecipientEnvelope", () => {
  it("renders the recipient shape with no pinned version and null fields riding as null", () => {
    const body = renderRecipientEnvelope({
      delivery: { id: "dlv_9", replayOf: null },
      form: { id: "frm_1", key: "contact" },
      recipient: { id: "rcp_1", email: null, name: null, status: "opened" },
      event: "recipient.opened",
      emittedAt: EMITTED,
    });
    const parsed = JSON.parse(body);
    expect(Object.keys(parsed)).toEqual(["v", "source", "type", "id", "emittedAt", "form", "recipient"]);
    expect(parsed.form).toEqual({ id: "frm_1", key: "contact" });
    expect(parsed.recipient).toEqual({ id: "rcp_1", email: null, name: null, status: "opened" });
  });
});

describe("redactRequestHeaders", () => {
  it("keeps content-type and replaces the signature, any case, without mutating the input", () => {
    const input = { "content-type": "application/json", "X-Codefox-Signature": "sha256=deadbeef" };
    const out = redactRequestHeaders(input);
    expect(out["content-type"]).toBe("application/json");
    expect(out["X-Codefox-Signature"]).toBe("sha256=[redacted]");
    expect(input["X-Codefox-Signature"]).toBe("sha256=deadbeef");
  });
});

describe("scrubResponseBody", () => {
  const answers: AnswerLine[] = [
    { fieldId: "f1", fieldKey: "secret", value: "SECRETVAL", text: "SECRET" },
  ];

  it("replaces every answer value with [scrubbed], longest-first so no fragments survive", () => {
    const out = scrubResponseBody("echo: SECRETVAL ok", answers);
    expect(out).toContain("[scrubbed]");
    expect(out).not.toContain("SECRETVAL");
    expect(out).not.toContain("SECRET");
    expect(out).toBe("echo: [scrubbed] ok");
  });

  it("caps the scrubbed body at 4096 chars", () => {
    const out = scrubResponseBody("x".repeat(5 * 1024), []);
    expect(out.length).toBeLessThanOrEqual(4096);
  });

  it("scrubs a multi_select element the receiver echoes back, plus address/matrix leaf values", () => {
    const arrayAnswers: AnswerLine[] = [
      { fieldId: "f_multi", fieldKey: "toppings", value: ["opt_mushroom", "ok"], text: null },
      { fieldId: "f_addr", fieldKey: "addr", value: { line1: "12 Fox Lane", city: "Denver" }, text: null },
      { fieldId: "f_grid", fieldKey: "grid", value: { row_a: ["col_good"], row_b: "col_bad" }, text: null },
    ];
    const logged = scrubResponseBody(
      '{"echo":"opt_mushroom","line1":"12 Fox Lane","city":"Denver","cell":"col_good","other":"col_bad","kept":"ok"}',
      arrayAnswers,
    );
    expect(logged).not.toContain("opt_mushroom");
    expect(logged).not.toContain("12 Fox Lane");
    expect(logged).not.toContain("Denver");
    expect(logged).not.toContain("col_good");
    expect(logged).not.toContain("col_bad");
    expect(logged).toContain("[scrubbed]");
    // Elements under 3 chars never join the needles.
    expect(logged).toContain('"kept":"ok"');
  });
});
