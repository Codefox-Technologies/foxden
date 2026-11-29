import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql as raw } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * The client record:
 * documents, versions, sends and decisions, against a real database. What must
 * hold: the schema refuses what the service would, a long text is stored whole
 * and read to its end, the confidential setting holds on the app's reads and
 * on MCP's, only a person decides, a later decision replaces the earlier one
 * except on a cumulative topic, and a company merge moves all of it.
 */
describe("the client record", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let docs: typeof import("@/modules/client-record/documents");
  let dec: typeof import("@/modules/client-record/decisions");
  let lists: typeof import("@/modules/settings/option-lists");
  let vocabulary: typeof import("@/modules/client-record/vocabulary");
  let registry: typeof import("@/modules/settings/registry");
  let buildWriteLayer: typeof import("@/mcp/runtime").buildWriteLayer;
  let crm: typeof import("@/mcp/runtime").crm;
  let mergeCompanies: typeof import("@/modules/companies/service").mergeCompanies;
  let documentStore: typeof import("@/modules/client-record/store").documentStore;
  let content: typeof import("@/modules/client-record/content");

  const stamp = Date.now();
  const adminId = newId("usr");
  const memberId = newId("usr");
  const agentId = newId("usr");
  const companyId = newId("cmp");
  const otherCompanyId = newId("cmp");
  const loserId = newId("cmp");
  const contactId = newId("cnt");
  const brandId = newId("br");
  const pipelineId = newId("pip");
  const stageId = newId("stg");
  const dealId = newId("dl");
  const doomedDealId = newId("dl");
  const admin = { userId: adminId, role: "admin" };
  const member = { userId: memberId, role: "member" };
  const createdDocs: string[] = [];

  const add = async (input: Parameters<typeof docs.addDocument>[2], actor = admin) => {
    const result = await docs.addDocument(db, actor, input);
    createdDocs.push(result.id);
    return result;
  };
  const setVisibility = (value: "everyone" | "admins") =>
    db.transaction((tx) => registry.setSetting(tx, "confidential_documents_visible_to", value, adminId));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    docs = await import("@/modules/client-record/documents");
    dec = await import("@/modules/client-record/decisions");
    lists = await import("@/modules/settings/option-lists");
    vocabulary = await import("@/modules/client-record/vocabulary");
    registry = await import("@/modules/settings/registry");
    ({ buildWriteLayer, crm } = await import("@/mcp/runtime"));
    ({ mergeCompanies } = await import("@/modules/companies/service"));
    ({ documentStore } = await import("@/modules/client-record/store"));
    content = await import("@/modules/client-record/content");

    await db.insert(schema.users).values([
      { id: adminId, email: `${adminId}@test.local`, name: `Avery Admin ${stamp}`, role: "admin" },
      { id: memberId, email: `${memberId}@test.local`, name: `Morgan Member ${stamp}`, role: "member" },
      { id: agentId, email: `${agentId}@test.local`, name: `Helper Agent ${stamp}`, role: "member", kind: "agent" },
    ]);
    await db.insert(schema.companies).values([
      { id: companyId, name: `Client ${stamp}` },
      { id: otherCompanyId, name: `Other client ${stamp}` },
      { id: loserId, name: `Client duplicate ${stamp}` },
    ]);
    await db.insert(schema.contacts).values({
      id: contactId,
      companyId,
      firstName: "Thandi",
      lastName: "Mokoena",
      email: `thandi.${stamp}@client.test`,
      normalizedEmail: `thandi.${stamp}@client.test`,
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: brandId });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: pipelineId });
    await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Qualified", slug: `qualified-${pipelineId}`, position: 0 });
    await db.insert(schema.deals).values([
      { id: dealId, pipelineId, stageId, contactId, companyId, title: "Platform rebuild" },
      { id: doomedDealId, pipelineId, stageId, contactId, companyId, title: "Doomed deal" },
    ]);
  });

  afterAll(async () => {
    await db.delete(schema.appSettings).where(eq(schema.appSettings.key, "confidential_documents_visible_to"));
    // The shipped lists as migration 0142 wrote them, for every suite after this one.
    await db
      .update(schema.optionListItems)
      .set({ role: "cumulative", active: true })
      .where(and(eq(schema.optionListItems.list, "decision_topic"), eq(schema.optionListItems.key, "messaging")));
    await db.delete(schema.optionListItems).where(inArray(schema.optionListItems.key, [`k_${stamp}`, `budget_${stamp}`]));
    const allCompanies = [companyId, otherCompanyId, loserId];
    await db.delete(schema.decisions).where(inArray(schema.decisions.companyId, allCompanies));
    const ids = (await db.select({ id: schema.documents.id }).from(schema.documents).where(inArray(schema.documents.companyId, allCompanies))).map((d) => d.id);
    if (ids.length) await db.delete(schema.documents).where(inArray(schema.documents.id, ids));
    for (const id of new Set([...ids, ...createdDocs])) await rm(path.join("uploads", "documents", id), { recursive: true, force: true });
    await db.delete(schema.activities).where(inArray(schema.activities.subjectId, [...allCompanies, dealId, doomedDealId]));
    await db.delete(schema.deals).where(inArray(schema.deals.id, [dealId, doomedDealId]));
    await db.delete(schema.pipelineStages).where(eq(schema.pipelineStages.id, stageId));
    await db.delete(schema.pipelines).where(eq(schema.pipelines.id, pipelineId));
    await db.delete(schema.brands).where(eq(schema.brands.id, brandId));
    await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    await db.delete(schema.companyAliases).where(eq(schema.companyAliases.companyId, companyId));
    await db.delete(schema.companies).where(inArray(schema.companies.id, allCompanies));
    await db.delete(schema.auditEvents).where(inArray(schema.auditEvents.actorUserId, [adminId, memberId, agentId]));
    await db.delete(schema.users).where(inArray(schema.users.id, [adminId, memberId, agentId]));
    await sql.end();
  });

  describe("the schema (migrations 0141 and 0142)", () => {
    const pgCode = async (run: () => Promise<unknown>) => {
      try {
        await run();
        return null;
      } catch (err) {
        const e = err as { code?: string; cause?: { code?: string } };
        return e.code ?? e.cause?.code ?? "thrown";
      }
    };
    const insertDoc = (values: Partial<typeof schema.documents.$inferInsert>) =>
      db.insert(schema.documents).values({ id: newId("dcm"), companyId, kind: "other", title: "A document", ...values });

    it("needs a company that exists, and refuses blank or malformed text", async () => {
      expect(await pgCode(() => insertDoc({ companyId: "cmp_missing" }))).toBe("23503");
      expect(await pgCode(() => insertDoc({ title: "   " }))).toBe("23514");
      expect(await pgCode(() => insertDoc({ kind: "Not A Slug" }))).toBe("23514");
      expect(await pgCode(() => insertDoc({ audience: "public" as never }))).toBe("23514");
      expect(await pgCode(() => insertDoc({ status: "published" as never }))).toBe("23514");
    });

    it("refuses a decision without topics, with an empty topic, or with a scope it does not know", async () => {
      const base = { companyId, scope: "company" as const, decision: "x", decidedByName: "Someone", decidedAt: new Date() };
      expect(await pgCode(() => db.insert(schema.decisions).values({ id: newId("dcn"), ...base, topics: [] }))).toBe("23514");
      expect(await pgCode(() => db.insert(schema.decisions).values({ id: newId("dcn"), ...base, topics: ["price", ""] }))).toBe("23514");
      expect(await pgCode(() => db.insert(schema.decisions).values({ id: newId("dcn"), ...base, topics: ["price"], scope: "galaxy" as never }))).toBe("23514");
      expect(await pgCode(() => db.insert(schema.decisions).values({ id: newId("dcn"), ...base, topics: ["price"], decidedByName: " " }))).toBe("23514");
    });

    it("keeps a document when its deal is deleted, and will not let its company go", async () => {
      const kept = await add({ companyId, dealId: doomedDealId, title: "Notes on the doomed deal", text: "notes" });
      await db.delete(schema.deals).where(eq(schema.deals.id, doomedDealId));
      const [row] = await db.select().from(schema.documents).where(eq(schema.documents.id, kept.id));
      expect(row?.dealId).toBeNull();
      expect(await pgCode(() => db.delete(schema.companies).where(eq(schema.companies.id, companyId)))).toBe("23503");
    });

    it("holds one living profile per company, and takes the two new option lists and their one role", async () => {
      const first = newId("dcm");
      await insertDoc({ id: first, companyId: otherCompanyId, kind: "profile" });
      expect(await pgCode(() => insertDoc({ companyId: otherCompanyId, kind: "profile" }))).toBe("23505");
      expect(await pgCode(() => insertDoc({ companyId: otherCompanyId, kind: "profile", status: "retired" }))).toBeNull();
      await db.delete(schema.documents).where(eq(schema.documents.companyId, otherCompanyId));
      const item = (list: string, key: string, role: string | null = null) => db.insert(schema.optionListItems).values({ list, key, label: key, position: 99, role });
      expect(await pgCode(() => item("document_kind", `k_${stamp}`))).toBeNull();
      expect(await pgCode(() => item("colour", "x"))).toBe("23514");
      // A role only where a list has one: a topic's cumulative, nothing else.
      expect(await pgCode(() => item("document_kind", `k2_${stamp}`, "cumulative"))).toBe("23514");
      expect(await pgCode(() => item("decision_topic", `k3_${stamp}`, "stands"))).toBe("23514");
      await db.delete(schema.optionListItems).where(and(eq(schema.optionListItems.list, "document_kind"), eq(schema.optionListItems.key, `k_${stamp}`)));
    });

    it("ships the kinds and topics the vocabulary names, in its order and words, with the cumulative role on the topics it names", async () => {
      const kinds = await lists.optionList(db, "document_kind");
      expect(kinds.map((k) => k.key)).toEqual([...vocabulary.DOCUMENT_KINDS]);
      expect(kinds.map((k) => k.label)).toEqual(vocabulary.DOCUMENT_KINDS.map((k) => vocabulary.DOCUMENT_KIND_LABELS.get(k)));
      const topics = await lists.optionList(db, "decision_topic");
      expect(topics.map((t) => t.key)).toEqual([...vocabulary.DECISION_TOPICS]);
      expect(topics.map((t) => t.label)).toEqual(vocabulary.DECISION_TOPICS.map((t) => vocabulary.DECISION_TOPIC_LABELS.get(t)));
      expect(topics.filter((t) => t.role === "cumulative").map((t) => t.key)).toEqual(vocabulary.DECISION_TOPICS.filter((t) => vocabulary.CUMULATIVE_TOPICS.has(t)));
      expect(kinds[0]).toMatchObject({ key: "profile", system: true });
      expect(kinds[1]).not.toHaveProperty("role");
    });
  });

  describe("documents", () => {
    it("keeps a 140,000-character text whole and reads it to its end a window at a time", async () => {
      const long = Array.from({ length: 7_000 }, (_, i) => `Finding ${String(i).padStart(5, "0")} is ok\n`).join("");
      expect(long.length).toBe(140_000);
      const created = await add({ companyId, title: "Long audit", kind: "report", text: long });
      expect(created.textChars).toBe(140_000);

      let offset = 0;
      let read = "";
      let windows = 0;
      for (;;) {
        const page = await docs.getDocument(db, admin, { id: created.id, offset, limit: 60_000 });
        expect(page.totalChars).toBe(140_000);
        read += page.text;
        windows += 1;
        if (!page.more) break;
        offset = page.nextOffset!;
      }
      expect(windows).toBe(3);
      expect(read).toBe(long);
      // The end of the audit, where the reasons that mattered sat, is there.
      expect(read.endsWith("Finding 06999 is ok\n")).toBe(true);

      const past = await docs.getDocument(db, admin, { id: created.id, offset: 200_000 });
      expect(past).toMatchObject({ text: "", more: false, offset: 200_000 });
      const first = await docs.getDocument(db, admin, { id: created.id });
      expect(first.text).toHaveLength(20_000);
      expect(first.more).toBe(true);
    });

    it("guesses a kind left out, and keeps a file on the volume with its text", async () => {
      const csv = Buffer.from("quarter,revenue\nq1,10\n");
      const created = await add({ companyId, dealId, title: "Proposal for the platform rebuild", bytes: csv, fileName: "figures.csv" });
      expect(created).toMatchObject({ kind: "proposal", kindInferred: true, audience: "internal", status: "draft", extraction: "text" });
      const [version] = await db.select().from(schema.documentVersions).where(eq(schema.documentVersions.id, created.versionId));
      expect(version?.storeKey).toBe(`documents/${created.id}/${created.versionId}`);
      expect(await documentStore.getObject(version!.storeKey!)).toEqual(csv);
      expect(version?.text).toBe("quarter,revenue\nq1,10\n");
      const download = await docs.versionDownload(db, member, created.versionId);
      expect(download).toMatchObject({ fileName: "figures.csv", contentType: "text/csv", storeKey: version!.storeKey });
    });

    it("refuses a kind the instance does not offer, a second profile, and a profile on a deal", async () => {
      await expect(add({ companyId, title: "x", kind: "invoice", text: "x" })).rejects.toThrow(/not a document kind here/);
      const profile = await add({ companyId, title: "Client profile", kind: "profile", text: "# What they do\n\nThey sell door to door." });
      // Said without the id: a member may not be allowed to see the profile (the risk review).
      const refusal = await add({ companyId, title: "Another profile", kind: "profile", text: "x" }).catch((err: Error) => err.message);
      expect(refusal).toBe("This company already has a profile: add a version to that one, or retire it first.");
      expect(refusal).not.toContain(profile.id);
      await expect(add({ companyId: otherCompanyId, dealId, title: "Profile", kind: "profile", text: "x" })).rejects.toThrow(/belongs to another company/);
      await expect(add({ companyId: otherCompanyId, title: "x", text: "" })).rejects.toThrow(/Send the document's text/);
      const shown = await docs.companyProfile(db, member, companyId);
      expect(shown).toMatchObject({ documentId: profile.id, version: 1, text: "# What they do\n\nThey sell door to door." });
    });

    it("writes one timeline entry on approval, on the deal, naming the version, and none for the same approval twice", async () => {
      const created = await add({ companyId, dealId, title: "Deck", kind: "deck", text: "slide one" });
      const approved = await db.transaction((tx) => docs.setDocumentStatus(tx, admin, { documentId: created.id, status: "approved" }));
      expect(approved).toMatchObject({ status: "approved", approvedVersionId: created.versionId });
      const [entry] = await db.select().from(schema.activities).where(eq(schema.activities.id, approved.activityId!));
      expect(entry).toMatchObject({ kind: "system", subjectType: "deal", subjectId: dealId, dealId, title: "Approved “Deck”, version 1" });
      expect(entry?.payload).toMatchObject({ source: "documents", event: "document.approved", documentId: created.id, versionId: created.versionId, version: 1 });
      const again = await db.transaction((tx) => docs.setDocumentStatus(tx, admin, { documentId: created.id, status: "approved" }));
      expect(again.activityId).toBeUndefined();

      // A new version is a draft again; the approval still names version 1.
      const v2 = await docs.addDocumentVersion(db, member, { documentId: created.id, text: "slide one, revised" });
      expect(v2).toMatchObject({ version: 2, status: "draft" });
      const [doc] = await db.select().from(schema.documents).where(eq(schema.documents.id, created.id));
      expect(doc).toMatchObject({ versionCount: 2, approvedVersionId: created.versionId });

      // What was approved is readable by its number or its id, without probing.
      const [row] = (await docs.listDocuments(db, member, { dealId, kind: "deck" })).rows;
      expect(row).toMatchObject({ approvedVersionId: created.versionId, approvedVersion: 1, latestVersion: { version: 2 } });
      expect((await docs.getDocument(db, member, { id: created.id, version: row!.approvedVersion! })).text).toBe("slide one");
      expect((await docs.getDocument(db, member, { id: created.id, versionId: row!.approvedVersionId! })).text).toBe("slide one");
      expect((await docs.getDocument(db, member, { id: created.id })).text).toBe("slide one, revised");
      await expect(docs.getDocument(db, member, { id: created.id, version: 2, versionId: created.versionId })).rejects.toThrow(/is version 1, not 2/);
      await expect(docs.getDocument(db, member, { id: created.id, versionId: "dcv_other" })).rejects.toThrow(/is not a version of/);
    });

    it("records a send with one timeline entry, on the company when there is no deal, matched to the contact by address", async () => {
      const created = await add({ companyId, title: "Brief", kind: "brief", text: "what we heard" });
      const sent = await db.transaction((tx) =>
        docs.markDocumentSent(tx, member, { versionId: created.versionId, channel: "email", email: `THANDI.${stamp}@client.test` }),
      );
      expect(sent.status).toBe("sent");
      const [send] = await db.select().from(schema.documentSends).where(eq(schema.documentSends.id, sent.sendId));
      expect(send).toMatchObject({ contactId, recipient: "Thandi Mokoena", channel: "email", activityId: sent.activityId, sentBy: memberId });
      const [entry] = await db.select().from(schema.activities).where(eq(schema.activities.id, sent.activityId));
      expect(entry).toMatchObject({ subjectType: "company", subjectId: companyId, contactId, title: "Sent “Brief”, version 1, to Thandi Mokoena by email" });
      expect(entry?.payload).toMatchObject({ source: "documents", event: "document.sent", sendId: sent.sendId, versionId: created.versionId });
      await expect(
        db.transaction((tx) => docs.markDocumentSent(tx, member, { versionId: created.versionId, channel: "email", email: "a@b.test", sentAt: "2099-01-01T00:00:00Z" })),
      ).rejects.toThrow(/in the future/);
      await expect(db.transaction((tx) => docs.markDocumentSent(tx, member, { versionId: created.versionId, channel: "email" }))).rejects.toThrow(/contactId or an email/);
    });

    it("makes a document with a credential in it confidential and internal, says why, and keeps it from the client", async () => {
      const pem = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n-----END OPENSSH PRIVATE KEY-----";
      const created = await add({ companyId, title: "Hand-over notes", audience: "client", text: `Access\n\n${pem}\n` });
      expect(created).toMatchObject({ confidential: true, audience: "internal" });
      expect(created.protected?.findings).toEqual([{ kind: "private-key", line: 3 }]);
      const [version] = await db.select().from(schema.documentVersions).where(eq(schema.documentVersions.id, created.versionId));
      expect(version?.credentialFindings).toEqual([{ kind: "private-key", line: 3 }]);
      await expect(db.transaction((tx) => docs.updateDocument(tx, admin, { documentId: created.id, audience: "client" }))).rejects.toThrow(/add a version without it/);
      // A clean version clears the way; confidential stays until a person changes it.
      await docs.addDocumentVersion(db, admin, { documentId: created.id, text: "Access is arranged by the client." });
      const updated = await db.transaction((tx) => docs.updateDocument(tx, admin, { documentId: created.id, audience: "client", kind: "other" }));
      expect(updated).toMatchObject({ audience: "client", confidential: true, kind: "other", kindInferred: false });
    });
  });

  describe("the confidential setting", () => {
    let secretId: string;
    beforeAll(async () => {
      secretId = (await add({ companyId: otherCompanyId, title: "Open vulnerabilities", kind: "report", confidential: true, text: "the login form" })).id;
      await add({ companyId: otherCompanyId, title: "Summary for the client", kind: "report", audience: "client", text: "all fixed" });
    });

    // Managers only is the default (a mark that hid nothing read as a broken promise); a team that works
    // from one record sets everyone.
    it("lets every member see confidential documents when the team sets everyone", async () => {
      await setVisibility("everyone");
      try {
        const list = await docs.listDocuments(db, member, { companyId: otherCompanyId });
        expect(list.rows.map((r) => r.id)).toContain(secretId);
        expect((await docs.getDocument(db, member, { id: secretId })).text).toBe("the login form");
      } finally {
        await setVisibility("admins");
      }
    });

    it("hides them from a member's app reads with managers, and not from a manager's", async () => {
      await setVisibility("admins");
      try {
        const memberList = await docs.listDocuments(db, member, { companyId: otherCompanyId });
        expect(memberList.rows.map((r) => r.title)).toEqual(["Summary for the client"]);
        expect(memberList.total).toBe(1);
        expect((await docs.listDocuments(db, member, { companyId: otherCompanyId, confidential: true })).rows).toEqual([]);
        expect((await docs.documentsCard(db, member, { companyId: otherCompanyId })).map((d) => d.id)).not.toContain(secretId);
        await expect(docs.getDocument(db, member, { id: secretId })).rejects.toThrow(/managers only/);
        const [v] = await db.select({ id: schema.documentVersions.id }).from(schema.documentVersions).where(eq(schema.documentVersions.documentId, secretId));
        await expect(docs.versionDownload(db, member, v!.id)).rejects.toThrow(/managers only/);
        await expect(docs.addDocumentVersion(db, member, { documentId: secretId, text: "more" })).rejects.toThrow(/managers only/);
        expect((await docs.listDocuments(db, admin, { companyId: otherCompanyId })).total).toBe(2);
        expect((await docs.getDocument(db, admin, { id: secretId })).text).toBe("the login form");
      } finally {
        await setVisibility("admins");
      }
    });

    it("keeps a confidential document's title off the timeline, which every member reads", async () => {
      const approved = await db.transaction((tx) => docs.setDocumentStatus(tx, admin, { documentId: secretId, status: "approved" }));
      const [entry] = await db.select().from(schema.activities).where(eq(schema.activities.id, approved.activityId!));
      expect(entry?.title).toBe("Approved a confidential document, version 1");
    });

    it("hides them from a member's MCP reads too", async () => {
      await setVisibility("admins");
      try {
        const memberTools = buildWriteLayer(member).clientRecord!;
        const listed = (await memberTools.listDocuments({ companyId: otherCompanyId })) as { rows: Array<{ id: string }> };
        expect(listed.rows.map((r) => r.id)).not.toContain(secretId);
        await expect(memberTools.getDocument({ id: secretId })).rejects.toThrow(/managers only/);
        const adminTools = buildWriteLayer(admin).clientRecord!;
        expect(((await adminTools.getDocument({ id: secretId })) as { text: string }).text).toBe("the login form");
      } finally {
        await setVisibility("admins");
      }
    });
  });

  describe("decisions", () => {
    const decide = (input: Parameters<typeof dec.recordDecision>[2], actor = member) => db.transaction((tx) => dec.recordDecision(tx, actor, input));

    it("lets a later decision on a topic replace the earlier one on the same deal, and keeps it", async () => {
      const first = await decide({ dealId, topics: ["price"], decision: "US$4,000 fixed", decidedBy: `Avery Admin ${stamp}`, decidedAt: "2026-10-19T10:00:00Z" });
      expect(first).toMatchObject({ scope: "deal", superseded: [], decidedByUserId: adminId });
      const second = await decide({ dealId, topics: ["price", "duration"], decision: "A one-month sprint at US$5,000", decidedBy: adminId, reason: "Agreed on the call", decidedAt: "2026-10-21T10:00:00Z" });
      expect(second.superseded).toEqual([first.id]);
      const current = await dec.listDecisions(db, { dealId, topic: "price" });
      expect(current.rows.map((r) => r.id)).toEqual([second.id]);
      const all = await dec.listDecisions(db, { dealId, topic: "price", includeSuperseded: true });
      expect(all.rows.find((r) => r.id === first.id)?.supersededBy).toBe(second.id);
      // A company decision on the same topic is another record: it replaces nothing on the deal.
      const companyPrice = await decide({ companyId, topics: ["price"], decision: "List prices hold for this client", decidedBy: "Jo Outside" });
      expect(companyPrice.superseded).toEqual([]);
    });

    it("records a backdated decision as already replaced by the later one", async () => {
      const later = await decide({ dealId, topics: ["team"], decision: "Two engineers", decidedBy: "Jo Outside", decidedAt: "2026-10-20T10:00:00Z" });
      const earlier = await decide({ dealId, topics: ["team"], decision: "One engineer", decidedBy: "Jo Outside", decidedAt: "2026-10-01T10:00:00Z" });
      expect(earlier).toMatchObject({ superseded: [], supersededBy: later.id });
      expect((await dec.listDecisions(db, { dealId, topic: "team" })).rows.map((r) => r.id)).toEqual([later.id]);
    });

    it("keeps every decision standing on a cumulative topic and under other, unless one names what it replaces", async () => {
      const a = await decide({ dealId, topics: ["messaging"], decision: "Never mention the proof of concept", decidedBy: "Jo Outside" });
      const b = await decide({ dealId, topics: ["messaging"], decision: "Never talk the builder down", decidedBy: "Jo Outside" });
      expect(b.superseded).toEqual([]);
      const x = await decide({ dealId, decision: "Unclassified one", decidedBy: "Jo Outside" });
      const y = await decide({ dealId, decision: "Unclassified two", decidedBy: "Jo Outside" });
      expect(x.topics).toEqual(["other"]);
      expect(y.superseded).toEqual([]);
      const neverSay = (await dec.listDecisions(db, { dealId, topic: "messaging" })).rows.map((r) => r.id);
      expect(neverSay.toSorted()).toEqual([a.id, b.id].toSorted());
      const c = await decide({ dealId, topics: ["messaging"], decision: "Never mention the proof of concept, nor its code", decidedBy: "Jo Outside", supersedes: [a.id] });
      expect(c.superseded).toEqual([a.id]);
      await expect(decide({ dealId, topics: ["messaging"], decision: "x", decidedBy: "Jo Outside", supersedes: ["dcn_nope"] })).rejects.toThrow(/not a current deal decision/);
    });

    it("follows the topic's role when an instance takes cumulative off it", async () => {
      await db.transaction((tx) => lists.changeOptionListItem(tx, adminId, { list: "decision_topic", key: "messaging", role: null }));
      const listed = await lists.optionList(db, "decision_topic");
      expect(listed.find((o) => o.key === "messaging")?.role).toBeNull();
      expect(listed.find((o) => o.key === "scope")?.role).toBe("cumulative");
      const replacing = await decide({ dealId, topics: ["messaging"], decision: "Never say anything about the old vendor", decidedBy: "Jo Outside" });
      expect(replacing.superseded.length).toBeGreaterThan(0);
    });

    it("gives a deal its company's and the global decisions, the global ones from every client", async () => {
      const house = await decide({ companyId: otherCompanyId, scope: "global", topics: ["terms"], decision: "The price does not change if delivery takes longer", decidedBy: "Jo Outside" });
      const onDeal = await dec.listDecisions(db, { dealId });
      const scopes = new Set(onDeal.rows.map((r) => r.scope));
      expect(scopes).toEqual(new Set(["deal", "company", "global"]));
      expect(onDeal.rows.map((r) => r.id)).toContain(house.id);
      expect((await dec.listDecisions(db, { companyId: otherCompanyId })).rows.map((r) => r.id)).toContain(house.id);
      expect((await dec.listDecisions(db, { scope: "global" })).rows.map((r) => r.id)).toContain(house.id);
      await expect(dec.listDecisions(db, {})).rejects.toThrow(/Name a companyId or a dealId/);
    });

    it("refuses an agent identity as the one who decided, however it is named, and lets it record a person's", async () => {
      for (const decidedBy of [agentId, `Helper Agent ${stamp}`, `${agentId}@test.local`]) {
        await expect(decide({ companyId, topics: ["price"], decision: "x", decidedBy }, { userId: agentId, role: "member" })).rejects.toThrow(
          /is an agent identity, and only a person can decide/,
        );
      }
      const onBehalf = await decide({ companyId, topics: ["technical"], decision: "Hosted in the client's name", decidedBy: `Morgan Member ${stamp}` }, { userId: agentId, role: "member" });
      expect(onBehalf).toMatchObject({ decidedByUserId: memberId, decidedBy: `Morgan Member ${stamp}` });
      const [row] = await db.select().from(schema.decisions).where(eq(schema.decisions.id, onBehalf.id));
      expect(row?.recordedBy).toBe(agentId);
      const outsider = await decide({ companyId, topics: ["technical"], decision: "Their own servers", decidedBy: "Their CTO" });
      expect(outsider).toMatchObject({ decidedByUserId: null, decidedBy: "Their CTO" });
      await expect(decide({ companyId, topics: ["price"], decision: "x", decidedBy: "usr_unknown0000" })).rejects.toThrow(/No member has the id/);
    });

    it("refuses a topic the instance does not offer, and a deal decision without a deal", async () => {
      await expect(decide({ companyId, topics: ["weather"], decision: "x", decidedBy: "Jo" })).rejects.toThrow(/is not a decision topic here/);
      await expect(decide({ companyId, scope: "deal", decision: "x", decidedBy: "Jo" })).rejects.toThrow(/needs the dealId/);
      await expect(decide({ dealId, companyId: otherCompanyId, decision: "x", decidedBy: "Jo" })).rejects.toThrow(/belongs to/);
    });
  });

  describe("what the risk review asked for", () => {
    it("stores the text with each credential replaced, keeps the file as uploaded, and lets only a manager download it", async () => {
      const bytes = Buffer.from("Handover\npassword: Tr0ub4dor&3xq\nThanks\n");
      const created = await add({ companyId: otherCompanyId, title: "Handover", bytes, fileName: "handover.txt" });
      expect(created.protected?.findings).toEqual([{ kind: "password-assignment", line: 2 }]);
      const [version] = await db.select().from(schema.documentVersions).where(eq(schema.documentVersions.id, created.versionId));
      expect(version!.text).toBe("Handover\npassword: [credential removed]\nThanks\n");
      expect(await documentStore.getObject(version!.storeKey!)).toEqual(bytes);
      expect((await docs.getDocument(db, admin, { id: created.id })).text).not.toContain("Tr0ub4dor");
      await expect(docs.versionDownload(db, member, created.versionId)).rejects.toThrow(/only a manager can download it|managers only/); // confidential on arrival, so the default refuses first
      expect((await docs.versionDownload(db, admin, created.versionId)).storeKey).toBe(version!.storeKey);
    });

    it("keeps a file whose text could not be read, says why, and answers a retry without reading it again", async () => {
      const original = content.reader.read;
      let reads = 0;
      content.reader.read = async () => {
        reads += 1;
        return { error: "unreadable", reason: "memory" };
      };
      try {
        const bytes = Buffer.from(`PK\u0003\u0004 ${stamp} pretend this is a zip bomb`);
        const created = await add({ companyId: otherCompanyId, title: "Big export", bytes, fileName: "export.docx" });
        expect(created).toMatchObject({ extraction: "none", textChars: 0, textTruncated: false });
        expect(created.extractionNote).toMatch(/more memory than one document is allowed/);
        expect(reads).toBe(1);
        const again = await add({ companyId: otherCompanyId, title: "Big export", bytes, fileName: "export.docx" });
        expect(again).toMatchObject({ id: created.id, versionId: created.versionId, unchanged: true });
        expect(reads).toBe(1);
      } finally {
        content.reader.read = original;
      }
    });

    it("keeps the text to the cap and says it was cut", async () => {
      const original = content.reader.read;
      content.reader.read = async () => ({ file: { kind: "text", mime: null, text: "x".repeat(100), truncated: true, hits: [] } });
      try {
        const created = await add({ companyId: otherCompanyId, title: "Huge log", bytes: Buffer.from(`log ${stamp}`), fileName: "log.txt" });
        expect(created).toMatchObject({ textChars: 100, textTruncated: true });
        expect(created.extractionNote).toMatch(/The text stops at 10,000,000 characters/);
      } finally {
        content.reader.read = original;
      }
    });

    it("saves the same content once, so a client that retries after a timeout gets what it already made", async () => {
      const first = await add({ companyId: otherCompanyId, dealId: null, title: "Minutes", text: `Same minutes ${stamp}` });
      const second = await add({ companyId: otherCompanyId, title: "Minutes, again", text: `Same minutes ${stamp}` });
      expect(second).toMatchObject({ id: first.id, versionId: first.versionId, unchanged: true });
      const same = await docs.addDocumentVersion(db, member, { documentId: first.id, text: `Same minutes ${stamp}` });
      expect(same).toMatchObject({ versionId: first.versionId, version: 1, unchanged: true });
      const changed = await docs.addDocumentVersion(db, member, { documentId: first.id, text: `Changed minutes ${stamp}` });
      expect(changed).toMatchObject({ version: 2 });
      expect(changed.unchanged).toBeUndefined();
    });

    it("rewrites its own timeline entries in the confidential wording when a document becomes confidential", async () => {
      const created = await add({ companyId: otherCompanyId, title: "Pricing sheet", kind: "proposal", text: `prices ${stamp}` });
      const approved = await db.transaction((tx) => docs.setDocumentStatus(tx, admin, { documentId: created.id, status: "approved" }));
      const sent = await db.transaction((tx) => docs.markDocumentSent(tx, admin, { versionId: created.versionId, channel: "data_room", email: "buyer@elsewhere.test" }));
      await db.transaction((tx) => docs.updateDocument(tx, admin, { documentId: created.id, confidential: true }));
      const titles = (await db.select({ id: schema.activities.id, title: schema.activities.title }).from(schema.activities).where(inArray(schema.activities.id, [approved.activityId!, sent.activityId])))
        .map((a) => a.title)
        .toSorted();
      expect(titles).toEqual(["Approved a confidential document, version 1", "Sent a confidential document, version 1, to buyer@elsewhere.test through a data room"]);
    });

    it("draws the first window of a long profile and says there is more", async () => {
      const company = newId("cmp");
      await db.insert(schema.companies).values({ id: company, name: `Profiled ${stamp}` });
      try {
        await add({ companyId: company, title: "Profile", kind: "profile", text: "p".repeat(30_000) });
        const shown = await docs.companyProfile(db, member, company);
        expect(shown).toMatchObject({ totalChars: 30_000, more: true });
        expect(shown!.text).toHaveLength(docs.PROFILE_WINDOW);
        expect(await docs.companyProfile(db, member, otherCompanyId)).toBeNull();
      } finally {
        await db.delete(schema.documents).where(eq(schema.documents.companyId, company));
        await db.delete(schema.companies).where(eq(schema.companies.id, company));
      }
    });

    it("retires a deal's own decisions with the deal, and keeps them as history", async () => {
      const shortDeal = newId("dl");
      await db.insert(schema.deals).values({ id: shortDeal, pipelineId, stageId, contactId, companyId, title: "Short-lived" });
      const decided = await db.transaction((tx) => dec.recordDecision(tx, member, { dealId: shortDeal, topics: ["price"], decision: "Half price", decidedBy: "Jo" }));
      await db.delete(schema.deals).where(eq(schema.deals.id, shortDeal));
      const [row] = await db.select().from(schema.decisions).where(eq(schema.decisions.id, decided.id));
      expect(row).toMatchObject({ dealId: null, scope: "deal", supersededBy: null });
      expect(row!.supersededAt).not.toBeNull();
      expect((await dec.listDecisions(db, { companyId })).rows.map((r) => r.id)).not.toContain(decided.id);
      expect((await dec.listDecisions(db, { companyId, includeSuperseded: true })).rows.map((r) => r.id)).toContain(decided.id);
    });

    it("pages the decisions and says how many there are", async () => {
      const page = await dec.listDecisions(db, { companyId, includeSuperseded: true, limit: 1 });
      expect(page.rows).toHaveLength(1);
      expect(page.total).toBeGreaterThan(1);
      const next = await dec.listDecisions(db, { companyId, includeSuperseded: true, limit: 1, offset: 1 });
      expect(next.rows[0]!.id).not.toBe(page.rows[0]!.id);
    });
  });

  describe("the two option lists", () => {
    it("keeps the profile kind, and gives a role only where its list has one", async () => {
      await expect(db.transaction((tx) => lists.changeOptionListItem(tx, adminId, { list: "document_kind", key: "profile", archived: true }))).rejects.toThrow(
        /stays on the list/,
      );
      const renamed = await db.transaction((tx) => lists.changeOptionListItem(tx, adminId, { list: "document_kind", key: "profile", label: "Company profile" }));
      expect(renamed.find((o) => o.key === "profile")).toMatchObject({ label: "Company profile", system: true, active: true });
      await db.transaction((tx) => lists.changeOptionListItem(tx, adminId, { list: "document_kind", key: "profile", label: "Profile" }));
      await expect(db.transaction((tx) => lists.changeOptionListItem(tx, adminId, { list: "document_kind", key: "deck", role: "cumulative" }))).rejects.toThrow(/takes no role/);
      await expect(db.transaction((tx) => lists.changeOptionListItem(tx, adminId, { list: "decision_topic", key: "price", role: "stands" }))).rejects.toThrow(/role is cumulative/);
    });

    it("rides list_picklists and set_picklist_option, role included, while the documents module is on", async () => {
      const tools = buildWriteLayer(admin).picklists!;
      const all = (await tools.listPicklists({})) as Array<{ list: string; options: Array<{ key?: string; role?: string | null }> }>;
      expect(all.map((l) => l.list)).toEqual(expect.arrayContaining(["lead_source", "call_outcome", "document_kind", "decision_topic"]));
      const set = (await tools.setPicklistOption({ list: "decision_topic", value: "messaging", role: "cumulative" })) as Array<{ key: string; role?: string | null }>;
      expect(set.find((o) => o.key === "messaging")?.role).toBe("cumulative");
      await expect(tools.setPicklistOption({ list: "lead_source", value: "referral", role: "cumulative" })).rejects.toThrow(/takes no role/);
      await expect(tools.setPicklistOption({ list: "document_kind", value: "deck", tone: "good" })).rejects.toThrow(/no tone or default/);
    });

    // The version before migration 0142 took cumulative; a connected client may still send it.
    it("takes set_picklist_option's cumulative as role's older spelling over the real server, and refuses it where role is refused", async () => {
      const { buildServer } = await import("@/mcp/server");
      const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
      const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
      const server = buildServer(crm, buildWriteLayer(admin), admin);
      const client = new Client({ name: "client-record", version: "0.0.0" });
      const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);
      const set = async (args: Record<string, unknown>) => {
        const res = (await client.callTool({ name: "set_picklist_option", arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
        return { isError: Boolean(res.isError), text: res.content[0]!.text };
      };
      const roleOf = async (key: string) => (await lists.optionList(db, "decision_topic")).find((o) => o.key === key)?.role;

      expect((await set({ list: "decision_topic", value: "messaging", cumulative: false })).isError).toBe(false);
      expect(await roleOf("messaging")).toBeNull();
      expect((await set({ list: "decision_topic", value: "messaging", cumulative: true })).isError).toBe(false);
      expect(await roleOf("messaging")).toBe("cumulative");
      const clash = await set({ list: "decision_topic", value: "messaging", cumulative: false, role: "cumulative" });
      expect(clash.isError).toBe(true);
      expect(clash.text).toMatch(/disagree.*send role alone/);
      expect(await roleOf("messaging")).toBe("cumulative");
      for (const [list, value] of [["lead_source", "referral"], ["document_kind", "deck"]]) {
        for (const cumulative of [true, false]) {
          const wrong = await set({ list, value, cumulative });
          expect(wrong.isError).toBe(true);
          expect(wrong.text).toMatch(/takes no role/);
        }
      }
      await client.close();
    });

    it("offers a topic a manager adds, and refuses it on a new decision once it is archived", async () => {
      const added = await db.transaction((tx) => lists.changeOptionListItem(tx, adminId, { list: "decision_topic", key: `Budget ${stamp}`, add: true, role: "cumulative" }));
      expect(added.find((o) => o.key === `budget_${stamp}`)).toMatchObject({ label: `Budget ${stamp}`, role: "cumulative", active: true });
      const held = await db.transaction((tx) => dec.recordDecision(tx, member, { companyId, topics: [`budget_${stamp}`], decision: "Within the year's budget", decidedBy: "Jo" }));
      await db.transaction((tx) => lists.changeOptionListItem(tx, adminId, { list: "decision_topic", key: `budget_${stamp}`, archived: true }));
      await expect(db.transaction((tx) => dec.recordDecision(tx, member, { companyId, topics: [`budget_${stamp}`], decision: "Another", decidedBy: "Jo" }))).rejects.toThrow(
        /is not a decision topic here/,
      );
      // The decision that holds it keeps it, and reads it by key.
      expect((await dec.listDecisions(db, { companyId, topic: `budget_${stamp}` })).rows.map((r) => r.id)).toEqual([held.id]);
    });
  });

  describe("a company merge", () => {
    it("moves every document and decision to the keeper, keeps its profile and retires the other", async () => {
      const keeperProfile = (await docs.companyProfile(db, admin, companyId))!.documentId;
      const loserProfile = await add({ companyId: loserId, title: "Duplicate profile", kind: "profile", text: "older" });
      const loserDoc = await add({ companyId: loserId, title: "Audit on the duplicate", kind: "report", text: "x" });
      const approval = await db.transaction((tx) => docs.setDocumentStatus(tx, admin, { documentId: loserDoc.id, status: "approved" }));
      const loserDecision = await db.transaction((tx) => dec.recordDecision(tx, member, { companyId: loserId, topics: ["scope"], decision: "Both apps", decidedBy: "Jo" }));
      // Each company has a current price; after the merge the later one stands (the risk review).
      const keeperPrices = (await dec.listDecisions(db, { companyId, scope: "company", topic: "price" })).rows.map((r) => r.id);
      expect(keeperPrices).toHaveLength(1);
      const loserPrice = await db.transaction((tx) => dec.recordDecision(tx, member, { companyId: loserId, topics: ["price"], decision: "A day rate", decidedBy: "Jo" }));

      await db.transaction((tx) => mergeCompanies(tx, { keepId: companyId, mergeIds: [loserId] }, adminId));

      const moved = await db.select().from(schema.documents).where(inArray(schema.documents.id, [loserProfile.id, loserDoc.id]));
      expect(moved.every((d) => d.companyId === companyId)).toBe(true);
      expect(moved.find((d) => d.id === loserProfile.id)?.status).toBe("retired");
      expect((await docs.companyProfile(db, admin, companyId))!.documentId).toBe(keeperProfile);
      const [decision] = await db.select().from(schema.decisions).where(eq(schema.decisions.id, loserDecision.id));
      expect(decision?.companyId).toBe(companyId);
      expect((await dec.listDecisions(db, { companyId, scope: "company", topic: "price" })).rows.map((r) => r.id)).toEqual([loserPrice.id]);
      const [older] = await db.select().from(schema.decisions).where(eq(schema.decisions.id, keeperPrices[0]!));
      expect(older?.supersededBy).toBe(loserPrice.id);
      const [entry] = await db.select().from(schema.activities).where(eq(schema.activities.id, approval.activityId!));
      expect(entry?.subjectId).toBe(companyId);
      expect(await db.select().from(schema.companies).where(eq(schema.companies.id, loserId))).toEqual([]);
    });
  });

  describe("over MCP", () => {
    it("reads one timeline entry with its body uncut", async () => {
      const id = newId("act");
      const body = "Quoted reply. ".repeat(1_000);
      await db.insert(schema.activities).values({ id, kind: "email_sent", subjectType: "company", subjectId: companyId, title: "Re: next steps", body });
      const note = (await crm.getActivity(id)) as { body: string; id: string };
      expect(note).toMatchObject({ id, body });
      expect(note.body.length).toBe(14_000);
      await expect(crm.getActivity("act_missing")).rejects.toThrow(/No timeline entry/);
    });

    it("decodes a file sent as base64 and stores it, and refuses everything while the module is off", async () => {
      const tools = buildWriteLayer(member).clientRecord!;
      const added = (await tools.addDocument({
        companyId,
        title: "Minutes",
        fileBase64: Buffer.from("We agreed on a pilot.").toString("base64"),
        fileName: "minutes.txt",
      })) as { id: string; kind: string; versionId: string };
      createdDocs.push(added.id);
      expect(added.kind).toBe("call_summary");
      expect(((await tools.getDocument({ id: added.id })) as { text: string }).text).toBe("We agreed on a pilot.");

      const before = process.env.DISABLED_MODULES;
      process.env.DISABLED_MODULES = "documents";
      try {
        await expect(tools.listDocuments({ companyId })).rejects.toThrow(/documents module is switched off/);
        await expect(tools.recordDecision({ companyId, decision: "x", decidedBy: "Jo" })).rejects.toThrow(/switched off/);
      } finally {
        if (before === undefined) delete process.env.DISABLED_MODULES;
        else process.env.DISABLED_MODULES = before;
      }
      const left = await db.execute(raw`SELECT count(*)::int AS n FROM documents WHERE id = ${added.id}`);
      expect([...left][0]).toEqual({ n: 1 });
    });
  });
});
