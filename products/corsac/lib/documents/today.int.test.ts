import { eq } from "drizzle-orm";
import { beforeAll, expect, it, vi } from "vitest";

const SECRET = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_FEED_SECRET = "corsac-feed-secret-0123456789abcdef-0123";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  return process.env.CODEFOX_AUTH_FEED_SECRET;
});
const { readTodayAnswer } = await import("@codefox/shared/contracts/today.ts");
const { db } = await import("@/lib/db/client");
const { documents, recipients, users } = await import("@/lib/db/schema");
const { newId } = await import("@/lib/ids");
const { todayRead } = await import("@codefox/shared/suite/admin-messages.ts");
const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "corsac", SECRET);

const SENT = new Date("2026-12-01T10:00:00Z");
const ask = (user: string, secret = SECRET) => admin(todayRead, { user, zone: "UTC" }, secret);
const read = async (user: string) => readTodayAnswer(await (await ask(user)).json())!.items;
const person = async (name: string) => {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `${id.toLowerCase()}@codefox.ai`, name, role: "member", kind: "person" });
  return id;
};
async function doc(title: string, to: string, over: Partial<typeof documents.$inferInsert> = {}, theirs: Partial<typeof recipients.$inferInsert> = {}) {
  const id = newId("doc");
  await db.insert(documents).values({ id, kind: "document", title, ownerId: olu, visibility: "org", sentAt: SENT, ...over });
  // In capitals: an address is one person however it was typed.
  await db.insert(recipients).values({ id: newId("rcp"), documentId: id, name: "Asked", email: `${to}@codefox.ai`.toUpperCase(), role: "signer", orderIndex: 1, signingToken: `sign-token-${id}`, sentAt: SENT, ...theirs });
  return id;
}
let olu: string, ada: string, sam: string;

beforeAll(async () => {
  [olu, ada, sam] = [await person("Olu"), await person("Ada"), await person("Sam")];
});

it("refuses a request Admin did not sign", async () => {
  expect((await ask(ada, "another-secret-0123456789abcdef-01234")).status).toBe(401);
});

it("answers what waits on this person now, and never a colleague's turn, a finished one or one they may not open", async () => {
  const sign = await doc("Engagement letter", ada);
  const approve = await doc("Budget", ada, {}, { role: "approver", sentAt: new Date("2026-12-02T10:00:00Z") });
  await doc("Sam's to sign", sam);
  await doc("To read", ada, {}, { role: "viewer" });
  await doc("Not their turn yet", ada, {}, { sentAt: null });
  await doc("Signed", ada, {}, { completedAt: new Date() });
  await doc("Declined", ada, {}, { declinedAt: new Date() });
  await doc("Voided", ada, { voidedAt: new Date() });
  await doc("Past its deadline", ada, { expiresAt: new Date("2026-12-02T10:00:00Z") });
  await doc("Olu's private one", ada, { visibility: "private" });
  const items = await read(ada);
  expect(items).toEqual([
    { id: sign, kind: "signature", title: "Sign Engagement letter", detail: "From Olu", at: null, due: null, since: SENT.toISOString(), overdue: false, href: `/documents/${sign}` },
    { id: approve, kind: "approval", title: "Approve Budget", detail: "From Olu", at: null, due: null, since: "2026-12-02T10:00:00.000Z", overdue: false, href: `/documents/${approve}` },
  ]);
  // The link that signs is a credential and must not leave.
  expect(JSON.stringify(items)).not.toContain("sign-token");
  await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, ada));
  expect(await read(ada)).toEqual([]);
});
