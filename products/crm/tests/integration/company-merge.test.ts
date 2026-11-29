import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { actionError } from "@codefox/shared/http/action";
import type { DbOrTx } from "@/db/client";
import { newId } from "@/common/ids";
import { normalizeCompanyName } from "@/common/normalize";

/**
 * Merging the duplicates that migration 0067 revealed but could not fix.
 *
 * Between a rename did not rewrite `normalized_name`, so a
 * renamed company stopped being found by the dedup key and the next import of
 * the corrected spelling minted a second row. 0067 repaired the keys; the pairs
 * it exposed still have to be folded together by hand, which is what
 * `mergeCompanies` is for.
 *
 * The assertions that matter are the ones about what must NOT happen: no
 * orphaned records left pointing at a deleted company, and no silent overwrite
 * of the keeper's own fields.
 */
describe("duplicate company merge", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let listDuplicateCompanies: typeof import("@/modules/companies/service").listDuplicateCompanies;
  let mergeCompanies: typeof import("@/modules/companies/service").mergeCompanies;
  let findOrCreateCompany: typeof import("@/modules/contacts/service").findOrCreateCompany;

  let userId: string;
  let keepId: string;
  let loserId: string;
  let contactId: string;
  const stamp = Date.now();
  const keepName = `Northwind Traders ${stamp}`;
  // Same company, spelled with a legal suffix — normalizeCompanyName strips it,
  // so both rows share one key.
  const loserName = `Northwind Traders ${stamp} Ltd`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ listDuplicateCompanies, mergeCompanies } = await import("@/modules/companies/service"));
    ({ findOrCreateCompany } = await import("@/modules/contacts/service"));

    userId = newId("usr");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Merge Admin",
      role: "admin",
    });

    keepId = await db.transaction((tx) => findOrCreateCompany(tx, keepName));
    // findOrCreateCompany would MATCH the first row, which is the whole point of
    // the key — so the duplicate has to be inserted the way the bug made it:
    // directly, with its own row.
    loserId = newId("cmp");
    await db.insert(schema.companies).values({
      id: loserId,
      name: loserName,
      normalizedName: `northwind traders ${stamp}`,
      website: "northwind.example",
    });

    contactId = newId("cnt");
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Nancy",
      lastName: "Davolio",
      companyId: loserId,
      source: "outbound",
    });
  });

  afterAll(async () => {
    await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    await db.delete(schema.companyAliases).where(eq(schema.companyAliases.companyId, keepId));
    await db.delete(schema.companies).where(inArray(schema.companies.id, [keepId, loserId]));
    await db.delete(schema.users).where(eq(schema.users.id, userId));
    await sql.end();
  });

  it("finds the pair, folds it, and leaves nothing pointing at the deleted row", async () => {
    const groups = await listDuplicateCompanies(db);
    const group = groups.find((g) => g.normalizedName === `northwind traders ${stamp}`);
    expect(group).toBeDefined();
    expect(group!.members.map((m) => m.id).sort()).toEqual([keepId, loserId].sort());
    // The counts are what tells an operator which row the work hangs off.
    expect(group!.members.find((m) => m.id === loserId)!.contacts).toBe(1);
    expect(group!.members.find((m) => m.id === keepId)!.contacts).toBe(0);

    const result = await db.transaction((tx) =>
      mergeCompanies(tx, { keepId, mergeIds: [keepId, loserId] }, userId),
    );
    // keepId was passed in mergeIds too (the form submits every row); it must be
    // filtered out rather than deleting the company we are merging into.
    expect(result.merged).toBe(1);

    const [gone] = await db
      .select()
      .from(schema.companies)
      .where(eq(schema.companies.id, loserId));
    expect(gone).toBeUndefined();

    const [contact] = await db
      .select()
      .from(schema.contacts)
      .where(eq(schema.contacts.id, contactId));
    expect(contact!.companyId).toBe(keepId);
  });

  it("re-importing the merged spelling matches the keeper instead of duplicating", async () => {
    const again = await db.transaction((tx) => findOrCreateCompany(tx, loserName));
    expect(again).toBe(keepId);
    // Note WHY this passes: "… Ltd" normalizes to the same key as the keeper,
    // which is what put the two rows in one duplicate group to begin with. No
    // alias is written for that case (an alias equal to the keeper's own key
    // buys nothing) — the next test is the one that exercises the alias path.
    const aliases = await db
      .select()
      .from(schema.companyAliases)
      .where(eq(schema.companyAliases.companyId, keepId));
    expect(aliases).toHaveLength(0);
  });

  /**
   * The screen only ever offers rows that already share a key, but
   * `merge_companies` is an MCP write too, and an agent can hand it two names
   * that normalize differently ("Acme" and "Acme Holdings"). That is the case
   * the alias exists for: without one, the next import of the merged spelling
   * would mint the duplicate straight back.
   */
  it("aliases a merged name that normalizes differently from the keeper", async () => {
    const oddId = newId("cmp");
    await db.insert(schema.companies).values({
      id: oddId,
      name: `Peak Holdings ${stamp}`,
      normalizedName: `peak holdings ${stamp}`,
    });

    await db.transaction((tx) =>
      mergeCompanies(tx, { keepId, mergeIds: [oddId] }, userId),
    );

    const again = await db.transaction((tx) =>
      findOrCreateCompany(tx, `Peak Holdings ${stamp}`),
    );
    expect(again).toBe(keepId);
    const aliases = await db
      .select()
      .from(schema.companyAliases)
      .where(eq(schema.companyAliases.companyId, keepId));
    expect(aliases.map((a) => a.alias)).toEqual([`peak holdings ${stamp}`]);
  });

  it("does not overwrite the keeper's own fields with the duplicate's", async () => {
    const [keeper] = await db
      .select()
      .from(schema.companies)
      .where(eq(schema.companies.id, keepId));
    expect(keeper!.name).toBe(keepName);
    // The loser carried a website and the keeper did not. Merging must not
    // quietly adopt it — picking a winner per field is the operator's call.
    expect(keeper!.website).toBeNull();
  });

  /**
   * A deal that has entered the Pulse handoff stage names the company Pulse
   * provisions its organisation for (`pulse_fennec_company_id`), and
   * deals_pulse_fennec_company_stable_ck will not let the deal's company_id
   * leave it. The repoint ran straight into that and rolled the whole merge
   * back with a database error nobody could act on. It is refused before
   * anything is written now, in a sentence that says which company to keep.
   */
  describe("a deal already in Pulse", () => {
    const brandId = newId("br");
    const pipelineId = newId("pip");
    const stageId = newId("stg");
    const contactIds: string[] = [];
    const companyIds: string[] = [];
    let keepId: string;
    let pulseId: string;
    let quietDealId: string;
    let pulseDealId: string;
    let buildWriteLayer: typeof import("@/mcp/runtime").buildWriteLayer;

    async function company(name: string): Promise<string> {
      const id = newId("cmp");
      await db.insert(schema.companies).values({ id, name, normalizedName: normalizeCompanyName(name) });
      companyIds.push(id);
      return id;
    }

    /** A deal on the company; `inPulse` stamps it the way the handoff does. */
    async function deal(companyId: string, title: string, inPulse: boolean, on: DbOrTx = db): Promise<string> {
      const contactId = newId("cnt");
      await on.insert(schema.contacts).values({ id: contactId, firstName: title, companyId, source: "outbound" });
      contactIds.push(contactId);
      const id = newId("dl");
      await on.insert(schema.deals).values({
        id,
        pipelineId,
        stageId,
        contactId,
        companyId,
        title,
        pulseFennecCompanyId: inPulse ? companyId : null,
      });
      return id;
    }

    const dealRows = (ids: string[]) =>
      db
        .select({
          id: schema.deals.id,
          companyId: schema.deals.companyId,
          pulseFennecCompanyId: schema.deals.pulseFennecCompanyId,
        })
        .from(schema.deals)
        .where(inArray(schema.deals.id, ids))
        .orderBy(schema.deals.title);

    beforeAll(async () => {
      // Loaded here rather than in the test: the MCP runtime is a large module
      // graph, and on a loaded machine its first import alone outran the test's
      // five seconds.
      ({ buildWriteLayer } = await import("@/mcp/runtime"));
      await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Merge Brand" });
      await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Merge" });
      await db
        .insert(schema.pipelineStages)
        .values({ id: stageId, pipelineId, name: "Qualified", slug: "qualified", position: 1 });

      keepId = await company(`Contoso ${stamp}`);
      pulseId = await company(`Contoso ${stamp} Ltd`);
      quietDealId = await deal(keepId, "Contoso support", false);
      pulseDealId = await deal(pulseId, "Contoso rollout", true);
      await db
        .insert(schema.companyAliases)
        .values({ id: newId("cal"), alias: `contoso holdings ${stamp}`, companyId: pulseId });
    });

    afterAll(async () => {
      // Contacts cascade their deals away; the brand takes the pipeline with it.
      await db.delete(schema.contacts).where(inArray(schema.contacts.id, contactIds));
      await db.delete(schema.brands).where(eq(schema.brands.id, brandId));
      await db.delete(schema.companies).where(inArray(schema.companies.id, companyIds));
    });

    it("refuses to merge away the company Pulse holds the deal under, and changes nothing", async () => {
      const sentence =
        `The opportunity “Contoso rollout” entered the Pulse handoff stage under Contoso ${stamp} Ltd, ` +
        `and an opportunity keeps its company from then on. Merge the other way round; keep Contoso ${stamp} Ltd.`;

      const refusal = await db
        .transaction((tx) => mergeCompanies(tx, { keepId, mergeIds: [pulseId] }, userId))
        .catch((err: unknown) => err);
      // What the Company matching form shows. A database error would come back
      // as the fallback, which is what this merge used to produce.
      expect(actionError(refusal, "fallback")).toEqual({ error: sentence });
      // And what an agent gets from merge_companies, whose wrapper scrubs a
      // thrown message down to "Tool merge_companies failed."
      await expect(
        buildWriteLayer({ userId, role: "admin" }).mergeCompanies({ keepId, mergeIds: [pulseId] }),
      ).resolves.toEqual({ ok: false, error: sentence });

      const rows = await db
        .select({ id: schema.companies.id })
        .from(schema.companies)
        .where(inArray(schema.companies.id, [keepId, pulseId]));
      expect(rows).toHaveLength(2);
      expect(await dealRows([quietDealId, pulseDealId])).toEqual([
        { id: pulseDealId, companyId: pulseId, pulseFennecCompanyId: pulseId },
        { id: quietDealId, companyId: keepId, pulseFennecCompanyId: null },
      ]);
      const aliases = await db
        .select({ alias: schema.companyAliases.alias, companyId: schema.companyAliases.companyId })
        .from(schema.companyAliases)
        .where(inArray(schema.companyAliases.companyId, [keepId, pulseId]));
      expect(aliases).toEqual([{ alias: `contoso holdings ${stamp}`, companyId: pulseId }]);
    });

    it("merges the other way round, and the deal keeps its Pulse link", async () => {
      const result = await db.transaction((tx) =>
        mergeCompanies(tx, { keepId: pulseId, mergeIds: [keepId] }, userId),
      );
      expect(result).toEqual({ merged: 1 });
      // The keeper's own deal in Pulse never moves, so it never stands in the
      // way; the other company's deal is repointed like any deal.
      expect(await dealRows([quietDealId, pulseDealId])).toEqual([
        { id: pulseDealId, companyId: pulseId, pulseFennecCompanyId: pulseId },
        { id: quietDealId, companyId: pulseId, pulseFennecCompanyId: null },
      ]);
      const [gone] = await db.select().from(schema.companies).where(eq(schema.companies.id, keepId));
      expect(gone).toBeUndefined();
    });

    it("refuses when companies on both sides have a deal in Pulse", async () => {
      // One name for both, as a rename duplicate usually has, so each is told
      // apart by its id.
      const a = await company(`Fabrikam ${stamp}`);
      const b = await company(`Fabrikam ${stamp}`);
      await deal(a, "Fabrikam audit", true);
      await deal(b, "Fabrikam rollout", true);

      await expect(
        db.transaction((tx) => mergeCompanies(tx, { keepId: a, mergeIds: [b] }, userId)),
      ).rejects.toThrow(
        `Fabrikam ${stamp} (${a}) and Fabrikam ${stamp} (${b}) each have an opportunity that entered ` +
          "the Pulse handoff stage, and an opportunity keeps its company from then on. They cannot be merged.",
      );
      const rows = await db
        .select({ id: schema.companies.id })
        .from(schema.companies)
        .where(inArray(schema.companies.id, [a, b]));
      expect(rows).toHaveLength(2);
    });

    // The merged-away row is locked before the check reads deals, so the merge
    // waits for a deal being created on it and then sees it. Unlocked, the
    // check missed that deal, and the delete's SET NULL left it with no company
    // and a Pulse stamp naming a deleted one.
    it("sees a deal created on the merged-away company while the merge runs", async () => {
      const keep = await company(`Tailspin ${stamp}`);
      const away = await company(`Tailspin ${stamp} Ltd`);
      let inserted!: () => void;
      let commit!: () => void;
      const hasInserted = new Promise<void>((r) => (inserted = r));
      const held = new Promise<void>((r) => (commit = r));
      let dealId = "";
      const create = db.transaction(async (tx) => {
        dealId = await deal(away, "Tailspin rollout", true, tx);
        inserted();
        await held;
      });
      await hasInserted;
      const merge = db.transaction((tx) => mergeCompanies(tx, { keepId: keep, mergeIds: [away] }, userId));
      merge.catch(() => {});
      // Commit only once the merge is queued behind the new deal's lock.
      while ((await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).length === 0) {
        await new Promise((r) => setTimeout(r, 20));
      }
      commit();
      await create;

      await expect(merge).rejects.toThrow(
        `The opportunity “Tailspin rollout” entered the Pulse handoff stage under Tailspin ${stamp} Ltd`,
      );
      expect(await dealRows([dealId])).toEqual([{ id: dealId, companyId: away, pulseFennecCompanyId: away }]);
    });
  });
});
