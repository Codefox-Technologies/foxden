import { afterAll, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { retryStuckWork, stuckWork } from "./stuck";

const doc = newId("doc");
const rows = {
  own: { kind: "seal.terminal", status: "dead", payload: { documentId: doc } },
  webhook: { kind: "webhook.deliver", status: "dead", payload: { webhookId: "w", payload: { documentId: doc } } },
  waiting: { kind: "email.send", status: "failed", payload: { documentId: doc } },
  other: { kind: "seal.terminal", status: "dead", payload: { documentId: newId("doc") } },
} as const;
const id = (name: string) => `${doc}-${name}`;
const ids = Object.keys(rows).map(id);

afterAll(async () => {
  await db.delete(jobOutbox).where(inArray(jobOutbox.id, ids));
});

it("retries only the dead work about the document", async () => {
  const later = new Date(Date.now() + 86_400_000);
  await db.insert(jobOutbox).values(Object.entries(rows).map(([name, row]) => ({ id: id(name), ...row, runAt: later })));
  expect((await stuckWork(db, { documentId: doc })).map((w) => w.id).sort()).toEqual([id("own"), id("webhook")]);

  await retryStuckWork(db, { documentId: doc });

  expect(await stuckWork(db, { documentId: doc })).toEqual([]);
  const after = await db.select({ id: jobOutbox.id, status: jobOutbox.status }).from(jobOutbox).where(inArray(jobOutbox.id, ids));
  expect(Object.fromEntries(after.map((r) => [r.id, r.status]))).toEqual({
    [id("own")]: "pending",
    [id("webhook")]: "pending",
    [id("waiting")]: "failed",
    [id("other")]: "dead",
  });
});
