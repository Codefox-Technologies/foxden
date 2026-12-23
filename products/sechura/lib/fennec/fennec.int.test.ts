import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type SechuraCompanyResponse,
} from "@codefox/shared/contracts/fennec-sechura.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { companyRead, companySearch } from "@codefox/shared/suite/fennec-sechura-messages.ts";
import { workOfCompany } from "@codefox/shared/suite/sechura-messages.ts";
import { askerOf, standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { actorFromPrincipal, type Actor } from "@/lib/access/actor";
import { applyClientAccountOp } from "@/lib/clients/accounts";
import { listClientContacts } from "@/lib/clients/contacts";
import { isDomainError } from "@/lib/core/errors";
import { archiveRecord, createRecord, moveRecordStage } from "@/lib/core/records/commands";
import type { Id } from "@/lib/core/types";
import { withCommandTx } from "@/lib/db/tx";
import { setPrincipalActive } from "@/lib/principals/commands";
import { resetDb } from "@/lib/test/db";
import { addMember, makeBoard, makeClient, makeClientAccount, makePrincipal, makeStatus, makeType, read, run, seedWorkspace, type Seed } from "@/lib/test/factories";

const SECRET = "fennec-sechura-secret-0123456789abcdef01";
vi.hoisted(() => {
  process.env.SECHURA_FENNEC_SECRET = "fennec-sechura-secret-0123456789abcdef01";
  process.env.FENNEC_ORIGIN = "https://crm.test.invalid";
});

const { fennecCompanyIdOf, importFennecContacts, linkFennecCompany, unlinkFennecCompany } = await import("./link");
const { fennecPeer, opensInFennec, searchFennecCompanies } = await import("./peer");
const { clientWork, deliveredWork } = await import("./work");
const { POST } = await import("@/app/api/suite/call/route");

const LARKMOOR = { id: "cmp_larkmoor", name: "Larkmoor Freight", website: "larkmoor.example", location: "Leeds", url: "https://crm.test.invalid/companies/cmp_larkmoor" };
const PEOPLE = [
  { contactId: "cnt_priya", name: "Priya Anand", email: "priya@larkmoor.example" },
  { contactId: "cnt_sam", name: "Sam Okoro", email: "sam@larkmoor.example" },
  { contactId: "cnt_odd", name: "Odd Address", email: "odd,one@larkmoor.example" },
];

let calls: Array<{ message: string; body: Record<string, unknown> }> = [];
/** Fennec, answering its two messages; `null` is a Fennec that is down. */
function fennec(company: (body: Record<string, unknown>) => unknown) {
  calls = [];
  vi.stubGlobal("fetch", standInDoor("fennec", SECRET, [
    answers(companySearch, (body) => (calls.push({ message: companySearch.name, body }), { state: "found" as const, companies: [LARKMOOR] })),
    answers(companyRead, (body) => {
      calls.push({ message: companyRead.name, body });
      return (company(body) ?? new Response("down", { status: 502 })) as SechuraCompanyResponse;
    }),
  ]));
}
const found = (body: Record<string, unknown>) => ({ state: "found", company: LARKMOOR, people: body.people ? PEOPLE : [], more: false });

async function refusal(p: Promise<unknown>): Promise<string | null> {
  try { await p; } catch (e) { if (isDomainError(e)) return e.code; throw e; }
  return null;
}

let seed: Seed;
let acme: { id: Id; key: string; name: string };
const linkedTo = (account: { id: Id }) => read((tx) => fennecCompanyIdOf(tx, account.id));

beforeEach(async () => {
  await resetDb();
  seed = await seedWorkspace();
  acme = await makeClientAccount(seed, { key: "acme", name: "Acme" });
  fennec(found);
});
afterEach(() => vi.unstubAllGlobals());

describe("the peer", () => {
  it("is this install's Fennec, asked signed through its suite door, as the person looking", async () => {
    expect(fennecPeer()).toEqual({ origin: "https://crm.test.invalid", secret: SECRET });
    expect(await searchFennecCompanies(seed.admin, "lark")).toEqual({ state: "found", companies: [LARKMOOR] });
    expect(calls).toEqual([{ message: "company.search", body: { q: "lark", viewerEmail: "admin@test.example" } }]);
    // Somebody with no address is nobody in Fennec, and it is not asked.
    expect(await searchFennecCompanies({ ...seed.admin, principal: { ...seed.admin.principal, email: null } }, "lark")).toEqual({ state: "no_access" });
    expect(calls).toHaveLength(1);
    expect(opensInFennec(LARKMOOR.url)).toBe(true);
    expect(opensInFennec("https://elsewhere.test.invalid/companies/cmp_larkmoor")).toBe(false);
  });

  it("a Fennec that is down or answers something else gives no answer, never an error", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 502 }));
    expect(await searchFennecCompanies(seed.admin, "lark")).toBeNull();
    vi.stubGlobal("fetch", async () => Response.json({ state: "found", companies: [{ ...LARKMOOR, url: "javascript:alert(1)" }] }));
    expect(await searchFennecCompanies(seed.admin, "lark")).toBeNull();
  });
});

describe("linking a client account to a Fennec company", () => {
  it("a manager links one Fennec holds, and unlinks it", async () => {
    await linkFennecCompany(seed.admin, { account: "acme", companyId: LARKMOOR.id });
    expect(calls).toEqual([{ message: "company.read", body: { companyId: LARKMOOR.id, viewerEmail: "admin@test.example", people: false } }]);
    expect(await linkedTo(acme)).toBe(LARKMOOR.id);
    await withCommandTx((tx) => unlinkFennecCompany(tx, seed.admin, { account: "acme" }));
    expect(await linkedTo(acme)).toBeNull();
  });

  it("nobody else can: not a member, not a manager who has not just signed in, not a machine channel", async () => {
    const member = await makePrincipal(seed);
    const link = (actor: Actor) => refusal(linkFennecCompany(actor, { account: "acme", companyId: LARKMOOR.id }));
    expect(await link(member)).toBe("forbidden");
    expect(await link({ ...seed.admin, recentAuth: false })).toBe("reauth_required");
    for (const channel of ["api_key", "oauth", "suite", "agent"] as const) {
      const machine = actorFromPrincipal(seed.admin.principal, [], { channel, recentAuth: true });
      expect(await link(machine)).toBe("forbidden");
      expect(await refusal(withCommandTx((tx) => unlinkFennecCompany(tx, machine, { account: "acme" })))).toBe("forbidden");
      expect(await refusal(importFennecContacts(machine, { account: "acme", contactIds: ["cnt_priya"] }))).toBe("forbidden");
    }
    // Refused before Fennec is asked anything.
    expect(calls).toEqual([]);
    expect(await linkedTo(acme)).toBeNull();
  });

  it("only a company Fennec has now is linked, and only to one live account", async () => {
    fennec(() => ({ state: "gone" }));
    expect(await refusal(linkFennecCompany(seed.admin, { account: "acme", companyId: "cmp_gone" }))).toBe("validation");
    // Managing Sechura is no place in Fennec: Fennec says so, and nothing is linked.
    fennec(() => ({ state: "no_access" }));
    expect(await refusal(linkFennecCompany(seed.admin, { account: "acme", companyId: LARKMOOR.id }))).toBe("validation");
    fennec(() => null);
    expect(await refusal(linkFennecCompany(seed.admin, { account: "acme", companyId: LARKMOOR.id }))).toBe("validation");
    expect(await linkedTo(acme)).toBeNull();

    fennec(found);
    await linkFennecCompany(seed.admin, { account: "acme", companyId: LARKMOOR.id });
    const globex = await makeClientAccount(seed, { key: "globex" });
    await expect(linkFennecCompany(seed.admin, { account: "globex", companyId: LARKMOOR.id })).rejects.toThrow("Larkmoor Freight is already linked to the client account Acme.");
    expect(await linkedTo(globex)).toBeNull();

    await withCommandTx((tx) => applyClientAccountOp(tx, seed.workspaceId, { op: "archive_client_account", key: "globex" }));
    expect(await refusal(linkFennecCompany(seed.admin, { account: "globex", companyId: "cmp_other" }))).toBe("validation");
  });
});

describe("bringing the company's people in as contacts", () => {
  const contacts = () => read((tx) => listClientContacts(tx, seed.admin, "acme"));

  it("adds the people a manager picked, as Fennec names them, and nobody else", async () => {
    await linkFennecCompany(seed.admin, { account: "acme", companyId: LARKMOOR.id });
    expect(await contacts()).toEqual([]);
    expect(await importFennecContacts(seed.admin, { account: "acme", contactIds: ["cnt_priya", "cnt_from_elsewhere"] })).toEqual({ added: 1, skipped: 0 });
    expect((await contacts()).map((c) => [c.name, c.email, c.active])).toEqual([["Priya Anand", "priya@larkmoor.example", true]]);
    // Somebody already a contact, and an address that is not one plain mailbox, are left out and counted.
    expect(await importFennecContacts(seed.admin, { account: "acme", contactIds: ["cnt_priya", "cnt_sam", "cnt_odd"] })).toEqual({ added: 1, skipped: 2 });
    expect((await contacts()).map((c) => c.name)).toEqual(["Priya Anand", "Sam Okoro"]);
  });

  it("needs a link, a choice and an answer from Fennec", async () => {
    expect(await refusal(importFennecContacts(seed.admin, { account: "acme", contactIds: ["cnt_priya"] }))).toBe("validation");
    await linkFennecCompany(seed.admin, { account: "acme", companyId: LARKMOOR.id });
    expect(await refusal(importFennecContacts(seed.admin, { account: "acme", contactIds: [] }))).toBe("validation");
    fennec(() => null);
    expect(await refusal(importFennecContacts(seed.admin, { account: "acme", contactIds: ["cnt_priya"] }))).toBe("validation");
    expect(await contacts()).toEqual([]);
  });
});

describe("a client's open work, for Fennec's Work card", () => {
  const BASE = "https://work.test.invalid";
  const everyone = async () => true;
  let mo: Actor;
  let job: { id: Id };
  const mk = (board: string, title: string, account: string | null, values: Record<string, unknown> = {}) =>
    run(seed.admin, (ctx) => createRecord(ctx, { board, title, clientAccount: account, values }));
  const work = (viewerEmail: string, admitted = everyone) => clientWork({ companyId: LARKMOOR.id, viewerEmail }, BASE, admitted);

  beforeEach(async () => {
    mo = await makePrincipal(seed, { name: "Mo Member" });
    job = await makeType(seed, "job", "JOB", [
      { key: "owner", name: "Owner", type: "person" },
      { key: "helpers", name: "Helpers", type: "people" },
      { key: "due", name: "Due", type: "date" },
    ]);
    await makeStatus(seed, job.id, "status", [{ key: "todo" }, { key: "done", category: "done" }]);
    await makeBoard(seed, job.id, "jobs");
    await makeBoard(seed, job.id, "secret", { visibility: "private" });
    await linkFennecCompany(seed.admin, { account: "acme", companyId: LARKMOOR.id });
  });

  it("answers the linked account's open records the viewer may read, soonest due first", async () => {
    const nia = await makePrincipal(seed, { name: "Nia" });
    const later = await mk("jobs", "Fit the racking", "acme", { owner: mo.principal.id, helpers: [nia.principal.id], due: "2027-02-01" });
    const sooner = await mk("jobs", "Survey the depot", "acme", { due: "2027-01-10" });
    const undated = await mk("jobs", "Agree the plan", "acme");
    // Not open, not live, another client's, nobody's client, and on a board Mo does not hold.
    const done = await mk("jobs", "Quote sent", "acme");
    await run(seed.admin, (ctx) => moveRecordStage(ctx, { recordId: done.id, statusField: "status", stage: "done" }));
    const binned = await mk("jobs", "Mistake", "acme");
    await run(seed.admin, (ctx) => archiveRecord(ctx, { recordId: binned.id }));
    await makeClientAccount(seed, { key: "globex" });
    await mk("jobs", "Globex job", "globex");
    await mk("jobs", "Internal job", null);
    const hidden = await mk("secret", "Secret job", "acme");

    const answer = await work(mo.principal.email!);
    expect(answer).toEqual({
      state: "linked",
      account: "Acme",
      records: [
        { id: sooner.id, title: "Survey the depot", board: "jobs", stage: "todo", people: [], due: "2027-01-10", url: `${BASE}/records/${sooner.id}` },
        { id: later.id, title: "Fit the racking", board: "jobs", stage: "todo", people: ["Mo Member", "Nia"], due: "2027-02-01", url: `${BASE}/records/${later.id}` },
        { id: undated.id, title: "Agree the plan", board: "jobs", stage: "todo", people: [], due: null, url: `${BASE}/records/${undated.id}` },
      ],
      more: 0,
    });
    const all = await work("admin@test.example");
    expect(all.state === "linked" && all.records.map((r) => r.id)).toContain(hidden.id);
    // Private stays private, for a manager too: Pat's own board is not theirs to read through Fennec.
    const pat = await makePrincipal(seed, { name: "Pat" });
    await makeBoard(seed, job.id, "pats", { owner: pat, visibility: "private" });
    const pats = await run(seed.system, (ctx) => createRecord(ctx, { board: "pats", title: "Pat's private job", clientAccount: "acme", values: {} }));
    const manager = await work("admin@test.example");
    expect(JSON.stringify(manager)).not.toContain("private job");
    expect(manager).toMatchObject({ more: 0 });
    const own = await work(pat.principal.email!);
    expect(own.state === "linked" && own.records.map((r) => r.id)).toContain(pats.id);
    // A member added to the private board sees it from then on.
    await addMember(seed, hidden.boardId, mo);
    const now = await work(mo.principal.email!);
    expect(now.state === "linked" && now.records.map((r) => r.title)).toContain("Secret job");
  });

  it("carries a card's worth and counts the rest", async () => {
    for (let i = 0; i < 22; i++) await mk("jobs", `Job ${String(i).padStart(2, "0")}`, "acme", { due: `2027-03-${String(i + 1).padStart(2, "0")}` });
    const answer = await work(mo.principal.email!);
    expect(answer.state === "linked" && [answer.records.length, answer.records[0]!.title, answer.records[19]!.title, answer.more]).toEqual([20, "Job 00", "Job 19", 2]);
  });

  it("says nothing about the company to somebody with no place here", async () => {
    await mk("jobs", "Fit the racking", "acme");
    expect(await work("stranger@test.example")).toEqual({ state: "no_access" });
    // A client contact shares no address with staff: the portal's people are never staff here.
    const client = await makeClient(seed, acme, { email: "priya@larkmoor.example" });
    expect(client.actor.principal.kind).toBe("client");
    expect(await work("priya@larkmoor.example")).toEqual({ state: "no_access" });
    // A guest is an outsider on named boards and may not see client accounts.
    const guest = await makePrincipal(seed, { kind: "guest" });
    expect(await work(guest.principal.email!)).toEqual({ state: "no_access" });
    // Admin's access feed turns them away.
    expect(await work(mo.principal.email!, async () => false)).toEqual({ state: "no_access" });
    await withCommandTx((tx) => setPrincipalActive(tx, seed.admin, { principalId: mo.principal.id, active: false }));
    expect(await work(mo.principal.email!)).toEqual({ state: "no_access" });
  });

  it("a company no live account is linked to is unlinked", async () => {
    expect(await clientWork({ companyId: "cmp_other", viewerEmail: mo.principal.email! }, BASE, everyone)).toEqual({ state: "unlinked" });
    await withCommandTx((tx) => applyClientAccountOp(tx, seed.workspaceId, { op: "archive_client_account", key: "acme" }));
    expect(await work(mo.principal.email!)).toEqual({ state: "unlinked" });
  });

  it("says what was finished since a day, for whoever renews them, as that person may read it", async () => {
    const delivered = (viewerEmail = mo.principal.email!, since = "2026-01-01T00:00:00.000Z") => deliveredWork({ companyId: LARKMOOR.id, viewerEmail, since }, BASE, everyone);
    const finish = async (id: Id, at: string) => {
      await run(seed.admin, (ctx) => moveRecordStage(ctx, { recordId: id, statusField: "status", stage: "done" }));
      await run(seed.admin, ({ tx }) => tx.execute(sql`UPDATE record_event SET created_at = ${at}::timestamptz WHERE record_id = ${id}`));
    };
    expect(await delivered()).toEqual({ state: "linked", finished: 0, open: 0, late: 0, latest: [] });
    const made: Record<string, Id> = {};
    for (const [title, at] of [["Before the win", "2025-12-01"], ["Survey", "2026-02-01"], ["Racking", "2026-05-01"], ["Doors", "2026-07-01"], ["Lights", "2026-06-01"]] as const) {
      made[title] = (await mk("jobs", title, "acme")).id;
      await finish(made[title]!, `${at}T10:00:00.000Z`);
    }
    // Finished and taken up again: open, not delivered. A private board's, and another client's, are nothing to Mo.
    const again = await mk("jobs", "Snags", "acme", { due: "2026-03-01" });
    await finish(again.id, "2026-02-20T10:00:00.000Z");
    await run(seed.admin, (ctx) => moveRecordStage(ctx, { recordId: again.id, statusField: "status", stage: "todo" }));
    await mk("jobs", "Next phase", "acme", { due: "2099-01-01" });
    await finish((await mk("secret", "Secret job", "acme")).id, "2026-08-01T10:00:00.000Z");
    await makeClientAccount(seed, { key: "globex" });
    await finish((await mk("jobs", "Globex job", "globex")).id, "2026-08-01T10:00:00.000Z");

    expect(await delivered()).toEqual({
      state: "linked", finished: 4, open: 2, late: 1,
      latest: [["Doors", "2026-07-01"], ["Lights", "2026-06-01"], ["Racking", "2026-05-01"]].map(([title, at]) => ({ id: made[title!]!, title, at: `${at}T10:00:00.000Z`, url: `${BASE}/records/${made[title!]}` })),
    });
    expect(await delivered("admin@test.example")).toMatchObject({ finished: 5, latest: [{ title: "Secret job" }, {}, {}] });
    expect(await delivered(undefined, "2026-06-15T00:00:00.000Z")).toMatchObject({ finished: 1 });
    expect(await delivered("stranger@test.example")).toEqual({ state: "no_access" });
    expect(await deliveredWork({ companyId: "cmp_other", viewerEmail: mo.principal.email!, since: "2026-01-01T00:00:00.000Z" }, BASE, everyone)).toEqual({ state: "unlinked" });
  });

  it("still answers when somebody's name is longer than the contract carries", async () => {
    // A person's name has no limit here (lib/principals/commands.ts); the contract's is 200.
    const long = await makePrincipal(seed, { name: "N".repeat(260) });
    await mk("jobs", "Fit the racking", "acme", { owner: long.principal.id });
    expect(await askerOf(POST, "sechura", { fennec: SECRET })("fennec", workOfCompany, { companyId: LARKMOOR.id, viewerEmail: " Admin@Test.Example " }))
      .toMatchObject({ ok: true, data: { state: "linked", account: "Acme", records: [{ title: "Fit the racking", people: ["N".repeat(200)] }], more: 0 } });
  });
});
