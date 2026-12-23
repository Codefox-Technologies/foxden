/**
 * What Library's client door is told of somebody's documents. The attacks: asking for an address that is not a party,
 * a turn that is not theirs now, and any app but Library asking.
 */
import { expect, it, vi } from "vitest";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";

const SECRET = vi.hoisted(() => (process.env.LIBRARY_CORSAC_SECRET = "corsac-library-pair-secret-0123456789abcdef"));
const { doorHolds, doorOpen } = await import("@codefox/shared/suite/client-door-messages.ts");
const { db } = await import("@/lib/db/client");
const { artifactRevisions, documents, recipients, users } = await import("@/lib/db/schema");
const { newId } = await import("@/lib/ids");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "corsac", { library: SECRET, fennec: SECRET });

const SENT = new Date("2026-12-01T10:00:00Z");
const tag = newId("doc").toLowerCase().replace(/[^a-z0-9]/g, "");
const mona = `mona.${tag}@santini.test`;
let owner = "";
async function doc(title: string, over: Partial<typeof documents.$inferInsert> = {}, theirs: Partial<typeof recipients.$inferInsert> = {}) {
  if (!owner) {
    owner = newId("usr");
    await db.insert(users).values({ id: owner, email: `${owner.toLowerCase()}@codefox.ai`, name: "Olu", role: "member", kind: "person" });
  }
  const id = newId("doc");
  await db.insert(documents).values({ id, kind: "document", title, ownerId: owner, visibility: "org", sentAt: SENT, ...over });
  await db.insert(recipients).values({ id: newId("rcp"), documentId: id, name: "Mona", email: mona.toUpperCase(), role: "signer", orderIndex: 1, signingToken: `sign-token-${id}`, sentAt: SENT, ...theirs });
  return id;
}
const seal = (documentId: string) => db.insert(artifactRevisions).values({ id: newId("art"), documentId, revision: 1, kind: "sealed", fileKey: `k/${documentId}`, sha256: "a".repeat(64) } as typeof artifactRevisions.$inferInsert);
const who = { email: mona, companyIds: ["cmp_1"] };

it("tells what waits on them now and what they signed, and gives the way in to their own turn alone", async () => {
  const lease = await doc("Lease");
  const plan = await doc("Plan", { sentAt: new Date("2026-12-02T10:00:00Z") }, { role: "approver" });
  await doc("Not their turn yet", {}, { sentAt: null });
  await doc("Voided", { voidedAt: new Date() });
  await doc("Late", { expiresAt: new Date("2026-12-02T00:00:00Z") });
  const pias = await doc("Pia's", {}, { email: `pia.${tag}@santini.test` });
  const signed = await doc("Order", { completedAt: new Date() }, { completedAt: new Date() });
  await seal(signed);
  const hidden = await doc("Kept private", { completedAt: new Date(), visibility: "private" }, { completedAt: new Date() });
  await seal(hidden);
  const held = await ask("library", doorHolds, who);
  expect(held).toEqual({ ok: true, data: {
    waiting: [{ id: lease, title: "Lease", detail: "From Olu", act: "sign" }, { id: plan, title: "Plan", detail: "From Olu", act: "approve" }],
    shared: [{ id: signed, title: "Order", detail: "From Olu", sha256: "a".repeat(64) }],
  } });
  // The link that signs is given for one press, never with the list.
  expect(JSON.stringify(held)).not.toContain("sign-token");
  expect(await ask("library", doorOpen, { ...who, what: "waiting", id: lease })).toMatchObject({ data: { state: "open", url: expect.stringContaining(`/sign/sign-token-${lease}`) } });
  for (const id of [pias, signed, hidden, "doc_none"]) expect(await ask("library", doorOpen, { ...who, what: "waiting", id })).toMatchObject({ data: { state: "gone" } });
});

it("answers Library alone", async () => {
  expect(await ask("fennec", doorHolds, who)).toMatchObject({ ok: false });
  expect(await ask("library", doorHolds, { ...who, email: `nobody.${tag}@santini.test` })).toEqual({ ok: true, data: { waiting: [], shared: [] } });
});
