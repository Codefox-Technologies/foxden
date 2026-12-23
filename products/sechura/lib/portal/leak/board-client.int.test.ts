import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { applySetBoardClient, hasPortalBoard } from "@/lib/clients/board-client";
import { applyNow } from "@/lib/changesets/proposals";
import type { ConfigOp } from "@/lib/changesets/ops";
import { boardClientContacts } from "@/lib/clients/lead";
import { addClientContact, inviteClientContact } from "@/lib/clients/contacts";
import { createRecord, moveRecordBoard, setRecordClientAccount, showRecordToClient } from "@/lib/core/records/commands";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { rows } from "@/lib/db/tx";
import { runBulk } from "@/lib/ui/bulk";
import { configureInPlace, undoInPlace } from "@/lib/ui/configure";
import { loadPortalSettings, previewPortal } from "@/lib/ui/portal-settings";
import { loadRecordCard } from "@/lib/ui/record-card";
import { registerUndoHook } from "@/lib/core/undo/undo";
import { runUndo } from "@/lib/ui/undo";
import { makeBoard, makeClient, makeClientAccount, makePrincipal, makeType, read, run, seedWorkspace, type Seed } from "@/lib/test/factories";
import { withCommandTx } from "@/lib/db/tx";
import { resetDb } from "@/lib/test/db";
import { portalRequest } from "../actions";
import { setPortalEnabled } from "../auth/settings";
import type { PortalActor } from "../contract";
import { portalBoardPage, portalHome, portalRecordPage, portalRequestForm, portalShell } from "../views";
import { configure } from "../test-support";
import { asPortal, leakViolations } from "./support";

/**
 * A board with a client exists for that client alone, attacked as the other client: by its list, its
 * address, its form, a request and the portal's own database role.
 */
interface W { seed: Seed; task: ObjectTypeDef; a: { id: Id; key: string }; b: { id: Id; key: string }; ann: PortalActor; ben: PortalActor; boards: Record<"open" | "bolt_site", Id> }
let w: W;
const NAME = "Bolt website, confidential";

const shared = (board: string): ConfigOp[] => [
  { op: "create_view", board, key: "ask", name: "Ask", kind: "form", definition: { form: { fields: ["notes"] } } },
  { op: "set_board_portal", board, set: { enabled: true, exposure: { all: [] }, fields: ["notes"], actions: ["comment", "request"], requestForm: "ask" } },
];
const make = async (board: string, title: string, account?: { key: string }) =>
  (await run(w.seed.admin, (ctx) => createRecord(ctx, { board, title, ...(account ? { clientAccount: account.key } : {}) }))).id;
const show = (recordId: Id, shown = true) => run(w.seed.admin, (ctx) => showRecordToClient(ctx, { recordId, shown }));
const named = async (who: PortalActor) => (await portalShell(who)).boards.map((b) => b.name).sort();
const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? String(e));

beforeEach(async () => {
  await resetDb();
  const seed = await seedWorkspace();
  const task = await makeType(seed, "task", "TSK", [{ key: "notes", name: "Notes", type: "text" }]);
  const open = await makeBoard(seed, task.id, "open");
  const site = await makeBoard(seed, task.id, "bolt_site");
  const a = await makeClientAccount(seed, { key: "acme", name: "Acme" });
  const b = await makeClientAccount(seed, { key: "bolt", name: "Bolt" });
  w = { seed, task, a, b, ann: (await makeClient(seed, a)).portal, ben: (await makeClient(seed, b)).portal, boards: { open: open.id, bolt_site: site.id } };
  await withCommandTx((tx) => setPortalEnabled(tx, seed.admin, true));
  await configure(seed.admin, { op: "update_board", key: "bolt_site", set: { name: NAME } }, ...shared("open"), ...shared("bolt_site"));
}, 120_000);

describe("whether a client's portal has anything in it", () => {
  it("counts a board open to all or theirs, and not another client's or one taken out", async () => {
    const has = (account: { id: Id }) => read((tx) => hasPortalBoard(tx, w.seed.workspaceId, account.id));
    const off = (board: string) => configure(w.seed.admin, { op: "set_board_portal", board, set: { enabled: false } });
    expect([await has(w.a), await has(w.b)]).toEqual([true, true]);
    await off("open");
    await configure(w.seed.admin, { op: "set_board_client", board: "bolt_site", client: "bolt" });
    expect([await has(w.a), await has(w.b)]).toEqual([false, true]);
    await off("bolt_site");
    expect(await has(w.b)).toBe(false);
  });
});

describe("another client's board", () => {
  it("is not named, opened, asked on or readable by any other client, while an open board stays open to all", async () => {
    const id = w.boards.bolt_site;
    const old = await make("bolt_site", "Acme's old task", w.a);
    expect(await named(w.ann)).toEqual([NAME, "open"]); // The control: no client yet, so both are open to all
    expect(await portalRecordPage(w.ann, old)).not.toBeNull();

    await configure(w.seed.admin, { op: "set_board_client", board: "bolt_site", client: "bolt" });
    const theirs = await make("bolt_site", "Bolt's task");
    await show(theirs);

    expect(await named(w.ann)).toEqual(["open"]);
    expect(await portalBoardPage(w.ann, id)).toBeNull();
    expect(await portalRequestForm(w.ann, id)).toBeNull();
    expect(await portalRecordPage(w.ann, theirs)).toBeNull();
    expect(await portalRecordPage(w.ann, old)).toBeNull(); // Acme's own, on a board that is Bolt's now
    expect(JSON.stringify(await portalHome(w.ann))).not.toContain("Bolt");
    // A request is refused as one for a board that never was.
    expect(await code(portalRequest(w.ann, { boardId: id, title: "Let me in" }))).toBe("not_found");
    expect(await code(portalRequest(w.ann, { boardId: "00000000-0000-4000-8000-0000000000bb", title: "Let me in" }))).toBe("not_found");
    // The database refuses it by itself: the portal's role, no query of ours.
    for (const t of ["portal_generation", "portal_board", "portal_field", "portal_record"])
      expect([t, (await asPortal({ account: w.a.id, workspace: w.seed.workspaceId }, (q) => q.unsafe(`SELECT board_id FROM ${t} WHERE board_id = '${id}'`))).length]).toEqual([t, 0]);

    // Bolt has it whole, and the open board takes both clients' requests as before.
    expect(await named(w.ben)).toEqual([NAME, "open"]);
    expect((await portalBoardPage(w.ben, id))!.rows.length).toBe(1);
    expect((await portalRequest(w.ben, { boardId: id, title: "A new page" })).visible).toBe(true);
    for (const who of [w.ann, w.ben]) expect((await portalRequest(who, { boardId: w.boards.open, title: "Hello" })).visible).toBe(true);
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });

  it("a change of client takes it from the first at once, before any rebuild; undo gives it back, and no client is told of it by accident", async () => {
    await configure(w.seed.admin, { op: "set_board_client", board: "bolt_site", client: "acme" });
    const mine = await make("bolt_site", "Acme's task");
    await show(mine);
    expect(await named(w.ann)).toEqual([NAME, "open"]);
    const { revision } = await applyNow(w.seed.admin, { operations: [{ op: "set_board_client", board: "bolt_site", client: "bolt" }] }); // No rebuild has run
    expect(await named(w.ann)).toEqual(["open"]);
    expect(await portalRecordPage(w.ann, mine)).toBeNull();
    expect(await read((tx) => rows(tx, sql`SELECT client_account_id AS c FROM ${sql.identifier(w.task.tableName)} WHERE id = ${mine}`))).toEqual([{ c: w.a.id }]);

    expect(await undoInPlace(w.seed.admin, { revision })).toMatchObject({ ok: true, data: { status: "applied" } });
    await configure(w.seed.admin, { op: "update_board", key: "open", set: { description: "x" } }); // Runs the rebuilds
    expect(await portalRecordPage(w.ann, mine)).not.toBeNull();
    expect(await named(w.ben)).toEqual(["open"]);

    // Taking the client off a board that takes requests would name it to everyone: only on purpose.
    expect(await code(applyNow(w.seed.admin, { operations: [{ op: "set_board_client", board: "bolt_site", client: null }] }))).toBe("validation");
    expect(await named(w.ben)).toEqual(["open"]);
    await configure(w.seed.admin, { op: "set_board_client", board: "bolt_site", client: null, openToAll: true });
    expect(await named(w.ben)).toEqual([NAME, "open"]);
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });

  it("is given to a client by a person only, and another client's request made meanwhile waits and is refused", async () => {
    const op: ConfigOp = { op: "set_board_client", board: "bolt_site", client: "bolt" };
    for (const channel of ["api_key", "agent"] as const)
      await expect(applyNow({ ...w.seed.admin, channel }, { operations: [op] })).rejects.toMatchObject({ details: { issues: [{ code: "forbidden_operation" }] } });
    expect(await named(w.ann)).toEqual([NAME, "open"]);

    let locked!: () => void;
    const ready = new Promise<void>((r) => { locked = r; });
    const giving = withCommandTx(async (tx) => {
      await applySetBoardClient(tx, w.seed.workspaceId, w.boards.bolt_site, op, w.seed.admin, false);
      locked();
      await new Promise((r) => setTimeout(r, 1000));
    });
    await ready;
    const asked = code(portalRequest(w.ann, { boardId: w.boards.bolt_site, title: "Let me in" }));
    await giving;
    expect(await asked).toBe("not_found");
  });
});

describe("the board's records", () => {
  it("setting a client changes and shows nothing by itself; new records take it hidden, the client's own request doesn't", async () => {
    const loose = await make("bolt_site", "No client");
    const other = await make("bolt_site", "Acme's", w.a);
    const set = (o: Partial<ConfigOp>) => configureInPlace(w.seed.admin, { board: "bolt_site", operations: [{ op: "set_board_client", board: "bolt_site", client: "bolt", ...o }] });
    const holds = async (id: Id) => (await read((tx) => rows<{ c: Id | null; h: boolean }>(tx, sql`
      SELECT r.client_account_id AS c, ri.client_hidden AS h FROM ${sql.identifier(w.task.tableName)} r JOIN record_index ri ON ri.id = r.id WHERE r.id = ${id}`)))[0];
    expect(await set({})).toMatchObject({ ok: true, data: { status: "applied", records: ["1 record has no client and stays as it is.", "1 record belongs to another client and keeps it."] } });
    expect(await holds(loose)).toEqual({ c: null, h: false });

    expect(await set({ giveUnassigned: true } as never)).toMatchObject({ data: { records: [expect.stringMatching(/^1 record takes this client, hidden/), expect.stringMatching(/^1 record belongs/)] } });
    const made = await make("bolt_site", "New");
    await configure(w.seed.admin, { op: "update_board", key: "open", set: { description: "x" } }); // Runs the rebuilds
    for (const id of [loose, made]) expect(await holds(id)).toEqual({ c: w.b.id, h: true });
    expect(await holds(other)).toEqual({ c: w.a.id, h: false });
    expect((await portalBoardPage(w.ben, w.boards.bolt_site))!.rows).toEqual([]);
    await show(made);
    expect((await portalBoardPage(w.ben, w.boards.bolt_site))!.rows.map((r) => r.id)).toEqual([made]);
    await show(made, false);
    expect(await portalRecordPage(w.ben, made)).toBeNull();
    expect((await portalRequest(w.ben, { boardId: w.boards.bolt_site, title: "Please" })).visible).toBe(true);

    const late = await make("bolt_site", "Given to Acme later");
    await run(w.seed.admin, (ctx) => setRecordClientAccount(ctx, { recordId: late, clientAccount: "acme" }));
    await set({ client: "acme" });
    await configure(w.seed.admin, { op: "update_board", key: "open", set: { description: "y" } });
    for (const id of [other, late]) expect(await portalRecordPage(w.ann, id)).toBeNull();
    expect((await portalBoardPage(w.ann, w.boards.bolt_site))!.rows).toEqual([]);
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });
});

describe("showing and hiding", () => {
  beforeAll(() => registerUndoHook());
  /** What the database itself hands this contact of these records: the portal's role under its own policies, no query of ours. */
  const rowsOf = async (account: { id: Id }, ids: Id[]) => {
    const seen = new Set<Id>();
    for (const t of ["portal_record", "portal_value", "portal_event_field"])
      for (const r of await asPortal({ account: account.id, workspace: w.seed.workspaceId }, (q) => q.unsafe(`SELECT record_id FROM ${t}`))) seen.add(r.record_id as Id);
    return ids.filter((id) => seen.has(id));
  };

  it("a batch shows records together and one undo hides them again; the database gives another client none of them, shown or not", async () => {
    await configure(w.seed.admin, { op: "set_board_client", board: "bolt_site", client: "bolt" });
    const ids = [await make("bolt_site", "One"), await make("bolt_site", "Two")].sort();
    const kept = await make("bolt_site", "Kept");
    const all = [...ids, kept];
    const seenBy = async () => ({ ben: await rowsOf(w.b, all), ann: await rowsOf(w.a, all) });
    expect(await seenBy()).toEqual({ ben: [], ann: [] });

    const batch = (shown: boolean) => runBulk(w.seed.admin, { board: "bolt_site", params: {}, selection: { ids }, op: { kind: "client", shown } });
    expect(await batch(true)).toMatchObject({ ok: true, data: { status: "done", summary: { changed: 2, skippedCount: 0, undoable: true } } });
    expect(await seenBy()).toEqual({ ben: ids, ann: [] });
    expect(await read((tx) => loadPortalSettings(tx, w.seed.admin, "bolt_site"))).toMatchObject({ client: { name: "Bolt", hidden: 1, may: true }, unassigned: 0 });
    expect((await read((tx) => loadRecordCard(tx, w.seed.admin, kept))).client).toEqual({ name: "Bolt", open: true, may: true });
    expect((await previewPortal(w.seed.admin, "bolt_site", w.b.id)) as { rows: Array<{ id: Id }> }).toMatchObject({ shown: true, count: 2 });
    expect(await previewPortal(w.seed.admin, "bolt_site", w.a.id)).toMatchObject({ shown: false });

    expect(await runUndo(w.seed.admin, { direction: "undo" })).toMatchObject({ ok: true });
    expect(await seenBy()).toEqual({ ben: [], ann: [] });
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });

  it("a record moved onto a client's board, or given its client there, waits to be shown, whoever did it", async () => {
    await configure(w.seed.admin, { op: "set_board_client", board: "bolt_site", client: "bolt" });
    await makeBoard(w.seed, w.task.id, "internal");
    const other = await makeBoard(w.seed, w.task.id, "bolt_two");
    await configure(w.seed.admin, { op: "set_board_client", board: "bolt_two", client: "bolt" }, ...shared("bolt_two"));
    const sam = await makePrincipal(w.seed, { name: "Sam" });
    const move = (who: typeof sam, recordId: Id, toBoard: string) => run(who, (ctx) => moveRecordBoard(ctx, { recordId, toBoard }));
    const moved = await make("internal", "Made elsewhere for Bolt", w.b);
    expect(await move(sam, moved, "bolt_site")).toMatchObject({ clientHidden: true });
    expect(await move(w.seed.admin, await make("internal", "Moved by a key", w.b), "bolt_site")).toMatchObject({ clientHidden: true });
    const loose = await make("internal", "No client");
    await move(sam, loose, "bolt_site");
    expect(await run(w.seed.admin, (ctx) => setRecordClientAccount(ctx, { recordId: loose, clientAccount: "bolt" }))).toMatchObject({ clientAccountId: w.b.id, clientHidden: true });
    expect(await rowsOf(w.b, [moved, loose])).toEqual([]);
    // Shown once somebody shows it, and still shown on another board of the same client.
    await show(moved);
    expect(await rowsOf(w.b, [moved, loose])).toEqual([moved]);
    expect(await move(sam, moved, other.key)).toMatchObject({ clientHidden: false });
    expect(await rowsOf(w.b, [moved, loose])).toEqual([moved]);
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });

  it("undoing what gave records their client never shows them", async () => {
    const loose = await make("bolt_site", "No client");
    expect(await configureInPlace(w.seed.admin, { board: "bolt_site", operations: [{ op: "set_board_client", board: "bolt_site", client: "bolt", giveUnassigned: true }] })).toMatchObject({ ok: true });
    await runUndo(w.seed.admin, { direction: "undo" });
    await configure(w.seed.admin, { op: "update_board", key: "open", set: { description: "x" } });
    const shownOne = await make("bolt_site", "The control");
    await show(shownOne);
    expect(await rowsOf(w.b, [loose, shownOne])).toEqual([shownOne]);
    expect(await rowsOf(w.a, [loose, shownOne])).toEqual([]);
  });
});

describe("who may", () => {
  const op = { op: "set_board_client", board: "bolt_site", client: "bolt" } as const;
  it("a member who doesn't lead the board: no client, no showing, no inviting, no names", async () => {
    const sam = await makePrincipal(w.seed, { name: "Sam" });
    const ben = w.ben.principalId;
    const id = await make("bolt_site", "Task");
    expect(await configureInPlace(sam, { board: "bolt_site", operations: [op] })).toMatchObject({ data: { status: "proposed" } });
    expect(await code(applyNow(sam, { operations: [op] }))).toBe("forbidden");
    await configure(w.seed.admin, op);
    expect(await code(run(sam, (ctx) => showRecordToClient(ctx, { recordId: id, shown: true })))).toBe("forbidden");
    expect(await code(inviteClientContact(sam, { principalId: ben }))).toBe("forbidden");
    expect(await code(inviteClientContact(sam, { principalId: "00000000-0000-4000-8000-0000000000bb" }))).toBe("forbidden");
    expect(await code(read((tx) => boardClientContacts(tx, sam, "bolt_site")))).toBe("forbidden");
    // A record they make there takes the client, hidden; naming one themselves stays a manager's.
    expect(await run(sam, (ctx) => createRecord(ctx, { board: "bolt_site", title: "Mine" }))).toMatchObject({ clientAccountId: w.b.id, clientHidden: true });
    expect(await code(run(sam, (ctx) => createRecord(ctx, { board: "bolt_site", title: "Mine", clientAccount: "acme" })))).toBe("forbidden");
    // Nor through a key, whoever it belongs to.
    for (const channel of ["api_key", "suite"] as const)
      expect(await code(run({ ...w.seed.admin, channel }, (ctx) => showRecordToClient(ctx, { recordId: id, shown: true })))).toBe("forbidden");
  });

  it("the board's owner leads it once a manager named its client: what is shown, an invitation to a contact already there; nothing on another's", async () => {
    const lee = await makePrincipal(w.seed, { name: "Lee" });
    // Starting a board stays a manager's to approve; who leads it is its owner.
    expect(await code(applyNow(lee, { operations: [{ op: "create_board", key: "shop", name: "Shop", objectType: "task", visibility: "org", editPreset: "edit_all" }] }))).toBe("forbidden");
    await applyNow(w.seed.admin, { operations: [{ op: "create_board", key: "shop", name: "Shop", objectType: "task", visibility: "org", editPreset: "edit_all", owner: lee.principal.id }] });

    // Naming the client stays a manager's, though the board is Lee's.
    expect(await configureInPlace(lee, { board: "shop", operations: [{ ...op, board: "shop" }] })).toMatchObject({ data: { status: "proposed" } });
    await configure(w.seed.admin, { ...op, board: "shop" });
    const r = await run(lee, (ctx) => createRecord(ctx, { board: "shop", title: "Shelves" }));
    expect(await run(lee, (ctx) => showRecordToClient(ctx, { recordId: r.id, shown: true }))).toMatchObject({ clientHidden: false });
    expect(await read((tx) => boardClientContacts(tx, lee, "shop"))).toEqual([{ id: w.ben.principalId, name: w.ben.name, active: true }]);
    expect(await code(inviteClientContact(lee, { principalId: w.ben.principalId }))).toBe("ok");
    expect(await code(inviteClientContact(lee, { principalId: w.ann.principalId }))).toBe("forbidden");
    expect(await code(withCommandTx((tx) => addClientContact(tx, lee, { account: "bolt", name: "Lee", email: "lee@me.example" })))).toBe("forbidden");
    expect(await code(applyNow(lee, { operations: [op] }))).toBe("forbidden");
  });
});
