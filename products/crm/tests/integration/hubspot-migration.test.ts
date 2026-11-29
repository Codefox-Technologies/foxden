import { afterAll, beforeAll, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq, inArray, like } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * The rehearsal behind docs/agents/migrate-from-hubspot.md: a HubSpot-shaped
 * export moved in through the same MCP tools the guide names, in the guide's
 * order. Setup first (a dry run, then the apply), then companies, contacts,
 * deals and notes, each tried as a dry run before it is written, and the whole
 * thing run twice to prove a re-run makes nothing new.
 *
 * It commits (apply_configuration and the imports each have a transaction of
 * their own, which is what is under test), so everything is named by a stamp
 * and removed after.
 */
let db: typeof import("@/db/client").db;
let sql: typeof import("@/db/client").sql;
let s: typeof import("@/db/schema");
let runtime: typeof import("@/mcp/runtime");
let buildServer: typeof import("@/mcp/server").buildServer;
let features: typeof import("@/config/env").features;

const stamp = newId("usr").slice(-8).toLowerCase();
const admin = newId("usr");
const rep = newId("usr");
const repEmail = `rep-${stamp}@example.test`;
const ada = `ada-${stamp}@example.test`;
const grace = `grace-${stamp}@example.test`;
const pipelineSlug = `hs-${stamp}`;
const idKey = `hubspot_id_${stamp}`;

beforeAll(async () => {
  ({ db, sql } = await import("@/db/client"));
  s = await import("@/db/schema");
  runtime = await import("@/mcp/runtime");
  ({ buildServer } = await import("@/mcp/server"));
  ({ features } = await import("@/config/env"));
  await db.insert(s.users).values([
    { id: admin, email: `admin-${stamp}@example.test`, name: `Admin ${stamp}`, role: "admin" },
    { id: rep, email: repEmail, name: `Rep ${stamp}`, role: "member" },
  ]);
});

afterAll(async () => {
  const people = await db.select({ id: s.contacts.id }).from(s.contacts).where(inArray(s.contacts.normalizedEmail, [ada, grace]));
  const ids = people.map((p) => p.id);
  await db.delete(s.activities).where(like(s.activities.body, `%${stamp}%`));
  await db.delete(s.deals).where(like(s.deals.title, `%${stamp}%`));
  if (ids.length) {
    await db.delete(s.analyticsEvents).where(inArray(s.analyticsEvents.contactId, ids));
    await db.delete(s.activities).where(inArray(s.activities.contactId, ids));
    await db.delete(s.contacts).where(inArray(s.contacts.id, ids));
  }
  await db.delete(s.companies).where(like(s.companies.name, `%${stamp}%`));
  await db.delete(s.pipelines).where(eq(s.pipelines.slug, pipelineSlug));
  await db.delete(s.customFieldDefs).where(like(s.customFieldDefs.key, `%${stamp}`));
  await db.delete(s.auditEvents).where(inArray(s.auditEvents.actorUserId, [admin, rep]));
  await db.delete(s.users).where(inArray(s.users.id, [admin, rep]));
  await sql.end({ timeout: 5 });
});

it("moves a HubSpot export in the guide's order: setup, companies, contacts, deals, notes, each dry-run first and safe to run twice", async () => {
  const pulse = features.pulseHandoff;
  features.pulseHandoff = () => false;
  const client = new Client({ name: "hubspot-migration", version: "0.0.0" });
  try {
    const caller = { userId: admin, role: "admin" };
    const server = buildServer(runtime.crm, runtime.buildWriteLayer(caller), caller);
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text?: string }> };
      const text = res.content[0]?.text ?? "";
      if (res.isError) throw new Error(`${name}: ${text}`);
      return JSON.parse(text);
    };
    const count = async (table: "deals" | "contacts" | "companies" | "activities", where: ReturnType<typeof like>) =>
      (await db.select({ id: s[table].id }).from(s[table]).where(where)).length;
    const dealsMade = () => count("deals", like(s.deals.title, `%${stamp}%`));

    // 1. Setup. The agent reads HubSpot's pipeline and writes it as a setup file: a dry run reports, and changes nothing.
    const [brand] = await db.select({ slug: s.brands.slug }).from(s.brands).limit(1);
    const stage = (slug: string, name: string, position: number, flags: { isWon?: boolean; isLost?: boolean } = {}) => ({
      pipeline: pipelineSlug, slug, name, position, isWon: flags.isWon ?? false, isLost: flags.isLost ?? false,
      probability: null, pulseHandoffTrigger: false, role: null, showsOwnName: false, color: null, rottingDays: null, needsCompany: false, active: true,
    });
    const configuration = {
      format: "fennec-setup",
      version: 1,
      pipelines: [{ slug: pipelineSlug, name: `HubSpot Sales ${stamp}`, brand: brand!.slug, position: 99, active: true }],
      stages: [
        stage("qualified", "Qualified", 1),
        stage("discovery", "Discovery", 2),
        stage("proposal", "Proposal", 3),
        stage("closed-won", "Closed won", 4, { isWon: true }),
        stage("closed-lost", "Closed lost", 5, { isLost: true }),
      ],
    };
    const plan = await call("apply_configuration", { configuration });
    expect(plan.changes.filter((c: { kind: string }) => c.kind === "added").length).toBeGreaterThanOrEqual(6);
    expect(await db.select().from(s.pipelines).where(eq(s.pipelines.slug, pipelineSlug))).toEqual([]);
    await call("apply_configuration", { configuration, dryRun: false, confirm: "apply_configuration" });
    expect(await db.select().from(s.pipelines).where(eq(s.pipelines.slug, pipelineSlug))).toHaveLength(1);
    // Applying the same setup again has nothing left to add.
    expect((await call("apply_configuration", { configuration })).changes).toEqual([]);

    // The id HubSpot gave each record travels in a custom field of its own.
    for (const entity of ["company", "contact", "deal"]) {
      await call("create_custom_field", { entity, label: `HubSpot ID ${stamp}`, type: "text", key: idKey });
    }

    // 2. Companies, then contacts: a dry run says what would happen and keeps nothing.
    const companies = `Record ID,Name,Website\n101,Analytical ${stamp},analytical.example\n102,Difference ${stamp},difference.example\n`;
    const companyMap = { "Record ID": `cf:${idKey}` };
    const dryCompanies = await call("import_companies", { csv: companies, mapping: companyMap, dryRun: true });
    expect(dryCompanies).toMatchObject({ dryRun: true, created: 2, refused: [] });
    expect(await count("companies", like(s.companies.name, `%${stamp}%`))).toBe(0);
    expect(await call("import_companies", { csv: companies, mapping: companyMap })).toMatchObject({ created: 2, refused: [] });
    expect(await call("import_companies", { csv: companies, mapping: companyMap })).toMatchObject({ created: 0, merged: 2 });
    expect(await count("companies", like(s.companies.name, `%${stamp}%`))).toBe(2);

    const contacts =
      `Record ID,First Name,Last Name,Email,Company Name\n201,Ada,Lovelace,${ada},Analytical ${stamp}\n202,Grace,Hopper,${grace},Difference ${stamp}\n`;
    const contactMap = { "Record ID": `cf:${idKey}` };
    expect(await call("import_contacts", { csv: contacts, mapping: contactMap, dryRun: true })).toMatchObject({ dryRun: true, created: 2 });
    expect(await count("contacts", inArray(s.contacts.normalizedEmail, [ada, grace]))).toBe(0);
    expect(await call("import_contacts", { csv: contacts, mapping: contactMap })).toMatchObject({ created: 2, refused: [] });
    expect(await call("import_contacts", { csv: contacts, mapping: contactMap })).toMatchObject({ created: 0 });
    expect(await count("contacts", inArray(s.contacts.normalizedEmail, [ada, grace]))).toBe(2);

    // 3. Deals. HubSpot's stage words are not Fennec's: the dry run refuses what it cannot place and names the stages.
    const deals = [
      "Record ID,Deal Name,Pipeline,Deal Stage,Amount,Close Date,Deal owner,Contact,Contact email,Company",
      `301,Rollout ${stamp},HubSpot Sales,Appointment Scheduled,12500.50,2027-01-31,Rep ${stamp},Ada Lovelace,${ada},Analytical ${stamp}`,
      `302,Renewal ${stamp},HubSpot Sales,Closed Won,8000,2026-03-28,${repEmail},Grace Hopper,${grace},Difference ${stamp}`,
      `303,Pilot ${stamp},HubSpot Sales,Closed Lost,500,2026-02-01,${repEmail},Grace Hopper,${grace},Difference ${stamp}`,
    ].join("\n");
    const dealMap = { "Record ID": `cf:${idKey}` };
    const first = await call("import_deals", { csv: deals, mapping: dealMap, dryRun: true, values: { pipeline: { "HubSpot Sales": `HubSpot Sales ${stamp}` } } });
    expect(first.refused.map((r: { name: string }) => r.name)).toEqual([`Rollout ${stamp}`, `Renewal ${stamp}`, `Pilot ${stamp}`].slice(0, first.refused.length));
    expect(first.refused[0].reason).toContain("has no stage called “Appointment Scheduled”: Qualified, Discovery, Proposal, Closed won, Closed lost");

    // Said once, the mapping covers every row; a stage nobody mapped still refuses rather than being made up.
    const values = {
      pipeline: { "HubSpot Sales": `HubSpot Sales ${stamp}` },
      stage: { "Appointment Scheduled": "Discovery", "Closed Won": "Closed won", "Closed Lost": "Closed lost" },
    };
    const dry = await call("import_deals", { csv: deals, mapping: dealMap, values, dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, created: 3, duplicates: [], refused: [] });
    expect(await dealsMade()).toBe(0);
    const written = await call("import_deals", { csv: deals, mapping: dealMap, values });
    expect(written).toMatchObject({ created: 3, duplicates: [], refused: [] });
    const made = await db.select().from(s.deals).where(like(s.deals.title, `%${stamp}%`));
    const byTitle = new Map(made.map((d) => [d.title, d]));
    expect(byTitle.get(`Rollout ${stamp}`)).toMatchObject({ status: "open", ownerId: rep, valueCentimes: 1250050n, expectedClose: "2027-01-31" });
    expect(byTitle.get(`Rollout ${stamp}`)?.customFields).toMatchObject({ [idKey]: "301" });
    expect(byTitle.get(`Renewal ${stamp}`)).toMatchObject({ status: "won" });
    expect(byTitle.get(`Renewal ${stamp}`)?.wonAt?.toISOString().slice(0, 10)).toBe("2026-03-28");
    expect(byTitle.get(`Pilot ${stamp}`)).toMatchObject({ status: "lost" });

    // A re-run finds all three and makes nothing.
    const again = await call("import_deals", { csv: deals, mapping: dealMap, values });
    expect(again).toMatchObject({ created: 0, refused: [] });
    expect(again.duplicates).toHaveLength(3);
    expect(await dealsMade()).toBe(3);

    // 4. Notes, last: they hang on the deal and contact that are now here, each dated its own day.
    const notes = `Date,Note,Associated deal,Contact email\n2026-02-03,Signed off the plan ${stamp}.,Rollout ${stamp},${ada}\n2026-02-04,Asked for a discount ${stamp}.,Renewal ${stamp},${grace}\n`;
    expect(await call("import_notes", { csv: notes, dryRun: true })).toMatchObject({ dryRun: true, created: 2, refused: [] });
    expect(await count("activities", like(s.activities.body, `%${stamp}%`))).toBe(0);
    expect(await call("import_notes", { csv: notes })).toMatchObject({ created: 2, refused: [] });
    const rerun = await call("import_notes", { csv: notes });
    expect(rerun).toMatchObject({ created: 0 });
    expect(rerun.duplicates).toHaveLength(2);
    expect(await count("activities", like(s.activities.body, `%${stamp}%`))).toBe(2);
  } finally {
    await client.close();
    features.pulseHandoff = pulse;
  }
});
