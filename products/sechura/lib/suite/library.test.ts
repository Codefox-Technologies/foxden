import { describe, expect, it } from "vitest";
import {
  buildSuiteMaterialAnswer,
  buildSuiteMaterialFindAnswer,
  buildSuiteMintAnswer,
  parseSuiteMaterialRequest,
  parseSuiteMintRequest,
  SUITE_READ_PATH,
  type SuiteMintRefusal,
} from "@codefox/shared/contracts/suite-graph.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { SUITE_CALL_PATH } from "@codefox/shared/suite/message.ts";
import { readTokensMint } from "@codefox/shared/suite/to-admin-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { findPages, libraryLink, readPage, type LibraryLink } from "./library";

/**
 * Nobody is asked for without proof they are at the screen, and a refusal, a silence or an answer about
 * something else shows nothing.
 */

const ADMIN = "https://admin.example.test";
const LIBRARY = "https://library.example.test";
const link: LibraryLink = { admin: { origin: ADMIN, secret: "sechura-feed-secret-of-at-least-32-characters" }, origin: LIBRARY };
const reader = { id: "0190f3a2-7c4b-7d1e-8a5f-6b3c2d1e0f9a", presence: { kind: "session", sid: "sid_0123456789abcdef" } as const };
const REF = "page/pge_0plan";
// The shape of a token Admin mints; never checked here.
const TOKEN = "eyJhbGciOiJFZERTQSJ9.eyJhdWQiOiJsaWJyYXJ5In0.c2ln";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const material = (over: Record<string, unknown> = {}) => ({
  ref: REF, kind: "page", title: "Boiler plan", at: "2026-12-01T09:00:00.000Z", url: `${LIBRARY}/p/pge_0plan`, summary: [], speakers: [],
  lines: [{ n: 0, text: "Isolate the  supply." }, { n: 1, text: "" }, { n: 2, text: "Check\npressure." }], outside_words: false, cut: false, ...over,
});

function fake(opts: { refuse?: SuiteMintRefusal; library?: (body: unknown) => Response; admin?: () => Response } = {}) {
  const calls: Array<{ url: string; headers: Headers; body: unknown }> = [];
  const admin = standInDoor("management", link.admin.secret, [answers(readTokensMint, (body) => {
    if (opts.admin) return opts.admin();
    const parsed = parseSuiteMintRequest(body);
    if (!parsed.ok) return json(400, { error: "invalid_body" });
    return buildSuiteMintAnswer(parsed.request, () => (opts.refuse ? { ok: false, refused: opts.refuse } : { ok: true, token: TOKEN }));
  })]);
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const body: unknown = JSON.parse(await request.text());
    calls.push({ url: request.url, headers: request.headers, body });
    if (request.url === `${ADMIN}${SUITE_CALL_PATH}`) return admin(input, init);
    if (request.url !== `${LIBRARY}${SUITE_READ_PATH}`) throw new TypeError("fetch failed");
    if (opts.library) return opts.library(body);
    const parsed = parseSuiteMaterialRequest(body, "library");
    if (!parsed.ok) return json(400, { error: "invalid_body" });
    return parsed.request.op === "find"
      ? json(200, buildSuiteMaterialFindAnswer("library", parsed.request, [{ ref: REF, title: "Boiler plan", detail: "Delivery", url: `${LIBRARY}/p/pge_0plan`, at: "2026-12-01T09:00:00.000Z" }]))
      : json(200, buildSuiteMaterialAnswer(parsed.request, material()));
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("where Library is asked from", () => {
  const connected = { CODEFOX_AUTH_ORIGIN: `${ADMIN}/`, CODEFOX_AUTH_FEED_SECRET: link.admin.secret };

  it("is nowhere for an install running alone, or one that knows no address for Library", () => {
    expect(libraryLink({}, { LIBRARY_ORIGIN: LIBRARY })).toBeNull();
    expect(libraryLink({ CODEFOX_AUTH_ORIGIN: ADMIN }, { LIBRARY_ORIGIN: LIBRARY })).toBeNull();
    expect(libraryLink(connected, {})).toBeNull();
  });

  it("is Admin and Library's own address once both are known", () => {
    expect(libraryLink(connected, { LIBRARY_ORIGIN: `${LIBRARY}/` })).toEqual(link);
  });
});

describe("finding pages as the person", () => {
  it("asks nobody without a suite session, and says the person could not be confirmed", async () => {
    const { fetchImpl, calls } = fake();
    expect(await findPages(link, { id: reader.id }, "boiler", { fetchImpl })).toEqual({ unanswered: "not_confirmed" });
    expect(await readPage(link, { id: reader.id }, REF, { fetchImpl })).toBe("not_confirmed");
    expect(calls).toEqual([]);
  });

  it("is nothing for a person Admin does not link to Library, and unconfirmed for one Admin cannot see at the screen", async () => {
    expect(await findPages(link, reader, "boiler", { fetchImpl: fake({ refuse: "not_linked" }).fetchImpl })).toEqual({ pages: [] });
    expect(await findPages(link, reader, "boiler", { fetchImpl: fake({ refuse: "no_presence" }).fetchImpl })).toEqual({ unanswered: "not_confirmed" });
    // Sechura never reads while the person is away: Admin's answer to that is the same refusal.
    expect(await findPages(link, reader, "boiler", { fetchImpl: fake({ refuse: "no_standing_grant" }).fetchImpl })).toEqual({ unanswered: "not_confirmed" });
  });

  it("is no answer when Admin or Library is down or answers something else, and nothing when Library refuses the person", async () => {
    expect(await findPages(link, reader, "boiler", { fetchImpl: fake({ admin: () => json(502, {}) }).fetchImpl })).toEqual({ unanswered: "no_answer" });
    expect(await findPages(link, reader, "boiler", { fetchImpl: fake({ library: () => new Response("<html>", { status: 200 }) }).fetchImpl })).toEqual({ unanswered: "no_answer" });
    expect(await findPages(link, reader, "boiler", { fetchImpl: fake({ library: () => json(403, { error: "unauthorized" }) }).fetchImpl })).toEqual({ pages: [] });
  });
});

describe("reading one page as the person", () => {
  it("is null for a page the person may not read, a person Admin does not link, and an answer about another page", async () => {
    const none = (body: unknown) => {
      const parsed = parseSuiteMaterialRequest(body, "library");
      return parsed.ok && parsed.request.op === "material" ? json(200, buildSuiteMaterialAnswer(parsed.request, null)) : json(400, {});
    };
    expect(await readPage(link, reader, REF, { fetchImpl: fake({ library: none }).fetchImpl })).toBeNull();
    expect(await readPage(link, reader, REF, { fetchImpl: fake({ refuse: "not_linked" }).fetchImpl })).toBeNull();
    expect(await readPage(link, reader, REF, { fetchImpl: fake({ library: () => json(401, {}) }).fetchImpl })).toBeNull();
    const other = () => json(200, { v: 1, material: material({ ref: "page/pge_0other" }) });
    expect(await readPage(link, reader, REF, { fetchImpl: fake({ library: other }).fetchImpl })).toBeNull();
  });
});
