import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as linksRoute } from "@/app/api/suite/links/route";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { createSession } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { linkRows, page } from "@/lib/links/test-fixtures";
import type { Viewer } from "@/lib/spaces/access";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { fakeSuite, FAKE_ORIGINS, type FakeRecord } from "./fake";
import { pickableRecords, type SuiteLinksAnswer } from "./links";
import { setSuiteLinks, suiteProducts } from "./settings";

/** The routes, the database and the client are real; Admin and Sechura are the fake. */

const SECRET = "library-feed-secret-of-at-least-32-characters";
const ID = "0190f3a27c4b7d1e8a5f6b3c2d1e0f9a";
const TARGET = `sechura:record/${ID}`;
const URL_OF = `${FAKE_ORIGINS.sechura}/records/0190f3a2-7c4b-7d1e-8a5f-6b3c2d1e0f9a`;

const saved = vi.hoisted(() => {
  const set = {
    CODEFOX_AUTH_ORIGIN: "https://admin.example.test",
    CODEFOX_AUTH_FEED_SECRET: "library-feed-secret-of-at-least-32-characters",
    SECHURA_ORIGIN: "https://work.example.test",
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

let admin: Viewer;
let ada: Viewer;
let bea: Viewer;
let job: string;
const fake = fakeSuite({ feedSecret: SECRET });

beforeAll(async () => {
  vi.stubGlobal("fetch", fake.fetch);
  const org = await seedOrg();
  admin = await seedPerson(org, { role: "admin" });
  ada = await seedPerson(org, { name: "Ada" });
  bea = await seedPerson(org, { name: "Bea" });
  await setSuiteLinks(getDb(), admin, "sechura", true);
  const team = await seedSpace(org, { name: "Delivery", visibility: "org", members: [[ada.id, "edit"]] });
  job = await page(ada, team.id, "Site visit", `Notes for [[${TARGET}|the boiler job]].\n`);
});

beforeEach(() => {
  const record: FakeRecord = { app: "sechura", ref: `record/${ID}`, title: "Falcon boiler service", detail: "In progress · JOB-12", url: URL_OF, state: "open", seenBy: [ada.id] };
  fake.state.records = [record];
  fake.state.people = { [ada.id]: ["sechura"], [bea.id]: ["sechura"] };
  fake.state.calls.length = 0;
});

afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function viaRoute(who: Viewer): Promise<SuiteLinksAnswer> {
  jar.set(SESSION_COOKIE, (await createSession(getDb(), who.id, {})).token);
  const res = await linksRoute(new Request("http://localhost/api/suite/links", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page: job, targets: [TARGET] }) }));
  expect(res.status).toBe(200);
  return (await res.json()) as SuiteLinksAnswer;
}

describe("a page's link to a Sechura record", () => {
  it("is stored as a record of Sechura's", async () => {
    expect((await linkRows(job)).map((l) => [l.targetApp, l.targetRecordType, l.targetRecordId])).toEqual([["sechura", "record", ID]]);
  });

  it("shows the record's title, stage and address to a reader Sechura answers yes for", async () => {
    const answer = await viaRoute(ada);
    expect(answer.links[TARGET]).toEqual({ show: "record", app: "sechura", type: "record", title: "Falcon boiler service", detail: "In progress · JOB-12", url: URL_OF, state: "open" });
    expect(answer.products.find((p) => p.app === "sechura")).toMatchObject({ prefix: "sechura", live: true });
    expect(fake.state.calls.find((c) => c.to === "admin")!.body).toMatchObject({ appUserId: ada.id });
  });

  it("is the author's words alone for a reader Sechura does not answer yes for", async () => {
    const answer = await viaRoute(bea);
    expect(answer.links[TARGET]).toEqual({ show: "text", app: "sechura" });
    expect(JSON.stringify(answer)).not.toContain("Falcon");
  });

  it("is offered by the picker with the link to write, to the person looking", async () => {
    expect((await pickableRecords(ada, "sechura", "falcon")).records).toEqual([
      { target: TARGET, label: "Falcon boiler service", title: "Falcon boiler service", detail: "In progress · JOB-12", type: "record", url: URL_OF, state: "open" },
    ]);
    expect((await pickableRecords(bea, "sechura", "falcon")).records).toEqual([]);
  });

  it("is offered only where the server names Sechura's address, and asks nothing where it does not", async () => {
    expect((await suiteProducts(getDb(), ada.organisationId)).find((p) => p.app === "sechura")).toEqual({ app: "sechura", on: true, origin: FAKE_ORIGINS.sechura, live: true });
    const without = { ...env(), SECHURA_ORIGIN: undefined };
    expect((await suiteProducts(getDb(), ada.organisationId, without)).map((p) => p.app)).toEqual(["fennec", "recall", "corsac"]);
  });
});
