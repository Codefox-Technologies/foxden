import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { signedGatewayPayload, verifySignature, SIGNATURE_HEADER } from "../src/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";
import {
  SUITE_APP_HEADER,
  SUITE_FIND_MAX,
  SUITE_MAY_SEE_MAX,
  SUITE_READ_OPS,
  SUITE_READ_REQUESTERS,
  SUITE_READ_TOKEN_PATH,
  SUITE_RECORD_TYPES,
  buildSuiteFind,
  buildSuiteMaySee,
  buildSuiteMintAnswer,
  buildSuiteMintRequest,
  buildSuiteReadAnswer,
  parseRecordRef,
  parseSuiteMintRequest,
  parseSuiteReadRequest,
  parseSuiteTarget,
  readSuiteAnswer,
  readSuiteMintAnswer,
  recordPath,
  signSuiteMintRequest,
  suiteLink,
  suiteMintKey,
  suiteTarget,
  type SuiteGraphApp,
  type SuiteMintResult,
  type SuiteRecordRef,
} from "../src/contracts/suite-graph.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../src/contracts/fixtures/${name}.json`, import.meta.url), "utf8")) as Record<string, any>;
const find = fixture("suite-find");
const maySee = fixture("suite-may-see");
const mint = fixture("suite-mint");
const findPin = fixture("suite-find-pin");

describe("the suite graph's closed lists", () => {
  it("one requester, two operations, three products", () => {
    expect(SUITE_READ_REQUESTERS).toEqual(["library"]);
    expect(SUITE_READ_OPS).toEqual(["find", "may_see"]);
    expect(Object.keys(SUITE_RECORD_TYPES)).toEqual(["fennec", "recall", "corsac"]);
  });
});

describe("each record type's id shape", () => {
  const cases: Array<[SuiteGraphApp, string, string, string[]]> = [
    ["fennec", "company", "cmp_0kzq3v9a1x8b2c", ["cmp_", "dl_0kzq3", "cmp_has space", "cmp_a/b"]],
    ["recall", "meeting", "m_abc123def456", ["m_abc123", "m_abc123def4567", "m_ABC123DEF456", "meeting_abc123def456"]],
    ["corsac", "document", "doc_Q2n8xK4pL7aB9cD1", ["doc_", "dcm_Q2n8", "doc_Q2n8-x"]],
  ];
  it.each(cases)("%s %s takes %s and refuses the rest", (app, type, good, bad) => {
    expect(parseRecordRef(app, `${type}/${good}`)).toEqual({ app, type, id: good });
    for (const id of bad) expect(parseRecordRef(app, `${type}/${id}`), id).toBeNull();
  });

  it("a type of another product is not this product's", () => {
    expect(parseRecordRef("recall", "deal/dl_0kzq3v9a1x8b2c")).toBeNull();
    expect(parseRecordRef("fennec", "meeting/m_abc123def456")).toBeNull();
    expect(parseRecordRef("fennec", "constructor/cmp_1")).toBeNull();
  });
});

describe("the link form", () => {
  const refs: SuiteRecordRef[] = [
    { app: "fennec", type: "company", id: "cmp_0kzq3v9a1x8b2c" },
    { app: "recall", type: "meeting", id: "m_abc123def456" },
    { app: "corsac", type: "document", id: "doc_Q2n8xK4pL7aB9cD1" },
  ];

  it.each(refs.map((r) => [suiteTarget(r), r] as const))("%s round-trips", (target, ref) => {
    expect(parseSuiteTarget(target)).toEqual(ref);
    expect(suiteTarget(parseSuiteTarget(target)!)).toBe(target);
    expect(parseSuiteTarget(`  ${target} `)).toEqual(ref);
  });

  it("is written with the product's name, never its app id, and the title kept to what a link can hold", () => {
    expect(suiteTarget({ app: "recall", type: "meeting", id: "m_abc123def456" })).toBe("arctic:meeting/m_abc123def456");
    expect(suiteLink({ app: "fennec", type: "deal", id: "dl_1abc" }, "Apex Rigging")).toBe("[[fennec:deal/dl_1abc|Apex Rigging]]");
    expect(suiteLink({ app: "fennec", type: "deal", id: "dl_1abc" }, "Apex [Q3] | renewal\nlate")).toBe("[[fennec:deal/dl_1abc|Apex Q3 renewal late]]");
    expect(suiteLink({ app: "fennec", type: "deal", id: "dl_1abc" }, " [] ")).toBe("[[fennec:deal/dl_1abc]]");
  });

  it.each([
    ["a name typed by hand", "fennec:Apex Rigging"],
    ["the app id as a prefix", "recall:meeting/m_abc123def456"],
    ["a product the graph does not reach", "pampas:form/frm_1"],
    ["an id of another type's shape", "fennec:deal/cmp_1"],
    ["a heading", "fennec:deal/dl_1#notes"],
    ["nothing", ""],
  ])("%s is not a record", (_what, target) => {
    expect(parseSuiteTarget(target)).toBeNull();
  });

  it("has a fallback address on the product's own origin, and none for a record with no page", () => {
    expect(recordPath({ app: "fennec", type: "deal", id: "dl_1abc" })).toBe("/deals/dl_1abc");
    expect(recordPath({ app: "fennec", type: "company", id: "cmp_1abc" })).toBe("/companies/cmp_1abc");
    expect(recordPath({ app: "fennec", type: "contact", id: "cnt_1abc" })).toBe("/contacts/cnt_1abc");
    expect(recordPath({ app: "recall", type: "meeting", id: "m_abc123def456" })).toBe("/?meeting=m_abc123def456");
    expect(recordPath({ app: "corsac", type: "document", id: "doc_Q2n8" })).toBe("/documents/doc_Q2n8");
    expect(recordPath({ app: "fennec", type: "document", id: "dcm_1" })).toBeNull();
  });
});

describe("find and may_see: the fixtures are the contract", () => {
  it("each request parses for its product, and the builders make the same ones", () => {
    expect(parseSuiteReadRequest(find.request, find.app)).toEqual({ ok: true, request: find.request });
    expect(buildSuiteFind({ q: " apex ", types: ["company", "deal"] })).toEqual(find.request);
    expect(parseSuiteReadRequest(maySee.request, maySee.app)).toEqual({ ok: true, request: maySee.request });
    const refs = maySee.request.refs.map((r: string) => parseRecordRef("corsac", r)!);
    expect(buildSuiteMaySee([...refs, refs[0]])).toEqual(maySee.request);
  });

  it("each answer reads back whole, and a product's builder makes it", () => {
    expect(readSuiteAnswer(find.answer, { app: find.app, request: find.request })).toEqual(find.answer.records);
    expect(readSuiteAnswer(maySee.answer, { app: maySee.app, request: maySee.request, origin: "https://sign.example.test" })).toEqual(maySee.answer.records);
    expect(buildSuiteReadAnswer(maySee.app, maySee.request, maySee.answer.records)).toEqual(maySee.answer);
    expect(buildSuiteReadAnswer(find.app, find.request, find.answer.records)).toEqual(find.answer);
  });
});

describe("a document's pin: on a find record only, and optional", () => {
  const [pinned] = findPin.answer.records;
  const sha = "a".repeat(64);

  it("the fixture's find reads back whole, pin and all, and Fennec's builder makes it", () => {
    expect(parseSuiteReadRequest(findPin.request, findPin.app)).toEqual({ ok: true, request: findPin.request });
    expect(buildSuiteFind({ q: findPin.request.q, types: ["document"] })).toEqual(findPin.request);
    expect(readSuiteAnswer(findPin.answer, { app: findPin.app, request: findPin.request, origin: "https://crm.example.test" })).toEqual(findPin.answer.records);
    expect(buildSuiteReadAnswer(findPin.app, findPin.request, findPin.answer.records)).toEqual(findPin.answer);
    expect(pinned.pin).toEqual({ version: "dcv_0kzq3v9a1apexproposal2", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  });

  it("an answer with no pin still parses (older products), and so does Corsac's, which has no version", () => {
    const { pin: _pin, ...unpinned } = pinned;
    expect(readSuiteAnswer({ v: 1, records: [unpinned] }, { app: "fennec", request: findPin.request })).toEqual([unpinned]);
    const corsac = { ref: "document/doc_Q2n8xK4pL7aB9cD1", title: "Apex mutual NDA", detail: "Signed 28 Oct 2026", url: "https://sign.example.test/documents/doc_Q2n8xK4pL7aB9cD1", state: "completed", pin: { sha256: sha } };
    const request = buildSuiteFind({ q: "doc_Q2n8xK4pL7aB9cD1", types: ["document"] });
    expect(readSuiteAnswer({ v: 1, records: [corsac] }, { app: "corsac", request })).toEqual([corsac]);
  });

  it("may_see never carries one: the product's builder and Library's reader both drop it", () => {
    const corsac = { ...maySee.answer.records[0], pin: { sha256: sha } };
    const { pin: _pin, ...plain } = corsac;
    expect(buildSuiteReadAnswer("corsac", maySee.request, [corsac]).records).toEqual([plain]);
    expect(readSuiteAnswer({ v: 1, records: [corsac] }, { app: "corsac", request: maySee.request })).toEqual([plain]);
  });

  it.each([
    ["on a record that is not a document", { ref: "deal/dl_0kzq3v9a1apexrigging", title: "Apex Rigging", detail: null, url: "https://crm.example.test/deals/dl_0kzq3v9a1apexrigging", pin: { sha256: sha } }],
    ["with no hash", { ...pinned, pin: { version: pinned.pin.version } }],
    ["with a field the contract does not have", { ...pinned, pin: { ...pinned.pin, url: "https://crm.example.test/x" } }],
  ])("a pin %s is refused: the product's builder leaves the record out, and Library reads the answer as nothing", (_what, record) => {
    const request = buildSuiteFind({ q: "apex" });
    expect(buildSuiteReadAnswer("fennec", request, [record]).records).toEqual([]);
    expect(readSuiteAnswer({ v: 1, records: [record] }, { app: "fennec", request })).toEqual([]);
  });
});

describe("the schema's limits", () => {
  it("find answers at most 20, and asks for at most 20", () => {
    expect(SUITE_FIND_MAX).toBe(20);
    expect(() => buildSuiteFind({ q: "apex", limit: 21 })).toThrow();
    expect(() => buildSuiteFind({ q: "  " })).toThrow();
    expect(() => buildSuiteFind({ q: "x".repeat(201) })).toThrow();
    const many = Array.from({ length: 30 }, (_, i) => ({ ref: `deal/dl_${i}abc`, title: `Deal ${i}`, detail: null, url: `https://crm.example.test/deals/dl_${i}abc` }));
    expect(readSuiteAnswer({ v: 1, records: many }, { app: "fennec", request: buildSuiteFind({ q: "deal", limit: 5 }) })).toHaveLength(5);
  });

  it("may_see asks about at most 500 refs", () => {
    expect(SUITE_MAY_SEE_MAX).toBe(500);
    const refs = Array.from({ length: 501 }, (_, i) => ({ type: "deal", id: `dl_${i}x` }));
    expect(() => buildSuiteMaySee(refs)).toThrow();
    expect(buildSuiteMaySee(refs.slice(0, 500)).refs).toHaveLength(500);
    expect(() => buildSuiteMaySee([])).toThrow();
  });

  it("a request naming another product's records, or none of its own, is refused as unreadable", () => {
    expect(parseSuiteReadRequest(find.request, "recall")).toEqual({ ok: false, error: "invalid_body" });
    expect(parseSuiteReadRequest(maySee.request, "fennec")).toEqual({ ok: false, error: "invalid_body" });
    for (const raw of [null, "find", { ...find.request, v: 2 }, { ...find.request, op: "list" }, { ...find.request, extra: 1 }, { ...maySee.request, refs: ["document/doc 1"] }, { ...find.request, limit: 0 }]) {
      expect(parseSuiteReadRequest(raw, find.app)).toEqual({ ok: false, error: "invalid_body" });
    }
  });
});

describe("an answer Library cannot trust is nothing visible", () => {
  it.each([
    ["nothing", null],
    ["a record with a script URL", { v: 1, records: [{ ...maySee.answer.records[0], url: "javascript:alert(1)" }] }],
    ["an extra field", { ...maySee.answer, also: [] }],
  ])("an answer of %s", (_what, raw) => {
    expect(readSuiteAnswer(raw, { app: "corsac", request: maySee.request })).toEqual([]);
  });

  it("a record not asked about, of another product, or off the product's origin is left out; a ref answered twice counts once", () => {
    const [first] = maySee.answer.records;
    const answer = {
      v: 1,
      records: [
        first,
        first,
        { ...first, ref: "document/doc_NotAskedAbout1", url: "https://sign.example.test/documents/doc_NotAskedAbout1" },
        { ...first, ref: "deal/dl_1abc", url: "https://sign.example.test/deals/dl_1abc" },
        { ...maySee.answer.records[1], url: "https://evil.example.test/documents/doc_M1n2B3v4C5x6Z7a8" },
      ],
    };
    expect(readSuiteAnswer(answer, { app: "corsac", request: maySee.request, origin: "https://sign.example.test/" })).toEqual([first]);
  });

  it("a find answer of types not asked for keeps none of them", () => {
    const request = buildSuiteFind({ q: "apex", types: ["contact"] });
    expect(readSuiteAnswer(find.answer, { app: "fennec", request })).toEqual([]);
  });

  it("a product's own builder drops a record that fails its schema rather than answering it", () => {
    const answer = buildSuiteReadAnswer("corsac", maySee.request, [{ ...maySee.answer.records[0], title: "" }, maySee.answer.records[1], "not a record"]);
    expect(answer).toEqual({ v: 1, records: [maySee.answer.records[1]] });
  });
});

describe("Admin's mint call", () => {
  const secret = "library-feed-secret-of-at-least-32-characters";

  it("the request parses, and the builder makes the same one", () => {
    expect(parseSuiteMintRequest(mint.request)).toEqual({ ok: true, request: mint.request });
    expect(buildSuiteMintRequest(mint.request)).toEqual(mint.request);
  });

  it.each([
    ["no asks", { ...mint.request, asks: [] }],
    ["an operation nobody granted", { ...mint.request, asks: [{ app: "fennec", op: "write" }] }],
    ["a person as prose", { ...mint.request, appUserId: "Ada Lovelace" }],
  ])("a request with %s is refused", (_what, raw) => {
    expect(parseSuiteMintRequest(raw)).toEqual({ ok: false, error: "invalid_body" });
  });

  it("is signed as the AI gateway's calls are: app and path bound into the signature", () => {
    const body = JSON.stringify(mint.request);
    const headers = signSuiteMintRequest(body, secret, "library", () => new Date("2026-11-02T09:00:00Z"));
    expect(headers[SUITE_APP_HEADER]).toBe("library");
    const ts = headers[TIMESTAMP_HEADER]!;
    expect(verifySignature(signedGatewayPayload(ts, "library", SUITE_READ_TOKEN_PATH, body), secret, headers[SIGNATURE_HEADER]!)).toBe(true);
    expect(verifySignature(signedGatewayPayload(ts, "library", "/api/llm/complete", body), secret, headers[SIGNATURE_HEADER]!)).toBe(false);
  });

  it("Admin's builder makes the fixture's answer, one per ask in order, and Library reads it", () => {
    const tokens = new Map<string, SuiteMintResult>(mint.answer.answers.filter((a: any) => a.token).map((a: any) => [suiteMintKey(a.app, a.op), { ok: true, token: a.token as string }]));
    const answer = buildSuiteMintAnswer(mint.request, (a): SuiteMintResult => tokens.get(suiteMintKey(a.app, a.op)) ?? { ok: false, refused: "not_linked" });
    expect(answer).toEqual(mint.answer);
    const read = readSuiteMintAnswer(answer, mint.request);
    expect(read.get(suiteMintKey("fennec", "may_see"))).toEqual({ ok: true, token: mint.answer.answers[0].token });
    expect(read.get(suiteMintKey("corsac", "may_see"))).toEqual({ ok: false, refused: "not_linked" });
  });

  it("an answer that does not parse refuses every ask; one for something not asked is ignored", () => {
    for (const raw of [null, { error: "bad_signature" }, { ...mint.answer, v: 2 }]) {
      const read = readSuiteMintAnswer(raw, mint.request);
      expect([...read.values()]).toEqual([{ ok: false, refused: "unavailable" }, { ok: false, refused: "unavailable" }, { ok: false, refused: "unavailable" }]);
    }
    const one = buildSuiteMintRequest({ appUserId: "usr_1", asks: [{ app: "corsac", op: "find" }] });
    const read = readSuiteMintAnswer(mint.answer, one);
    expect([...read.entries()]).toEqual([[suiteMintKey("corsac", "find"), { ok: false, refused: "unavailable" }]]);
  });
});
