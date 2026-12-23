import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contactsAdd } from "@codefox/shared/suite/fennec-messages.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { newId } from "@/common/ids";

const SECRET = "cape-fennec-contacts-integration-secret-000000";
process.env.CAPE_FENNEC_SECRET = SECRET;
process.env.APP_ORIGIN = "https://crm.test.invalid";

describe("Cape offers its saved people", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let ask: ReturnType<typeof askerOf>;

  const stamp = Date.now().toString(36);
  let n = 0;
  const number = () => `+2784${String(Date.now() % 100000).padStart(5, "0")}${String(++n).padStart(2, "0")}`;
  const address = (who: string) => `${who}-${stamp}@cape-contacts.test`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    ask = askerOf((await import("@/app/api/suite/call/route")).POST, "fennec", { cape: SECRET });
    await db.insert(schema.users).values({ id: newId("usr"), email: address("owner"), name: "Olwethu Owner", role: "member" });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  const send = async (people: { ref: string; name: string; company: string | null; email: string | null; numbers: string[] }[]) => {
    const said = await ask("cape", contactsAdd, { staffEmail: address("owner"), people });
    if (!said.ok) throw new Error(JSON.stringify(said));
    return said.data;
  };

  it("adds only the saved people nobody here has, never twice, and changes nobody it already had", async () => {
    const known = number(), fresh = number(), second = number();
    const here = newId("cnt");
    await db.insert(schema.contacts).values({ id: here, firstName: "Here", lastName: "Already", phone: known, normalizedPhone: known, notes: "Ours." });
    const before = (await db.select().from(schema.contacts).where(eq(schema.contacts.id, here)))[0];
    const people = [
      { ref: "ctc_known", name: "Somebody Else", company: "Another Co", email: null, numbers: [known] },
      { ref: "ctc_fresh", name: "Naledi Dube", company: `Dube ${stamp}`, email: address("naledi"), numbers: [fresh, second] },
    ];

    const first = await send(people);
    expect(first.results).toEqual([
      { ref: "ctc_known", contactId: here, created: false },
      { ref: "ctc_fresh", contactId: expect.any(String), created: true },
    ]);
    expect((await db.select().from(schema.contacts).where(eq(schema.contacts.id, here)))[0]).toEqual(before);
    const added = first.results[1]!.contactId;
    expect((await db.select().from(schema.contacts).where(eq(schema.contacts.id, added)))[0])
      .toMatchObject({ firstName: "Naledi", lastName: "Dube", normalizedPhone: fresh, directPhone: second, sourceDetail: "cape-contacts" });
    expect(await db.select().from(schema.leads).where(eq(schema.leads.contactId, added))).toHaveLength(0);

    const [again, both] = await Promise.all([send(people), send(people)]);
    for (const r of [again, both]) expect(r.results).toEqual(first.results.map((x) => ({ ...x, created: false })));
    expect(await db.select().from(schema.contacts).where(eq(schema.contacts.normalizedPhone, fresh))).toHaveLength(1);
  });
});
