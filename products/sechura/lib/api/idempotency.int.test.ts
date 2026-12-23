import { beforeAll, expect, it } from "vitest";
import { POST as createRecord } from "@/app/api/v1/records/route";
import { POST as query } from "@/app/api/v1/records/query/route";
import type { Actor } from "@/lib/access/actor";
import { rows, withReadSnapshot } from "@/lib/db/tx";
import { keyFor } from "@/lib/test/api";
import { resetDb } from "@/lib/test/db";
import { makeBoard, makePrincipal, makeType, seedWorkspace, type Seed } from "@/lib/test/factories";
import { sql } from "drizzle-orm";

let seed: Seed;
let owner: Actor;
let key: string;

beforeAll(async () => {
  await resetDb();
  seed = await seedWorkspace();
  owner = await makePrincipal(seed, { name: "Owner" });
  const job = await makeType(seed, "job", "JOB", []);
  await makeBoard(seed, job.id, "jobs", { owner, visibility: "org" });
  key = await keyFor(seed, owner);
});

const post = (route: typeof createRecord, body: unknown, repeat: string, bearer = key) =>
  route(new Request("http://localhost/api/v1/records", {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "idempotency-key": repeat },
    body: JSON.stringify(body),
  }));
const titled = async (title: string) =>
  (await (await post(query, { board: "jobs", limit: 100 }, "q")).json()).records.filter((r: { title: string }) => r.title === title).length;

it("a record asked for twice is made once, and the second answer is the first one's", async () => {
  const first = await post(createRecord, { board: "jobs", title: "Once" }, "a");
  const again = await post(createRecord, { board: "jobs", title: "Once" }, "a");
  expect([first.status, again.status]).toEqual([201, 201]);
  expect(await again.json()).toEqual(await first.json());
  expect(await titled("Once")).toBe(1);
  expect((await post(createRecord, { board: "jobs", title: "Other" }, "a")).status).toBe(422);
});

it("another key of the same person meets nothing of it, and a refusal is not kept", async () => {
  expect((await post(createRecord, { board: "jobs", title: "Once" }, "a", await keyFor(seed, owner))).status).toBe(201);
  expect(await titled("Once")).toBe(2);
  expect((await post(createRecord, { board: "nowhere", title: "Lost" }, "b")).status).toBe(404);
  expect((await post(createRecord, { board: "jobs", title: "Found" }, "b")).status).toBe(201);
});

it("a query in a POST body is never kept", async () => {
  await titled("Once");
  const kept = await withReadSnapshot((tx) => rows<{ key: string }>(tx, sql`SELECT key FROM api_idempotency WHERE key LIKE '%:q'`));
  expect(kept).toEqual([]);
});
