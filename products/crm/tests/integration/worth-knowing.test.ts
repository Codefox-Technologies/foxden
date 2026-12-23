import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SUITE_DOOR_HEADER } from "@codefox/shared/suite/message.ts";
import { newId } from "@/common/ids";

const refused = vi.hoisted(() => new Set<string>());
vi.mock("@/modules/access/feed", async (original) => ({
  ...(await original<typeof import("@/modules/access/feed")>()),
  decideAccess: async (userId: string) => ({ allow: !refused.has(userId), reason: "test" }),
}));
const secret = (app: string) => `worth-knowing-${app}-0123456789abcdef-01234`;
process.env.CAPE_FENNEC_SECRET = secret("cape");
process.env.ARCTIC_WEBHOOK_SECRET = secret("recall");
process.env.RECALL_ORIGIN = "https://meet.test.invalid";

describe("what is worth knowing before talking to them", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let ask: (contactIds: string[], from?: AppId, reader?: string) => Promise<Array<{ contactIds: string[]; lines: string[] }>>;
  let stage: { id: string; pipelineId: string };

  const stamp = Date.now().toString(36);
  const reader = `thandi-know-${stamp}@codefox.test`;
  const userId = newId("usr");
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

  const contact = async (firstName: string) => {
    const id = newId("con");
    await db.insert(schema.contacts).values({ id, firstName, lastName: "Test" });
    return id;
  };
  const deal = async (contactId: string) => {
    const id = newId("dl");
    await db.insert(schema.deals).values({ id, pipelineId: stage.pipelineId, stageId: stage.id, contactId, title: `Racking ${stamp}`, status: "open", currency: "GBP" });
    return id;
  };
  type Entry = Partial<typeof import("@/db/schema").activities.$inferInsert> & { kind: "note" | "call" | "meeting" | "system"; contactId: string };
  const entry = (over: Entry) =>
    db.insert(schema.activities).values({ id: newId("act"), subjectType: over.dealId ? "deal" : "contact", subjectId: over.dealId ?? over.contactId, title: "Entry", ...over });

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    const { suiteCall } = await import("@codefox/shared/suite/call.ts");
    const { contactWorthKnowing } = await import("@codefox/shared/suite/fennec-messages.ts");
    const { POST } = await import("@/app/api/suite/call/route");
    ask = async (contactIds, from = "cape", as = reader) => {
      const said = await suiteCall(contactWorthKnowing, { reader: as, contactIds }, {
        from, to: "fennec", peer: { origin: "https://crm.test.invalid", secret: secret(from) }, timeoutMs: 10_000,
        fetchImpl: ((url: string, init: RequestInit) => POST(new Request(url, init))) as typeof fetch,
      });
      if (!said.ok) throw new Error(JSON.stringify(said));
      return said.data.records;
    };
    await db.insert(schema.users).values({ id: userId, email: reader, name: "Thandi", role: "member" });
    stage = (await db.select().from(schema.pipelineStages).limit(1))[0]!;
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => sql.end({ timeout: 5 }));

  it("says what somebody new wrote, and nothing of somebody there is nothing on", async () => {
    const [ana, lee] = [await contact("Ana"), await contact("Lee")];
    await entry({ kind: "system", contactId: ana, title: "Lead captured", body: "We need racking for a new warehouse in Leeds. Can you call before Friday?", payload: { leadId: "ld_1", source: "website" }, occurredAt: ago(1) });
    const told = await ask([ana, lee]);
    expect(told).toEqual([{ contactIds: [ana], lines: [expect.stringMatching(/^They wrote, .+: We need racking for a new warehouse in Leeds\.$/)] }]);
  });

  it("tells one opportunity once: the quote not answered, what is still to do, and what was last said", async () => {
    const [ana, sam] = [await contact("Ana"), await contact("Sam")];
    const dealId = await deal(ana);
    await db.insert(schema.dealContacts).values({ id: newId("dct"), dealId, contactId: sam });
    const quote = (no: number, status: string, value: bigint) =>
      db.insert(schema.proposals).values({ id: newId("prp"), dealId, name: "Racking", status, quoteNo: no, quotePrefix: "Q-", valueCentimes: value, currency: "GBP" });
    await quote(1, "rejected", 900_000n);
    await quote(2, "sent", 1_240_000n);
    await quote(3, "draft", 1n);
    const task = (title: string, over: object = {}) => db.insert(schema.tasks).values({ id: newId("tsk"), title, dealId, contactId: ana, ownerId: userId, ...over });
    await task("Send the floor plan.", { dueAt: ago(-3) });
    await task("Ask about access");
    await task("Reply to the enquiry", { dueAt: ago(2), slaKind: "first_response" });
    await task("Old", { completedAt: ago(1) });
    await entry({ kind: "call", contactId: ana, dealId, outcomeSummary: "They want delivery in two parts. Price is fine.", occurredAt: ago(2) });
    await entry({ kind: "note", contactId: ana, dealId, body: "Re: racking", payload: { source: "gmail-sync" }, occurredAt: ago(1) });
    await entry({ kind: "meeting", contactId: ana, dealId, body: "Still to come", occurredAt: ago(-1) });

    const told = await ask([ana, sam]);
    expect(told).toHaveLength(1);
    expect([...told[0]!.contactIds].sort()).toEqual([ana, sam].sort());
    expect(told[0]!.lines).toEqual([
      "Waiting for their answer: quote Q-2, 12 400 GBP",
      expect.stringMatching(/^Still to do: Send the floor plan, due .+, and 1 more$/),
      expect.stringMatching(/^Last call, .+: They want delivery in two parts\.$/),
    ]);

    // Out for signature comes before the quote; an answered quote says nothing.
    await db.insert(schema.dealPapers).values({ id: newId("ppr"), dealId, kind: "nda", status: "sent", sentAt: ago(1) });
    expect((await ask([ana]))[0]!.lines[0]).toMatch(/^Waiting for their signature: .+, sent /);
    await sql`delete from deal_papers where deal_id = ${dealId}`;
    await sql`update proposals set status = 'accepted' where deal_id = ${dealId} and quote_no = 2`;
    expect((await ask([ana]))[0]!.lines[0]).toMatch(/^Still to do/);
  });

  it("counts what our side agreed in a meeting only as Arctic has it now", async () => {
    const ana = await contact("Ana");
    const dealId = await deal(ana);
    const meetingId = `mtg_${stamp}`;
    await entry({ kind: "meeting", contactId: ana, dealId, title: "Meeting", outcomeSummary: "Agreed the layout.", payload: { source: "recall", recallMeetingId: meetingId }, occurredAt: ago(1) });
    const items = (done: boolean) => [{ text: "Send the drawings", owner: null, ownerEmail: null, done, due: null }];
    const door = { headers: { [SUITE_DOOR_HEADER]: "1" } };
    const arctic = (answer: () => Response) => vi.stubGlobal("fetch", async () => answer());

    arctic(() => Response.json({ meetings: [{ meetingId, items: items(false) }] }, door));
    expect((await ask([ana], "recall"))[0]!.lines).toEqual(["Still to do: Send the drawings", expect.stringMatching(/^Last meeting, .+: Agreed the layout\.$/)]);
    arctic(() => Response.json({ meetings: [{ meetingId, items: items(true) }] }, door));
    expect((await ask([ana]))[0]!.lines).toHaveLength(1);
    // Arctic is down: nothing it might have ticked is said to be waiting, and the rest still is.
    arctic(() => new Response(null, { status: 502 }));
    expect((await ask([ana]))[0]!.lines).toEqual([expect.stringMatching(/^Last meeting/)]);
  });

  it("answers nothing to somebody who may not open Fennec, nor about an archived person", async () => {
    const ana = await contact("Ana");
    await entry({ kind: "note", contactId: ana, body: "Prefers mornings.", occurredAt: ago(1) });
    expect(await ask([ana])).toHaveLength(1);
    expect(await ask([ana], "cape", `nobody-${stamp}@codefox.test`)).toEqual([]);
    refused.add(userId);
    expect(await ask([ana])).toEqual([]);
    refused.clear();
    await sql`update contacts set archived_at = now() where id = ${ana}`;
    expect(await ask([ana])).toEqual([]);
  });
});
