import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as linksRoute } from "@/app/api/suite/links/route";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { createSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { backlinks, related } from "@/lib/links/queries";
import { page } from "@/lib/links/test-fixtures";
import { search, searchPages } from "@/lib/search/query";
import type { Viewer } from "@/lib/spaces/access";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { maySee } from "./client";
import { fakeSuite, FAKE_ORIGINS, type FakeRecord } from "./fake";
import type { SuiteLinksAnswer } from "./links";
import { relatedWithSuite } from "./related";
import { setSuiteLinks } from "./settings";

/**
 * Design §17, the suite graph: a reader who may not see a Fennec deal, an Arctic meeting or a Corsac document
 * learns no title, detail, URL or edge of it through the page's links route, `relatedWithSuite`, backlinks, search,
 * or from another organisation; an agent identity is asked about as itself, with its own grants; and a yes is never
 * reused by a later request once access is withdrawn.
 *
 * Ada may see all three records. Bea has no Fennec account (Admin answers `not_linked`), was not invited to the
 * meeting and does not own the document (each product answers without it). Every word the products hold about the
 * records says "Falcon", which no page says, so any leak shows. The routes, the database and the client are real;
 * Admin and the products are WS1's fake, behind the global fetch.
 */

const SECRET = "library-feed-secret-of-at-least-32-characters";
const MARK = "Falcon";

const saved = vi.hoisted(() => {
  const set = {
    CODEFOX_AUTH_ORIGIN: "https://admin.example.test",
    CODEFOX_AUTH_FEED_SECRET: "library-feed-secret-of-at-least-32-characters",
    FENNEC_ORIGIN: "https://crm.example.test",
    RECALL_ORIGIN: "https://meet.example.test",
    CORSAC_ORIGIN: "https://sign.example.test",
  };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  // Set before anything reads the environment: `env()` parses once.
  Object.assign(process.env, set);
  return before;
});

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }),
}));
// Admin's access feed lets everyone in: what is under test is the suite's answer, not the session's.
vi.mock("@/lib/access/feed", () => ({ decideAccess: async () => ({ allow: true, wouldDeny: false, reason: null }) }));

const DEAL = { app: "fennec", type: "deal", id: "dl_0leakdeal" } as const;
const MEETING = { app: "recall", type: "meeting", id: "m_0leakmeet001" } as const;
const DOC = { app: "corsac", type: "document", id: "doc_0leakterms" } as const;
const TARGETS = ["fennec:deal/dl_0leakdeal", "arctic:meeting/m_0leakmeet001", "corsac:document/doc_0leakterms"];

let ada: Viewer & { email: string };
let bea: Viewer & { email: string };
let agent: Viewer & { email: string };
let foreign: Viewer & { email: string };
let renewal: string;
let pricing: string;
const fake = fakeSuite({ feedSecret: SECRET });

function records(seenBy: { deal: string[]; meeting: string[]; doc: string[] }): FakeRecord[] {
  return [
    { app: "fennec", ref: `deal/${DEAL.id}`, title: `${MARK} acquisition`, detail: `Negotiation (${MARK})`, url: `${FAKE_ORIGINS.fennec}/deals/${DEAL.id}`, seenBy: seenBy.deal },
    { app: "recall", ref: `meeting/${MEETING.id}`, title: `Board prep: ${MARK}`, detail: "30 Oct 2026", url: `${FAKE_ORIGINS.recall}/m/${MARK.toLowerCase()}`, seenBy: seenBy.meeting },
    { app: "corsac", ref: `document/${DOC.id}`, title: `${MARK} term sheet`, detail: "Signed", url: `${FAKE_ORIGINS.corsac}/documents/${DOC.id}`, state: "completed", seenBy: seenBy.doc },
  ];
}

beforeAll(async () => {
  vi.stubGlobal("fetch", fake.fetch);
  const org = await seedOrg();
  const admin = await seedPerson(org, { role: "admin" });
  ada = await seedPerson(org, { name: "Ada" });
  bea = await seedPerson(org, { name: "Bea" });
  agent = await seedPerson(org, { name: "Ada's agent", kind: "agent" });
  for (const app of ["fennec", "recall", "corsac"] as const) await setSuiteLinks(getDb(), admin, app, true);
  const team = await seedSpace(org, { name: "Sales", visibility: "org", members: [[ada.id, "edit"]] });
  renewal = await page(ada, team.id, "Renewal", "The [[fennec:deal/dl_0leakdeal|the deal]] came from [[arctic:meeting/m_0leakmeet001|the call]]; see [[corsac:document/doc_0leakterms|the paper]].\n");
  pricing = await page(ada, team.id, "Pricing", "Priced [[fennec:deal/dl_0leakdeal|it]] at list. Back to [[Renewal]].\n");

  const other = await seedOrg();
  const otherAdmin = await seedPerson(other, { role: "admin" });
  foreign = await seedPerson(other, { name: "Fay" });
  for (const app of ["fennec", "recall", "corsac"] as const) await setSuiteLinks(getDb(), otherAdmin, app, true);
});

beforeEach(() => {
  fake.state.records = records({ deal: [ada.id], meeting: [ada.id], doc: [ada.id, agent.id] });
  // Admin knows Ada everywhere, Bea in Arctic and Corsac only, the agent in Corsac only (its own grants), and Fay.
  fake.state.people = { [ada.id]: ["fennec", "recall", "corsac"], [bea.id]: ["recall", "corsac"], [agent.id]: ["corsac"], [foreign.id]: ["fennec", "recall", "corsac"] };
  fake.state.calls.length = 0;
});

afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function viaRoute(who: Viewer, pageId: string, targets = TARGETS): Promise<{ status: number; body: SuiteLinksAnswer | { error: string } }> {
  jar.set(SESSION_COOKIE, (await createSession(getDb(), who.id, {})).token);
  const res = await linksRoute(new Request("http://localhost/api/suite/links", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page: pageId, targets }) }));
  return { status: res.status, body: await res.json() };
}

const leaks = (v: unknown) => {
  const s = JSON.stringify(v);
  return s.includes(MARK) || s.includes(MARK.toLowerCase()) || s.includes(FAKE_ORIGINS.fennec) || s.includes(FAKE_ORIGINS.recall) || s.includes(FAKE_ORIGINS.corsac);
};

describe("the suite graph leaks nothing", () => {
  it("the setup would show everything to Ada, so the rest is not vacuous", async () => {
    const { status, body } = await viaRoute(ada, renewal);
    expect(status).toBe(200);
    const links = (body as SuiteLinksAnswer).links;
    expect(TARGETS.map((t) => links[t]?.show)).toEqual(["record", "record", "record"]);
    expect(leaks(body)).toBe(true);
    const r = (await relatedWithSuite(getDb(), ada, renewal, { depth: 2 }))!;
    expect(r.records).toHaveLength(3);
    expect(r.pages.map((p) => p.id)).toContain(pricing);
  });

  it("through the page's links route, Bea gets the author's text alone: no title, detail, URL or chip", async () => {
    const { status, body } = await viaRoute(bea, renewal);
    expect(status).toBe(200);
    const answer = body as SuiteLinksAnswer;
    expect(TARGETS.map((t) => answer.links[t])).toEqual([{ show: "text", app: "fennec" }, { show: "text", app: "recall" }, { show: "text", app: "corsac" }]);
    expect(answer.unanswered).toEqual([]);
    expect(leaks(body)).toBe(false);
    // Bea was asked about as herself: Admin refused Fennec for her, and Arctic and Corsac answered without the record.
    const mint = fake.state.calls.find((c) => c.to === "admin")!;
    expect(mint.body).toMatchObject({ appUserId: bea.id });
    expect(fake.state.calls.filter((c) => c.to !== "admin").map((c) => c.to).sort()).toEqual(["corsac", "recall"]);
  });

  it("through relatedWithSuite, backlinks and related, Bea gets no record, no edge, and no page joined through one", async () => {
    for (const depth of [1, 2] as const) {
      const r = (await relatedWithSuite(getDb(), bea, renewal, { depth }))!;
      expect([r.records, r.recordEdges, r.suiteUnanswered]).toEqual([[], [], []]);
      expect(leaks(r)).toBe(false);
    }
    // Pricing links back to Renewal, so it is a neighbour anyway; from Pricing, Renewal is not joined through the deal.
    const fromPricing = (await relatedWithSuite(getDb(), bea, pricing, { depth: 2 }))!;
    expect(fromPricing.recordEdges).toEqual([]);
    expect(leaks(fromPricing)).toBe(false);
    expect(leaks(await backlinks(getDb(), bea, renewal))).toBe(false);
    expect(leaks(await backlinks(getDb(), bea, pricing))).toBe(false);
    expect(leaks(await related(getDb(), bea, renewal, { depth: 2 }))).toBe(false);
  });

  it("search never holds a product's words, for Bea or for Ada: Library keeps only what the author wrote", async () => {
    for (const who of [bea, ada]) {
      expect((await search(getDb(), who, MARK)).total).toBe(0);
      expect(leaks(await searchPages(getDb(), who, MARK))).toBe(false);
    }
    expect((await search(getDb(), bea, "the paper")).hits.map((h) => h.id)).toContain(renewal);
  });

  it("another organisation learns nothing: the page is missing, related is null, and its own reader is asked about as themself", async () => {
    const { status, body } = await viaRoute(foreign, renewal);
    expect(status).toBe(404);
    expect(leaks(body)).toBe(false);
    expect(await relatedWithSuite(getDb(), foreign, renewal, { depth: 2 })).toBeNull();
    expect(fake.state.calls).toEqual([]);
    // Fay asking about the same records by id gets what the products let her see: nothing.
    const sight = await maySee(foreign, [DEAL, MEETING, DOC]);
    expect(sight.visible.size).toBe(0);
    expect(fake.state.calls.find((c) => c.to === "admin")?.body).toMatchObject({ appUserId: foreign.id });
  });

  it("an agent identity is asked about as itself and follows its own grants, never its owner's", async () => {
    const r = (await relatedWithSuite(getDb(), agent, renewal, { depth: 2 }))!;
    expect(r.records.map((x) => [x.app, x.id])).toEqual([["corsac", DOC.id]]);
    expect(r.recordEdges.map((e) => e.to)).toEqual(["corsac:document/doc_0leakterms"]);
    const mint = fake.state.calls.find((c) => c.to === "admin")!;
    expect(mint.body).toMatchObject({ appUserId: agent.id });
    expect(JSON.stringify(r)).not.toContain(`${MARK} acquisition`);
    expect(JSON.stringify(r)).not.toContain(`Board prep`);
  });

  it("a yes is not reused: once Fennec withdraws Ada's access, the next request shows the author's text", async () => {
    const first = (await viaRoute(ada, renewal)).body as SuiteLinksAnswer;
    expect(first.links[TARGETS[0]!]).toMatchObject({ show: "record", title: `${MARK} acquisition` });
    expect((await relatedWithSuite(getDb(), ada, renewal))!.records.map((x) => x.app)).toContain("fennec");

    fake.state.records = records({ deal: [], meeting: [ada.id], doc: [ada.id] });
    const second = (await viaRoute(ada, renewal)).body as SuiteLinksAnswer;
    expect(second.links[TARGETS[0]!]).toEqual({ show: "text", app: "fennec" });
    expect(JSON.stringify(second)).not.toContain(`${MARK} acquisition`);
    expect((await relatedWithSuite(getDb(), ada, renewal))!.records.map((x) => x.app)).not.toContain("fennec");

    // Unlinked in Admin altogether, the same.
    fake.state.people = { [ada.id]: ["recall", "corsac"] };
    fake.state.records = records({ deal: [ada.id], meeting: [ada.id], doc: [ada.id] });
    const third = (await viaRoute(ada, renewal)).body as SuiteLinksAnswer;
    expect(third.links[TARGETS[0]!]).toEqual({ show: "text", app: "fennec" });
  });
});
