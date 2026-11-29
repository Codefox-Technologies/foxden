import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

// Before anything reads env(): the nightly engagement rollup reads real
// mailboxes, so it runs with the google provider, against a stub Gmail.
process.env.GOOGLE_PROVIDER = "google";
process.env.GOOGLE_SA_KEY_BASE64 = "integration-stub-key";
delete process.env.ENGAGEMENT_MAILBOXES;

const mailboxesRead: string[] = [];
vi.mock("@/modules/integrations/google/google-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/integrations/google/google-api")>()),
  mailboxWindow: async (mailbox: string) => {
    mailboxesRead.push(mailbox);
    return [];
  },
}));

/**
 * The company's agent as a Fennec user (`users.kind = 'agent'`), against a real
 * Postgres: it is labelled where people are listed, credited by name where it
 * acts, and left out wherever Fennec assumes a human.
 */
describe("the agent user", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");

  const AGENT = newId("usr");
  const PERSON = newId("usr");
  const ADMIN = newId("usr");
  const made = [AGENT, PERSON, ADMIN];
  const contactIds: string[] = [];
  const companyIds: string[] = [];

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    await db.insert(schema.users).values([
      { id: AGENT, email: `${AGENT}@agents.test.local`, name: "Fox (agent)", role: "member", kind: "agent" },
      { id: PERSON, email: `${PERSON}@test.local`, name: "Person", role: "member" },
      { id: ADMIN, email: `${ADMIN}@test.local`, name: "Admin", role: "admin" },
    ]);
  });

  afterAll(async () => {
    const { inArray } = await import("drizzle-orm");
    await db.delete(schema.activities).where(inArray(schema.activities.contactId, contactIds));
    await db.delete(schema.companyEngagement).where(inArray(schema.companyEngagement.companyId, companyIds));
    await db.delete(schema.contacts).where(inArray(schema.contacts.id, contactIds));
    await db.delete(schema.companies).where(inArray(schema.companies.id, companyIds));
    await db.delete(schema.users).where(inArray(schema.users.id, made));
  });

  /** Run `fn` with every other account switched off, then put everything back. */
  async function aloneWith<T>(ids: string[], fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>) {
    const { and, isNull, notInArray, TransactionRollbackError } = await import("drizzle-orm");
    let result: T | undefined;
    await db
      .transaction(async (tx) => {
        await tx
          .update(schema.users)
          .set({ disabledAt: new Date() })
          .where(and(isNull(schema.users.disabledAt), notInArray(schema.users.id, ids)));
        result = await fn(tx);
        tx.rollback();
      })
      .catch((err: unknown) => {
        if (!(err instanceof TransactionRollbackError)) throw err;
      });
    return result as T;
  }

  it("is never picked by round-robin, even when it carries the lightest load", async () => {
    const { pickRoundRobinOwner } = await import("@/modules/automations/service");
    // The person already has an open deal and the agent has none, so a
    // least-loaded pick that saw the agent would choose it.
    const picked = await aloneWith([AGENT, PERSON], async (tx) => {
      const brandId = newId("br");
      const pipelineId = newId("pip");
      const stageId = newId("stg");
      await tx.insert(schema.brands).values({ id: brandId, slug: brandId, name: "RR Brand" });
      await tx.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "RR Pipeline" });
      await tx.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Open", slug: "open", position: 0 });
      const contactId = newId("cnt");
      const email = `${contactId}@rr.test`.toLowerCase();
      await tx.insert(schema.contacts).values({ id: contactId, firstName: "R", lastName: "R", email, normalizedEmail: email, source: "manual" });
      await tx.insert(schema.deals).values({ id: newId("dl"), pipelineId, stageId, contactId, ownerId: PERSON, status: "open", title: "Busy" });
      return pickRoundRobinOwner(tx);
    });
    expect(picked).toBe(PERSON);
    // With nobody but the agent active, there is nobody to rotate to.
    expect(await aloneWith([AGENT], (tx) => pickRoundRobinOwner(tx))).toBeNull();
  });

  it("is labelled in the roster and in list_users, and keeps its member role", async () => {
    const { teamRoster } = await import("@/modules/access/roster");
    const { listUsers } = await import("@/modules/auth/service");
    const roster = await teamRoster(db);
    expect(roster.find((m) => m.id === AGENT)).toMatchObject({ kind: "agent", role: "member", name: "Fox (agent)" });
    expect(roster.find((m) => m.id === PERSON)).toMatchObject({ kind: "person" });
    expect((await listUsers(db)).find((u) => u.id === AGENT)).toMatchObject({ kind: "agent" });
  });

  it("is credited by name on the timeline for a note it adds through MCP", async () => {
    const { buildWriteLayer } = await import("@/mcp/runtime");
    const { timelineFor } = await import("@/modules/activities/service");
    const contactId = newId("cnt");
    contactIds.push(contactId);
    const email = `${contactId}@client.test`.toLowerCase();
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Client",
      lastName: "Person",
      email,
      normalizedEmail: email,
      source: "manual",
    });
    await buildWriteLayer({ userId: AGENT, role: "member" }).addNote({ contactId, body: "Followed up by the agent." });

    const [note] = await timelineFor(db, { contactId });
    expect(note).toMatchObject({ kind: "note", actorUserId: AGENT, body: "Followed up by the agent." });
    // The detail pages name the actor from `users.name`, read exactly so.
    const { eq } = await import("drizzle-orm");
    const [actor] = await db
      .select({ name: schema.users.name })
      .from(schema.users)
      .where(eq(schema.users.id, note!.actorUserId!));
    expect(actor!.name).toBe("Fox (agent)");
  });

  it("is not read as a mailbox by the engagement rollup", async () => {
    const { runEngagementRecompute } = await import("@/modules/integrations/google/engagement-job");
    // The rollup stops before reading anything unless some contact maps a
    // domain to a company.
    const companyId = newId("cmp");
    companyIds.push(companyId);
    await db.insert(schema.companies).values({ id: companyId, name: `Engaged ${companyId}` });
    const contactId = newId("cnt");
    contactIds.push(contactId);
    const email = `${contactId}@engaged-${companyId}.test`.toLowerCase();
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Engaged",
      lastName: "Client",
      email,
      normalizedEmail: email,
      companyId,
      source: "manual",
    });

    mailboxesRead.length = 0;
    await db.transaction((tx) => runEngagementRecompute(tx));
    expect(mailboxesRead).toContain(`${PERSON}@test.local`.toLowerCase());
    expect(mailboxesRead).not.toContain(`${AGENT}@agents.test.local`.toLowerCase());
  });

  it("is left out of push reach, where it would only read as unreachable", async () => {
    const { buildWriteLayer } = await import("@/mcp/runtime");
    const reach = (await buildWriteLayer({ userId: ADMIN, role: "admin" }).pushReach()) as { userId: string }[];
    expect(reach.some((r) => r.userId === PERSON)).toBe(true);
    expect(reach.some((r) => r.userId === AGENT)).toBe(false);
  });
});
