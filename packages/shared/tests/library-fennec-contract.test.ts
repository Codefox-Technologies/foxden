import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SIGNATURE_HEADER } from "../src/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";
import {
  buildFennecCompanyEvent,
  buildFennecCompanyMerged,
  buildFennecDocumentMove,
  fennecDocumentMoveSchema,
  fennecToLibrarySchema,
  libraryMoveAnswerSchema,
  LIBRARY_MOVE_MAX_VERSIONS,
  LIBRARY_MOVE_REFUSALS,
  LIBRARY_MOVE_RETRYABLE,
  signFennecToLibrary,
  verifyFennecToLibrary,
} from "../src/contracts/library-fennec.ts";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../src/contracts/fixtures/${name}`, import.meta.url), "utf8")) as { event: Record<string, unknown>; answer?: unknown };

const SECRET = "library-fennec-test-secret-0123456789abcdef";
const AT = new Date("2026-11-01T09:00:00Z");
const headersOf = (h: Record<string, string>) => new Headers(h);

describe("Fennec → Library: the fixtures are the contract", () => {
  it.each(["library-fennec-company-created.json", "library-fennec-company-merged.json", "library-fennec-document-move.json"])("%s parses", (name) => {
    expect(fennecToLibrarySchema.safeParse(fixture(name).event).success).toBe(true);
  });

  it("the builders stamp the source and version, and produce what the receiver parses", () => {
    const created = buildFennecCompanyEvent({ type: "fennec.company.created", orgId: "org_example.com", id: "fev_1", company: { id: "cmp_1", name: "Acme" }, emittedAt: AT });
    expect(created).toMatchObject({ v: 1, source: "fennec", type: "fennec.company.created", emittedAt: AT.toISOString() });
    const merged = buildFennecCompanyMerged({ orgId: "org_example.com", id: "fev_2", company: { id: "cmp_2", name: "Acme Ltd" }, into: { id: "cmp_1", name: "Acme" } });
    expect(fennecToLibrarySchema.parse(JSON.parse(JSON.stringify(merged)))).toEqual(merged);
    const { event } = fixture("library-fennec-document-move.json");
    const move = fennecDocumentMoveSchema.parse(event);
    const rebuilt = buildFennecDocumentMove({ orgId: move.orgId, id: move.id, company: move.company, document: move.document, versions: move.versions, movedBy: move.movedBy, emittedAt: new Date(move.emittedAt) });
    expect(rebuilt).toEqual(move);
  });
});

describe("Fennec → Library: what the schema refuses", () => {
  const move = () => structuredClone(fixture("library-fennec-document-move.json").event) as Record<string, any>;

  it("a confidential document moves, saying who reads it in Fennec; a sender from before that says nothing", () => {
    const m = move();
    m.document.confidential = true;
    m.document.visibleTo = "admins";
    expect(fennecToLibrarySchema.parse(m)).toMatchObject({ document: { confidential: true, visibleTo: "admins" } });
    delete m.document.visibleTo;
    expect(fennecToLibrarySchema.safeParse(m).success).toBe(true);
    m.document.visibleTo = "the sales team";
    expect(fennecToLibrarySchema.safeParse(m).success).toBe(false);
  });

  it("a space too wide for a confidential document is a refusal a person lifts, as an unavailable space is", () => {
    expect(libraryMoveAnswerSchema.parse({ status: "refused", code: "space_too_wide", message: "Narrow the space." })).toMatchObject({ code: "space_too_wide" });
    expect([...LIBRARY_MOVE_RETRYABLE].sort()).toEqual(["space_too_wide", "space_unavailable"]);
    for (const code of LIBRARY_MOVE_RETRYABLE) expect(LIBRARY_MOVE_REFUSALS).toContain(code);
  });

  it("versions must arrive oldest first, each once", () => {
    const m = move();
    m.versions = [m.versions[1], m.versions[0], m.versions[2]];
    expect(fennecToLibrarySchema.safeParse(m).success).toBe(false);
    const twice = move();
    twice.versions = [twice.versions[0], twice.versions[0]];
    expect(fennecToLibrarySchema.safeParse(twice).success).toBe(false);
  });

  it("a move with no versions, or more than the cap, is refused rather than cut short", () => {
    const none = move();
    none.versions = [];
    expect(fennecToLibrarySchema.safeParse(none).success).toBe(false);
    const many = move();
    many.versions = Array.from({ length: LIBRARY_MOVE_MAX_VERSIONS + 1 }, (_, i) => ({ ...many.versions[0], version: i + 1 }));
    expect(fennecToLibrarySchema.safeParse(many).success).toBe(false);
  });

  it("an envelope naming another source, or prose in an id, is refused", () => {
    const m = move();
    m.source = "cape";
    expect(fennecToLibrarySchema.safeParse(m).success).toBe(false);
    const prose = move();
    prose.orgId = "Acme's org, with a space";
    expect(fennecToLibrarySchema.safeParse(prose).success).toBe(false);
  });
});

describe("Fennec → Library: the signature", () => {
  const body = JSON.stringify(fixture("library-fennec-company-created.json").event);

  it("a signed request verifies over its raw body", () => {
    const headers = signFennecToLibrary(body, SECRET, () => AT);
    expect(verifyFennecToLibrary({ rawBody: body, headers: headersOf(headers), secret: SECRET, now: () => AT })).toEqual({ ok: true });
  });

  it("a body changed after signing is refused (an attacker editing the company)", () => {
    const headers = signFennecToLibrary(body, SECRET, () => AT);
    const tampered = body.replace("Acme Analytics", "Evil Analytics");
    expect(verifyFennecToLibrary({ rawBody: tampered, headers: headersOf(headers), secret: SECRET, now: () => AT })).toEqual({ ok: false, code: "bad_signature" });
  });

  it("a captured request replayed outside the window is refused as stale", () => {
    const headers = signFennecToLibrary(body, SECRET, () => AT);
    const later = new Date(AT.getTime() + 301_000);
    expect(verifyFennecToLibrary({ rawBody: body, headers: headersOf(headers), secret: SECRET, now: () => later })).toEqual({ ok: false, code: "stale_request" });
  });

  it("a request signed with another secret, or with no timestamp, is refused", () => {
    const headers = signFennecToLibrary(body, "another-secret-entirely-0123456789abcdef", () => AT);
    expect(verifyFennecToLibrary({ rawBody: body, headers: headersOf(headers), secret: SECRET, now: () => AT })).toEqual({ ok: false, code: "bad_signature" });
    const bare = headersOf({ [SIGNATURE_HEADER]: headers[SIGNATURE_HEADER]! });
    expect(verifyFennecToLibrary({ rawBody: body, headers: bare, secret: SECRET, now: () => AT })).toEqual({ ok: false, code: "bad_timestamp" });
  });

  it("the timestamp is inside the signed string: a fresh timestamp on an old signature does not verify", () => {
    const headers = signFennecToLibrary(body, SECRET, () => AT);
    const later = new Date(AT.getTime() + 600_000);
    const moved = headersOf({ ...headers, [TIMESTAMP_HEADER]: String(Math.floor(later.getTime() / 1000)) });
    expect(verifyFennecToLibrary({ rawBody: body, headers: moved, secret: SECRET, now: () => later })).toEqual({ ok: false, code: "bad_signature" });
  });
});
