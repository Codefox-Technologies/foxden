import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { pruneIdempotency } from "@codefox/shared/http/idempotency.ts";
import { beforeEach, expect, it } from "vitest";
import { POST as createForm } from "@/app/api/v1/forms/route";
import { db } from "@/lib/db/client";
import { apiIdempotency, forms, users } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { idempotencyStore } from "./idempotency";
import { createApiKey } from "./keys";

let key: string;
let creator: string;

beforeEach(async () => {
  await resetDb();
  creator = `usr_${randomUUID()}`;
  await db.insert(users).values({ id: creator, email: `${creator}@api.test`, name: "Ruth" });
  key = await mint();
});

const mint = async () => (await createApiKey(db, { label: "test", scope: "readwrite", createdBy: creator })).key;
const create = (repeat: string | null, body: unknown, bearer = key) =>
  createForm(new Request("http://localhost/api/v1/forms", {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", ...(repeat ? { "idempotency-key": repeat } : {}) },
    body: JSON.stringify(body),
  }), undefined);
const made = async () => (await db.select().from(forms)).length;

it("a repeat gets the first answer and makes nothing", async () => {
  const first = await create("a", { name: "Contact" });
  const again = await create("a", { name: "Contact" });
  expect([first.status, again.status]).toEqual([201, 201]);
  expect(await again.json()).toEqual(await first.json());
  expect(again.headers.get("ratelimit-remaining")).toBe("118");
  expect(await made()).toBe(1);
});

it("two at the same moment make one form", async () => {
  const answers = await Promise.all([create("b", { name: "Twice" }), create("b", { name: "Twice" }), create("b", { name: "Twice" })]);
  expect(answers.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1);
  expect(answers.every((r) => r.status === 201 || r.status === 409)).toBe(true);
  expect(await made()).toBe(1);
});

it("another request under the same key is refused, and another caller's key is another key", async () => {
  await create("c", { name: "One" });
  const other = await create("c", { name: "Two" });
  expect(other.status).toBe(422);
  expect((await other.json()).code).toBe("idempotency_key_reused");
  expect((await create("c", { name: "Three" }, await mint())).status).toBe(201);
});

it("a refusal is not kept, and an answer older than a day is gone", async () => {
  expect((await create("d", { name: "" })).status).toBe(422);
  expect((await create("d", { name: "Now right" })).status).toBe(201);
  await pruneIdempotency(idempotencyStore);
  expect(await db.select().from(apiIdempotency)).toHaveLength(1);
  await db.update(apiIdempotency).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(apiIdempotency.status, 201));
  await pruneIdempotency(idempotencyStore);
  expect(await db.select().from(apiIdempotency)).toHaveLength(0);
});
