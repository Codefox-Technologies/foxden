import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/lib/db/client";
import { campaigns, users } from "@/lib/db/schema";
import type { User } from "@/lib/auth/session";
import { passingDocument, seedAudience, seedSending } from "@/lib/test/campaigns";
import { closeOwner, resetDb } from "@/lib/test/db";
import { unscheduleCampaign } from "./control";
import { releaseCampaign, startScheduled } from "./release";

process.env.EMAIL_FILE_DIR ??= mkdtempSync(path.join(tmpdir(), "growth-back-to-draft-"));

let manager: User;
beforeEach(async () => {
  await resetDb();
  [manager] = (await getDb().insert(users).values({ id: "usr_manager", email: "manager@growth.test", name: "Manager", role: "admin" }).returning()) as [User];
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

it("takes a scheduled campaign back to draft, for a manager only, and nothing goes at its old time", async () => {
  const db = getDb();
  const { senderId } = await seedSending(db);
  await seedAudience(db, { mailable: 3 });
  await db.insert(campaigns).values({ id: "cmp_later", name: "Later", topicId: "top_newsletter", audience: "topic", senderId, subject: "Hello", document: passingDocument(), createdBy: manager.id });
  const at = new Date(Date.now() + 86_400_000);
  expect(await releaseCampaign(db, manager, "cmp_later", { at, via: "screen" })).toMatchObject({ state: "scheduled" });
  const [member] = (await db.insert(users).values({ id: "usr_member", email: "member@growth.test", name: "Member", role: "member" }).returning()) as [User];
  expect(await unscheduleCampaign(db, member, "cmp_later")).toHaveProperty("error");
  expect(await unscheduleCampaign(db, manager, "cmp_later")).toMatchObject({ state: "draft", scheduledAt: null, releasedBy: null, approvedBy: null });
  expect(await startScheduled(db, "cmp_later", new Date(at.getTime() + 60_000))).toBe("gone");
  expect((await db.select({ state: campaigns.state }).from(campaigns).where(eq(campaigns.id, "cmp_later")))[0]).toEqual({ state: "draft" });
  expect(await unscheduleCampaign(db, manager, "cmp_later")).toHaveProperty("error");
});
