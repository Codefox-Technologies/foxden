import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildLibraryEvent,
  buildLibraryLookup,
  fennecPlacementAnswerSchema,
  fennecUpcomingAnswerSchema,
  fennecBrandKitAnswerSchema,
  fennecDealAnswerSchema,
  fennecDealDocumentAnswerSchema,
  libraryEventKey,
  libraryLookupSchema,
  libraryToFennecEventSchema,
  signLibraryToFennec,
  verifyLibraryToFennec,
  type LibraryRoomQuestion,
  type LibraryRoomVisit,
} from "../src/contracts/library-fennec.ts";

/**
 * Library → Fennec (phase 2's deal rooms). The golden fixture is made by running the old data room
 * (`sales/data-room`, `tools/data-room/lib/app.mjs`) over one visit: its notes and task are the old
 * `noteBody` and question task, its events are what Library sends for the same visit. The renderer must
 * give the old words exactly, so the founder reads the same lines in Fennec as before.
 */

const golden = JSON.parse(readFileSync(new URL("../src/contracts/fixtures/library-fennec-room-visit.json", import.meta.url), "utf8")) as {
  zone: string;
  reading: { event: LibraryRoomVisit; note: string };
  ended: { event: LibraryRoomVisit; note: string };
  question: { event: LibraryRoomQuestion; task: { title: string; body: string; dueOn: string } };
};

const SECRET = "library-fennec-test-secret-0123456789abcdef";

describe("Library → Fennec: builders, keys and signatures", () => {
  it("the builders stamp the source and version, and produce what the other end parses", () => {
    const at = new Date("2026-11-01T09:00:00Z");
    const lookup = buildLibraryLookup({ type: "library.deal-document.read", orgId: "org_example.com", id: "lku_1", dealId: "dl_1", kind: "nda", emittedAt: at });
    expect(lookup).toMatchObject({ v: 1, source: "library", type: "library.deal-document.read", emittedAt: at.toISOString() });
    expect(libraryLookupSchema.parse(JSON.parse(JSON.stringify(lookup)))).toEqual(lookup);
    const { v: _v, source: _s, orgId, id, emittedAt: _e, type: _t, ...rest } = golden.question.event;
    const rebuilt = buildLibraryEvent({ type: "library.room.question", orgId, id, emittedAt: new Date(golden.question.event.emittedAt), ...rest });
    expect(rebuilt).toEqual(libraryToFennecEventSchema.parse(golden.question.event));
    expect(libraryEventKey(rebuilt)).toBe(`library.room.question:${id}`);
  });

  it("a kind that is not a key, or a deal id that is prose, never leaves Library", () => {
    expect(() => buildLibraryLookup({ type: "library.deal-document.read", orgId: "org_example.com", id: "lku_1", dealId: "the Apex deal", kind: "nda" })).toThrow();
    expect(() => buildLibraryLookup({ type: "library.deal-document.read", orgId: "org_example.com", id: "lku_1", dealId: "dl_1", kind: "NDA; drop" })).toThrow();
  });

  it("each answer's shapes parse, and a missing half does not", () => {
    expect(fennecDealAnswerSchema.safeParse({ found: false }).success).toBe(true);
    expect(fennecDealDocumentAnswerSchema.safeParse({ found: true }).success).toBe(false);
    expect(fennecBrandKitAnswerSchema.safeParse({ found: true, company: { id: "cmp_1", name: "Apex" }, accent: "#c8102e", logo: null }).success).toBe(true);
    expect(fennecBrandKitAnswerSchema.safeParse({ found: true, company: { id: "cmp_1", name: "Apex" }, accent: "red", logo: null }).success).toBe(false);
  });

  it("a deal says when it was won only optionally, so an older Fennec and an older Library both still read it (H12)", () => {
    const deal = { id: "dl_1", title: "Renewal", status: "won", stage: "Signed", url: "https://fennec.example/deals/dl_1", company: null, owner: null, contacts: [], documents: [] };
    expect(fennecDealAnswerSchema.safeParse({ found: true, deal }).success).toBe(true);
    expect(fennecDealAnswerSchema.parse({ found: true, deal: { ...deal, wonAt: "2026-11-09T15:00:00.000Z" } })).toMatchObject({ deal: { wonAt: "2026-11-09T15:00:00.000Z" } });
    expect(fennecDealAnswerSchema.safeParse({ found: true, deal: { ...deal, status: "open", wonAt: null } }).success).toBe(true);
    expect(fennecDealAnswerSchema.safeParse({ found: true, deal: { ...deal, wonAt: "last Tuesday" } }).success).toBe(false);
  });

  it("a call's placement asks with addresses only and is answered with companies only", () => {
    const lookup = buildLibraryLookup({ type: "library.contacts.place", orgId: "org_example.com", id: "lku_2", emails: ["ana@northwind.example"] });
    expect(libraryLookupSchema.parse(JSON.parse(JSON.stringify(lookup)))).toEqual(lookup);
    expect(() => buildLibraryLookup({ type: "library.contacts.place", orgId: "org_example.com", id: "lku_2", emails: [] })).toThrow();
    expect(() => buildLibraryLookup({ type: "library.contacts.place", orgId: "org_example.com", id: "lku_2", emails: ["Ana from Northwind"] })).toThrow();
    const answer = { companies: [{ id: "cmp_1", name: "Northwind", deal: { id: "dl_1", title: "Northwind renewal", stage: "Proposal" } }] };
    expect(fennecPlacementAnswerSchema.parse(answer)).toEqual(answer);
    expect(fennecPlacementAnswerSchema.safeParse({ companies: [{ id: "a company", name: "Northwind", deal: null }] }).success).toBe(false);
  });

  it("a phone call's placement asks by the Fennec contact Cape holds, never a number (H14)", () => {
    const lookup = buildLibraryLookup({ type: "library.contacts.place", orgId: "org_example.com", id: "lku_3", emails: [], contactIds: ["cnt_1"] });
    expect(libraryLookupSchema.parse(JSON.parse(JSON.stringify(lookup)))).toEqual(lookup);
    // Nobody to place is still refused, and a number is no contact id.
    expect(() => buildLibraryLookup({ type: "library.contacts.place", orgId: "org_example.com", id: "lku_3", emails: [], contactIds: [] })).toThrow();
    expect(() => buildLibraryLookup({ type: "library.contacts.place", orgId: "org_example.com", id: "lku_3", emails: [], contactIds: ["+27 82 123 4567"] })).toThrow();
    // An Arctic call's message names no contacts: what it sends is what it sent before.
    const arctic = buildLibraryLookup({ type: "library.contacts.place", orgId: "org_example.com", id: "lku_2", emails: ["ana@northwind.example"] });
    expect("contactIds" in arctic).toBe(false);
  });

  it("meetings coming up are asked for by company and window, and answered with the company's own people only", () => {
    const at = { from: "2026-11-06T09:00:00.000Z", to: "2026-11-06T10:00:00.000Z" };
    const lookup = buildLibraryLookup({ type: "library.meetings.upcoming", orgId: "org_example.com", id: "lku_3", companyIds: ["cmp_1"], ...at });
    expect(libraryLookupSchema.parse(JSON.parse(JSON.stringify(lookup)))).toEqual(lookup);
    expect(() => buildLibraryLookup({ type: "library.meetings.upcoming", orgId: "org_example.com", id: "lku_3", companyIds: [], ...at })).toThrow();
    // A window that ends before it starts, or one longer than a week, is refused.
    expect(() => buildLibraryLookup({ type: "library.meetings.upcoming", orgId: "org_example.com", id: "lku_3", companyIds: ["cmp_1"], from: at.to, to: at.from })).toThrow();
    expect(() => buildLibraryLookup({ type: "library.meetings.upcoming", orgId: "org_example.com", id: "lku_3", companyIds: ["cmp_1"], from: at.from, to: "2026-11-20T09:00:00.000Z" })).toThrow();
    const answer = { meetings: [{ id: "evt-1a2b", companyId: "cmp_1", start: "2026-11-06T09:30:00.000Z", end: null, title: "Renewal review", people: ["ana@northwind.example"] }] };
    expect(fennecUpcomingAnswerSchema.parse(answer)).toEqual(answer);
    expect(fennecUpcomingAnswerSchema.safeParse({ meetings: [{ ...answer.meetings[0], people: ["Ana Lopez"] }] }).success).toBe(false);
  });

  it("a signature over the body as sent verifies; any change to it does not", () => {
    const body = JSON.stringify(golden.reading.event);
    const now = () => new Date("2026-11-01T09:00:00Z");
    const headers = new Headers(signLibraryToFennec(body, SECRET, now));
    expect(verifyLibraryToFennec({ rawBody: body, headers, secret: SECRET, now })).toEqual({ ok: true });
    expect(verifyLibraryToFennec({ rawBody: body.replace("Willem", "Wilhelm"), headers, secret: SECRET, now })).toEqual({ ok: false, code: "bad_signature" });
    expect(verifyLibraryToFennec({ rawBody: body, headers, secret: SECRET, now: () => new Date("2026-11-01T10:00:00Z") })).toEqual({ ok: false, code: "stale_request" });
  });
});
