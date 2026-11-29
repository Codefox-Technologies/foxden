import { describe, expect, it } from "vitest";
import { readJson } from "../src/http/body.ts";

function req(contentType: string | null, body: BodyInit, extra: Record<string, string> = {}): Request {
  const headers: Record<string, string> = { ...extra };
  if (contentType !== null) headers["content-type"] = contentType;
  return new Request("https://x/y", { method: "POST", headers, body });
}

// The first seven cases are Pampas' suite, moved with the contract they pin.
describe("readJson", () => {
  it("parses a plain application/json body", async () => {
    expect(await readJson<{ a: number }>(req("application/json", '{"a":1}'), 1000)).toEqual({ ok: true, value: { a: 1 } });
  });
  it("rejects a near-miss media type", async () => {
    expect(await readJson(req("application/jsonx", "{}"), 1000)).toEqual({ ok: false, error: "bad_content_type" });
  });
  it("rejects a missing content-type", async () => {
    expect((await readJson(req(null, "{}"), 1000)).ok).toBe(false);
  });
  it("rejects an oversized body", async () => {
    expect(await readJson(req("application/json", `{"a":"${"x".repeat(2000)}"}`), 10)).toEqual({ ok: false, error: "payload_too_large" });
  });
  it("rejects invalid json", async () => {
    expect(await readJson(req("application/json", "{not json"), 1000)).toEqual({ ok: false, error: "invalid_json" });
  });
  it("does not mistake a forged 'error' field in the body for its own failure signal", async () => {
    const r = await readJson<{ error: string; answers: { a: number } }>(req("application/json", '{"error":"pwned","answers":{"a":1}}'), 1000);
    expect(r).toEqual({ ok: true, value: { error: "pwned", answers: { a: 1 } } });
  });

  // And what Communications' reader added.
  it("counts bytes, not characters — a multi-byte body over the cap is refused", async () => {
    // 6 characters, 18 bytes.
    const body = JSON.stringify("€€€€");
    expect(body.length).toBeLessThan(12);
    expect(await readJson(req("application/json", body), 12)).toEqual({ ok: false, error: "payload_too_large" });
  });
  it("refuses a declared Content-Length over the cap without reading", async () => {
    expect(await readJson(req("application/json", "{}", { "content-length": "999999" }), 1000)).toEqual({ ok: false, error: "payload_too_large" });
  });
  it("treats malformed UTF-8 as invalid rather than decoding a replacement character", async () => {
    const bytes = new Uint8Array([0x22, 0xff, 0x22]); // "\xff"
    expect(await readJson(req("application/json", bytes), 1000)).toEqual({ ok: false, error: "invalid_json" });
  });
});

// GHSA-mrhx-c7xc-m3w5: zod 3 allocates an issue per element of an array it then
// refuses for length. A byte cap alone lets half a million `0,` through.
describe("readJson structural limits (GHSA-mrhx-c7xc-m3w5)", () => {
  it("refuses an array past the default cap that fits well inside the byte cap", async () => {
    const body = JSON.stringify({ events: new Array(10_001).fill(0) });
    expect(body.length).toBeLessThan(100_000);
    expect(await readJson(req("application/json", body), 1_000_000)).toEqual({ ok: false, error: "payload_too_large" });
  });
  it("refuses a nested oversized array and accepts one at the cap", async () => {
    const nested = JSON.stringify({ a: { b: [{ c: new Array(11).fill(1) }] } });
    expect(await readJson(req("application/json", nested), 1000, { maxArrayLength: 10 })).toEqual({ ok: false, error: "payload_too_large" });
    const atCap = JSON.stringify({ a: new Array(10).fill(1) });
    expect((await readJson(req("application/json", atCap), 1000, { maxArrayLength: 10 })).ok).toBe(true);
  });
  it("refuses hostile nesting without overflowing the stack", async () => {
    const body = "[".repeat(5000) + "]".repeat(5000);
    expect(await readJson(req("application/json", body), 100_000)).toEqual({ ok: false, error: "payload_too_large" });
  });
});
