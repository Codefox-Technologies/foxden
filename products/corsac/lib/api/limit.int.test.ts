import { randomUUID } from "node:crypto";
import { API_KEY_LIMIT } from "@codefox/shared/http/rate-limit.ts";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { GET as me } from "@/app/api/v1/me/route";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { FENNEC_AGENT_EMAIL } from "./fennec-link";
import { createApiKey } from "./keys";

async function caller(user: { email: string; kind?: "agent" }) {
  // The agent of a box link may be there already: another file's worker made it.
  await db.insert(users).values({ id: newId("usr"), name: "Test", ...user }).onConflictDoNothing();
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, user.email));
  const { key } = await createApiKey(db, { label: "test", createdBy: row!.id });
  return () => me(new Request("http://localhost/api/v1/me", { headers: { authorization: `Bearer ${key}` } }));
}

it("a key past its minute's budget is told when to come back; another key is not held up", async () => {
  const ask = await caller({ email: `${randomUUID()}@limit.test` });
  for (let i = 0; i < API_KEY_LIMIT.max; i++) expect((await ask()).status).toBe(200);
  // The budget comes back a call at a time while this runs, so a few more may pass first.
  let refused = await ask();
  for (let i = 0; refused.status === 200 && i < 2 * API_KEY_LIMIT.max; i++) refused = await ask();
  expect(refused.status).toBe(429);
  expect((await refused.json()).code).toBe("rate_limited");
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  expect((await (await caller({ email: `${randomUUID()}@limit.test` }))()).status).toBe(200);
});

it("the key another product of the suite asks with is not counted", async () => {
  const ask = await caller({ email: FENNEC_AGENT_EMAIL, kind: "agent" });
  for (let i = 0; i <= API_KEY_LIMIT.max; i++) expect((await ask()).status).toBe(200);
});
