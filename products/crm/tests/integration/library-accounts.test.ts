import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql as raw } from "drizzle-orm";
import type { FennecAccountPeople } from "@codefox/shared/contracts/library-fennec.ts";
import { clientFile } from "@codefox/shared/suite/app-messages.ts";
import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { newId } from "@/common/ids";

/**
 * Each change here is a plain write of the row, as an import's or a bulk change's is. Library gives an
 * edit right by this, so somebody who no longer owns anything, or was switched off, must be said to be
 * gone.
 */
process.env.ALLOWED_EMAIL_DOMAINS = "larkmoor.test";

describe("who works on each account", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let accounts: typeof import("@/modules/library/accounts");
  const stamp = Date.now().toString(36);
  const ruth = { id: newId("usr"), email: `Ruth-${stamp}@larkmoor.test`, name: "Ruth" };
  const cole = { id: newId("usr"), email: `cole-${stamp}@larkmoor.test`, name: "Cole" };
  const company = { id: newId("cmp"), name: `Santini ${stamp}` };
  const other = { id: newId("cmp"), name: `Other ${stamp}` };
  const deal = newId("dl");

  /** By company; null when there is nothing to tell. */
  async function told(): Promise<Record<string, string[]> | null> {
    const said: FennecAccountPeople[] = [];
    await accounts.flushAccounts(db, async (message) => void said.push(message));
    return said[0] ? Object.fromEntries(said[0].accounts.map((a) => [a.companyId, a.people])) : null;
  }
  const notes = async () => ((await db.execute(raw`SELECT company_id FROM library_account_changes`)) as unknown as Array<{ company_id: string }>).map((r) => r.company_id);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    accounts = await import("@/modules/library/accounts");
    await db.insert(s.users).values([ruth, cole]);
    await db.insert(s.companies).values([company, other]);
    const contactId = newId("cnt");
    await db.insert(s.contacts).values({ id: contactId, firstName: "Ivo", lastName: "Santini" });
    const [stage] = await db.select({ id: s.pipelineStages.id, pipelineId: s.pipelineStages.pipelineId }).from(s.pipelineStages).limit(1);
    await db.insert(s.deals).values({ id: deal, pipelineId: stage!.pipelineId, stageId: stage!.id, contactId, title: "Racking" });
  });
  beforeEach(async () => {
    while (await told());
  });
  afterAll(async () => void (await sql.end()));

  const own = (accountOwnerId: string | null) => db.update(s.companies).set({ accountOwnerId }).where(eq(s.companies.id, company.id));
  const setDeal = (set: Partial<typeof s.deals.$inferInsert>) => db.update(s.deals).set(set).where(eq(s.deals.id, deal));

  it("says every account again when asked to, those with nobody on them too, and names nobody when it must not", async () => {
    await own(ruth.id);
    expect(await told()).toEqual({ [company.id]: [ruth.email.toLowerCase()] });
    const all = async (nameNobody: boolean) => {
      await accounts.noteEveryAccount(db);
      const said: Record<string, string[]> = {};
      while (await accounts.flushAccounts(db, async (m) => void m.accounts.forEach((a) => (said[a.companyId] = a.people)), { nameNobody }));
      return [said[company.id], said[other.id]];
    };
    expect(await all(false)).toEqual([[ruth.email.toLowerCase()], []]);
    expect(await all(true)).toEqual([[], []]);
    await own(null);
  });

  it("follows the company's owner and its deals' owners, and says each change once", async () => {
    await own(ruth.id);
    expect(await told()).toEqual({ [company.id]: [ruth.email.toLowerCase()] });
    expect(await told()).toBeNull();
    await setDeal({ companyId: company.id, ownerId: cole.id });
    expect((await told())![company.id]).toEqual([cole.email, ruth.email.toLowerCase()].sort());
    await own(null);
    expect((await told())![company.id]).toEqual([cole.email]);
    await setDeal({ status: "lost" });
    expect((await told())![company.id]).toEqual([]);
    await setDeal({ status: "won" });
    expect((await told())![company.id]).toEqual([cole.email]);
    await setDeal({ companyId: other.id });
    expect(await told()).toEqual({ [company.id]: [], [other.id]: [cole.email] });
    await setDeal({ title: "Racking, phase two" });
    expect(await told()).toBeNull();
  });

  it("names nobody who was switched off, and names them again once they are back on", async () => {
    await own(ruth.id);
    await told();
    await db.update(s.users).set({ disabledAt: new Date() }).where(eq(s.users.id, ruth.id));
    expect((await told())![company.id]).toEqual([]);
    await db.update(s.users).set({ disabledAt: null }).where(eq(s.users.id, ruth.id));
    expect((await told())![company.id]).toEqual([ruth.email.toLowerCase()]);
  });

  it("says a deleted company, and one whose owner's account was deleted, has nobody", async () => {
    const gone = { id: newId("cmp"), name: `Gone ${stamp}`, accountOwnerId: cole.id };
    const temp = { id: newId("usr"), email: `temp-${stamp}@larkmoor.test`, name: "Temp" };
    await db.insert(s.users).values(temp);
    await db.insert(s.companies).values(gone);
    await own(temp.id);
    expect(await told()).toEqual({ [gone.id]: [cole.email], [company.id]: [temp.email] });
    await db.delete(s.companies).where(eq(s.companies.id, gone.id));
    await db.delete(s.users).where(eq(s.users.id, temp.id));
    expect(await told()).toEqual({ [gone.id]: [], [company.id]: [] });
  });

  it("is not held up by an address Library would not take", async () => {
    const odd = { id: newId("usr"), email: `a..b-${stamp}@larkmoor`, name: "Odd" };
    await db.insert(s.users).values(odd);
    await own(ruth.id);
    await setDeal({ companyId: company.id, ownerId: odd.id, status: "open" });
    expect((await told())![company.id]).toEqual([ruth.email.toLowerCase()]);
  });

  it("keeps what a Library that is down or too old did not take, one note per company, and says it later", async () => {
    vi.resetModules();
    process.env.LIBRARY_ORIGIN = "https://library.larkmoor.test";
    process.env.LIBRARY_FENNEC_SECRET = "library-pair-0123456789abcdef-0123456789abcdef";
    const { sendAccountPeople } = await import("@/modules/library/send");
    const older = standInDoor("library", process.env.LIBRARY_FENNEC_SECRET, [answers(clientFile, () => refuse("invalid_body", 400))]);
    await own(null);
    await own(cole.id);
    await expect(accounts.flushAccounts(db, (m) => sendAccountPeople(m, older))).rejects.toThrow("400 (invalid_body)");
    expect((await notes()).filter((id) => id === company.id)).toHaveLength(2);
    await accounts.pruneAccountChanges(db);
    expect((await notes()).filter((id) => id === company.id)).toHaveLength(1);
    const said: FennecAccountPeople[] = [];
    const library = standInDoor("library", process.env.LIBRARY_FENNEC_SECRET, [answers(clientFile, (message) => (said.push(message as FennecAccountPeople), { outcome: "taken" }))]);
    await accounts.flushAccounts(db, (m) => sendAccountPeople(m, library));
    expect(said[0]!.accounts.find((a) => a.companyId === company.id)!.people).toContain(cole.email);
    expect(await notes()).toEqual([]);
  });
});
