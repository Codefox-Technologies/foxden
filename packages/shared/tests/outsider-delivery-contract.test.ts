import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  allowOutsider,
  buildOutsiderDeliveryRequest,
  denyOutsider,
  outsiderDeliveryAnswerSchema,
  parseOutsiderDeliveryRequest,
  readOutsiderDeliveryAnswer,
} from "../src/contracts/outsider-delivery.ts";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../src/contracts/fixtures/${name}.json`, import.meta.url), "utf8")) as Record<string, any>;
const fixture = load("outsider-delivery-signing");
const BEFORE = new Date("2026-11-01T09:00:00Z");

describe("outsider delivery: the fixture is the contract", () => {
  it("the request parses, and the builder makes the same one", () => {
    const parsed = parseOutsiderDeliveryRequest(fixture.request);
    expect(parsed).toEqual({ ok: true, request: fixture.request });
    const { v: _v, ...rest } = fixture.request;
    expect(buildOutsiderDeliveryRequest({ ...rest, outsider: { email: " Willem@Apex.Example ", verified: true } })).toEqual(fixture.request);
  });

  it("both answers parse, and the builders make them", () => {
    expect(outsiderDeliveryAnswerSchema.safeParse(fixture.allow).success).toBe(true);
    expect(outsiderDeliveryAnswerSchema.safeParse(fixture.deny).success).toBe(true);
    expect(allowOutsider({ url: fixture.allow.url, expiresAt: new Date(fixture.allow.expiresAt) })).toEqual(fixture.allow);
    expect(denyOutsider("not_signatory")).toEqual(fixture.deny);
    expect(readOutsiderDeliveryAnswer(fixture.allow, BEFORE)).toEqual(fixture.allow);
  });
});

describe("outsider delivery: anything that fails to parse is a deny", () => {
  const mutate = (f: (r: Record<string, any>) => void) => {
    const r = structuredClone(fixture.request);
    f(r);
    return r;
  };

  it.each([
    ["no version", mutate((r) => delete r.v)],
    ["an item of another product", mutate((r) => (r.item.app = "corsac"))],
    ["a deal id that is prose", mutate((r) => (r.item.dealId = "the Apex deal"))],
    ["an extra field", mutate((r) => (r.trustMe = true))],
    ["not an object", "allow me"],
  ])("a request with %s is answered with a deny", (_what, raw) => {
    expect(parseOutsiderDeliveryRequest(raw)).toEqual({ ok: false, answer: { deny: true, reason: "unreadable" } });
  });

  it.each([
    ["nothing", null],
    ["allow without a URL", { allow: true, expiresAt: fixture.allow.expiresAt }],
    ["allow with a script URL", { ...fixture.allow, url: "javascript:alert(1)" }],
    ["allow and deny at once", { ...fixture.allow, deny: true }],
  ])("an answer of %s is a deny", (_what, raw) => {
    expect(readOutsiderDeliveryAnswer(raw, BEFORE)).toEqual({ deny: true, reason: "unreadable" });
  });

  it("an allow already past its time is a deny", () => {
    expect(readOutsiderDeliveryAnswer(fixture.allow, new Date("2026-11-01T09:10:00Z"))).toEqual({ deny: true, reason: "expired" });
  });
});

describe("outsider delivery: phase 4's view of a document by reference", () => {
  const VIEWS = [
    ["a Fennec document version", load("outsider-delivery-view-fennec"), "not_deliverable"],
    ["a Corsac signed document", load("outsider-delivery-view-corsac"), "not_recipient"],
  ] as const;
  const EARLY = new Date("2026-11-02T09:00:00Z");

  it.each(VIEWS)("%s: the request parses, the builder makes it, and both answers read back", (_what, f, reason) => {
    expect(parseOutsiderDeliveryRequest(f.request)).toEqual({ ok: true, request: f.request });
    const { v: _v, ...rest } = f.request;
    expect(buildOutsiderDeliveryRequest({ ...rest, outsider: { email: " Willem@Apex.Example ", verified: true } })).toEqual(f.request);
    expect(allowOutsider({ url: f.allow.url, expiresAt: new Date(f.allow.expiresAt) })).toEqual(f.allow);
    expect(denyOutsider(reason)).toEqual(f.deny);
    expect(readOutsiderDeliveryAnswer(f.allow, EARLY)).toEqual(f.allow);
    expect(readOutsiderDeliveryAnswer(f.deny, EARLY)).toEqual(f.deny);
  });

  it("the new denials are words the answer may carry: not deliverable, not a recipient, and changed", () => {
    for (const reason of ["not_deliverable", "not_recipient", "changed"] as const) expect(readOutsiderDeliveryAnswer({ deny: true, reason }, EARLY)).toEqual({ deny: true, reason });
  });

  const fennecView = VIEWS[0][1].request;
  const corsacView = VIEWS[1][1].request;
  const mutate = (base: Record<string, any>, f: (r: Record<string, any>) => void) => {
    const r = structuredClone(base);
    f(r);
    return r;
  };

  it.each([
    ["a view of a deal's paper", mutate(fixture.request, (r) => (r.purpose = "view"))],
    ["a Corsac signed document said to be Fennec's", mutate(corsacView, (r) => (r.item.app = "fennec"))],
    ["no hash", mutate(corsacView, (r) => delete r.item.sha256)],
    ["no version", mutate(fennecView, (r) => delete r.item.versionId)],
    ["a document id that is prose", mutate(corsacView, (r) => (r.item.documentId = "the Apex NDA"))],
  ])("a request with %s is answered with a deny", (_what, raw) => {
    expect(parseOutsiderDeliveryRequest(raw)).toEqual({ ok: false, answer: { deny: true, reason: "unreadable" } });
  });
});
