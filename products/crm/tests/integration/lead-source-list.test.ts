import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

// A rep's session, and the Next.js calls a server action makes on its way out.
const session = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: session.id, role: "admin" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<Record<string, unknown>>()), redirect: () => {} }));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const { default: messages } = await import("../../messages/en.json");
  return {
    getTranslations: async (namespace: string) => createTranslator({ locale: "en", messages, namespace: namespace as never }),
  };
});

/**
 * Bastian's PRD, section 6: lead source becomes a fixed list, so the
 * source filter means something. Once the workspace has saved its list, every
 * way of writing a lead refuses a value not on it (the New Lead form, a CSV
 * import and MCP), while the lead Fennec takes in by itself (LinkedIn capture,
 * the website webhook) arrives with no source rather than not at all. The
 * values already written are moved by `scripts/map-lead-sources.ts`.
 *
 * The list is saved for this file and put back afterwards, row and all: an
 * instance that never saved one keeps the free text it always had, which is
 * what every other file here runs on. So is the word for a lead, which one
 * test changes.
 */
describe("lead source is a fixed list", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let runtime: typeof import("@/mcp/runtime");
  let found: Array<typeof import("@/db/schema").appSettings.$inferSelect> | undefined;
  const userId = newId("usr");
  const brandId = newId("br");
  // Lower-case letters and digits, so a stamped value's slug is predictable.
  const stamp = newId("t").slice(2).toLowerCase();
  const LIST = "LinkedIn, Referral, Lusha, Inbound / Website";
  const NOT_ON_LIST =
    "not one of this workspace's lead sources: linkedin, referral, lusha, inbound_website (Settings → Picklists → Lead sources; list_settings → lead_sources for an agent). Use one of those or leave it blank.";
  const refusal = (typed: string) => `“${typed}” is ${NOT_ON_LIST}`;

  // The settings this file writes, put back as they were found: saving the
  // list also removes migration 0149's unsaved mark, which goes back too.
  const SETTINGS = ["lead_sources", "lead_sources_unsaved", "lead_noun"];
  const save = async (key: string, value: string) => {
    const { setSetting } = await import("@/modules/settings/registry");
    await db.transaction((tx) => setSetting(tx, key, value, userId));
  };
  const saveList = (value: string) => save("lead_sources", value);
  // Straight through the driver: a restore has to put back "no row" as well as a value.
  const restore = async (keys: string[]) => {
    await db.delete(schema.appSettings).where(inArray(schema.appSettings.key, keys));
    const rows = (found ?? []).filter((r) => keys.includes(r.key));
    if (rows.length > 0) await db.insert(schema.appSettings).values(rows);
  };
  const email = () => `${newId("x").toLowerCase()}@example.com`;
  const leadOf = async (address: string) =>
    (
      await db
        .select({ id: schema.leads.id, leadSource: schema.leads.leadSource })
        .from(schema.leads)
        .innerJoin(schema.contacts, eq(schema.contacts.id, schema.leads.contactId))
        .where(eq(schema.contacts.email, address))
    )[0];
  const leadSourceOf = async (leadId: string) =>
    (await db.select({ v: schema.leads.leadSource }).from(schema.leads).where(eq(schema.leads.id, leadId)))[0]?.v;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    runtime = await import("@/mcp/runtime");
    session.id = userId;
    found = await db.select().from(schema.appSettings).where(inArray(schema.appSettings.key, SETTINGS));
    await db.insert(schema.users).values({ id: userId, email: `${userId}@test.local`, name: "List Keeper", role: "admin" });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Lead Source List" });
    await saveList(LIST);
  });

  afterAll(async () => {
    if (found) await restore(SETTINGS);
    await sql.end({ timeout: 5 });
  });

  it("refuses one not on the list from the New Lead form, naming the list, and saves one that is", async () => {
    const { createLeadAction } = await import("@/app/(crm)/leads/actions");
    const form = (leadSource: string, address: string) => {
      const data = new FormData();
      data.set("name", "Form Source");
      data.set("email", address);
      data.set("leadSource", leadSource);
      return data;
    };
    // On the compiled-in list, so only the saved one refuses it.
    const refused = email();
    expect((await createLeadAction({}, form("website", refused)))?.error).toBe(refusal("website"));
    expect(await leadOf(refused)).toBeUndefined();

    const saved = email();
    await createLeadAction({}, form("inbound_website", saved));
    expect((await leadOf(saved))?.leadSource).toBe("inbound_website");
  });

  // A file holding several values off the list names them all, with their
  // rows, so it is fixed in one pass rather than one failed upload per value.
  it("refuses a whole import naming every value off the list and its rows, and stores a listed label as its option", async () => {
    const { importLeadsAction } = await import("@/app/(crm)/leads/actions");
    const csv = (rows: string[][]) => {
      const data = new FormData();
      const text = [["Name", "Email", "Lead source"], ...rows].map((r) => r.join(",")).join("\n");
      data.set("file", new File([text], "leads.csv", { type: "text/csv" }));
      return data;
    };
    const [ada, bea, cy, di] = [email(), email(), email(), email()];
    const refused = csv([
      ["Ada Import", ada, "LinkedIn"],
      ["Bea Import", bea, "ZoomInfo"],
      ["Cy Import", cy, "Trade fair"],
      ["Di Import", di, " ZoomInfo"],
    ]);
    expect(await importLeadsAction({}, refused)).toEqual({
      error: `Rows 2, 4: “ZoomInfo”; Row 3: “Trade fair”. Each is ${NOT_ON_LIST}`,
    });
    // Nothing was written, the row on the list included.
    expect(await leadOf(ada)).toBeUndefined();

    expect(
      await importLeadsAction({}, csv([["Ada Import", ada, "LinkedIn"], ["Bea Import", bea, "Inbound / Website"]])),
    ).toMatchObject({ created: 2 });
    expect((await leadOf(ada))?.leadSource).toBe("linkedin");
    expect((await leadOf(bea))?.leadSource).toBe("inbound_website");
  });

  it("refuses an agent's create_lead and update_lead off the list, in the sentence it reads", async () => {
    const { buildServer } = await import("@/mcp/server");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const caller = { userId, role: "member" };
    const server = buildServer(runtime.crm, runtime.buildWriteLayer(caller), caller);
    const client = new Client({ name: "lead-source-list", version: "0.0.0" });
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
      return { isError: Boolean(res.isError), text: res.content[0]!.text };
    };

    const refused = email();
    expect(await call("create_lead", { name: "Agent Source", email: refused, leadSource: "Cold calling" })).toEqual({
      isError: true,
      text: `create_lead refused: ${refusal("Cold calling")}`,
    });
    expect(await leadOf(refused)).toBeUndefined();

    const created = await call("create_lead", { name: "Agent Source", email: email(), leadSource: "Inbound / Website" });
    const { leadId } = JSON.parse(created.text) as { leadId: string };
    expect(await leadSourceOf(leadId)).toBe("inbound_website");

    expect(await call("update_lead", { id: leadId, leadSource: "ZoomInfo" })).toEqual({
      isError: true,
      text: `update_lead refused: ${refusal("ZoomInfo")}`,
    });
    expect(await leadSourceOf(leadId)).toBe("inbound_website");
    expect((await call("update_lead", { id: leadId, leadSource: "Referral" })).isError).toBe(false);
    expect(await leadSourceOf(leadId)).toBe("referral");
    await client.close();
  });

  // The edit modals post every field back. A lead written before the list was
  // saved must stay editable without its source being changed first.
  it("keeps the source a lead already has when an edit posts it back", async () => {
    const write = runtime.buildWriteLayer({ userId, role: "member" });
    const lead = await write.createLead({ name: "Old Source", email: email() });
    await db.update(schema.leads).set({ leadSource: "Sales Navigator" }).where(eq(schema.leads.id, lead.leadId));
    await write.updateLead({ id: lead.leadId, leadSource: "Sales Navigator", location: "Durban" });
    expect(await leadSourceOf(lead.leadId)).toBe("Sales Navigator");
  });

  // Whitespace went past the list and was stored as it came; it means none, as blank does.
  it("stores whitespace as no source, on a new lead and on a new contact", async () => {
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const write = runtime.buildWriteLayer({ userId, role: "member" });
    const lead = await write.createLead({ name: "Blank Source", email: email(), leadSource: "   " });
    expect(await leadSourceOf(lead.leadId)).toBeNull();

    const { contactId } = await db.transaction((tx) =>
      createOrMergeContact(tx, {
        firstName: "Blank",
        lastName: "Contact",
        email: email(),
        leadSource: "   ",
        preferredLanguage: "en",
        source: "manual",
      }),
    );
    const [contact] = await db
      .select({ leadSource: schema.contacts.leadSource })
      .from(schema.contacts)
      .where(eq(schema.contacts.id, contactId));
    expect(contact?.leadSource).toBeNull();
  });

  // The contact's own copy, which the contact page's Edit form and inline
  // editor write, and the contact rows on the partner and partner-lead pages.
  it("refuses one off the list from the contact page, and keeps the source a contact already has", async () => {
    const { patchContactFieldAction, updateContactAction } = await import("@/app/(crm)/contacts/actions");
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Contact", lastName: "Page", leadSource: "Sales Navigator" });
    const contact = async () =>
      (
        await db
          .select({ leadSource: schema.contacts.leadSource, jobTitle: schema.contacts.jobTitle })
          .from(schema.contacts)
          .where(eq(schema.contacts.id, contactId))
      )[0];

    expect(await patchContactFieldAction(contactId, "leadSource", "ZoomInfo")).toEqual({ error: refusal("ZoomInfo") });
    expect((await contact())?.leadSource).toBe("Sales Navigator");

    // The Edit form posts every field back: the old source beside a new title saves.
    const form = new FormData();
    form.set("firstName", "Contact");
    form.set("jobTitle", "Head of Operations");
    form.set("leadSource", "Sales Navigator");
    expect(await updateContactAction(contactId, {}, form)).toEqual({});
    expect(await contact()).toEqual({ leadSource: "Sales Navigator", jobTitle: "Head of Operations" });

    expect(await patchContactFieldAction(contactId, "leadSource", "Inbound / Website")).toEqual({});
    expect((await contact())?.leadSource).toBe("inbound_website");
  });

  it("takes in a captured or webhook lead with no source when its own is not on the list", async () => {
    const { captureFromLinkedin } = await import("@/modules/integrations/lusha/capture");
    const { processWebsiteLead } = await import("@/modules/capture/service");
    const { websiteLeadSchema } = await import("@/modules/capture/validation");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // `providers` says the extension already asked Lusha, so nothing is spent here.
    const capture = async () => {
      const res = await captureFromLinkedin({
        url: `https://www.linkedin.com/in/capture-${newId("x").toLowerCase()}`,
        name: "Captured Person",
        actorUserId: userId,
        providers: ["lusha"],
      });
      if (!res.ok || res.alreadyExisted) throw new Error("expected a new lead");
      return leadSourceOf(res.leadId);
    };
    const webhook = async (leadSource: string) =>
      leadSourceOf(
        (
          await db.transaction((tx) =>
            processWebsiteLead(tx, websiteLeadSchema.parse({ name: "Form Person", email: email(), leadSource })),
          )
        ).leadId,
      );

    expect(await capture()).toBe("linkedin");
    expect(await webhook("Referral")).toBe("referral");
    expect(await webhook("walk_in")).toBeNull();
    await saveList("Referral, Lusha");
    try {
      expect(await capture()).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("“linkedin” is not one of this workspace's lead sources"));
    } finally {
      await saveList(LIST);
      warn.mockRestore();
    }
  });

  it("splits the funnel by lead source on the dashboard, from the workspace's list", async () => {
    const { topOfFunnel } = await import("@/modules/reporting/service");
    const { default: DashboardPage } = await import("@/app/(crm)/dashboard/page");
    const now = new Date();
    const sat = new Date(now.getTime() - 2 * 86_400_000);
    // Three discoveries sat this week on this rep's leads: two from one source,
    // one of them spelt the way an old import wrote it, and one referral.
    for (const leadSource of ["lusha", "LUSHA ", "referral"]) {
      const contactId = newId("cnt");
      await db.insert(schema.contacts).values({ id: contactId, firstName: "Cohort", lastName: leadSource });
      await db.insert(schema.leads).values({
        id: newId("lead"),
        contactId,
        brandId,
        source: "manual",
        leadSource,
        ownerId: userId,
        status: "discovery_completed",
        discoveryCompletedAt: sat,
      });
    }
    const satCount = async (leadSource?: string) =>
      (await topOfFunnel(db, { from: new Date(now.getTime() - 30 * 86_400_000), to: now, ownerId: userId, leadSource }))
        .stages.find((s) => s.key === "meetingsSat")?.count;
    expect([await satCount(), await satCount("Lusha"), await satCount("referral")]).toEqual([3, 2, 1]);

    // The page: its funnel filter offers the saved list, and narrows the funnel it draws.
    const render = async (searchParams: Record<string, string>) => {
      const props: Array<Record<string, unknown>> = [];
      const walk = (node: unknown) => {
        if (Array.isArray(node)) return node.forEach(walk);
        if (!node || typeof node !== "object" || !("props" in node)) return;
        const p = (node as { props: Record<string, unknown> }).props;
        props.push(p);
        walk(p.children);
      };
      // The built-in by name: with nothing chosen, /dashboard opens the Sales cycle dashboard.
      walk(await DashboardPage({ searchParams: Promise.resolve({ view: "overview", ...searchParams }) }));
      const facets = props.find((p) => "facets" in p)?.facets as Array<{ name: string; label: string; anyLabel: string; options: unknown }>;
      return { props, facets, leadSource: facets.find((f) => f.name === "leadSource") };
    };
    const { props, facets, leadSource } = await render({ rep: userId, leadSource: "referral" });
    expect(facets.map((f) => f.name)).not.toContain("source");
    expect([leadSource?.label, leadSource?.anyLabel]).toEqual(["Funnel lead source", "All lead sources (funnel)"]);
    expect(leadSource?.options).toEqual([
      { value: "linkedin", label: "LinkedIn" },
      { value: "referral", label: "Referral" },
      { value: "lusha", label: "Lusha" },
      { value: "inbound_website", label: "Inbound / Website" },
    ]);
    const funnel = props.find((p) => "funnel" in p)?.funnel as { stages: Array<{ key: string; count: number }> };
    expect(funnel.stages.find((s) => s.key === "meetingsSat")?.count).toBe(1);

    // The facet's own words follow the workspace's word for a lead, as the catalogue's do.
    await save("lead_noun", "Enquiry, Enquiries");
    try {
      const renamed = (await render({})).leadSource;
      expect([renamed?.label, renamed?.anyLabel]).toEqual(["Funnel enquiry source", "All enquiry sources (funnel)"]);
    } finally {
      await restore(["lead_noun"]);
    }
  });

  describe("moving the values already written onto the list", () => {
    const option = { lusha: `lusha_${stamp}`, inbound: `inbound_${stamp}` };
    const list = [option.lusha, option.inbound];
    const values = {
      ownSpelling: `LUSHA ${stamp}`,
      flagged: `Lusha; mobile DNC-flagged ${stamp}`,
      website: `website ${stamp}`,
      unknown: `ZoomInfo ${stamp}`,
      blank: "- - - - - - - - - - - -",
    };
    const mapping = {
      [`lusha-mobile-dnc-flagged-${stamp}`]: `Lusha ${stamp}`,
      [`website ${stamp}`]: `Inbound ${stamp}`,
      [`Fullenrich ${stamp}`]: `Lusha ${stamp}`,
    };
    const ids: Record<string, string> = {};
    let contactId = "";
    const stored = async () =>
      Object.fromEntries(
        (
          await db
            .select({ id: schema.leads.id, v: schema.leads.leadSource })
            .from(schema.leads)
            .where(inArray(schema.leads.id, Object.values(ids)))
        ).map((r) => [r.id, r.v]),
      );

    beforeAll(async () => {
      // Written before the list existed, straight into the column as each path left them.
      for (const [name, leadSource] of Object.entries(values)) {
        const contact = newId("cnt");
        await db.insert(schema.contacts).values({
          id: contact,
          firstName: "Mapped",
          lastName: name,
          leadSource: name === "website" ? leadSource : null,
        });
        if (name === "website") contactId = contact;
        ids[name] = newId("lead");
        await db.insert(schema.leads).values({ id: ids[name]!, contactId: contact, brandId, source: "import", leadSource });
      }
    });

    it("lists every value with what it becomes, and the dry run writes nothing", { timeout: 60_000 }, async () => {
      const { planLeadSourceMapping } = await import("@/modules/leads/source-mapping");
      const before = await stored();
      const { moves, unusedKeys } = await planLeadSourceMapping(db, { mapping, list });
      const mine = moves.filter((m) => Object.values(values).includes(m.from));
      expect(mine.sort((a, b) => a.from.localeCompare(b.from))).toEqual(
        [
          { from: values.blank, to: null, how: "blank", leads: 1, contacts: 0 },
          { from: values.flagged, to: option.lusha, how: "mapping", leads: 1, contacts: 0 },
          { from: values.ownSpelling, to: option.lusha, how: "list", leads: 1, contacts: 0 },
          { from: values.website, to: option.inbound, how: "mapping", leads: 1, contacts: 1 },
          { from: values.unknown, to: undefined, how: "unmapped", leads: 1, contacts: 0 },
        ].sort((a, b) => a.from.localeCompare(b.from)),
      );
      // The typo is said out loud rather than matching nothing quietly.
      expect(unusedKeys).toEqual([`Fullenrich ${stamp}`]);
      // A mapping onto something that is not an option is refused before anything is read.
      await expect(planLeadSourceMapping(db, { mapping: { [values.unknown]: "ZoomInfo" }, list })).rejects.toThrow(
        `The mapping sends “${values.unknown}” to “ZoomInfo”, which is not on the list (${list.join(", ")}).`,
      );

      // The script an operator runs, as they run it: the plan printed, nothing written.
      const dir = mkdtempSync(path.join(tmpdir(), "map-lead-sources-"));
      const file = path.join(dir, "mapping.json");
      writeFileSync(file, JSON.stringify(mapping));
      const run = spawnSync(
        process.execPath,
        ["--import", "tsx", "scripts/map-lead-sources.ts", "--mapping", file, "--list", `Lusha ${stamp}, Inbound ${stamp}`],
        { encoding: "utf8", env: process.env },
      );
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("mode: dry run (pass --apply to write)");
      expect(run.stdout).toContain(`"${values.flagged}" -> ${option.lusha} (mapping)`);
      expect(run.stdout).toContain(`"${values.unknown}" -> NOT MAPPED, left as it is`);
      expect(run.stdout).toContain(`Mapping entries that matched nothing: "Fullenrich ${stamp}".`);
      expect(await stored()).toEqual(before);
    });

    it("moves them on --apply, one audit row per record, and finds nothing left on a second run", async () => {
      const { applyLeadSourceMapping, planLeadSourceMapping } = await import("@/modules/leads/source-mapping");
      // Only this file's values, before and after: the table belongs to the other files too.
      const ours = new Set([...Object.values(values), ...list]);
      const mine = async () => (await planLeadSourceMapping(db, { mapping, list })).moves.filter((m) => ours.has(m.from));
      const written = await db.transaction(async (tx) => applyLeadSourceMapping(tx, await mine()));
      expect(written).toEqual({ leads: 4, contacts: 1 });
      expect(await stored()).toEqual({
        [ids.ownSpelling!]: option.lusha,
        [ids.flagged!]: option.lusha,
        [ids.website!]: option.inbound,
        [ids.unknown!]: values.unknown,
        [ids.blank!]: null,
      });
      const contact = await db.select({ v: schema.contacts.leadSource }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
      expect(contact[0]?.v).toBe(option.inbound);

      const audit = await db
        .select({ entityId: schema.auditEvents.entityId, before: schema.auditEvents.before, after: schema.auditEvents.after })
        .from(schema.auditEvents)
        .where(
          and(
            inArray(schema.auditEvents.action, ["lead.lead_source_mapped", "contact.lead_source_mapped"]),
            inArray(schema.auditEvents.entityId, [...Object.values(ids), contactId]),
          ),
        );
      expect(audit).toHaveLength(5);
      expect(audit).toContainEqual({
        entityId: contactId,
        before: { leadSource: values.website },
        after: { leadSource: option.inbound },
      });

      // What moved is an option now, so the plan says so and the write is empty.
      const second = await mine();
      expect(second.filter((m) => m.how === "unchanged").map((m) => [m.from, m.leads, m.contacts])).toEqual(
        expect.arrayContaining([
          [option.lusha, 2, 0],
          [option.inbound, 1, 1],
        ]),
      );
      expect(await db.transaction((tx) => applyLeadSourceMapping(tx, second))).toEqual({ leads: 0, contacts: 0 });
    });
  });
});
