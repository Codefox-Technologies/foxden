import { describe, expect, it } from "vitest";
import { exportableEmail } from "../src/contracts/events.ts";
import { SIGNATURE_HEADER } from "../src/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";
import { arcticLoadAnswerSchema, libraryArcticMessageSchema, LIBRARY_LOAD_PAGE_MAX, LIBRARY_LOAD_PEOPLE_SETS, signLibraryToArctic, verifyLibraryToArctic } from "../src/contracts/library-arctic.ts";

/** Library → Arctic (Library's brain, H3): which calls Library asks for, and a page of past calls. */
const SECRET = "library-arctic-test-secret-0123456789abcdef";
const AT = new Date("2026-11-10T09:00:00Z");
const calls = { type: "library.calls", orgId: "org_example_test", calls: "matched", setAt: "2026-11-10T08:59:00.000Z" };
const load = { type: "library.load", orgId: "org_example_test", calls: "shared", setAt: "2026-11-10T08:59:00.000Z", since: "2026-01-01", after: null, limit: 25, dryRun: true };

describe("Library → Arctic", () => {
  it("reads both messages, and nothing it does not name", () => {
    expect(libraryArcticMessageSchema.safeParse(calls).success).toBe(true);
    expect(libraryArcticMessageSchema.safeParse(load).success).toBe(true);
    // A choice Library never offers is not one Arctic acts on.
    expect(libraryArcticMessageSchema.safeParse({ ...calls, calls: "everything" }).success).toBe(false);
    expect(libraryArcticMessageSchema.safeParse({ ...load, limit: LIBRARY_LOAD_PAGE_MAX + 1 }).success).toBe(false);
    // A field slipped in (a transcript asked for, a viewer list) is refused, not ignored.
    expect(libraryArcticMessageSchema.safeParse({ ...load, withTranscript: true }).success).toBe(false);
  });

  it("a dry run's answer may say who from outside was on the calls, bounded; an older Arctic's answer still reads (H3b)", () => {
    const base = { calls: "shared", count: 2, queued: 0, cursor: null, done: false };
    expect(arcticLoadAnswerSchema.safeParse(base).success).toBe(true);
    const withPeople = arcticLoadAnswerSchema.safeParse({ ...base, people: [{ emails: ["ana@northwind.example"], calls: 2 }], looked: 2 });
    expect(withPeople.success && withPeople.data.people).toEqual([{ emails: ["ana@northwind.example"], calls: 2 }]);
    // One address a calendar mangled never fails the count's whole answer: it reads, and the reader drops it.
    const careless = arcticLoadAnswerSchema.safeParse({ ...base, people: [{ emails: ["bob@acme", "ana@northwind.example"], calls: 1 }], looked: 1 });
    expect(careless.success && careless.data.people).toEqual([{ emails: ["bob@acme", "ana@northwind.example"], calls: 1 }]);
    // A list it cannot read at all (too many sets, the wrong shape) reads as null, said, and the rest of the answer stands.
    const many = Array.from({ length: LIBRARY_LOAD_PEOPLE_SETS + 1 }, (_, i) => ({ emails: [`p${i}@example.test`], calls: 1 }));
    const tooMany = arcticLoadAnswerSchema.safeParse({ ...base, people: many, looked: many.length });
    expect(tooMany.success && tooMany.data).toMatchObject({ count: 2, people: null });
    const wrong = arcticLoadAnswerSchema.safeParse({ ...base, people: "everyone", looked: "all" });
    expect(wrong.success && wrong.data).toMatchObject({ count: 2, people: null, looked: null });
    expect(exportableEmail(" Lee@Harbour.example ")).toBe("lee@harbour.example");
    for (const bad of ["bob@acme", "ops@localhost", "josé@exämple.com"]) expect(exportableEmail(bad)).toBeNull();
  });

  it("a signature over one body never verifies another: a captured choice cannot be turned into a wider one", () => {
    const body = JSON.stringify({ ...calls, calls: "shared" });
    const headers = signLibraryToArctic(body, SECRET, () => AT);
    const now = () => AT;
    expect(verifyLibraryToArctic({ rawBody: body, headers: new Headers(headers), secret: SECRET, now })).toBe(true);
    expect(verifyLibraryToArctic({ rawBody: JSON.stringify(calls), headers: new Headers(headers), secret: SECRET, now })).toBe(false);
    expect(verifyLibraryToArctic({ rawBody: body, headers: new Headers(headers), secret: "another-secret-of-at-least-32-characters", now })).toBe(false);
  });

  it("a replay outside the suite's window is refused, and so is a missing or forged timestamp", () => {
    const body = JSON.stringify(calls);
    const headers = signLibraryToArctic(body, SECRET, () => AT);
    expect(verifyLibraryToArctic({ rawBody: body, headers: new Headers(headers), secret: SECRET, now: () => new Date(AT.getTime() + 10 * 60_000) })).toBe(false);
    expect(verifyLibraryToArctic({ rawBody: body, headers: new Headers({ [SIGNATURE_HEADER]: headers[SIGNATURE_HEADER]! }), secret: SECRET, now: () => AT })).toBe(false);
    expect(verifyLibraryToArctic({ rawBody: body, headers: new Headers({ ...headers, [TIMESTAMP_HEADER]: String(Math.floor(AT.getTime() / 1000) + 1) }), secret: SECRET, now: () => AT })).toBe(false);
  });
});
