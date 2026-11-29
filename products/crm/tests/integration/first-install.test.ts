import { execFile, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { newId } from "@/common/ids";
import { NON_PROVISIONABLE_DOMAINS } from "@codefox/shared/tenancy";
import { NOTHING_TO_DO, PUBLIC_MAIL_DOMAINS, automaticSettings, bootstrapFirstInstall } from "../../scripts/bootstrap.mjs";
import { ownerUrl } from "./owner";

// The owner the sign-in cases expect. env() reads it once, and nothing in this
// file has read it yet.
process.env.SEED_OWNER_EMAIL = "Owner@Globex.test";

/**
 * A fresh install sets itself up (FNC-95).
 *
 * Until now a new database got the migrations and nothing else: no brand, no
 * pipeline, so no lead could be made, and nobody who signed in was an admin.
 * What has to be proved is the deploy's own path: the migrate one-shot's argv,
 * with the one-shot's environment (no APP_SECRET), against a database nobody
 * has set up, then again against one somebody has. That is what each spawn
 * here is, so a bootstrap that reached for app code would fail here first.
 *
 * The fresh database is created and dropped by this file. Its name extends the
 * suite's, so it still reads as a test database to the guards.
 */
describe("first install", () => {
  const CRM = fileURLToPath(new URL("../..", import.meta.url));
  const run = promisify(execFile);
  // The owner's: the fresh database is made, migrated and dropped as the
  // compose migrate one-shot would (tests/integration/owner.ts).
  const suiteUrl = ownerUrl();
  const freshName = `${new URL(suiteUrl).pathname.slice(1)}_bootstrap`;
  const freshUrl = Object.assign(new URL(suiteUrl), { pathname: `/${freshName}` }).toString();

  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let freshSql: postgres.Sql;
  let fresh: typeof db;
  let firstOutput: string;

  /**
   * `node scripts/db-migrate.mjs --bootstrap`, with only what the compose
   * one-shot has: the image's NODE_ENV and the two values compose passes.
   */
  async function firstStart(url: string): Promise<string> {
    const { stdout } = await run("node", ["scripts/db-migrate.mjs", "--bootstrap"], {
      cwd: CRM,
      env: { PATH: process.env.PATH, NODE_ENV: "production", DATABASE_URL: url, SEED_ORG_NAME: "Globex Labs" },
    });
    return stdout;
  }

  /**
   * `node scripts/break-glass-session.mjs <address>` on the fresh database, with
   * what the app container hands it: the image's NODE_ENV, compose's
   * DATABASE_URL, and APP_SECRET and SEED_OWNER_EMAIL from .env.
   */
  function breakGlass(address: string, owner = process.env.SEED_OWNER_EMAIL) {
    return spawnSync(process.execPath, ["scripts/break-glass-session.mjs", address], {
      cwd: CRM,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        DATABASE_URL: freshUrl,
        APP_SECRET: process.env.APP_SECRET,
        SEED_OWNER_EMAIL: owner,
      },
    });
  }

  async function counts(client: postgres.Sql): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const table of ["brands", "pipelines", "pipeline_stages", "email_templates", "automation_rules", "app_settings", "users"]) {
      out[table] = (await client`SELECT count(*)::int AS n FROM ${client(table)}`)[0]!.n;
    }
    return out;
  }

  // CREATE/DROP DATABASE on a short-lived client that swallows notices, so the
  // first drop's "does not exist, skipping" does not land in the test output.
  async function onSuiteServer(...statements: string[]): Promise<void> {
    const admin = postgres(suiteUrl, { max: 1, onnotice: () => {} });
    try {
      for (const statement of statements) await admin.unsafe(statement);
    } finally {
      await admin.end({ timeout: 5 });
    }
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    await onSuiteServer(`DROP DATABASE IF EXISTS "${freshName}" WITH (FORCE)`, `CREATE DATABASE "${freshName}"`);
    freshSql = postgres(freshUrl, { max: 2, onnotice: () => {} });
    fresh = drizzle(freshSql, { schema }) as unknown as typeof db;
    // Every migration runs here, on an empty database.
    firstOutput = await firstStart(freshUrl);
  }, 180_000);

  afterAll(async () => {
    await freshSql?.end({ timeout: 5 });
    await onSuiteServer(`DROP DATABASE IF EXISTS "${freshName}" WITH (FORCE)`);
    await sql.end({ timeout: 5 });
  }, 60_000);

  it("sets an empty database up on the deploy's own command, with no APP_SECRET", async () => {
    expect(firstOutput).toContain("+ organisation Globex Labs");

    const brands = await fresh.select().from(schema.brands);
    expect(brands).toEqual([
      expect.objectContaining({ name: "Globex Labs", slug: "globex-labs", fromEmail: null, fromName: null }),
    ]);
    const pipelines = await fresh.select().from(schema.pipelines);
    expect(pipelines.map((p) => [p.slug, p.name, p.brandId])).toEqual([["sales", "Sales", brands[0]!.id]]);
    const stages = await fresh.select().from(schema.pipelineStages).orderBy(schema.pipelineStages.position);
    expect(stages.map((s) => [s.slug, s.name, s.probability, s.isWon, s.isLost, s.pulseHandoffTrigger])).toEqual([
      ["qualified-opportunity", "Qualified", 30, false, false, false],
      ["proposal-commercials", "Proposal", 60, false, false, false],
      ["negotiation-decision", "Negotiation", 80, false, false, false],
      ["closed-won", "Won", 100, true, false, false],
      ["closed-lost", "Lost", 0, false, true, false],
    ]);
    expect(firstOutput).toContain("+ agreements NDA and SOW, drafted by stage role");
    expect(await fresh.select().from(schema.emailTemplates)).toEqual([
      expect.objectContaining({ brandId: brands[0]!.id, slug: "discovery-rebook", language: "en", isActive: true }),
    ]);
    expect(
      await fresh.select().from(schema.automationRules).where(eq(schema.automationRules.trigger, "task_overdue")),
    ).toEqual([
      expect.objectContaining({
        name: "SLA first-response overdue → notify managers",
        brandId: null,
        enabled: true,
        conditions: { slaKind: "first_response" },
        actions: [{ type: "notify", message: "SLA breach: first response overdue", audience: "admins" }],
      }),
    ]);
    // 0084's kickoff rule, under a plain name on a new instance (smoke test).
    expect(await freshSql`SELECT name FROM automation_rules WHERE id = 'rul_won_kickoff_task'`).toEqual([
      { name: "Kickoff task when won" },
    ]);
    expect(
      await freshSql`SELECT jsonb_typeof(conditions) AS c, jsonb_typeof(actions) AS a FROM automation_rules WHERE trigger = 'task_overdue'`,
    ).toEqual([{ c: "object", a: "array" }]);
    // Migration 0214 keeps an existing instance's old portal word; a new one reads the neutral defaults.
    expect(await freshSql`SELECT value FROM app_settings WHERE key = 'portal_step_words'`).toEqual([]);
    // …and on an instance already running with the old meeting-held word, it writes the portal's.
    const migration = readFileSync(`${CRM}/src/db/migrations/0214_portal_step_words.sql`, "utf8");
    await freshSql.begin(async (tx) => {
      await tx`UPDATE option_list_items SET label = 'Discovery sat' WHERE list = 'lead_stage' AND key = 'discovery_completed'`;
      await tx.unsafe(migration);
      expect(await tx`SELECT value FROM app_settings WHERE key = 'portal_step_words'`).toEqual([{ value: "discovery_held=Discovery held" }]);
      await tx`UPDATE option_list_items SET label = 'Meeting held' WHERE list = 'lead_stage' AND key = 'discovery_completed'`;
      await tx`DELETE FROM app_settings WHERE key = 'portal_step_words'`;
    });
    // The first admin is made at sign-in, not here.
    expect(await fresh.select().from(schema.users)).toEqual([]);

    const { defaultPipeline } = await import("@/modules/pipelines/service");
    expect((await defaultPipeline(fresh))?.slug).toBe("sales");
  });

  it("does not hand a new instance Codefox's names or market lists", async () => {
    const rows = [
      ...(await fresh.select().from(schema.brands)),
      ...(await fresh.select().from(schema.pipelines)),
      ...(await fresh.select().from(schema.pipelineStages)),
      ...(await fresh.select().from(schema.emailTemplates)),
      ...(await fresh.select().from(schema.automationRules)),
    ];
    expect(JSON.stringify(rows)).not.toMatch(/codefox|founder|prototype/i);

    const { getSettings } = await import("@/modules/settings/registry");
    const settings = await getSettings(fresh);
    expect(settings.leadSources).toEqual(["website", "referral", "linkedin", "event", "outbound", "other"]);
    expect([settings.currencies, settings.defaultCurrency]).toEqual([["USD"], "USD"]);
    // The fallbacks are empty: no commission pool on any deal card and no contract
    // condition printed to partners on the portal.
    expect([settings.partnerCommissionPoolPct, settings.partnerTermsNote]).toEqual([0, ""]);
    // The lead stages in neutral words (Decision 2): the keys stay, Codefox's "Discovery" does not.
    const { leadStages } = await import("@/modules/settings/option-lists");
    expect((await leadStages(fresh)).map((st) => st.label)).toEqual([
      "New", "Attempted", "Contacted", "Meeting booked", "Meeting held", "Converted", "Nurture", "Disqualified",
    ]);
    // The reply task and the pop-up for the people who asked, not a typed-in list, and partnership leads to admins (Corwin).
    expect([settings.replyTaskSources, settings.newLeadAlertSources, settings.partnerLeadAlerts]).toEqual([["website", "referral"], ["website", "referral"], "admins"]);
    // An option the message catalogue has no label for (outbound) reads as a word in every dropdown.
    const { humanizeOption } = await import("@/modules/leads/constants");
    expect(["event", "outbound", "other"].map(humanizeOption)).toEqual(["Event", "Outbound", "Other"]);
  });

  // Corwin, (Decisions 4, 6, 7 and 10): nothing a fresh install reads is one company's.
  it("holds no Codefox value in its settings, fallbacks, lists or modules", async () => {
    const FORBIDDEN = /codefox|founder|dubai|aed|zar|bastian|anselm/i;
    const { getSettings, listSettings } = await import("@/modules/settings/registry");
    const { listPicklists } = await import("@/modules/settings/picklists");
    const { optionLists } = await import("@/modules/settings/option-lists");

    // Every workspace key, as this instance reads it and as the code falls back to it.
    const settings = (await listSettings(fresh)).filter((row) => row.source === "workspace");
    for (const row of settings) {
      expect(JSON.stringify([row.value, row.default]), row.key).not.toMatch(FORBIDDEN);
    }
    // Every picklist and every ordered list a picker offers.
    const picklists = await listPicklists(fresh);
    const lists = await optionLists(fresh);
    const offered = Object.values(lists).flatMap((items) => items.filter((i) => i.active));
    expect(JSON.stringify({ picklists, offered })).not.toMatch(FORBIDDEN);

    // No commission rate until somebody sets one: the card is empty.
    expect((await getSettings(fresh)).expectedCommissionPct).toBeNull();
    // Reports shows every one of its detailed lists (REP-11).
    expect((await getSettings(fresh)).reportTabsOff).toEqual([]);
    // The lead-source fallback names no vendor, and company size is plain headcount.
    expect(settings.find((r) => r.key === "lead_sources")?.default).toEqual(["website", "referral", "linkedin", "event", "outbound", "other"]);
    expect(picklists.find((p) => p.list === "company_size")?.options.map((o) => o.label)).toEqual([
      "1-10", "11-50", "51-200", "201-500", "501-1,000", "1,001+",
    ]);
    // One team's process is archived, still there for an admin to bring back.
    const archived = (list: keyof typeof lists) => lists[list].filter((i) => !i.active).map((i) => i.key).sort();
    expect(archived("call_outcome")).toEqual(["no_next_step_ghosted"]);
    expect(archived("disqualify_reason")).toEqual(["no_decision_access", "no_show_twice", "no_urgency"]);
    // The example a new install copies starts with prospecting, one team's ideal customer, off.
    expect(/^DISABLED_MODULES=(.*)$/m.exec(readFileSync(`${CRM}/.env.example`, "utf8"))?.[1]).toBe("acquisition");
  });

  // The words are the same; the name is not (smoke test): a plumber
  // read Codefox's "Rebook the discovery" in Settings → Templates.
  it("carries the same rebook template as Codefox's seed, the other copy, under a neutral name", async () => {
    const [ours] = await fresh.select().from(schema.emailTemplates);
    expect(ours!.name).toBe("Rebook the meeting");
    const [seeded] = await db
      .select({ subject: schema.emailTemplates.subject, bodyHtml: schema.emailTemplates.bodyHtml })
      .from(schema.emailTemplates)
      .innerJoin(schema.brands, eq(schema.brands.id, schema.emailTemplates.brandId))
      .where(and(eq(schema.brands.slug, "codefox"), eq(schema.emailTemplates.slug, "discovery-rebook")));
    expect(seeded, "the suite database is seeded by scripts/seed.ts").toBeTruthy();
    expect({ subject: ours!.subject, bodyHtml: ours!.bodyHtml }).toEqual(seeded);
  });

  it("starts again without writing anything", async () => {
    const before = await counts(freshSql);
    const out = await firstStart(freshUrl);
    expect(out).toContain("Database is up to date.");
    expect(out.trim().split("\n").at(-1)).toBe(NOTHING_TO_DO);
    expect(await counts(freshSql)).toEqual(before);
  }, 60_000);

  it("leaves an instance Codefox's seed set up (production's shape) alone", async () => {
    expect(await db.select().from(schema.brands).where(eq(schema.brands.slug, "codefox"))).toHaveLength(1);
    const before = await counts(sql);
    const out = await firstStart(suiteUrl);
    expect(out.trim().split("\n").at(-1)).toBe(NOTHING_TO_DO);
    expect(await counts(sql)).toEqual(before);
    // The kickoff rule's name is the admin's there: the first start never renames it.
    expect(await sql`SELECT name FROM automation_rules WHERE id = 'rul_won_kickoff_task'`).toEqual([
      { name: "Kickoff: a task for delivery when an opportunity is won" },
    ]);
  }, 60_000);

  // The automatic defaults (product owner): a new instance works with the rest of the suite by itself,
  // as its own stored settings, and an instance that exists reads what it always read.
  describe("the automatic defaults", () => {
    const LIBRARY = { LIBRARY_FENNEC_SECRET: "library-fennec-secret-0123456789abcdef", LIBRARY_ORIGIN: "https://library.globex.test", ALLOWED_EMAIL_DOMAINS: "globex.test" };
    const stored = async (client: postgres.Sql) =>
      Object.fromEntries(
        (await client`SELECT key, value FROM app_settings WHERE key IN ('calendar_lead_status', 'calendar_lead_status_from', 'client_documents_in', 'file_documents_in_library')`).map(
          (r) => [r.key, r.value],
        ),
      );

    it("a new instance lets meetings move a lead's stage from its first start, and keeps its documents here while Vulpes is not connected", async () => {
      const { getSettings } = await import("@/modules/settings/registry");
      const settings = await getSettings(fresh);
      expect(settings.calendarLeadStatus).toBe(true);
      // The floor a manager's switch stamps: nothing from before the first start can move a lead.
      const from = new Date(settings.calendarLeadStatusFrom).getTime();
      expect(Date.now() - from).toBeGreaterThanOrEqual(0);
      expect(Date.now() - from).toBeLessThan(15 * 60_000);
      // No Library on this box (the one-shot's environment names none): nothing is chosen and nothing is sent.
      expect([settings.clientDocumentsIn, settings.fileDocumentsInLibrary]).toEqual(["fennec", false]);
      expect(Object.keys(await stored(freshSql)).sort()).toEqual(["calendar_lead_status", "calendar_lead_status_from"]);
      expect(firstOutput).toContain("- client documents stay here: Vulpes Library is not connected");
    });

    it("chooses Vulpes for client documents only where the pair, Library's address and a sign-in domain are all there", () => {
      const now = new Date("2026-11-17T09:00:00.000Z");
      const calendar = [["calendar_lead_status", "true"], ["calendar_lead_status_from", "2026-11-17T09:00:00.000Z"]];
      expect(automaticSettings(LIBRARY, now)).toEqual({
        library: true,
        rows: [...calendar, ["client_documents_in", "library"], ["file_documents_in_library", "true"]],
      });
      // Each one missing leaves documents here: the choice would be refused on Settings too (`libraryPairIssue`).
      for (const missing of Object.keys(LIBRARY)) {
        expect(automaticSettings({ ...LIBRARY, [missing]: " " }, now), missing).toEqual({ library: false, rows: calendar });
      }
      expect(automaticSettings({ ...LIBRARY, ALLOWED_EMAIL_DOMAINS: "gmail.com, @Globex.test" }, now).library).toBe(true);
      expect(automaticSettings({ ...LIBRARY, ALLOWED_EMAIL_DOMAINS: "gmail.com" }, now).library).toBe(false);
      // The plain-JavaScript copy of the domains a sign-in domain may not be is the app's.
      expect(PUBLIC_MAIL_DOMAINS).toEqual([...NON_PROVISIONABLE_DOMAINS]);
    });

    it("writes the Vulpes choice as the instance's own rows, which the registry reads back", async () => {
      // The rows a paired first start writes, on the fresh database, in a transaction that is rolled back.
      const { getSettings } = await import("@/modules/settings/registry");
      await fresh
        .transaction(async (tx) => {
          for (const [key, value] of automaticSettings(LIBRARY).rows) {
            await tx.insert(schema.appSettings).values({ key, value }).onConflictDoUpdate({ target: schema.appSettings.key, set: { value } });
          }
          const settings = await getSettings(tx);
          expect([settings.clientDocumentsIn, settings.fileDocumentsInLibrary, settings.calendarLeadStatus]).toEqual(["library", true, true]);
          throw new Error("rolled back");
        })
        .catch((err: Error) => expect(err.message).toBe("rolled back"));
    });

    it("an instance from before reads as it always did, on a box with Vulpes connected too", async () => {
      const { getSettings, listSettings } = await import("@/modules/settings/registry");
      const read = async () => {
        const s = await getSettings(db);
        return [s.calendarLeadStatus, s.calendarLeadStatusFrom, s.clientDocumentsIn, s.fileDocumentsInLibrary];
      };
      const before = { read: await read(), rows: await stored(sql), counts: await counts(sql) };
      // The suite's database is production's shape: nobody chose any of these there.
      expect(before).toMatchObject({ read: [false, "", "fennec", false], rows: {} });

      const { stdout } = await run("node", ["scripts/db-migrate.mjs", "--bootstrap"], {
        cwd: CRM,
        env: { PATH: process.env.PATH, NODE_ENV: "production", DATABASE_URL: suiteUrl, SEED_ORG_NAME: "Globex Labs", ...LIBRARY },
      });
      expect(stdout.trim().split("\n").at(-1)).toBe(NOTHING_TO_DO);
      expect({ read: await read(), rows: await stored(sql), counts: await counts(sql) }).toEqual(before);

      // What a reader answers where nobody chose is what it always was.
      const defaults = Object.fromEntries((await listSettings(db)).map((row) => [row.key, row.default]));
      expect([defaults.calendar_lead_status, defaults.client_documents_in, defaults.file_documents_in_library]).toEqual([false, "fennec", false]);
    }, 60_000);
  });

  // Before anything below adds a user: these two need an instance with nobody
  // in it, and leave it that way.
  it("lets break-glass make SEED_OWNER_EMAIL the manager while nobody can sign in", { timeout: 60_000 }, async () => {
    const run = breakGlass("OWNER@globex.test");
    try {
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("Session issued for owner@globex.test (admin)");
      const rows = await fresh.select().from(schema.users);
      expect(rows.map((u) => [u.email, u.name, u.role, u.kind])).toEqual([["owner@globex.test", "owner", "admin", "person"]]);
      const owner = rows[0]!;
      expect(
        await fresh
          .select({ actor: schema.auditEvents.actorUserId, action: schema.auditEvents.action, after: schema.auditEvents.after })
          .from(schema.auditEvents)
          .where(eq(schema.auditEvents.entityId, owner.id)),
      ).toEqual([
        {
          actor: owner.id,
          action: "user.provisioned",
          after: { email: "owner@globex.test", role: "admin", via: "break_glass", invited: false, firstOwner: true },
        },
      ]);
      // A JSON object in the column, not a string holding one (smoke test): Drizzle
      // parses either back, so only SQL that reads the column can tell.
      expect(await freshSql`SELECT jsonb_typeof(after) AS t FROM audit_events WHERE entity_id = ${owner.id}`).toEqual([{ t: "object" }]);
      // The printed cookie is a live session, and it is the admin's.
      const { validateSession } = await import("@/modules/auth/service");
      const token = /value: (\S+)/.exec(run.stdout)?.[1] ?? "";
      expect(await validateSession(fresh, token)).toEqual({
        id: owner.id,
        email: "owner@globex.test",
        name: "owner",
        role: "admin",
        // A manager's flag rides on the session (PLAT-07); nobody starts with it.
        seesTeam: false,
      });
      // The script holds the lock as a literal; it has to be the one sign-in takes.
      const { MEMBERSHIP_LOCK_KEY } = await import("@/modules/auth/members");
      expect(readFileSync(`${CRM}/scripts/break-glass-session.mjs`, "utf8")).toContain(
        `pg_advisory_xact_lock(${MEMBERSHIP_LOCK_KEY})`,
      );
    } finally {
      await fresh.delete(schema.users);
    }
  });

  it("lets break-glass make nobody else the manager", { timeout: 60_000 }, async () => {
    const emails = async () => (await fresh.select().from(schema.users)).map((u) => u.email);
    try {
      // Any other address is refused as it always was, even with no admin at all.
      let run = breakGlass("someone@globex.test");
      expect([run.status, run.stderr]).toEqual([1, expect.stringContaining("No user with email someone@globex.test.")]);
      // SEED_OWNER_EMAIL names nobody unless it is an address, as env() reads it.
      run = breakGlass("owner@", "owner@");
      expect(run.status).toBe(1);
      expect(await emails()).toEqual([]);

      // Once somebody active is an admin, the owner's address is an ordinary one.
      await fresh.insert(schema.users).values({ id: newId("usr"), email: "boss@globex.test", name: "Boss", role: "admin" });
      run = breakGlass("owner@globex.test");
      expect([run.status, run.stderr]).toEqual([1, expect.stringContaining("No user with email owner@globex.test.")]);
      expect(await emails()).toEqual(["boss@globex.test"]);
      await fresh.delete(schema.users);

      // An agent's row at the owner's address is never made the admin. (Break-glass
      // still signs that row in as itself, as it always has: it never checks kind.)
      const agentId = newId("usr");
      await fresh
        .insert(schema.users)
        .values({ id: agentId, email: "owner@globex.test", name: "Agent", role: "member", kind: "agent" });
      breakGlass("owner@globex.test");
      const rows = await fresh.select().from(schema.users);
      expect(rows.map((u) => [u.id, u.role, u.kind])).toEqual([[agentId, "member", "agent"]]);
      expect(await fresh.select().from(schema.auditEvents).where(eq(schema.auditEvents.entityId, agentId))).toEqual([]);
    } finally {
      await fresh.delete(schema.users);
    }
  });

  it("takes a lead to a deal on Sales at Qualified with the real services", async () => {
    const { createInboundLead, advanceLeadStatus, qualifyLead } = await import("@/modules/leads/service");
    const { defaultPipeline } = await import("@/modules/pipelines/service");
    const repId = newId("usr");
    await fresh.insert(schema.users).values({ id: repId, email: "rep@globex.test", name: "Rep", role: "member" });
    const pipeline = (await defaultPipeline(fresh))!;

    const cap = await fresh.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Thandi",
        lastName: "Mokoena",
        email: "thandi@client.test",
        companyName: "Client Co",
        brandId: pipeline.brandId,
        source: "manual",
        actorUserId: repId,
        ownerId: repId,
      }),
    );
    for (const to of ["contacted", "discovery_booked", "discovery_completed"] as const) {
      await fresh.transaction((tx) => advanceLeadStatus(tx, { leadId: cap.leadId, to, actorUserId: repId }));
    }
    const dealId = await fresh.transaction((tx) =>
      qualifyLead(tx, {
        leadId: cap.leadId,
        deal: { title: "Client Co — first order", pipelineId: pipeline.id, contactId: "", currency: "USD" },
        companyName: "Client Co",
        actorUserId: repId,
      }),
    );

    const [deal] = await fresh.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    const [stage] = await fresh.select().from(schema.pipelineStages).where(eq(schema.pipelineStages.id, deal!.stageId));
    expect([deal!.pipelineId, stage!.slug, deal!.status, deal!.currency]).toEqual([
      pipeline.id,
      "qualified-opportunity",
      "open",
      "USD",
    ]);
    const [lead] = await fresh.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId));
    expect([lead!.status, lead!.qualifiedDealId]).toEqual(["converted", dealId]);
  });

  // The fresh-install test: no agreement was ever drafted, since
  // a new instance had no kinds, and a pipeline made later matched no rule.
  it("gives a new instance its NDA and SOW, drafted by stage role on any pipeline", async () => {
    const { createPipeline, defaultPipeline } = await import("@/modules/pipelines/service");
    const { pipelinePaperKinds } = await import("@/modules/paper/kinds");
    const { evaluateRules } = await import("@/modules/automations/service");
    const sales = (await defaultPipeline(fresh))!;
    const kinds = async (id: string) => (await pipelinePaperKinds(fresh, id)).map((k) => [k.key, k.label, k.closesDeal]);
    expect(await kinds(sales.id)).toEqual([
      ["nda", "NDA", false],
      ["sow", "SOW", true],
    ]);
    expect(
      await freshSql`SELECT id, conditions FROM automation_rules WHERE id LIKE 'rul_paper_%' ORDER BY id`,
    ).toEqual([
      { id: "rul_paper_nda_at_qualified", conditions: { stageRole: "qualified" } },
      { id: "rul_paper_nda_moved_to_qualified", conditions: { toStageRole: "qualified" } },
      { id: "rul_paper_sow_at_proposal", conditions: { stageRole: "proposal" } },
      { id: "rul_paper_sow_moved_to_proposal", conditions: { toStageRole: "proposal" } },
    ]);

    const actorId = newId("usr");
    await fresh.insert(schema.users).values({ id: actorId, email: "pipelines@globex.test", name: "Pipelines", role: "member" });
    const second = await fresh.transaction((tx) => createPipeline(tx, { name: "Partners" }, actorId));
    expect(await kinds(second.id)).toEqual(await kinds(sales.id));
    // The NDA rule matches the new pipeline's qualified stage, whose slug no shipped rule names.
    const opened = (stageRole: string) =>
      fresh.transaction((tx) => evaluateRules(tx, { trigger: "deal_created", pipelineSlug: second.slug, stageSlug: "qualification", stageRole }));
    expect((await opened("qualified")) - (await opened("negotiation"))).toBe(1);
  });

  // The outside-company rehearsal added "Samples sent" and it landed after
  // Negotiation, for good: a pipeline could only be renamed and appended to.
  it("lets a new instance put its stages in its own order and trim them to three open ones", async () => {
    const { addStage, moveStage, removeStage } = await import("@/modules/pipelines/service");
    const actorId = newId("usr");
    await fresh.insert(schema.users).values({ id: actorId, email: "stages@globex.test", name: "Stages", role: "member" });
    const [sales] = await fresh.select().from(schema.pipelines).where(eq(schema.pipelines.slug, "sales"));

    await fresh.transaction((tx) =>
      addStage(tx, sales!.id, { name: "Samples sent", slug: "samples-sent", isWon: false, isLost: false }),
    );
    await fresh.transaction((tx) =>
      moveStage(tx, { pipeline: "sales", stageSlug: "samples-sent", direction: "up" }, actorId),
    );
    // No shipped rule names Negotiation and nothing has been in it.
    await fresh.transaction((tx) => removeStage(tx, { pipeline: "sales", stageSlug: "negotiation-decision" }, actorId));

    const stages = await fresh
      .select()
      .from(schema.pipelineStages)
      .where(eq(schema.pipelineStages.pipelineId, sales!.id))
      .orderBy(schema.pipelineStages.position);
    expect(stages.map((s) => [s.position, s.slug])).toEqual([
      [0, "qualified-opportunity"],
      [1, "proposal-commercials"],
      [2, "samples-sent"],
      [3, "closed-won"],
      [4, "closed-lost"],
    ]);
    // Proposal is what the shipped paper and signature rules key on, so it stays.
    await expect(
      fresh.transaction((tx) => removeStage(tx, { pipeline: "sales", stageSlug: "proposal-commercials" }, actorId)),
    ).rejects.toThrow(/^The automation rule “.+” names Proposal\. Point the rule at another stage or delete it first\.$/);
  });

  it("never promotes or signs in an agent's row at SEED_OWNER_EMAIL, even with no admin", async () => {
    // Codefox Admin provisions the company's agent at an address it chooses. At
    // the owner's, the rule that makes a fresh install's first admin must
    // neither promote it nor hand anybody its session.
    const { findOrCreateSsoUser } = await import("@/modules/auth/service");
    const agentId = newId("usr");
    await fresh
      .insert(schema.users)
      .values({ id: agentId, email: "owner@globex.test", name: "Agent", role: "member", kind: "agent" });
    try {
      expect(await fresh.select().from(schema.users).where(eq(schema.users.role, "admin"))).toEqual([]);
      expect(await findOrCreateSsoUser(fresh, { email: "Owner@Globex.test", name: null })).toBeNull();
      const [row] = await fresh.select().from(schema.users).where(eq(schema.users.id, agentId));
      expect([row!.role, row!.kind]).toEqual(["member", "agent"]);
      expect(await fresh.select().from(schema.auditEvents).where(eq(schema.auditEvents.entityId, agentId))).toEqual([]);
    } finally {
      await fresh.delete(schema.users).where(eq(schema.users.id, agentId));
    }
  });

  it("makes one manager of the owner's first sign-ins at once (the shared first-owner rule, under the membership lock)", async () => {
    const { findOrCreateSsoUser } = await import("@/modules/auth/service");
    const results = await Promise.all(
      ["owner@globex.test", "Owner@Globex.test", " owner@globex.test"].map((email) => findOrCreateSsoUser(fresh, { email, name: null })),
    );
    try {
      expect(new Set(results.map((u) => u?.id)).size).toBe(1);
      expect(results.map((u) => u?.role)).toEqual(["admin", "admin", "admin"]);
      const owners = await fresh.select().from(schema.users).where(eq(schema.users.email, "owner@globex.test"));
      expect(owners.map((u) => u.role)).toEqual(["admin"]);
    } finally {
      // The case below starts from an instance nobody administers.
      await fresh.delete(schema.users).where(eq(schema.users.email, "owner@globex.test"));
    }
  });

  it("makes SEED_OWNER_EMAIL the manager at sign-in, only while nobody active is one", async () => {
    const { findOrCreateSsoUser } = await import("@/modules/auth/service");
    const signIn = (email: string) => findOrCreateSsoUser(fresh, { email, name: null });
    const audit = async (userId: string, action: string) =>
      (
        await fresh
          .select({ after: schema.auditEvents.after })
          .from(schema.auditEvents)
          .where(and(eq(schema.auditEvents.entityId, userId), eq(schema.auditEvents.action, action)))
      ).map((r) => r.after);

    // Anybody else is a member, even with no admin at all.
    expect((await signIn("someone@globex.test"))?.role).toBe("member");

    // The owner's first sign-in creates them as the admin, and the audit says why.
    const owner = (await signIn(" OWNER@globex.test"))!;
    expect(owner.role).toBe("admin");
    expect(await audit(owner.id, "user.provisioned")).toEqual([
      expect.objectContaining({ role: "admin", firstOwner: true }),
    ]);

    // With an admin, the address is an ordinary one: demoted, it stays a member.
    const bossId = newId("usr");
    await fresh.insert(schema.users).values({ id: bossId, email: "boss@globex.test", name: "Boss", role: "admin" });
    await fresh.update(schema.users).set({ role: "member" }).where(eq(schema.users.id, owner.id));
    expect((await signIn("owner@globex.test"))?.role).toBe("member");

    // A switched-off admin administers nothing, so the owner, a member, is promoted.
    await fresh.update(schema.users).set({ disabledAt: new Date() }).where(eq(schema.users.id, bossId));
    expect((await signIn("owner@globex.test"))?.role).toBe("admin");
    const [stored] = await fresh.select().from(schema.users).where(eq(schema.users.id, owner.id));
    expect(stored!.role).toBe("admin");
    expect(await audit(owner.id, "user.role_changed")).toEqual([
      { role: "admin", via: "google_sso", firstOwner: true },
    ]);

    // Switching the owner off survives their signing in again.
    await fresh.update(schema.users).set({ disabledAt: new Date() }).where(eq(schema.users.id, owner.id));
    expect(await signIn("owner@globex.test")).toBeNull();
  });

  it("is what the deploy's migrate service runs", () => {
    const compose = readFileSync(`${CRM}/docker-compose.deploy.yml`, "utf8");
    expect(compose).toContain('command: ["node", "scripts/db-migrate.mjs", "--bootstrap"]');
    expect(compose).toContain("SEED_ORG_NAME: ${SEED_ORG_NAME:-}");
  });

  it("never fails the start of an instance that is set up, and never hides a failure on an empty one", async () => {
    // A client that answers every query with `rows`, and fails where it is told to.
    const client = (rows: unknown[], failOn: "commit" | "insert") =>
      ({
        begin: async (fn: (tx: unknown) => Promise<unknown>) => {
          const result = await fn(async (strings: TemplateStringsArray) => {
            if (failOn === "insert" && strings[0]!.includes("INSERT")) throw new Error("insert refused");
            return rows;
          });
          if (failOn === "commit") throw new Error("connection reset");
          return result;
        },
      }) as unknown as postgres.Sql;

    await expect(bootstrapFirstInstall(client([{ "?column?": 1 }], "commit"), {})).resolves.toEqual([
      "! first-start check skipped: connection reset",
    ]);
    await expect(bootstrapFirstInstall(client([], "insert"), {})).rejects.toThrow("insert refused");
  });
});
