import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { contactsOfMeeting } from "@codefox/shared/suite/fennec-messages.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { newId } from "@/common/ids";

/** People Admin's access decision refuses. */
const refused = vi.hoisted(() => new Set<string>());
vi.mock("@/modules/access/feed", async (original) => ({
  ...(await original<typeof import("@/modules/access/feed")>()),
  decideAccess: async (userId: string) => ({ allow: !refused.has(userId), reason: "test" }),
}));
const SECRET = "arctic-fennec-integration-secret-0000000000";
process.env.ARCTIC_WEBHOOK_SECRET = SECRET;

type Json = Record<string, unknown>;

describe("Arctic asks Fennec who is on a meeting", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let door: ReturnType<typeof askerOf>;

  const stamp = Date.now().toString(36);
  const address = (who: string) => `${who}-${stamp}@northwind.test`;
  let owner: string;
  let company: string;

  const ask = async (emails: string[], reader = `thandi-${stamp}@codefox.test`) => {
    const said = await door("recall", contactsOfMeeting, { reader, emails });
    if (!said.ok) throw new Error(JSON.stringify(said));
    return said.data;
  };
  const contact = async (who: string, over: Json = {}) => {
    const id = newId("ct");
    await db.insert(schema.contacts).values({ id, firstName: who, lastName: "Test", email: address(who), normalizedEmail: address(who), ...over });
    return id;
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    door = askerOf((await import("@/app/api/suite/call/route")).POST, "fennec", { recall: SECRET });

    owner = newId("usr");
    await db.insert(schema.users).values({ id: owner, email: `thandi-${stamp}@codefox.test`, name: "Thandi Nkosi", role: "member" });
    company = newId("co");
    await db.insert(schema.companies).values({ id: company, name: `Northwind ${stamp}` });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("answers nobody for addresses Fennec does not have", async () => {
    expect(await ask([address("nobody"), address("no-one")])).toEqual({ people: [] });
  });

  it("names the company, the open opportunity, its stage and its owner, and only the people it knows", async () => {
    const ana = await contact("ana", { companyId: company });
    const lee = await contact("lee");
    const [stage] = await db.select().from(schema.pipelineStages).limit(1);
    const dealId = newId("dl");
    await db.insert(schema.deals).values({ id: dealId, pipelineId: stage!.pipelineId, stageId: stage!.id, contactId: ana, ownerId: owner,
      title: "Northwind fleet renewal", status: "open" });

    const body = await ask([address("LEE").toUpperCase(), address("ana"), address("stranger")]);
    expect(body.people).toEqual([
      { email: address("ana"), contactId: ana, company: `Northwind ${stamp}`, companyId: company,
        record: { kind: "deal", id: dealId, label: expect.any(String), stage: stage!.name, ownerName: "Thandi Nkosi" }, dealTitle: "Northwind fleet renewal" },
      { email: address("lee"), contactId: lee, company: null, companyId: null,
        record: { kind: "contact", id: lee, label: "Contact", stage: null, ownerName: null }, dealTitle: null },
    ]);
  });

  it("answers nobody to a reader with no place in Fennec: unknown here, refused by Admin, or switched off", async () => {
    const known = [address("ana")];
    expect((await ask(known)).people).toHaveLength(1);
    const nobody = { people: [] };
    expect(await ask(known, `stranger-${stamp}@codefox.test`)).toEqual(nobody);
    refused.add(owner);
    expect(await ask(known)).toEqual(nobody);
    refused.clear();
    const { eq } = await import("drizzle-orm");
    await db.update(schema.users).set({ disabledAt: new Date() }).where(eq(schema.users.id, owner));
    expect(await ask(known)).toEqual(nobody);
    await db.update(schema.users).set({ disabledAt: null }).where(eq(schema.users.id, owner));
  });

  it("leaves an archived contact out", async () => {
    await contact("gone", { archivedAt: new Date() });
    expect(await ask([address("gone")])).toEqual({ people: [] });
  });
});
