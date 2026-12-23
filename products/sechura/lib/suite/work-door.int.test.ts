import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { workFinished, workMake, workPlaces, workRead } from "@codefox/shared/suite/work-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import type { Actor } from "@/lib/access/actor";
import { applyClientAccountOp } from "@/lib/clients/accounts";
import { addClientContact } from "@/lib/clients/contacts";
import { listComments } from "@/lib/core/card/comments";
import { moveRecordStage } from "@/lib/core/records/commands";
import type { Id } from "@/lib/core/types";
import { rows, withCommandTx } from "@/lib/db/tx";
import { setPrincipalActive } from "@/lib/principals/commands";
import { resetDb } from "@/lib/test/db";
import { addMember, makeBoard, makePrincipal, makeStatus, makeType, read, run, seedWorkspace, type Seed } from "@/lib/test/factories";

const SECRET = "culpeo-sechura-secret-0123456789abcdef01";
const ARCTIC = "arctic-sechura-secret-0123456789abcdef01";
vi.hoisted(() => {
  process.env.CULPEO_SECHURA_SECRET = "culpeo-sechura-secret-0123456789abcdef01";
  process.env.ARCTIC_SECHURA_SECRET = "arctic-sechura-secret-0123456789abcdef01";
  process.env.COMMUNICATIONS_ORIGIN = "https://support.example.test";
});
const { adminRoutes } = await import("@/lib/admin-routes");
const { registerWorkHook, tellWork } = await import("./work-door");
registerWorkHook();

const door = { from: "communications", to: "sechura", peer: { origin: "https://work.example.test", secret: SECRET }, timeoutMs: 5_000,
  fetchImpl: (async (input, init) => adminRoutes.door(new Request(input, init))) as typeof fetch } as const;
const CONVERSATION = "8b7c1d0e-1111-4222-8333-444455556666";
const LINK = `https://support.example.test/inbox?conversation=${CONVERSATION}`;

let seed: Seed;
let ruth: Actor;
let fixes: { id: Id; key: string };
const ask = (over: Record<string, unknown> = {}) => ({
  viewerEmail: ruth.principal.email!, boardId: fixes.id, title: "Export is empty", details: "It says 0 rows. <@00000000-0000-4000-8000-000000000001>",
  source: { id: CONVERSATION, url: LINK }, key: "press-1", ...over,
});
const made = async (over = {}) => {
  const said = await suiteCall(workMake, ask(over), door);
  if (!said.ok || said.data.state !== "made") throw new Error(JSON.stringify(said));
  return said.data.item;
};
const jobs = () => read((tx) => rows<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'work.tell'`)).then((r) => r[0]!.n);

beforeEach(async () => {
  await resetDb();
  seed = await seedWorkspace();
  ruth = await makePrincipal(seed, { name: "Ruth" });
  const type = await makeType(seed, "fix", "FIX");
  await makeStatus(seed, type.id, "status", [{ key: "todo" }, { key: "done", category: "done" }]);
  fixes = await makeBoard(seed, type.id, "fixes", { visibility: "private" });
  await addMember(seed, fixes.id, ruth, "edit_content");
});

describe("from a conversation to a board", () => {
  it("offers only boards the person may add to with a title alone, and nothing to somebody with no place here", async () => {
    const strict = await makeType(seed, "visit", "VIS", [{ key: "address", name: "Address", type: "text", required: true }]);
    await makeBoard(seed, strict.id, "visits", { visibility: "org" });
    const plain = await makeType(seed, "task", "TSK");
    await makeBoard(seed, plain.id, "unseen", { visibility: "private" });
    const said = await suiteCall(workPlaces, { viewerEmail: ruth.principal.email!, client: { emails: ["nobody@client.example"], companyIds: ["cmp_none"] } }, door);
    expect(said).toMatchObject({ ok: true, data: { state: "found", suggested: null } });
    expect(said.ok && said.data.state === "found" && said.data.boards.map((b) => b.id)).toEqual([fixes.id]);
    expect(await suiteCall(workPlaces, { viewerEmail: "stranger@example.test", client: { emails: [], companyIds: [] } }, door)).toMatchObject({ ok: true, data: { state: "no_access" } });
  });

  it("offers the client's own board first, found by a contact's address or by their company in Fennec", async () => {
    await withCommandTx((tx) => applyClientAccountOp(tx, seed.workspaceId, { op: "create_client_account", key: "acme", name: "Acme" }));
    await withCommandTx((tx) => addClientContact(tx, seed.admin, { account: "acme", name: "Priya", email: "priya@acme.example" }));
    await withCommandTx((tx) => tx.execute(sql`UPDATE client_account SET fennec_company_id = 'cmp_1' WHERE key = 'acme'`));
    await withCommandTx((tx) => tx.execute(sql`UPDATE board SET client_account_id = (SELECT id FROM client_account WHERE key = 'acme') WHERE id = ${fixes.id}`));
    const offered = async (client: { emails: string[]; companyIds: string[] }) => {
      const said = await suiteCall(workPlaces, { viewerEmail: ruth.principal.email!, client }, door);
      return said.ok && said.data.state === "found" ? said.data.suggested : said;
    };
    expect(await offered({ emails: ["priya@acme.example"], companyIds: [] })).toBe(fixes.id);
    expect(await offered({ emails: [], companyIds: ["cmp_1"] })).toBe(fixes.id);
    expect(await offered({ emails: ["someone@acme.example"], companyIds: ["cmp_2"] })).toBeNull();
  });

  it("makes one record however often it is sent, with the customer's words as an internal update that mentions nobody", async () => {
    const first = await made();
    expect(await made()).toEqual(first);
    expect(first).toMatchObject({ title: "Export is empty", done: false });
    const [update, ...rest] = await read((tx) => listComments(tx, ruth, first.id));
    expect(rest).toEqual([]);
    expect(update).toMatchObject({ visibility: "internal", mentions: [] });
    expect(update!.body).toContain(LINK);
    expect(update!.body).toContain("It says 0 rows.");
  });

  it("gives a meeting's item its owner and its day where the board can hold them, and says them in words where it cannot", async () => {
    const plan = await makeType(seed, "plan", "PLN", [{ key: "due", name: "Due", type: "date" }, { key: "owner", name: "Owner", type: "person" }]);
    const kickoff = await makeBoard(seed, plan.id, "kickoff", { visibility: "private" });
    await addMember(seed, kickoff.id, ruth, "edit_content");
    const bo = await makePrincipal(seed, { name: "Bo" });
    const arctic = { ...door, from: "recall", peer: { ...door.peer, secret: ARCTIC } } as const;
    const put = async (over: Record<string, unknown>) => {
      const said = await suiteCall(workMake, ask({ boardId: kickoff.id, details: "", due: "2027-01-08", ...over }), arctic);
      if (!said.ok || said.data.state !== "made") throw new Error(JSON.stringify(said));
      return { item: said.data.item, note: (await read((tx) => listComments(tx, ruth, said.data.state === "made" ? said.data.item.id : "")))[0]!.body };
    };
    const hers = await put({ key: "ai_1", owner: { name: "Ruth", email: ruth.principal.email } });
    expect(hers.item).toMatchObject({ due: "2027-01-08", people: ["Ruth"] });
    expect(hers.note).not.toMatch(/Given to|Due/);
    // Bo is not on this private board, so the item is not handed to them.
    const his = await put({ key: "ai_2", owner: { name: "Bo", email: bo.principal.email } });
    expect(his.item.people).toEqual([]);
    expect(his.note).toContain("Given to Bo.");
    const plain = await put({ key: "ai_3", boardId: fixes.id, owner: { name: "Priya", email: "priya@client.example" } });
    expect(plain.item).toMatchObject({ due: null, people: [] });
    expect(plain.note).toContain("Given to Priya. Due 2027-01-08.");
  });

  it("refuses a board the person cannot add to, and reads back only what this app asked for", async () => {
    const other = await makeType(seed, "task", "TSK");
    const closed = await makeBoard(seed, other.id, "closed", { visibility: "private" });
    expect(await suiteCall(workMake, ask({ boardId: closed.id }), door)).toMatchObject({ ok: true, data: { state: "board_gone" } });
    const item = await made();
    await withCommandTx((tx) => tx.execute(sql`UPDATE work_source SET app = 'pampas'`));
    expect(await suiteCall(workRead, { viewerEmail: ruth.principal.email!, ids: [item.id] }, door)).toMatchObject({ ok: true, data: { state: "found", items: [] } });
  });

  it("answers nobody who was switched off, and refuses a wrong secret", async () => {
    await withCommandTx((tx) => setPrincipalActive(tx, seed.admin, { principalId: ruth.principal.id, active: false }));
    expect(await suiteCall(workMake, ask(), door)).toMatchObject({ ok: true, data: { state: "no_access" } });
    expect(await suiteCall(workMake, ask(), { ...door, peer: { ...door.peer, secret: "another-secret-0123456789abcdef0123456" } })).toMatchObject({ ok: false, status: 401 });
  });
});

describe("the word back", () => {
  const heard: unknown[] = [];
  const culpeo = standInDoor("communications", SECRET, [answers(workFinished, (said) => { heard.push(said); return { state: "noted" }; })]);
  const down = (async () => new Response("down", { status: 502 })) as unknown as typeof fetch;
  const move = (id: Id, stage: string) => run(ruth, (ctx) => moveRecordStage(ctx, { recordId: id, statusField: "status", stage }));
  beforeEach(() => void (heard.length = 0));

  it("says finished once, says it again after a Culpeo that was down, and says when it is reopened", async () => {
    const { id } = await made();
    await tellWork(id, { fetchImpl: culpeo });
    expect(heard).toEqual([]);
    await move(id, "done");
    expect(await jobs()).toBe(1);
    await expect(tellWork(id, { fetchImpl: down })).rejects.toThrow("work.finished");
    await tellWork(id, { fetchImpl: culpeo });
    await tellWork(id, { fetchImpl: culpeo });
    expect(heard).toEqual([{ sourceId: CONVERSATION, itemId: id, done: true }]);
    await move(id, "todo");
    await tellWork(id, { fetchImpl: culpeo });
    expect(heard.at(-1)).toEqual({ sourceId: CONVERSATION, itemId: id, done: false });
  });
});
