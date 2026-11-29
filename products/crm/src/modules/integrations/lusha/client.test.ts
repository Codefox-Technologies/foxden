import { afterEach, describe, expect, it, vi } from "vitest";
import { lushaFetch } from "./client";

vi.mock("@/config/env", () => ({ env: vi.fn(() => ({})) }));

const orig = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = orig;
});

/** Stub global fetch with a fixed sequence of responses / throws. */
function mockFetch(sequence: Array<Response | Error>) {
  let i = 0;
  const fn = vi.fn(async () => {
    const next = sequence[Math.min(i, sequence.length - 1)];
    i++;
    if (next instanceof Error) throw next;
    return next;
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}
const resp = (status: number) => new Response("{}", { status });
const status = (r: Response | { networkError: string }) => (r instanceof Response ? r.status : null);

describe("lushaFetch retry", () => {
  it("retries once on a transient 5xx, then succeeds", async () => {
    const fn = mockFetch([resp(503), resp(200)]);
    const r = await lushaFetch("x", {}, { delayMs: 0 });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(status(r)).toBe(200);
  });

  it("retries a 5xx at most once (returns the second 5xx)", async () => {
    const fn = mockFetch([resp(500), resp(500)]);
    const r = await lushaFetch("x", {}, { delayMs: 0 });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(status(r)).toBe(500);
  });

  it("never retries a 429 (rate limit is surfaced, not hammered)", async () => {
    const fn = mockFetch([resp(429), resp(200)]);
    const r = await lushaFetch("x", {}, { delayMs: 0 });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(status(r)).toBe(429);
  });

  it("does NOT retry a network throw for a paid call (avoids a double-charge)", async () => {
    const fn = mockFetch([new Error("boom"), resp(200)]);
    const r = await lushaFetch("x", {}, { delayMs: 0 });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ networkError: "boom" });
  });

  it("retries a network throw when retryNetworkErrors is set (free call)", async () => {
    const fn = mockFetch([new Error("boom"), resp(200)]);
    const r = await lushaFetch("x", {}, { delayMs: 0, retryNetworkErrors: true });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(status(r)).toBe(200);
  });
});

describe("enrichPerson and Data Waterfall (search-and-enrich)", () => {
  it("keeps each point's dataSource and the waterfall status, and sends no waterfall flag the endpoint does not take", async () => {
    const { enrichPerson } = await import("./client");
    const { env } = await import("@/config/env");
    vi.mocked(env).mockReturnValue({ LUSHA_API_KEY: "k" } as ReturnType<typeof env>);
    const body = {
      requestId: "r1",
      results: [{ firstName: "Kai", phones: [{ number: "+27 83 000 0002", type: "mobile", dataSource: "wiza", credits: 8 }] }],
      billing: { creditsCharged: 8, resultsReturned: 1 },
      status: "completed",
    };
    const fn = mockFetch([new Response(JSON.stringify(body), { status: 200 })]);
    const out = await enrichPerson({ firstName: "Kai", lastName: "Moreno", companyName: "Fernhill" });
    expect(out).toMatchObject({ ok: true, creditsCharged: 8, status: "completed" });
    if (out.ok) expect(out.contact.phones?.[0]).toMatchObject({ dataSource: "wiza", credits: 8 });
    const sent = JSON.parse(String((fn.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent).toEqual({ contacts: [{ firstName: "Kai", lastName: "Moreno", companyName: "Fernhill" }] });
  });
});
