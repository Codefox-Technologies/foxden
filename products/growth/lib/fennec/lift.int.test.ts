import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { contactAllowEmail, contactRefuseEmail } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { StandInFennec } from "@/lib/test/fennec";

const SECRET = "growth-fennec-lift-secret-0123456789abcdef";
const PORT = 58_741 + Number(process.env.VITEST_POOL_ID ?? 1);
process.env.GROWTH_FENNEC_SECRET = SECRET;
process.env.FENNEC_ORIGIN = `http://127.0.0.1:${PORT}`;

const { eq, sql } = await import("drizzle-orm");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema");
const { listSuppressions, removeSuppression, suppressAddresses, suppressionOf } = await import("@/lib/audience/suppressions");
const { setFennecFetchForTests } = await import("./client");
const { readFennec } = await import("./mirror");
const { reportToFennec } = await import("./report");
const { LIFT_COPY } = await import("./words");
const { preferencesToken } = await import("@/lib/campaigns/tokens");
const { savePreferences } = await import("@/lib/campaigns/reader");

const fennec = new StandInFennec(SECRET);
const ANA = "ana@fallow.test";
const asks = (init: RequestInit | undefined, message: { name: string }) => (JSON.parse(String(init?.body)) as { message: string }).message === message.name;
const db = getDb();
let manager: typeof users.$inferSelect;

const leaves = (email = ANA) => suppressAddresses(db, [{ normalizedEmail: email, reason: "unsubscribed", source: "contact" }]);
const lift = (email = ANA) => removeSuppression(db, manager, email, "screen");
const row = async (email = ANA) => (await suppressionOf(db, email))!;
const live = async (email = ANA) => {
  const r = await suppressionOf(db, email);
  return r && !r.removedAt ? r.reason : null;
};
const read = () => readFennec(db);
const report = () => reportToFennec(db);
const flag = (id = "con_ana") => fennec.contacts.get(id)!.unsubscribedAt;

beforeAll(() => fennec.listen(PORT));
beforeEach(async () => {
  await resetDb();
  fennec.reset();
  fennec.contacts.clear();
  [manager] = (await db.insert(users).values({ id: "usr_manager", email: "tamsin@larkmoor.test", name: "Tamsin Reed", role: "admin" }).returning()) as [typeof manager];
  fennec.put({ id: "con_ana", email: ANA });
  await read();
});
afterEach(() => setFennecFetchForTests(null));
afterAll(async () => {
  await fennec.close();
  await closeOwner();
  await closeDb();
});

async function leftAndTold() {
  await leaves();
  await report();
  await read();
  expect(flag()).not.toBeNull();
  expect(await live()).toBe("unsubscribed");
}

describe("a lift reaches Fennec", () => {
  it("asks for the entry it took off, and the address comes off once Fennec's cleared flag is read", async () => {
    await leftAndTold();
    const saidAt = (await row()).createdAt.toISOString();
    expect(await lift()).toEqual({ email: ANA, removed: true, held: LIFT_COPY.waiting });
    expect(await live()).toBe("fennec");
    expect((await listSuppressions(db, {})).rows[0]!.lift.words).toBe(LIFT_COPY.waiting);
    expect(await report()).toMatchObject({ state: "done" });
    expect(fennec.allowRequests).toEqual([{ email: ANA, at: saidAt, liftedAt: expect.any(String), liftedBy: "tamsin@larkmoor.test" }]);
    expect(fennec.allowRequests[0]!.liftedAt > saidAt).toBe(true);
    expect(flag()).toBeNull();
    expect(await live()).toBe("fennec");
    await read();
    expect(await live()).toBeNull();
    await report();
    expect(fennec.allowRequests).toHaveLength(1);
    expect(await live()).toBeNull();
  });

  it("does the same for a bounce and a complaint a manager lifts", async () => {
    fennec.put({ id: "con_bo", email: "bo@fallow.test" });
    await read();
    await suppressAddresses(db, [
      { normalizedEmail: ANA, reason: "bounced", source: "provider" },
      { normalizedEmail: "bo@fallow.test", reason: "complained", source: "provider" },
    ]);
    await report();
    await lift();
    await report();
    await read();
    expect([await live(), await live("bo@fallow.test")]).toEqual([null, "complained"]);
    expect([flag(), flag("con_bo")]).toEqual([null, expect.any(String)]);
  });

  it("does the same when the reader subscribes again themselves", async () => {
    await db.execute(sql`INSERT INTO campaigns (id, name, document, topic_id) VALUES ('cmp_lift00000001', 'News', '{}'::jsonb, 'top_newsletter')`);
    const [c] = (await db.execute(sql`SELECT id FROM contacts WHERE normalized_email = ${ANA}`)) as unknown as Array<{ id: string }>;
    const token = preferencesToken({ campaignId: "cmp_lift00000001", contactId: c!.id });
    await savePreferences(db, token, { on: [], everything: true });
    await report();
    await read();
    await savePreferences(db, token, { on: ["top_newsletter"] });
    await report();
    expect(fennec.allowRequests).toEqual([expect.objectContaining({ email: ANA, liftedBy: null })]);
    await read();
    expect([flag(), await live()]).toEqual([null, null]);
  });

  it("never asks for an agent acting on its own", async () => {
    await leftAndTold();
    const agent = { ...manager, kind: "agent" as const };
    expect(await removeSuppression(db, agent, ANA, "screen")).toEqual({ email: ANA, removed: true, held: LIFT_COPY.fennecs });
    await report();
    await read();
    expect(fennec.allowRequests).toEqual([]);
    expect(await live()).toBe("fennec");
  });

  it("keeps the ask when the mirror reads Fennec's flag between the lift and the answer", async () => {
    await leaves();
    await report();
    expect(await lift()).toEqual({ email: ANA, removed: true });
    await read();
    expect(await live()).toBe("fennec");
    await report();
    await read();
    expect([flag(), await live()]).toEqual([null, null]);
  });
});

describe("a newer no stands", () => {
  it("calls the ask off when they leave again before Fennec could be asked", async () => {
    await leftAndTold();
    fennec.down = true;
    await lift();
    expect(await report()).toMatchObject({ state: "trouble" });
    expect((await row()).fennecLiftAnswer).toBeNull();
    expect(await leaves()).toEqual([ANA]);
    fennec.down = false;
    await report();
    await read();
    expect(fennec.allowRequests).toEqual([]);
    expect(fennec.unsubscribes).toHaveLength(2);
    expect([flag(), await live()]).toEqual([expect.any(String), "unsubscribed"]);
  });

  it("does not record the answer of an earlier ask on a later no", async () => {
    await leftAndTold();
    await lift();
    setFennecFetchForTests(async (url, init) => {
      const answer = await fetch(url, init);
      if (asks(init, contactAllowEmail)) await leaves();
      return answer;
    });
    await report();
    setFennecFetchForTests(null);
    expect(await row()).toMatchObject({ reason: "unsubscribed", removedAt: null, fennecLiftOf: null, fennecLiftAnswer: null });
    await report();
    await read();
    expect([flag(), await live()]).toEqual([expect.any(String), "unsubscribed"]);
  });

  it("keeps their no here when Fennec clears its own flag", async () => {
    fennec.put({ id: "con_ana", unsubscribedAt: new Date().toISOString() });
    await read();
    expect(await live()).toBe("fennec");
    await leaves();
    fennec.put({ id: "con_ana", unsubscribedAt: null });
    await read();
    expect(await live()).toBe("unsubscribed");
  });

  it("asks again when the unsubscribe itself was on its way while it was lifted", async () => {
    await leaves();
    let lifted = false;
    setFennecFetchForTests(async (url, init) => {
      if (asks(init, contactRefuseEmail) && !lifted) {
        lifted = true;
        await lift();
        await report();
      }
      return fetch(url, init);
    });
    await report();
    setFennecFetchForTests(null);
    await report();
    await read();
    expect([flag(), await live()]).toEqual([null, null]);
  });
});

describe("what Fennec holds is said as it is", () => {
  it("says that Fennec keeps its own unsubscribe, and follows when a person lifts it there", async () => {
    await leftAndTold();
    fennec.heldThere.add("con_ana");
    await lift();
    await report();
    await read();
    expect(await live()).toBe("fennec");
    expect((await listSuppressions(db, {})).rows[0]!.lift).toEqual({ words: LIFT_COPY.kept, fennecHasNobody: false });
    expect(await lift()).toEqual({ error: LIFT_COPY.kept });
    fennec.put({ id: "con_ana", unsubscribedAt: null });
    await read();
    expect(await live()).toBeNull();
    fennec.put({ id: "con_ana", unsubscribedAt: new Date().toISOString() });
    await read();
    expect((await listSuppressions(db, {})).rows[0]!.lift.words).toBeNull();
  });

  it("copes with a Fennec that predates the ask, and is answered once that is updated", async () => {
    await leftAndTold();
    fennec.allowDoor = false;
    await lift();
    expect(await report()).toMatchObject({ state: "done" });
    await read();
    expect(await live()).toBe("fennec");
    expect((await listSuppressions(db, {})).rows[0]!.lift.words).toBe(LIFT_COPY.older);
    fennec.allowDoor = true;
    await report();
    await read();
    expect([flag(), await live()]).toEqual([null, null]);
  });

  it("lets a manager take off an address nobody in Fennec has any more", async () => {
    await leftAndTold();
    await lift();
    fennec.contacts.delete("con_ana");
    await report();
    expect((await listSuppressions(db, {})).rows[0]!.lift).toEqual({ words: LIFT_COPY.nobody, fennecHasNobody: true });
    await db.execute(sql`UPDATE contacts SET fennec_gone_at = now() WHERE normalized_email = ${ANA}`);
    expect(await lift()).toEqual({ email: ANA, removed: true });
    expect(await live()).toBeNull();
  });

  it("lifts one address and leaves the other", async () => {
    fennec.put({ id: "con_bo", email: "bo@fallow.test" });
    await read();
    await leaves();
    await leaves("bo@fallow.test");
    await report();
    await read();
    await lift();
    await report();
    await read();
    expect([flag(), flag("con_bo")]).toEqual([null, expect.any(String)]);
    expect([await live(), await live("bo@fallow.test")]).toEqual([null, "unsubscribed"]);
  });

  it("never lifts one that was only ever Fennec's", async () => {
    fennec.put({ id: "con_ana", unsubscribedAt: new Date().toISOString() });
    await read();
    expect(await lift()).toMatchObject({ error: expect.stringContaining("Fennec keeps this unsubscribe") });
    await report();
    expect(fennec.allowRequests).toEqual([]);
    expect((await db.select().from(users).where(eq(users.id, "usr_manager")))).toHaveLength(1);
  });
});
