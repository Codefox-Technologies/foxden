import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DoNotContactAnswer } from "@codefox/shared/contracts/do-not-contact.ts";
import { newId } from "@/common/ids";

const SECRET = "fennec-feed-secret-0123456789abcdef-01";
process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";

describe("Fennec's refusals, for Admin", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let contract: typeof import("@codefox/shared/contracts/do-not-contact.ts");
  let ask: (secret?: string) => Promise<Response>;
  let service: typeof import("@/modules/contacts/service");
  let unsubscribe: typeof import("@/modules/messaging/unsubscribe");
  let refusals: typeof import("@/modules/integrations/cape/do-not-call");
  let hugo: string;
  const base = Date.now() % 1_000_000;
  let n = 0;
  const number = () => `+27821${String(base * 10 + ++n).padStart(6, "0").slice(-6)}`;
  const mail = () => `p${base}${++n}@example.test`;
  const read = async () => contract.doNotContactAnswerSchema.parse(await (await ask()).json());
  const of = (answer: DoNotContactAnswer, address: string) => answer.entries.filter((e) => e.address === address);
  const person = async (over: Record<string, unknown>) => {
    const id = newId("cnt");
    await db.insert(schema.contacts).values({ id, firstName: "Thandi", lastName: id, ...over });
    return id;
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    contract = await import("@codefox/shared/contracts/do-not-contact.ts");
    const { doNotContactRead } = await import("@codefox/shared/suite/admin-messages.ts");
    const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
    const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "fennec", SECRET);
    ask = (secret) => admin(doNotContactRead, {}, secret);
    service = await import("@/modules/contacts/service");
    unsubscribe = await import("@/modules/messaging/unsubscribe");
    refusals = await import("@/modules/integrations/cape/do-not-call");
    hugo = newId("usr");
    await db.insert(schema.users).values({ id: hugo, email: `${hugo}@codefox.test`, name: "Hugo", role: "member" });
  });
  afterAll(async () => { await sql.end(); });

  it("refuses a request Admin did not sign", async () => {
    expect((await ask("another-secret-0123456789abcdef-01234")).status).toBe(401);
  });

  it("lists a marked person's own lines and never their switchboard, with who marked them", async () => {
    const [mobile, direct, switchboard] = [number(), number(), number()];
    const id = await person({ phone: mobile, normalizedPhone: mobile, directPhone: direct, hqPhone: switchboard });
    await db.transaction((tx) => service.updateContact(tx, id, { doNotCall: true }, hugo));
    const answer = await read();
    for (const line of [mobile, direct]) expect(of(answer, line)).toMatchObject([{ channels: ["phone"], scope: { kind: "company" }, reason: "colleague", recordedBy: "Hugo", from: null }]);
    expect(of(answer, switchboard)).toEqual([]);
  });

  it("says a data provider flagged it, and says nothing where nothing was kept", async () => {
    const [flagged, silent] = [number(), number()];
    const id = await person({ phone: flagged, normalizedPhone: flagged });
    await db.transaction(async (tx) => {
      await service.updateContact(tx, id, { doNotCall: true }, hugo);
      await tx.insert(schema.activities).values({ id: newId("act"), kind: "system", subjectType: "contact", subjectId: id, title: "Enriched", body: "Flagged", payload: { lusha: {} } });
    });
    await person({ phone: silent, normalizedPhone: silent, doNotCall: true, archivedAt: new Date() });
    const answer = await read();
    expect(of(answer, flagged)).toMatchObject([{ reason: "vendor", recordedBy: null }]);
    expect(of(answer, silent)).toMatchObject([{ reason: "unknown", at: null, recordedBy: null, from: null }]);
  });

  it("says a number came from Cape and why, and tells one allowed again as lifted", async () => {
    const e164 = number();
    await refusals.refusalFromCape(db, { refusalId: newId("sup"), e164, source: "objection", reason: "Asked not to be called again" });
    expect(of(await read(), e164)).toMatchObject([{ reason: "asked", from: "cape", liftedAt: null }]);
    const { allowNumbers } = await import("@/modules/calls/blocked-numbers");
    await allowNumbers(db, [e164], hugo);
    expect(of(await read(), e164)[0]!.liftedAt).not.toBeNull();
  });

  it("tells a no to one of Cape's clients as that client's, once an address, and never as the company's", async () => {
    const [mobile, direct] = [number(), number()];
    await person({ phone: mobile, normalizedPhone: mobile, directPhone: direct });
    await refusals.refusalFromCape(db, { refusalId: newId("sup"), e164: mobile, source: "objection", reason: null, client: { id: "cli_acme", name: "Acme" } });
    const answer = await read();
    for (const line of [mobile, direct]) expect(of(answer, line)).toMatchObject([{ scope: { kind: "client", name: "Acme" }, reason: "asked", from: "cape", liftedAt: null }]);
  });

  it("still lists the number of a marked person whose record was deleted, as Fennec's own", async () => {
    const mobile = number();
    const id = await person({ phone: mobile, normalizedPhone: mobile, doNotCall: true });
    const { keepRefusals } = await import("@/modules/calls/blocked-numbers");
    await keepRefusals(db, id, hugo);
    await db.execute(`DELETE FROM contacts WHERE id = '${id}'`);
    expect(of(await read(), mobile)).toMatchObject([{ scope: { kind: "company" }, from: null, liftedAt: null }]);
  });

  it("says a provider's flag is the provider's, and tells one a manager allowed as lifted", async () => {
    const mobile = number();
    const id = await person({ phone: mobile, normalizedPhone: mobile, doNotCall: true });
    const { allowNumbers, keepFlag } = await import("@/modules/calls/blocked-numbers");
    await keepFlag(db, { provider: "Lusha", number: mobile, contactId: id, actorUserId: hugo });
    expect(of(await read(), mobile)).toMatchObject([{ reason: "vendor", recordedBy: null, liftedAt: null }]);
    await db.execute(`UPDATE contacts SET do_not_call = false WHERE id = '${id}'`);
    await allowNumbers(db, [mobile], hugo, id);
    const [after] = of(await read(), mobile);
    expect(after).toMatchObject({ reason: "vendor" });
    expect(after!.liftedAt).not.toBeNull();
  });

  it("counts a deleted person's unsubscribe and never shows it: it is kept as a code", async () => {
    const count = (a: DoNotContactAnswer) => a.unlisted.find((u) => u.kind === "erased")?.count ?? 0;
    const address = mail();
    const id = await person({ email: address, normalizedEmail: address });
    await unsubscribe.unsubscribeContact(db, id);
    const before = count(await read());
    await unsubscribe.keepUnsubscribe(db, id);
    await db.execute(`DELETE FROM contacts WHERE id = '${id}'`);
    const after = await read();
    expect(count(after)).toBe(before + 1);
    expect(of(after, address)).toEqual([]);
  });

  it("an unsubscribe stops all email; with no address of their own a person is counted, not dropped", async () => {
    const [link, bare] = [mail(), mail()];
    await unsubscribe.unsubscribeContact(db, await person({ email: link, normalizedEmail: link }));
    await person({ email: bare, normalizedEmail: bare, emailUnsubscribedAt: new Date() });
    const count = (a: DoNotContactAnswer) => a.unlisted.find((u) => u.kind === "no_address")?.count ?? 0;
    const before = await read();
    expect(of(before, link)).toMatchObject([{ channels: ["email.marketing", "email.direct"], reason: "asked", from: null }]);
    expect(of(before, bare)).toMatchObject([{ reason: "unknown" }]);
    await person({ hqPhone: number(), doNotCall: true });
    await person({ emailUnsubscribedAt: new Date() });
    expect(count(await read())).toBe(count(before) + 2);
  });
});
