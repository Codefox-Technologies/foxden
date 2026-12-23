import { beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/access/actor";
import { archiveRecord, createRecord } from "@/lib/core/records/commands";
import { withCommandTx } from "@/lib/db/tx";
import { resetDb } from "@/lib/test/db";
import { makeBoard, makePrincipal, makeType, read, run, seedWorkspace, type Seed } from "@/lib/test/factories";
import { addRecordPage, listRecordPages, removeRecordPage } from "./record-pages";

let seed: Seed;
let mo: Actor, viewer: Actor, guest: Actor;
const rec = {} as Record<"open" | "secret" | "readOnly" | "archived", string>;

const add = (as: Actor, recordId: string, ref: unknown) => withCommandTx((tx) => addRecordPage(tx, as, { recordId, ref }));
const remove = (as: Actor, recordId: string, ref: unknown) => withCommandTx((tx) => removeRecordPage(tx, as, { recordId, ref }));
const list = (as: Actor, recordId: string) => read((tx) => listRecordPages(tx, as, recordId));

beforeAll(async () => {
  await resetDb();
  seed = await seedWorkspace();
  const owner = await makePrincipal(seed, { name: "Owner" });
  mo = await makePrincipal(seed, { name: "Mo" });
  viewer = await makePrincipal(seed, { name: "Vi" });
  guest = await makePrincipal(seed, { kind: "guest", name: "Guest" });
  const job = await makeType(seed, "job", "JOB");
  await makeBoard(seed, job.id, "jobs");
  await makeBoard(seed, job.id, "secret", { owner, visibility: "private" });
  await makeBoard(seed, job.id, "look", { editPreset: "view_comment" });
  const make = async (as: Actor, board: string, title: string) => (await run(as, (ctx) => createRecord(ctx, { board, title, values: {} }))).id;
  rec.open = await make(seed.admin, "jobs", "Boiler service");
  rec.secret = await make(owner, "secret", "Acquisition");
  rec.readOnly = await make(seed.admin, "look", "Read only");
  rec.archived = await make(seed.admin, "jobs", "Old job");
  await add(seed.admin, rec.archived, "page/pge_0old");
  await run(seed.admin, (ctx) => archiveRecord(ctx, { recordId: rec.archived }));
});

describe("a record's pages", () => {
  it("are linked by someone who may change the record, kept in the order they were linked, once each", async () => {
    await add(mo, rec.open, "page/pge_0plan");
    await add(mo, rec.open, "page/pge_0notes");
    await add(viewer, rec.open, "page/pge_0plan");
    expect(await list(viewer, rec.open)).toEqual({ refs: ["page/pge_0plan", "page/pge_0notes"], canEdit: true });
  });

  it("are unlinked the same way, and unlinking one that is not there changes nothing", async () => {
    await remove(viewer, rec.open, "page/pge_0notes");
    await remove(viewer, rec.open, "page/pge_0notes");
    expect((await list(mo, rec.open)).refs).toEqual(["page/pge_0plan"]);
  });

  it("hold only a page's ref: anything else is refused and nothing is stored", async () => {
    for (const ref of ["https://library.example.test/p/pge_0plan", "page/../etc", "meeting/m_0a1b2c", "page/pge_", "", null, 7])
      await expect(add(mo, rec.open, ref)).rejects.toMatchObject({ code: "validation" });
    expect((await list(mo, rec.open)).refs).toEqual(["page/pge_0plan"]);
  });

  it("are not found on a record the person cannot read, to list or to change", async () => {
    for (const who of [mo, guest]) {
      const id = who === mo ? rec.secret : rec.open;
      await expect(list(who, id)).rejects.toMatchObject({ code: "not_found" });
      await expect(add(who, id, "page/pge_0plan")).rejects.toMatchObject({ code: "not_found" });
      await expect(remove(who, id, "page/pge_0plan")).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(list(mo, "not-a-record")).rejects.toMatchObject({ code: "not_found" });
  });

  it("are read but not changed by someone who can only view and comment", async () => {
    await add(seed.admin, rec.readOnly, "page/pge_0plan");
    expect(await list(mo, rec.readOnly)).toEqual({ refs: ["page/pge_0plan"], canEdit: false });
    await expect(add(mo, rec.readOnly, "page/pge_0notes")).rejects.toMatchObject({ code: "forbidden" });
    await expect(remove(mo, rec.readOnly, "page/pge_0plan")).rejects.toMatchObject({ code: "forbidden" });
  });

  it("stay readable on an archived record, which nobody changes", async () => {
    expect(await list(seed.admin, rec.archived)).toEqual({ refs: ["page/pge_0old"], canEdit: false });
    await expect(add(seed.admin, rec.archived, "page/pge_0plan")).rejects.toMatchObject({ code: "validation" });
    await expect(remove(seed.admin, rec.archived, "page/pge_0old")).rejects.toMatchObject({ code: "validation" });
  });
});
