import { afterAll, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, sql } from "@/db/client";
import * as s from "@/db/schema";
import { newId } from "@/common/ids";
import { createCustomField, listCustomFields, setCustomValues, updateCustomField } from "@/modules/custom-fields/service";
import { listFields } from "@/modules/data-model/service";
import { defaultPipeline } from "@/modules/pipelines/service";
import { listReportRecords, runReport } from "@/modules/reporting/aggregate";

afterAll(() => sql.end({ timeout: 5 }));

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** Everything in one transaction, rolled back: the field definitions are shared with every other file. */
async function fixture(run: (tx: Tx) => Promise<void>) {
  const rollback = new Error("rollback fixture");
  try {
    await db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

const stamp = newId("t").slice(2).toLowerCase();

async function admin(tx: Tx) {
  const id = newId("usr");
  await tx.insert(s.users).values({ id, email: `${id}@example.test`, name: "Admin", role: "admin" });
  return id;
}

/** One record of each of the four types, all about one person at one company. */
async function records(tx: Tx) {
  const brand = newId("br");
  await tx.insert(s.brands).values({ id: brand, name: "Fields", slug: brand });
  const company = newId("cmp");
  await tx.insert(s.companies).values({ id: company, name: `Fields co ${stamp}` });
  const contact = newId("cnt");
  await tx.insert(s.contacts).values({ id: contact, firstName: "Ana", companyId: company });
  const lead = newId("lead");
  await tx.insert(s.leads).values({ id: lead, contactId: contact, brandId: brand, status: "new" });
  const pipeline = (await defaultPipeline(tx))!;
  const [stage] = await tx
    .select()
    .from(s.pipelineStages)
    .where(eq(s.pipelineStages.pipelineId, pipeline.id))
    .orderBy(asc(s.pipelineStages.position))
    .limit(1);
  const deal = newId("dl");
  await tx.insert(s.deals).values({ id: deal, pipelineId: pipeline.id, stageId: stage!.id, contactId: contact, title: "Fields deal" });
  return { lead, contact, company, deal };
}

/**
 * Corwin: custom fields. A definition is a row; a record keeps its values
 * in its custom_fields object; one rule refuses a bad value everywhere.
 */
it("defines a field on each record type, writes a value, and reads it back", async () =>
  fixture(async (tx) => {
    const actor = await admin(tx);
    const ids = await records(tx);
    const cases = [
      { entity: "lead", id: ids.lead, type: "select", value: "Over 50k", stored: "over_50k", table: s.leads },
      { entity: "contact", id: ids.contact, type: "date", value: "2026-11-02", stored: "2026-11-02", table: s.contacts },
      { entity: "company", id: ids.company, type: "number", value: "1 200", stored: 1200, table: s.companies },
      { entity: "deal", id: ids.deal, type: "checkbox", value: "yes", stored: true, table: s.deals },
    ] as const;
    for (const c of cases) {
      const field = await createCustomField(tx, actor, {
        entity: c.entity,
        label: `Probe ${c.entity} ${stamp}`,
        type: c.type,
        ...(c.type === "select" ? { options: ["Under 10k", "Over 50k"] } : {}),
      });
      expect(field.key).toMatch(/^probe_/);
      expect(await setCustomValues(tx, { entity: c.entity, recordId: c.id, values: { [field.key]: c.value }, actorUserId: actor })).toEqual({
        changed: [field.key],
      });
      const [row] = await tx.select({ values: c.table.customFields }).from(c.table).where(eq(c.table.id, c.id));
      expect(row!.values).toEqual({ [field.key]: c.stored });
      // Saving the same value again changes nothing and writes no history.
      expect((await setCustomValues(tx, { entity: c.entity, recordId: c.id, values: { [field.key]: c.value }, actorUserId: actor })).changed).toEqual([]);
    }
    // One history row per change, like any field change, naming the key before and after.
    const audits = await tx
      .select()
      .from(s.auditEvents)
      .where(and(eq(s.auditEvents.actorUserId, actor), inArray(s.auditEvents.entityId, [ids.lead, ids.contact, ids.company, ids.deal])));
    expect(audits.map((a) => a.action).sort()).toEqual(["company.updated", "contact.updated", "deal.updated", "lead.updated"]);

    // list_fields describes them after the built-in fields, with what a report can do.
    const [lead] = await listFields(tx, { object: "lead", withUsage: true });
    const probe = lead!.fields.find((f) => !f.builtin)!;
    expect(probe).toMatchObject({ label: `Probe lead ${stamp}`, type: "select", report: { group: true, filter: true }, filled: 1 });
    expect(probe.options!.map((o) => o.label)).toEqual(["Under 10k", "Over 50k"]);

    // Clearing removes the key, so "filled" stays honest.
    await setCustomValues(tx, { entity: "lead", recordId: ids.lead, values: { [probe.key]: "" }, actorUserId: actor });
    const [cleared] = await tx.select({ values: s.leads.customFields }).from(s.leads).where(eq(s.leads.id, ids.lead));
    expect(cleared!.values).toEqual({});
  }));

it("refuses a bad value, an unknown key and a clash with a built-in field, writing nothing", async () =>
  fixture(async (tx) => {
    const actor = await admin(tx);
    const ids = await records(tx);
    const score = await createCustomField(tx, actor, { entity: "lead", label: `Score ${stamp}`, type: "number" });
    await expect(
      tx.transaction((inner) => setCustomValues(inner, { entity: "lead", recordId: ids.lead, values: { [score.key]: "lots" }, actorUserId: actor })),
    ).rejects.toThrow(`Score ${stamp} is a number`);
    await expect(
      tx.transaction((inner) => setCustomValues(inner, { entity: "lead", recordId: ids.lead, values: { nope: 1 }, actorUserId: actor })),
    ).rejects.toThrow(/no active custom field “nope”/);
    await expect(tx.transaction((inner) => createCustomField(inner, actor, { entity: "lead", label: "Lead source", type: "text" }))).rejects.toThrow(
      /already a built-in field/,
    );
    await expect(
      tx.transaction((inner) => createCustomField(inner, actor, { entity: "deal", label: "Anything", type: "text", key: "title" })),
    ).rejects.toThrow(/built-in field's key/);
    const [row] = await tx.select({ values: s.leads.customFields }).from(s.leads).where(eq(s.leads.id, ids.lead));
    expect(row!.values).toEqual({});
  }));

it("filters and groups a report by a custom dropdown, and buckets by a custom date", async () =>
  fixture(async (tx) => {
    const actor = await admin(tx);
    const band = await createCustomField(tx, actor, { entity: "lead", label: `Band ${stamp}`, type: "select", options: ["Small", "Large"] });
    await updateCustomField(tx, actor, { entity: "lead", key: band.key, option: { value: "large", label: "Large account" } });
    const brand = newId("br");
    await tx.insert(s.brands).values({ id: brand, name: "Report", slug: brand });
    const made: string[] = [];
    for (const value of ["small", "large", "large", null]) {
      const contact = newId("cnt");
      await tx.insert(s.contacts).values({ id: contact, firstName: "R" });
      const lead = newId("lead");
      await tx.insert(s.leads).values({ id: lead, contactId: contact, brandId: brand, status: "new" });
      if (value) await setCustomValues(tx, { entity: "lead", recordId: lead, values: { [band.key]: value }, actorUserId: actor });
      made.push(lead);
    }
    // Only this file's leads: their brand is new, and the brand is a dimension.
    const mine = { field: "brandId", op: "is", value: brand } as const;
    const grouped = await runReport(tx, { object: "lead", groupBy: { field: band.key }, filters: [mine] }, {}, tx);
    expect(grouped).toMatchObject({
      kind: "groups",
      rows: [
        { key: "large", label: "Large account", value: 2 },
        { key: "small", label: "Small", value: 1 },
        { key: null, label: "None", value: 1 },
      ],
    });
    const filtered = await runReport(tx, { object: "lead", filters: [mine, { field: band.key, op: "is", value: "large" }] }, {}, tx);
    expect(filtered).toMatchObject({ kind: "metric", value: 2 });
    await expect(runReport(tx, { object: "lead", filters: [{ field: band.key, op: "is", value: "huge" }] }, {}, tx)).rejects.toThrow(
      /not a Band/,
    );

    const due = await createCustomField(tx, actor, { entity: "lead", label: `Renewal ${stamp}`, type: "date" });
    await setCustomValues(tx, { entity: "lead", recordId: made[0]!, values: { [due.key]: "2026-03-14" }, actorUserId: actor });
    const series = await runReport(tx, { object: "lead", groupBy: { field: due.key, bucket: "month" }, filters: [mine] }, {}, tx);
    expect(series).toMatchObject({ kind: "series", points: [{ bucket: "2026-03-01", value: 1 }] });
  }));

// Corwin: a multi-select groups a report too, each record counted once in each value it holds.
it("groups and splits a report by a multi-select, a record once in each value, and lists each value's records once", async () =>
  fixture(async (tx) => {
    const actor = await admin(tx);
    const tags = await createCustomField(tx, actor, { entity: "lead", label: `Tags ${stamp}`, type: "multiselect", options: ["Hot", "Partner", "Expo"] });
    const brand = newId("br");
    await tx.insert(s.brands).values({ id: brand, name: "Multi", slug: brand });
    const leads: string[] = [];
    for (const [values, status] of [[["hot", "partner"], "new"], [["hot"], "contacted"], [null, "new"]] as const) {
      const contact = newId("cnt");
      await tx.insert(s.contacts).values({ id: contact, firstName: "M" });
      const lead = newId("lead");
      await tx.insert(s.leads).values({ id: lead, contactId: contact, brandId: brand, status });
      if (values) await setCustomValues(tx, { entity: "lead", recordId: lead, values: { [tags.key]: [...values] }, actorUserId: actor });
      leads.push(lead);
    }
    const mine = { field: "brandId", op: "is", value: brand } as const;
    const query = { object: "lead", groupBy: { field: tags.key }, filters: [mine] };
    const grouped = await runReport(tx, query, {}, tx);
    expect(grouped).toMatchObject({
      kind: "groups",
      rows: [
        { key: "hot", label: "Hot", value: 2 },
        { key: "partner", label: "Partner", value: 1 },
        { key: null, label: "None", value: 1 },
      ],
      note: expect.stringMatching(/once in each value it holds/),
    });
    // Folded into Other, the rest is its values added up, as the rows are.
    expect(await runReport(tx, { ...query, limit: 1 }, {}, tx)).toMatchObject({ rows: [{ key: "hot", value: 2 }], other: { value: 2 } });
    // The records behind a value, each once: the lead holding Hot and Partner is one of Hot's two.
    const hot = await listReportRecords(tx, query, { key: "hot" }, {}, tx);
    expect(hot.total).toBe(2);
    expect(hot.rows.map((r) => r.id).sort()).toEqual([leads[0], leads[1]].sort());
    expect((await listReportRecords(tx, query, { key: null }, {}, tx)).rows.map((r) => r.id)).toEqual([leads[2]]);
    expect((await listReportRecords(tx, { ...query, limit: 1 }, { other: true }, {}, tx)).rows.map((r) => r.id).sort()).toEqual([leads[0], leads[2]].sort());
    // Every record once without a pick.
    expect((await listReportRecords(tx, query, {}, {}, tx)).total).toBe(3);

    // As a second grouping: each status split by the values its leads hold.
    const split = await runReport(tx, { object: "lead", groupBy: { field: "status" }, splitBy: { field: tags.key }, filters: [mine] }, {}, tx);
    expect(split).toMatchObject({ kind: "groups", note: expect.any(String) });
    if (split.kind !== "groups") throw new Error("groups");
    const at = (status: string) => {
      const row = split.rows.find((r) => r.key === status)!;
      return Object.fromEntries(split.splits!.map((sp, i) => [String(sp.key), row.parts![i]!.value]));
    };
    expect(at("new")).toEqual({ hot: 1, partner: 1, null: 1 });
    expect(at("contacted")).toEqual({ hot: 1, partner: 0, null: 0 });

    // A group, never a filter; list_fields says so.
    await expect(runReport(tx, { object: "lead", filters: [{ field: tags.key, op: "is", value: "hot" }] }, {}, tx)).rejects.toThrow(/cannot be filtered/);
    const [leadType] = await listFields(tx, { object: "lead" });
    expect(leadType!.fields.find((f) => f.key === tags.key)).toMatchObject({ report: { group: true } });
  }));

it("archives a field out of every reader and keeps its values for a restore", async () =>
  fixture(async (tx) => {
    const actor = await admin(tx);
    const ids = await records(tx);
    const tier = await createCustomField(tx, actor, { entity: "company", label: `Tier ${stamp}`, type: "text", inList: true });
    await setCustomValues(tx, { entity: "company", recordId: ids.company, values: { [tier.key]: "Gold" }, actorUserId: actor });

    await updateCustomField(tx, actor, { entity: "company", key: tier.key, archived: true });
    expect((await listCustomFields(tx, "company")).find((f) => f.key === tier.key)).toMatchObject({ archived: true });
    // Gone from reports and from writes; the value is still on the record.
    await expect(runReport(tx, { object: "company", groupBy: { field: tier.key } }, {}, tx)).rejects.toThrow(/have no field/);
    await expect(
      tx.transaction((inner) => setCustomValues(inner, { entity: "company", recordId: ids.company, values: { [tier.key]: "Silver" }, actorUserId: actor })),
    ).rejects.toThrow(/no active custom field/);
    const [kept] = await tx.select({ values: s.companies.customFields }).from(s.companies).where(eq(s.companies.id, ids.company));
    expect(kept!.values).toEqual({ [tier.key]: "Gold" });
    // Its key stays taken, so a restore finds the values again.
    await expect(
      tx.transaction((inner) => createCustomField(inner, actor, { entity: "company", label: "Another", type: "text", key: tier.key })),
    ).rejects.toThrow(/already have a field with the key/);

    const restored = await updateCustomField(tx, actor, { entity: "company", key: tier.key, archived: false });
    expect(restored.archived).toBe(false);
    const grouped = await runReport(tx, { object: "company", groupBy: { field: tier.key }, filters: [{ field: tier.key, op: "is", value: "Gold" }] }, {}, tx);
    expect(grouped).toMatchObject({ kind: "groups", rows: [{ key: "Gold", value: 1 }] });
  }));

/**
 * Through the real MCP binding, on committed rows, since each tool call is its
 * own transaction: a lead created with a value that does not fit is refused in
 * the field's words, and nothing of it is saved.
 */
it("refuses an MCP write with a bad custom value and saves nothing", async () => {
  const { buildServer } = await import("@/mcp/server");
  const runtime = await import("@/mcp/runtime");
  const adminId = newId("usr");
  await db.insert(s.users).values({ id: adminId, email: `${adminId}@example.test`, name: "Agent admin", role: "admin" });
  const caller = { userId: adminId, role: "admin" };
  const server = buildServer(runtime.crm, runtime.buildWriteLayer(caller), caller);
  const client = new Client({ name: "custom-fields", version: "0.0.0" });
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text?: string }> };
    const text = res.content[0]?.text ?? "";
    return res.isError ? text : JSON.parse(text);
  };
  const email = `agent-${stamp}@example.test`;
  let fieldId: string | undefined;
  try {
    const field = await call("create_custom_field", { entity: "lead", label: `Seats ${stamp}`, type: "number" });
    fieldId = field.id;
    expect(await call("create_lead", { name: "Ada Agent", email, customFields: { [field.key]: "a few" } })).toBe(
      `create_lead refused: Seats ${stamp} is a number, such as 1200 or 12.5.`,
    );
    expect(await db.select().from(s.contacts).where(eq(s.contacts.email, email))).toEqual([]);

    const made = await call("create_lead", { name: "Ada Agent", email, customFields: { [field.key]: 12 } });
    expect(made).toMatchObject({ createdLead: true });
    const read = await call("get_lead", { id: made.leadId });
    expect(read.lead.customFields).toEqual({ [field.key]: 12 });
    expect(await call("update_lead", { id: made.leadId, customFields: { [field.key]: null } })).toEqual({ ok: true });
  } finally {
    await client.close();
    const contacts = await db.select({ id: s.contacts.id }).from(s.contacts).where(eq(s.contacts.email, email));
    if (contacts.length) {
      const ids = contacts.map((c) => c.id);
      await db.delete(s.leads).where(inArray(s.leads.contactId, ids));
      await db.delete(s.activities).where(inArray(s.activities.contactId, ids));
      await db.delete(s.tasks).where(inArray(s.tasks.contactId, ids));
      await db.delete(s.contacts).where(inArray(s.contacts.id, ids));
    }
    if (fieldId) await db.delete(s.customFieldDefs).where(eq(s.customFieldDefs.id, fieldId));
    await db.delete(s.auditEvents).where(eq(s.auditEvents.actorUserId, adminId));
    await db.delete(s.users).where(eq(s.users.id, adminId));
  }
});
