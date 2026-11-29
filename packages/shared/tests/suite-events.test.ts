import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { parsePrivateTargets } from "../src/net/outbound.ts";
import {
  SUITE_EVENT_CATALOGUE,
  SUITE_EVENT_TYPES,
  buildSuiteEvent,
  eventMatchesSubscription,
  signEventDelivery,
  validateSuiteEvent,
  verifyEventDelivery,
  suiteEventBatchSchema,
} from "../src/contracts/suite-events.ts";
import { createSuiteEventProducer } from "../src/contracts/suite-events-client.ts";
import {
  EVENT_DELIVERY_RETRY,
  deliverSuiteEvent,
  nextEventDeliveryDelayMs,
} from "../src/contracts/suite-events-delivery.ts";
import { SIGNATURE_HEADER, signBody, signedBodyPayload, verifySignature } from "../src/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";

const SECRET = "suite-events-test-secret-0123456789";
const when = new Date("2026-11-04T10:00:00.000Z");

const lead = () =>
  buildSuiteEvent({
    id: "evt_0123456789ab",
    type: "fennec.lead.created",
    occurredAt: when,
    orgId: null,
    subject: { leadId: "led_1" },
    data: { source: "web_form" },
  });

describe("suite event contract", () => {
  it("every catalogue entry names a product its type prefix agrees with", () => {
    for (const type of SUITE_EVENT_TYPES) {
      expect(type.startsWith(`${SUITE_EVENT_CATALOGUE[type].product}.`)).toBe(true);
    }
  });

  it("accepts what the builder makes and carries no body fields", () => {
    expect(validateSuiteEvent(lead()).ok).toBe(true);
  });

  it("refuses a payload field the catalogue does not name (no sensitive bodies sneak in)", () => {
    const bad = { ...lead(), data: { source: "web_form", notes: "call me about the secret deal" } };
    expect(validateSuiteEvent(bad).ok).toBe(false);
  });

  it("refuses a type claimed by the wrong product", () => {
    expect(validateSuiteEvent({ ...lead(), product: "corsac" }).ok).toBe(false);
  });

  it("refuses prose in an id field", () => {
    expect(() =>
      buildSuiteEvent({
        id: "evt_0123456789ab",
        type: "arctic.meeting.ended",
        orgId: null,
        subject: { meetingId: "Q3 board meeting with Jane" },
        data: { notesReady: true },
      }),
    ).toThrow();
  });

  it("carries a Cape call's ids and facts, never its number, its notes or its words (H14)", () => {
    const ended = buildSuiteEvent({
      id: "soe_cape_0123456789",
      type: "cape.call.ended",
      orgId: "org_example.com",
      subject: { callId: "int_0123456789" },
      data: { direction: "inbound", startedAt: when.toISOString(), durationSec: 312, fennecContactId: "cnt_1", transcript: false, notes: true },
    });
    expect(ended.product).toBe("cape");
    expect(validateSuiteEvent(ended).ok).toBe(true);
    // The other party's number, the agent's note and what was said are not fields: the contract refuses each.
    for (const extra of [{ number: "+27821234567" }, { note: "call back about the invoice" }, { summary: ["They asked for a quote."] }]) {
      expect(validateSuiteEvent({ ...ended, data: { ...ended.data, ...extra } }).ok).toBe(false);
    }
    // A number where the contact goes is not an id either.
    expect(validateSuiteEvent({ ...ended, data: { ...ended.data, fennecContactId: "+27 82 123 4567" } }).ok).toBe(false);
    expect(validateSuiteEvent({ ...ended, product: "fennec" }).ok).toBe(false);
    const deleted = buildSuiteEvent({ id: "soe_cape_deleted_01", type: "cape.call.deleted", orgId: null, subject: { callId: "int_0123456789" }, data: { reason: "retention" } });
    expect(validateSuiteEvent(deleted).ok).toBe(true);
    expect(validateSuiteEvent({ ...deleted, data: { reason: "the customer asked" } }).ok).toBe(false);
  });

  it("filters by type; no types means every type", () => {
    const e = { type: "fennec.lead.created" } as const;
    expect(eventMatchesSubscription(e, { types: [] })).toBe(true);
    expect(eventMatchesSubscription(e, { types: ["corsac.document.completed"] })).toBe(false);
    expect(eventMatchesSubscription(e, { types: ["fennec.lead.created"] })).toBe(true);
  });
});

describe("delivery signature", () => {
  const raw = JSON.stringify(lead());

  it("round-trips, and the snippet in the docs is this call", () => {
    const h = signEventDelivery({ rawBody: raw, secret: SECRET, event: lead(), now: when });
    expect(
      verifyEventDelivery({
        rawBody: raw,
        secret: SECRET,
        headers: { timestamp: h[TIMESTAMP_HEADER], signature: h[SIGNATURE_HEADER] },
        now: when,
      }),
    ).toEqual({ ok: true });
  });

  it("refuses a tampered body, a wrong secret, a stale timestamp and a header replayed on another body", () => {
    const h = signEventDelivery({ rawBody: raw, secret: SECRET, event: lead(), now: when });
    const headers = { timestamp: h[TIMESTAMP_HEADER], signature: h[SIGNATURE_HEADER] };
    expect(verifyEventDelivery({ rawBody: raw + " ", secret: SECRET, headers, now: when })).toMatchObject({ ok: false });
    expect(verifyEventDelivery({ rawBody: raw, secret: "another-secret-another-secret", headers, now: when })).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(verifyEventDelivery({ rawBody: raw, secret: SECRET, headers, now: new Date(when.getTime() + 6 * 60_000) })).toEqual({ ok: false, reason: "stale" });
    // The old timestamp-less scheme: a signature over the body alone must not pass.
    expect(verifyEventDelivery({ rawBody: raw, secret: SECRET, headers: { timestamp: headers.timestamp, signature: signBody(raw, SECRET) }, now: when })).toMatchObject({ ok: false });
  });
});

describe("producer flush", () => {
  function store(rows: ReturnType<typeof lead>[]) {
    const state = { posted: [] as string[], failed: [] as string[] };
    return {
      state,
      store: {
        readPending: async () => rows.map((event, i) => ({ id: `row${i}`, event })),
        markPosted: async (ids: string[]) => void state.posted.push(...ids),
        recordFailure: async (ids: string[]) => void state.failed.push(...ids),
      },
    };
  }

  it("signs the raw body under the app secret, to /api/events, and marks rows posted", async () => {
    const { store: s, state } = store([lead()]);
    let seen: { url: string; init: RequestInit } | undefined;
    const producer = createSuiteEventProducer({
      adminOrigin: "https://admin.example/",
      secret: SECRET,
      app: "fennec",
      store: s,
      now: () => when,
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen = { url, init };
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    });
    const result = await producer.flush();
    expect(result).toMatchObject({ ok: true, posted: 1 });
    expect(seen!.url).toBe("https://admin.example/api/events");
    const headers = seen!.init.headers as Record<string, string>;
    const body = seen!.init.body as string;
    expect(suiteEventBatchSchema.safeParse(JSON.parse(body)).success).toBe(true);
    expect(verifySignature(signedBodyPayload(headers[TIMESTAMP_HEADER]!, body), SECRET, headers[SIGNATURE_HEADER])).toBe(true);
    expect(state.posted).toEqual(["row0"]);
  });

  it("keeps the rows when admin refuses, and never posts another product's event", async () => {
    const a = store([lead()]);
    const p = createSuiteEventProducer({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: "fennec",
      store: a.store,
      fetchImpl: (async () => new Response("no", { status: 503 })) as unknown as typeof fetch,
    });
    expect(await p.flush()).toMatchObject({ ok: false });
    expect(a.state.posted).toEqual([]);
    expect(a.state.failed).toEqual(["row0"]);

    const b = store([lead()]);
    let called = false;
    const wrong = createSuiteEventProducer({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: "corsac",
      store: b.store,
      fetchImpl: (async () => ((called = true), new Response("{}"))) as unknown as typeof fetch,
    });
    expect(await wrong.flush()).toMatchObject({ ok: false });
    expect(called).toBe(false);
  });
});

describe("producer flush: a row Admin refuses", () => {
  const event = (id: string) => ({ ...lead(), id });

  /** Admin refuses (400) any batch holding the event `evt_bad`, as its strict schema would, and takes the rest. */
  function admin() {
    const accepted: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const ids = (JSON.parse(init.body as string).events as { id: string }[]).map((e) => e.id);
      if (ids.includes("evt_bad")) return new Response('{"error":"bad_batch"}', { status: 400 });
      accepted.push(...ids);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    return { fetchImpl, accepted };
  }

  function outbox(events: ReturnType<typeof event>[]) {
    const state = { posted: [] as string[], failed: [] as { ids: string[]; error: string }[] };
    return {
      state,
      store: {
        readPending: async () => events.filter((e) => !state.posted.includes(e.id)).map((e) => ({ id: e.id, event: e })),
        markPosted: async (ids: string[]) => void state.posted.push(...ids),
        recordFailure: async (ids: string[], error: string) => void state.failed.push({ ids, error }),
      },
    };
  }

  it("attack: one event Admin refuses no longer blocks every event behind it", async () => {
    const events = [event("evt_bad"), event("evt_a"), event("evt_b"), event("evt_c")];
    const { fetchImpl, accepted } = admin();
    const { store: s, state } = outbox(events);
    const producer = createSuiteEventProducer({ adminOrigin: "https://admin.example", secret: SECRET, app: "fennec", store: s, fetchImpl });

    const result = await producer.flush();
    expect(accepted.sort()).toEqual(["evt_a", "evt_b", "evt_c"]);
    expect(state.posted.sort()).toEqual(["evt_a", "evt_b", "evt_c"]);
    // The refused one is not dropped: it stays pending with its failure recorded, so the outbox shows it.
    expect(state.failed).toEqual([{ ids: ["evt_bad"], error: expect.stringContaining("400") }]);
    expect(result).toMatchObject({ ok: false, posted: 3, idle: false });

    // The next flush has only the refused row left, and posts nothing new.
    const again = await producer.flush();
    expect(again).toMatchObject({ ok: false, posted: 0 });
    expect(state.posted).toHaveLength(3);
  });

  it("does not split a batch for a failure of the delivery: a wrong secret is one request and every row stays", async () => {
    let calls = 0;
    const { store: s, state } = outbox([event("evt_a"), event("evt_b")]);
    const producer = createSuiteEventProducer({
      adminOrigin: "https://admin.example",
      secret: SECRET,
      app: "fennec",
      store: s,
      fetchImpl: (async () => (calls++, new Response("no", { status: 401 }))) as unknown as typeof fetch,
    });
    expect(await producer.flush()).toMatchObject({ ok: false, posted: 0 });
    expect(calls).toBe(1);
    expect(state.posted).toEqual([]);
    expect(state.failed).toEqual([{ ids: ["evt_a", "evt_b"], error: expect.stringContaining("401") }]);
  });

  it("an event for another product is held back and the rest are still posted", async () => {
    const other = { ...event("evt_other"), product: "corsac" } as unknown as ReturnType<typeof event>;
    const { fetchImpl, accepted } = admin();
    const { store: s, state } = outbox([other, event("evt_a")]);
    const producer = createSuiteEventProducer({ adminOrigin: "https://admin.example", secret: SECRET, app: "fennec", store: s, fetchImpl });
    const result = await producer.flush();
    expect(accepted).toEqual(["evt_a"]);
    expect(state.failed).toEqual([{ ids: ["evt_other"], error: "outbox holds an event for another product" }]);
    expect(result).toMatchObject({ ok: false, posted: 1 });
  });
});

describe("delivery attempt (the SSRF guard)", () => {
  const lookupTo = (address: string) => async () => [{ address, family: address.includes(":") ? 6 : 4 }];

  it("refuses a URL that resolves to a private address, without making a request", async () => {
    const r = await deliverSuiteEvent({ url: "https://agent.example/hook", secret: SECRET, event: lead(), lookup: lookupTo("10.0.0.5") });
    expect(r).toMatchObject({ ok: false, status: null, permanent: true });
  });

  it("refuses the cloud metadata address and plain http", async () => {
    const meta = await deliverSuiteEvent({ url: "https://metadata.example/", secret: SECRET, event: lead(), lookup: lookupTo("169.254.169.254") });
    expect(meta.permanent).toBe(true);
    const http = await deliverSuiteEvent({ url: "http://agent.example/hook", secret: SECRET, event: lead(), lookup: lookupTo("93.184.216.34") });
    expect(http).toMatchObject({ ok: false, permanent: true });
  });
});

describe("delivery to an operator's private target", () => {
  const lookupTo = (address: string) => async () => [{ address, family: address.includes(":") ? 6 : 4 }];
  const receiver = async () => {
    const hits: Array<{ url: string | undefined; signature: string | string[] | undefined }> = [];
    const server = createServer((req, res) => {
      hits.push({ url: req.url, signature: req.headers[SIGNATURE_HEADER] });
      req.resume();
      res.statusCode = 204;
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    return { hits, port, close: () => new Promise<void>((r) => server.close(() => r())) };
  };
  const named = (list: string) => parsePrivateTargets(list).targets!;

  it("is off by default: a listener on the same box is refused and never called", async () => {
    const rx = await receiver();
    try {
      const r = await deliverSuiteEvent({ url: `http://127.0.0.1:${rx.port}/hook`, secret: SECRET, event: lead() });
      expect(r).toMatchObject({ ok: false, status: null, permanent: true });
      expect(rx.hits).toHaveLength(0);
    } finally {
      await rx.close();
    }
  });

  it("delivers signed, over http, to a host the operator named", async () => {
    const rx = await receiver();
    try {
      const byRange = await deliverSuiteEvent({ url: `http://127.0.0.1:${rx.port}/hook`, secret: SECRET, event: lead(), privateTargets: named("127.0.0.0/8") });
      expect(byRange).toMatchObject({ ok: true, status: 204 });
      const byName = await deliverSuiteEvent({ url: `http://agent:${rx.port}/hook2`, secret: SECRET, event: lead(), lookup: lookupTo("127.0.0.1"), privateTargets: named("agent") });
      expect(byName).toMatchObject({ ok: true, status: 204 });
      expect(rx.hits.map((h) => h.url)).toEqual(["/hook", "/hook2"]);
      expect(rx.hits.every((h) => typeof h.signature === "string")).toBe(true);
    } finally {
      await rx.close();
    }
  });

  it("refuses a private host the operator did not name, permanently, without a request", async () => {
    const rx = await receiver();
    try {
      const r = await deliverSuiteEvent({ url: `http://127.0.0.1:${rx.port}/hook`, secret: SECRET, event: lead(), privateTargets: named("10.0.0.0/8") });
      expect(r).toMatchObject({ ok: false, status: null, permanent: true });
      expect(rx.hits).toHaveLength(0);
    } finally {
      await rx.close();
    }
  });

  it("refuses cloud metadata even when the list names it or the whole private space", async () => {
    for (const list of ["169.254.0.0/16", "10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, agent"]) {
      const parsed = parsePrivateTargets(list);
      for (const url of ["http://169.254.169.254/latest/meta-data/", "http://agent/hook", "https://agent/hook"]) {
        for (const address of ["169.254.169.254", "fd00:ec2::254", "100.100.100.200"]) {
          const r = await deliverSuiteEvent({ url, secret: SECRET, event: lead(), lookup: lookupTo(address), privateTargets: parsed.targets ?? undefined });
          expect(r).toMatchObject({ ok: false, status: null, permanent: true });
        }
      }
    }
  });
});

describe("retry schedule", () => {
  it("backs off, honours Retry-After as a floor, and gives up after the last attempt", () => {
    const d1 = nextEventDeliveryDelayMs(1)!;
    const d3 = nextEventDeliveryDelayMs(3)!;
    expect(d3).toBeGreaterThan(d1);
    expect(nextEventDeliveryDelayMs(1, 600_000)!).toBeGreaterThanOrEqual(600_000);
    expect(nextEventDeliveryDelayMs(EVENT_DELIVERY_RETRY.maxAttempts!)).toBeNull();
  });
});
