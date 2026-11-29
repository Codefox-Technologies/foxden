import { describe, expect, it } from "vitest";
import { CAPE_LIBRARY_PATH, capeCallAnswerSchema, libraryCallReadSchema, signLibraryToCape, verifyLibraryToCape } from "../src/contracts/library-cape.ts";

const SECRET = "library-cape-pair-secret-0123456789abcdef";
const when = new Date("2026-11-10T10:00:00.000Z");
const headersOf = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });

const call = {
  id: "int_0123456789",
  direction: "inbound",
  startedAt: "2026-11-10T09:00:00.000Z",
  endedAt: "2026-11-10T09:05:12.000Z",
  durationSec: 312,
  fennecContactId: "cnt_1",
  path: "/calls/int_0123456789",
  outcome: "Interested",
  note: "Wants a quote by Friday.",
  summary: ["They called about the renewal.", "We agreed to send a quote."],
  followUp: "Send the quote by Friday.",
  settled: true,
};

describe("Library reads a Cape call (H14)", () => {
  it("names one call for one organisation, and nothing else", () => {
    expect(CAPE_LIBRARY_PATH).toBe("/api/suite/library/calls");
    expect(libraryCallReadSchema.safeParse({ type: "library.call.read", orgId: "org_example.com", callId: "int_1" }).success).toBe(true);
    // A read is by id: never by a number, a name, or with any other field.
    expect(libraryCallReadSchema.safeParse({ type: "library.call.read", orgId: "org_example.com", callId: "+27 82 123 4567" }).success).toBe(false);
    expect(libraryCallReadSchema.safeParse({ type: "library.call.read", orgId: "org_example.com", callId: "int_1", since: null }).success).toBe(false);
  });

  it("answers what a page is made of, or not found, and never a transcript or a number", () => {
    expect(capeCallAnswerSchema.parse({ found: true, call })).toEqual({ found: true, call });
    expect(capeCallAnswerSchema.parse({ found: false })).toEqual({ found: false });
    // Zod drops a field it does not name: a transcript or the caller's number never reaches the reader.
    const parsed = capeCallAnswerSchema.parse({ found: true, call: { ...call, transcript: "Customer: my card is...", callerNumber: "+27821234567" } });
    expect(parsed.found && "transcript" in parsed.call).toBe(false);
    expect(parsed.found && "callerNumber" in parsed.call).toBe(false);
    expect(capeCallAnswerSchema.safeParse({ found: true, call: { ...call, fennecContactId: "Ana at Northwind" } }).success).toBe(false);
  });

  it("answers the call's path on Cape, never an address: the reader joins it to the Cape it reached", () => {
    expect(capeCallAnswerSchema.parse({ found: true, call: { ...call, path: "/calls/int_0%3A1" } }).found).toBe(true);
    for (const path of ["https://evil.example/calls/int_1", "//evil.example/calls/int_1", "/calls/../admin", "/calls/..", "/calls/int_1?x=1", "/calls/", "/elsewhere/int_1", "/calls/int 1"]) {
      expect(capeCallAnswerSchema.safeParse({ found: true, call: { ...call, path } }).success, path).toBe(false);
    }
    // An answer naming an address instead (as one Cape once did) does not read.
    const { path: _path, ...withoutPath } = call;
    expect(capeCallAnswerSchema.safeParse({ found: true, call: { ...withoutPath, url: "https://calls.example.com/calls/int_0123456789" } }).success).toBe(false);
  });

  it("signs over the timestamp and the exact body, inside the suite's window", () => {
    const body = JSON.stringify({ type: "library.call.read", orgId: "org_example.com", callId: "int_1" });
    const headers = signLibraryToCape(body, SECRET, () => when);
    const at = (s: number) => () => new Date(when.getTime() + s * 1000);
    expect(verifyLibraryToCape({ rawBody: body, headers: headersOf(headers), secret: SECRET, now: at(0) })).toEqual({ ok: true });
    expect(verifyLibraryToCape({ rawBody: `${body} `, headers: headersOf(headers), secret: SECRET, now: at(0) })).toEqual({ ok: false, code: "bad_signature" });
    expect(verifyLibraryToCape({ rawBody: body, headers: headersOf(headers), secret: `${SECRET}x`, now: at(0) })).toEqual({ ok: false, code: "bad_signature" });
    // A replay past five minutes is refused.
    expect(verifyLibraryToCape({ rawBody: body, headers: headersOf(headers), secret: SECRET, now: at(301) })).toEqual({ ok: false, code: "stale_request" });
    expect(verifyLibraryToCape({ rawBody: body, headers: headersOf({}), secret: SECRET, now: at(0) })).toEqual({ ok: false, code: "bad_timestamp" });
  });
});
