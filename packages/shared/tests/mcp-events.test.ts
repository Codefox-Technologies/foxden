import { describe, expect, it } from "vitest";
import {
  MAX_EVENTS_PER_BATCH,
  MCP_DIRECTIVE_CURSOR_START,
  MCP_EVENT_VERSION,
  mcpCallEventSchema,
  mcpDirectiveSchema,
  mcpEventBatchSchema,
} from "../src/contracts/mcp-events.ts";
import {
  createMcpDirectiveApplier,
  createMcpEventProducer,
  shouldRefuseMcpCall,
} from "../src/contracts/mcp-events-client.ts";
import { SIGNATURE_HEADER, verifySignature } from "../src/contracts/hmac.ts";
import { TIMESTAMP_HEADER, feedSigningPayload } from "../src/contracts/feed-client.ts";

/**
 * The shared MCP audit rail — contract shapes, refusal ordering, producer
 * flush semantics, applier catch-up semantics. Everything transport-side,
 * nothing that needs a real product's DB.
 *
 * Two things this suite deliberately asserts about the wire, because they
 * matched a real bug on the access feed:
 *
 * 1. **The producer signs the RAW body it sends.** `verifySignature` uses a
 *    timing-safe compare over the exact bytes; a re-serialized parse would
 *    reorder keys and every signature would fail on a receiver that reads
 *    the raw body (the correct pattern).
 * 2. **The directive applier encodes every query parameter.** The %2C access-
 *    feed incident on 2026-08-24 was a literal comma in the client's signed
 *    string vs %2C in the server's parsed one. Encoding here forces the
 *    request path to be already-normal-form.
 */

const APP = "fennec" as const;
const SECRET = "fleet-wide-mcp-secret-for-fennec-testing";

function isoNow(offsetMs = 0): string {
  return new Date(Date.parse("2026-08-25T12:00:00.000Z") + offsetMs).toISOString();
}

function makeEvent(over: Partial<Record<string, unknown>> = {}) {
  return {
    v: MCP_EVENT_VERSION,
    app: APP,
    requestId: "req-1",
    keyRef: "mck_test",
    identityRef: "usr_test",
    tool: "list_widgets",
    status: "succeeded" as const,
    errorCode: null as string | null,
    startedAt: isoNow(),
    finishedAt: isoNow(5),
    bytesIn: 10,
    bytesOut: 100,
    ...over,
  };
}

describe("mcpCallEventSchema", () => {
  it("accepts a well-shaped event", () => {
    expect(mcpCallEventSchema.parse(makeEvent()).requestId).toBe("req-1");
  });

  it("refuses a free-text error code", () => {
    expect(() =>
      mcpCallEventSchema.parse(makeEvent({ status: "failed", errorCode: "Oh no it broke!" })),
    ).toThrow();
  });

  it("refuses byte counts above the 10MB ceiling", () => {
    expect(() => mcpCallEventSchema.parse(makeEvent({ bytesIn: 10_000_001 }))).toThrow();
  });
});

describe("mcpEventBatchSchema", () => {
  it("caps at MAX_EVENTS_PER_BATCH", () => {
    const events = Array.from({ length: MAX_EVENTS_PER_BATCH + 1 }, (_, i) =>
      makeEvent({ requestId: `req-${i}` }),
    );
    expect(() => mcpEventBatchSchema.parse({ v: MCP_EVENT_VERSION, events })).toThrow();
  });
});

describe("mcpDirectiveSchema", () => {
  it("cursor must be zero-padded 20 digits", () => {
    expect(() =>
      mcpDirectiveSchema.parse({
        kind: "key.enable",
        cursor: "1",
        app: APP,
        keyRef: "mck_a",
      }),
    ).toThrow();
  });
});

describe("shouldRefuseMcpCall", () => {
  const baseState = {
    keyDisabled: false,
    identityDisabled: false,
    toolDisabled: false,
    toolCallLimit: null,
    toolCallsToday: 0,
  };

  it("greenlights an unrestricted call", () => {
    expect(shouldRefuseMcpCall(baseState).refuse).toBe(false);
  });

  it("reports key_disabled first even when everything else is also set", () => {
    // Narrowest-reason-first is what makes "why was I refused" answerable.
    const decision = shouldRefuseMcpCall({
      keyDisabled: true,
      identityDisabled: true,
      toolDisabled: true,
      toolCallLimit: 1,
      toolCallsToday: 1,
    });
    expect(decision).toEqual({ refuse: true, code: "key_disabled" });
  });

  it("reports identity_disabled when the key is fine", () => {
    expect(
      shouldRefuseMcpCall({ ...baseState, identityDisabled: true }),
    ).toEqual({ refuse: true, code: "identity_disabled" });
  });

  it("refuses when calls today reaches the ceiling — not one past", () => {
    // Rate limits fire AT the ceiling, not above: `>=` is the boundary, and
    // testing at exactly the boundary is the classic off-by-one every rate
    // limiter has fixed at least once.
    expect(
      shouldRefuseMcpCall({ ...baseState, toolCallLimit: 5, toolCallsToday: 5 }),
    ).toEqual({ refuse: true, code: "tool_call_limit_exceeded" });
    expect(
      shouldRefuseMcpCall({ ...baseState, toolCallLimit: 5, toolCallsToday: 4 }).refuse,
    ).toBe(false);
  });
});

describe("createMcpEventProducer", () => {
  function makeStore(pending: ReturnType<typeof makeEvent>[]) {
    const posted: string[] = [];
    const failed: Array<{ ids: string[]; error: string }> = [];
    const rows = pending.map((event, i) => ({
      id: `row-${i}`,
      event,
      attempts: 0,
    }));
    return {
      store: {
        async readPending() {
          return rows.filter((r) => !posted.includes(r.id));
        },
        async markPosted(ids: string[]) {
          posted.push(...ids);
        },
        async recordFailure(ids: string[], error: string) {
          failed.push({ ids, error });
        },
      },
      posted,
      failed,
    };
  }

  it("signs the raw body under the app secret and marks posted on 2xx", async () => {
    const { store, posted } = makeStore([makeEvent({ requestId: "req-A" })]);

    let sentBody = "";
    let sentTimestamp = "";
    let sentSignature = "";
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      sentBody = init?.body as string;
      const h = new Headers(init?.headers ?? {});
      sentTimestamp = h.get(TIMESTAMP_HEADER) ?? "";
      sentSignature = h.get(SIGNATURE_HEADER) ?? "";
      return new Response(JSON.stringify({ inserted: 1, duplicates: 0 }), { status: 200 });
    }) as typeof fetch;

    const producer = createMcpEventProducer({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: APP,
      store,
      fetchImpl,
      now: () => new Date(1735732800_000),
    });
    const result = await producer.flush();

    expect(result).toEqual({ ok: true, posted: 1, idle: true });
    expect(posted).toEqual(["row-0"]);
    // Signature verifies against the exact bytes sent — not a re-parse.
    const payload = `${sentTimestamp}.${sentBody}`;
    expect(verifySignature(payload, SECRET, sentSignature)).toBe(true);
  });

  it("records failure without marking posted on a 4xx", async () => {
    const { store, posted, failed } = makeStore([makeEvent({ requestId: "req-bad" })]);
    const fetchImpl = (async () =>
      new Response('{"error":"bad_batch"}', { status: 400 })) as typeof fetch;

    const producer = createMcpEventProducer({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: APP,
      store,
      fetchImpl,
    });
    const result = await producer.flush();

    expect(result.ok).toBe(false);
    expect(posted).toEqual([]);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.error).toContain("400");
  });

  it("reports idle:true and does not fetch on an empty outbox", async () => {
    const { store } = makeStore([]);
    let called = 0;
    const fetchImpl = (async () => {
      called++;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const producer = createMcpEventProducer({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: APP,
      store,
      fetchImpl,
    });
    const result = await producer.flush();

    expect(result).toEqual({ ok: true, posted: 0, idle: true });
    expect(called).toBe(0);
  });
});

describe("createMcpDirectiveApplier", () => {
  function makeCursorStore(initial = MCP_DIRECTIVE_CURSOR_START) {
    let current = initial;
    return {
      cursor: {
        async load() {
          return current;
        },
        async save(next: string) {
          current = next;
        },
      },
      get value() {
        return current;
      },
    };
  }

  it("applies every directive on a good page and advances the cursor", async () => {
    const store = makeCursorStore();
    const applied: string[] = [];
    const page = {
      v: MCP_EVENT_VERSION,
      directives: [
        {
          kind: "key.disable",
          cursor: "00000000000000000001",
          app: APP,
          keyRef: "mck_a",
        },
        {
          kind: "tool.disable",
          cursor: "00000000000000000002",
          app: APP,
          tool: "wipe",
        },
      ],
      nextCursor: "00000000000000000002",
    };
    const fetchImpl = (async () =>
      new Response(JSON.stringify(page), { status: 200 })) as typeof fetch;

    const applier = createMcpDirectiveApplier({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: APP,
      cursor: store.cursor,
      apply: async (d) => {
        applied.push(`${d.kind}:${d.cursor}`);
      },
      fetchImpl,
    });
    const result = await applier.poll();

    expect(result).toEqual({
      ok: true,
      applied: 2,
      cursor: "00000000000000000002",
    });
    expect(applied).toEqual([
      "key.disable:00000000000000000001",
      "tool.disable:00000000000000000002",
    ]);
    expect(store.value).toBe("00000000000000000002");
  });

  it("does not advance past a directive that threw", async () => {
    // The failing directive re-arrives at position 0 on the next poll; that
    // is what "the applier is a projection" means.
    const store = makeCursorStore();
    const page = {
      v: MCP_EVENT_VERSION,
      directives: [
        {
          kind: "key.disable",
          cursor: "00000000000000000001",
          app: APP,
          keyRef: "mck_a",
        },
        {
          kind: "key.disable",
          cursor: "00000000000000000002",
          app: APP,
          keyRef: "mck_boom",
        },
        {
          kind: "key.disable",
          cursor: "00000000000000000003",
          app: APP,
          keyRef: "mck_c",
        },
      ],
      nextCursor: "00000000000000000003",
    };
    const fetchImpl = (async () =>
      new Response(JSON.stringify(page), { status: 200 })) as typeof fetch;

    const applier = createMcpDirectiveApplier({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: APP,
      cursor: store.cursor,
      apply: async (d) => {
        if (d.kind === "key.disable" && d.keyRef === "mck_boom") throw new Error("nope");
      },
      fetchImpl,
    });
    const result = await applier.poll();

    expect(result.ok).toBe(false);
    // Advanced past the first (good) directive only.
    expect(result.cursor).toBe("00000000000000000001");
    expect(store.value).toBe("00000000000000000001");
  });

  it("signs the request path including the encoded cursor", async () => {
    // %2C-style bug prevention: every query parameter goes through
    // encodeURIComponent so the client-signed string matches what a server
    // sees after Next's request-pipeline normalization.
    const store = makeCursorStore("00000000000000000042");
    let sentUrl = "";
    let sentTimestamp = "";
    let sentSignature = "";
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      sentUrl = url.toString();
      const h = new Headers(init?.headers ?? {});
      sentTimestamp = h.get(TIMESTAMP_HEADER) ?? "";
      sentSignature = h.get(SIGNATURE_HEADER) ?? "";
      return new Response(
        JSON.stringify({ v: MCP_EVENT_VERSION, directives: [], nextCursor: "00000000000000000042" }),
        { status: 200 },
      );
    }) as typeof fetch;

    const applier = createMcpDirectiveApplier({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: APP,
      cursor: store.cursor,
      apply: async () => {},
      fetchImpl,
    });
    await applier.poll();

    // Path contains encoded parameters.
    expect(sentUrl).toContain("app=fennec");
    expect(sentUrl).toContain("since=00000000000000000042");
    // Signature verifies against the exact path string.
    const path = "/api/mcp/directives?app=fennec&since=00000000000000000042";
    expect(verifySignature(feedSigningPayload(sentTimestamp, path), SECRET, sentSignature)).toBe(
      true,
    );
  });
});

describe("createMcpEventProducer: a row Admin refuses", () => {
  /** Admin refuses (400) any batch holding the request `req-bad`, as its strict schema would, and takes the rest. */
  function admin() {
    const accepted: string[] = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const ids = (JSON.parse(init?.body as string).events as { requestId: string }[]).map((e) => e.requestId);
      if (ids.includes("req-bad")) return new Response('{"error":"bad_batch"}', { status: 400 });
      accepted.push(...ids);
      return new Response(JSON.stringify({ inserted: ids.length, duplicates: 0 }), { status: 200 });
    }) as typeof fetch;
    return { fetchImpl, accepted };
  }

  function outbox(events: ReturnType<typeof makeEvent>[]) {
    const posted: string[] = [];
    const failed: Array<{ ids: string[]; error: string }> = [];
    const rows = events.map((event) => ({ id: String(event.requestId), event, attempts: 0 }));
    return {
      posted,
      failed,
      store: {
        readPending: async () => rows.filter((r) => !posted.includes(r.id)),
        markPosted: async (ids: string[]) => void posted.push(...ids),
        recordFailure: async (ids: string[], error: string) => void failed.push({ ids, error }),
      },
    };
  }

  it("attack: one call event Admin refuses no longer blocks every event behind it", async () => {
    const { fetchImpl, accepted } = admin();
    const { store, posted, failed } = outbox([
      makeEvent({ requestId: "req-bad" }),
      makeEvent({ requestId: "req-a" }),
      makeEvent({ requestId: "req-b" }),
    ]);
    const producer = createMcpEventProducer({ adminOrigin: "https://admin.example", secret: SECRET, app: APP, store, fetchImpl });

    const result = await producer.flush();
    expect(accepted.sort()).toEqual(["req-a", "req-b"]);
    expect(posted.sort()).toEqual(["req-a", "req-b"]);
    // Not dropped: the refused row stays pending with its failure recorded, so a growing outbox still shows it.
    expect(failed).toEqual([{ ids: ["req-bad"], error: expect.stringContaining("400") }]);
    expect(result).toMatchObject({ ok: false, posted: 2, idle: false });
  });

  it("a wrong secret is one request for the whole batch, never split", async () => {
    let calls = 0;
    const { store, posted, failed } = outbox([makeEvent({ requestId: "req-a" }), makeEvent({ requestId: "req-b" })]);
    const producer = createMcpEventProducer({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: APP,
      store,
      fetchImpl: (async () => (calls++, new Response("no", { status: 401 }))) as typeof fetch,
    });
    expect(await producer.flush()).toMatchObject({ ok: false, posted: 0 });
    expect(calls).toBe(1);
    expect(posted).toEqual([]);
    expect(failed).toEqual([{ ids: ["req-a", "req-b"], error: expect.stringContaining("401") }]);
  });

  it("an event for another app is held back and the rest are still posted", async () => {
    const { fetchImpl, accepted } = admin();
    const { store, failed } = outbox([makeEvent({ requestId: "req-other", app: "corsac" }), makeEvent({ requestId: "req-a" })]);
    const producer = createMcpEventProducer({ adminOrigin: "https://admin.example", secret: SECRET, app: APP, store, fetchImpl });
    const result = await producer.flush();
    expect(accepted).toEqual(["req-a"]);
    expect(failed).toEqual([{ ids: ["req-other"], error: "outbox mixed app ids" }]);
    expect(result).toMatchObject({ ok: false, posted: 1 });
  });
});
