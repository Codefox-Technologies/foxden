import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answers } from "@codefox/shared/suite/door.ts";
import { contactWorthKnowing, contactsOfMeeting } from "@codefox/shared/suite/fennec-messages.ts";
import { SUITE_CALL_PATH } from "@codefox/shared/suite/message.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { createTestDatabase } from "../tests/pg";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));

/**
 * Only people from outside on meetings the viewer can see are asked about, only while the push goes to Fennec,
 * signed with that pair's secret and in the viewer's own name.
 */

const SECRET = "arctic-fennec-test-secret-0123456789abcdef";
const ENVS = ["CRM_WEBHOOK_URL", "CRM_WEBHOOK_SECRET", "FENNEC_ORIGIN", "CODEFOX_APEX", "PLAYGROUND_MODE", "AUTH_SECRET"] as const;
const saved = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));

const testDb = await createTestDatabase();
process.env.AUTH_SECRET = "fennec-people-test-secret-00000000000";
const db = await import("./db");
await db.applySchema();
const lib = await import("./fennec-people");
const raw = db.getDb()!;

const ORG = "org_example_test";
const owner = { orgId: ORG, userId: "u_owner", email: "owner@example.test", role: "member" as const };
const colleague = { orgId: ORG, userId: "u_other", email: "other@example.test", role: "member" as const };
const stranger = { orgId: "org_elsewhere", userId: "u_far", email: "far@elsewhere.test", role: "admin" as const };

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: ORG,
    createdBy: "u_owner",
    botId: `bot_${id}`,
    visibility: "org",
    title: "Quarterly review",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    startedAt: "2026-11-04T10:00:00.000Z",
    durationSec: 1800,
    status: "done",
    participants: [],
    invitedAttendees: [
      { email: "Ana@Northwind.example", displayName: "Ana", responseStatus: "accepted", isOrgMember: false },
      { email: "sam@example.test", displayName: "Sam", responseStatus: "accepted", isOrgMember: true },
    ],
    rawNotes: "",
    enhancedNotes: "",
    transcript: [],
    summary: null,
    ...over,
  };
}

const ana = {
  email: "ana@northwind.example",
  contactId: "ct_0123456789abcdef",
  company: "Northwind",
  record: { kind: "deal", id: "dl_0123456789abcdef", label: "Opportunity", stage: "Proposal", ownerName: "Sam Field" },
  dealTitle: "Fleet renewal",
};
const anaView = {
  company: "Northwind",
  kind: "Opportunity",
  open: true,
  deal: "Fleet renewal",
  stage: "Proposal",
  owner: "Sam Field",
  url: "https://fennec.example.test/deals/dl_0123456789abcdef",
};

let asks: { url: string; reader: string; emails: string[] }[];
let fennec: () => Response | Promise<Response>;
const people = (...list: unknown[]) => () => Response.json({ people: list });
const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) =>
  standInDoor("fennec", SECRET, [answers(contactsOfMeeting, ({ reader, emails }) => {
    asks.push({ url: String(input), reader, emails });
    return fennec();
  })])(input, init)) as typeof fetch;

beforeEach(async () => {
  await raw`delete from meetings`;
  await raw`delete from users`;
  await raw`delete from organizations`;
  for (const k of ENVS) if (k !== "AUTH_SECRET") delete process.env[k];
  process.env.FENNEC_ORIGIN = "https://fennec.example.test";
  process.env.CRM_WEBHOOK_URL = "https://fennec.example.test/api/webhooks/arctic";
  process.env.CRM_WEBHOOK_SECRET = SECRET;
  lib.forgetFennecPeople();
  asks = [];
  fennec = people(ana);
  vi.stubGlobal("fetch", fetchImpl);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await testDb.drop();
  for (const k of ENVS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("what is worth knowing before a meeting", () => {
  const page = "https://fennec.example.test/deals/dl_0123456789abcdef";
  const lines = ["Waiting for their answer: quote 2, 12 400 GBP"];
  let known: { reader: string; contactIds: string[] }[];
  let answer: () => { records: { contactIds: string[]; lines: string[] }[] } | Response;
  const door = standInDoor("fennec", SECRET, [
    answers(contactsOfMeeting, () => fennec() as never),
    answers(contactWorthKnowing, (ask) => {
      known.push(ask);
      return answer();
    }),
  ]);
  beforeEach(() => {
    known = [];
    answer = () => ({ records: [{ contactIds: [ana.contactId], lines }] });
  });

  it("is said by the record's page, for the people the viewer may ask about and in their own name", async () => {
    await db.upsertMeeting(meeting("m_org"));
    expect(await lib.worthKnowingFor(owner, ["ana@northwind.example", "nobody@elsewhere.example"], door)).toEqual({ [page]: lines });
    expect(known).toEqual([{ reader: "owner@example.test", contactIds: [ana.contactId] }]);
    expect(await lib.worthKnowingFor(stranger, ["ana@northwind.example"], door)).toEqual({});
    expect(known).toHaveLength(1);
  });

  it("is nothing when Fennec knows nobody, is down, is too old for the question, or is not paired", async () => {
    await db.upsertMeeting(meeting("m_org"));
    const ask = (fetchImpl = door) => lib.worthKnowingFor(owner, ["ana@northwind.example"], fetchImpl);
    answer = () => new Response(null, { status: 502 });
    expect(await ask()).toEqual({});
    expect(await ask(fetchImpl)).toEqual({});
    lib.forgetFennecPeople();
    fennec = people();
    known = [];
    expect(await ask()).toEqual({});
    expect(known).toEqual([]);
    delete process.env.CRM_WEBHOOK_URL;
    expect(await ask()).toEqual({});
  });
});

describe("who Fennec may be asked about", () => {
  it("only the people from outside on a meeting the viewer can see", async () => {
    await db.upsertMeeting(meeting("m_org"));
    // A colleague, an address on no meeting, and junk are never sent to Fennec.
    const got = await lib.fennecPeopleFor(owner, ["ANA@northwind.example ", "sam@example.test", "nobody@elsewhere.example", "not-an-address", 7, null]);
    expect(got).toEqual({ "ana@northwind.example": anaView });
    expect(asks).toEqual([{ url: `https://fennec.example.test${SUITE_CALL_PATH}`, reader: "owner@example.test", emails: ["ana@northwind.example"] }]);
    // The colleague may see the org's meeting too; another workspace's viewer sees nothing of it.
    expect(await lib.fennecPeopleFor(colleague, ["ana@northwind.example"])).toEqual({ "ana@northwind.example": anaView });
    expect(await lib.fennecPeopleFor(stranger, ["ana@northwind.example"])).toEqual({});
  });

  it("each viewer in their own name, and one viewer's answer is never another's", async () => {
    await db.upsertMeeting(meeting("m_org"));
    expect(await lib.fennecPeopleFor(owner, ["ana@northwind.example"])).toEqual({ "ana@northwind.example": anaView });
    // The colleague has no place in Fennec, and what it told the owner is not shown instead.
    fennec = people();
    expect(await lib.fennecPeopleFor(colleague, ["ana@northwind.example"])).toEqual({});
    expect(asks.map((a) => a.reader)).toEqual(["owner@example.test", "other@example.test"]);
    expect(await lib.fennecPeopleFor(owner, ["ana@northwind.example"])).toEqual({ "ana@northwind.example": anaView });
    expect(asks).toHaveLength(2);
  });

  it("nobody on a private meeting, for anyone but its owner", async () => {
    await db.upsertMeeting(meeting("m_private", { visibility: "private" }));
    expect(await lib.fennecPeopleFor(colleague, ["ana@northwind.example"])).toEqual({});
    expect(asks).toEqual([]);
    expect(await lib.fennecPeopleFor(owner, ["ana@northwind.example"])).toEqual({ "ana@northwind.example": anaView });
  });

  it("never a person the workspace knows as its own, on any meeting or as a user", async () => {
    await db.upsertMeeting(meeting("m_a"));
    await db.upsertMeeting(
      meeting("m_b", { invitedAttendees: [{ email: "ana@northwind.example", displayName: "Ana", responseStatus: "accepted", isOrgMember: true }] }),
    );
    expect(await lib.fennecPeopleFor(owner, ["ana@northwind.example"])).toEqual({});
    await raw`delete from meetings where id = 'm_b'`;
    await raw`insert into organizations (id, domain, name) values (${ORG}, 'example.test', 'Example')`;
    await raw`insert into users (id, email, org_id) values ('u_ana', 'ana@northwind.example', ${ORG})`;
    expect(await lib.fennecPeopleFor(owner, ["ana@northwind.example"])).toEqual({});
    expect(asks).toEqual([]);
  });

  it("nobody while the meeting push is off, goes to another CRM, or the install is the playground", async () => {
    await db.upsertMeeting(meeting("m_org"));
    const off: Record<string, string | undefined>[] = [
      { CRM_WEBHOOK_SECRET: undefined },
      { CRM_WEBHOOK_URL: undefined },
      { CRM_WEBHOOK_URL: "https://crm.elsewhere.example/hooks/arctic" },
      { FENNEC_ORIGIN: undefined },
      { PLAYGROUND_MODE: "on" },
    ];
    for (const change of off) {
      const before = Object.fromEntries(Object.keys(change).map((k) => [k, process.env[k]]));
      for (const [k, v] of Object.entries(change)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      expect(lib.fennecPeoplePeer(), JSON.stringify(change)).toBeNull();
      expect(await lib.fennecPeopleFor(owner, ["ana@northwind.example"]), JSON.stringify(change)).toEqual({});
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    expect(asks).toEqual([]);
    expect(lib.fennecPeoplePeer()).toEqual({ origin: "https://fennec.example.test", secret: SECRET });
  });
});
