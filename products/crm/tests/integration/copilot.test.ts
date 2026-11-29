import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { CompletionRequest, LlmClient } from "@codefox/shared/ai/index.ts";
import { newId } from "@/common/ids";

// Codefox Admin connected, so the copilot has AI (`features.llm()`); the
// gateway itself is the scripted client below.
process.env.CODEFOX_AUTH_ORIGIN = process.env.CODEFOX_AUTH_ORIGIN || "https://admin.test.invalid";
process.env.CODEFOX_AUTH_FEED_SECRET = process.env.CODEFOX_AUTH_FEED_SECRET || "integration-suite-feed-secret-0000000";

/**
 * The CRM Copilot end to end, through its real routes, against a real
 * Postgres and Fennec's real MCP server in-process. Only two things are
 * stood in: the signed-in person (the session) and the AI gateway, which
 * answers from a script and keeps every prompt it was sent.
 */

type Person = { id: string; email: string; name: string; role: "admin" | "member" };
const state = vi.hoisted(() => ({ user: null as Person | null, client: null as LlmClient | null }));
vi.mock("@/lib/session", () => ({ getAllowedUser: async () => state.user }));
vi.mock("@/modules/llm/gateway-node", () => ({ fennecGatewayClient: () => state.client }));

/** A gateway that answers with the next step of `script`, each a reply or a function of the request. */
function gateway(...script: Array<unknown | ((request: CompletionRequest) => unknown)>) {
  const asked: CompletionRequest[] = [];
  const client: LlmClient = {
    configured: true,
    provider: "fake-gateway",
    async complete(request) {
      asked.push(request);
      if (script.length === 0) throw new Error("the script ran out");
      const next = script.shift();
      const reply = typeof next === "function" ? (next as (r: CompletionRequest) => unknown)(request) : next;
      if (reply instanceof Error) throw reply;
      return JSON.stringify(reply);
    },
    async completeDetailed() {
      throw new Error("unused");
    },
  };
  state.client = client;
  return asked;
}

const unconfigured: LlmClient = {
  configured: false,
  provider: "none",
  async complete() {
    throw new Error("no_ai_provider_configured");
  },
  async completeDetailed() {
    throw new Error("no_ai_provider_configured");
  },
};

type Line = { type: string; [key: string]: unknown };

describe("the CRM Copilot", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let drizzle: typeof import("drizzle-orm");
  let turnPOST: typeof import("@/app/api/copilot/turn/route").POST;
  let proposalPOST: typeof import("@/app/api/copilot/proposals/[messageId]/route").POST;
  let threadsGET: typeof import("@/app/api/copilot/threads/route").GET;
  let threadGET: typeof import("@/app/api/copilot/threads/[id]/route").GET;
  let service: typeof import("@/modules/copilot/service");
  let settings: typeof import("@/modules/settings/registry");

  const person = (role: Person["role"], name: string): Person => {
    const id = newId("usr");
    return { id, email: `${id}@copilot.test.local`, name, role };
  };
  const DANA = person("member", "Dana Rep");
  const SIPHO = person("member", "Sipho Rep");
  const ADA = person("admin", "Ada Admin");
  let lead: { leadId: string; contactId: string };

  const signIn = (who: Person) => {
    state.user = who;
  };

  async function turn(body: Record<string, unknown>): Promise<{ status: number; lines: Line[]; body?: { error?: string } }> {
    const res = await turnPOST(
      new NextRequest("http://localhost/api/copilot/turn", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      }),
    );
    if (!res.headers.get("content-type")?.includes("ndjson")) return { status: res.status, lines: [], body: await res.json() };
    const text = await res.text();
    return { status: res.status, lines: text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line) };
  }

  async function decide(messageId: string, decision: "confirm" | "cancel") {
    const res = await proposalPOST(
      new NextRequest(`http://localhost/api/copilot/proposals/${messageId}`, { method: "POST", body: JSON.stringify({ decision }) }),
      { params: Promise.resolve({ messageId }) },
    );
    return { status: res.status, body: (await res.json()) as { status?: string; text?: string; links?: unknown[]; error?: string } };
  }

  const threadsOf = async (who: Person) =>
    db.select().from(schema.copilotThreads).where(drizzle.eq(schema.copilotThreads.userId, who.id));
  const messagesOf = async (threadId: string) =>
    db
      .select()
      .from(schema.copilotMessages)
      .where(drizzle.eq(schema.copilotMessages.threadId, threadId))
      .orderBy(schema.copilotMessages.createdAt, schema.copilotMessages.id);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    drizzle = await import("drizzle-orm");
    ({ POST: turnPOST } = await import("@/app/api/copilot/turn/route"));
    ({ POST: proposalPOST } = await import("@/app/api/copilot/proposals/[messageId]/route"));
    ({ GET: threadsGET } = await import("@/app/api/copilot/threads/route"));
    ({ GET: threadGET } = await import("@/app/api/copilot/threads/[id]/route"));
    service = await import("@/modules/copilot/service");
    settings = await import("@/modules/settings/registry");
    await db.insert(schema.users).values([DANA, SIPHO, ADA]);
    // Dana's lead, made the way an agent would make one, with a note on it.
    const runtime = await import("@/mcp/runtime");
    const write = runtime.buildWriteLayer({ userId: DANA.id, role: "member" });
    lead = (await write.createLead({
      name: "Thandi Nkosi",
      email: `thandi.${newId("x")}@kestrel-mining.test`,
      company: `Kestrel Mining ${newId("c")}`,
    })) as { leadId: string; contactId: string };
    await write.addNote({ contactId: lead.contactId, body: "Asked for a quote on the conveyor retrofit." });
  });

  afterEach(() => {
    delete process.env.DISABLED_MODULES;
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("answers about the lead on screen from the record itself, in one gateway call", async () => {
    signIn(DANA);
    const asked = gateway((request: CompletionRequest) => {
      // The lead was read before the model was asked anything.
      expect(request.user).toContain(`[1] get_lead {"id":"${lead.leadId}"} "Reading the lead": ok`);
      expect(request.user).toContain("Thandi");
      return { kind: "answer", text: `This is [Thandi Nkosi](/leads/${lead.leadId}), at Kestrel Mining.` };
    });
    const { status, lines } = await turn({
      message: "Who is this?",
      screen: { path: `/leads/${lead.leadId}?tab=notes`, title: "Kestrel Mining · Thandi Nkosi" },
      visited: [{ path: "/leads?status=new", title: "Leads", at: "2026-10-07T06:00:00Z" }],
    });
    expect(status).toBe(200);
    expect(lines.map((l) => l.type)).toEqual(["thread", "step", "step", "answer"]);
    expect(lines[1]).toMatchObject({ tool: "get_lead", label: "Reading the lead", status: "running" });
    expect(lines[2]).toMatchObject({ tool: "get_lead", status: "done" });
    expect(lines[3]).toMatchObject({ text: `This is [Thandi Nkosi](/leads/${lead.leadId}), at Kestrel Mining.` });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.user).toContain("- 10:00 [visit 1] Leads (/leads?status=new; page Leads)");

    const [thread] = await threadsOf(DANA);
    expect(thread).toMatchObject({ id: lines[0]!.threadId, title: "Who is this?" });
    const stored = await messagesOf(thread!.id);
    expect(stored.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(stored[0]!.screen).toMatchObject({ recordType: "lead", recordId: lead.leadId });
    expect(stored[1]!.steps).toEqual([{ tool: "get_lead", label: "Reading the lead", status: "done", ms: expect.any(Number) }]);
  });

  it("reads with get_lead and timeline in-process as a member, and remembers the conversation", async () => {
    signIn(DANA);
    const [thread] = await threadsOf(DANA);
    const asked = gateway(
      {
        kind: "tools",
        calls: [
          { tool: "get_lead", args: { id: lead.leadId }, label: "Reading the lead" },
          { tool: "timeline", args: { contactId: lead.contactId }, label: "Reading the timeline" },
        ],
      },
      (request: CompletionRequest) => {
        expect(request.user).toContain("Asked for a quote on the conveyor retrofit.");
        return { kind: "answer", text: "She asked for a quote: send it today." };
      },
    );
    const { lines } = await turn({ threadId: thread!.id, message: "What should I do next?", screen: null });
    expect(lines.filter((l) => l.type === "step").map((l) => `${l.tool}:${l.status}`).toSorted()).toEqual(
      ["get_lead:done", "get_lead:running", "timeline:done", "timeline:running"].toSorted(),
    );
    expect(lines.at(-1)).toMatchObject({ type: "answer", text: "She asked for a quote: send it today." });
    // The first turn is in the second's prompt, and the screen was not shared.
    expect(asked[0]!.user).toContain(`Copilot: This is [Thandi Nkosi](/leads/${lead.leadId})`);
    expect(asked[0]!.user).toContain("## On screen\nNot shared for this message.");
    expect(await messagesOf(thread!.id)).toHaveLength(4);
  });

  it("proposes a note, which runs only when its person confirms it, once, as them and via the copilot", async () => {
    signIn(DANA);
    const body = `Call back Thursday about the conveyor (${newId("n")}).`;
    gateway({ kind: "propose", tool: "add_note", args: { contactId: lead.contactId, body }, summary: "Add a note to Thandi Nkosi." });
    const { lines } = await turn({ message: "Note that I call her back on Thursday", screen: null });
    const proposal = lines.at(-1)!;
    expect(proposal).toMatchObject({ type: "proposal", tool: "add_note", summary: "Add a note to Thandi Nkosi.", args: { body } });
    const messageId = String(proposal.messageId);

    const notes = () =>
      db
        .select()
        .from(schema.activities)
        .where(drizzle.and(drizzle.eq(schema.activities.contactId, lead.contactId), drizzle.eq(schema.activities.body, body)));
    expect(await notes()).toHaveLength(0);

    // Somebody else cannot see it, let alone confirm it.
    signIn(SIPHO);
    expect(await decide(messageId, "confirm")).toMatchObject({ status: 404 });
    expect(await notes()).toHaveLength(0);

    signIn(DANA);
    expect(await decide(messageId, "confirm")).toEqual({
      status: 200,
      body: { status: "done", text: "Note added.", links: [{ label: "Open contact", href: `/contacts/${lead.contactId}` }] },
    });
    const [note] = await notes();
    expect(note).toMatchObject({ kind: "note", actorUserId: DANA.id });

    // On the MCP audit rail as Dana, under the copilot's key.
    const rail = await db
      .select({ payload: schema.mcpCallOut.payload })
      .from(schema.mcpCallOut)
      .where(drizzle.sql`${schema.mcpCallOut.payload} ->> 'identityRef' = ${DANA.id} and ${schema.mcpCallOut.payload} ->> 'tool' = 'add_note'`);
    expect(rail.map((r) => r.payload)).toEqual([expect.objectContaining({ keyRef: "copilot", status: "succeeded", app: "fennec" })]);

    // A second press does nothing, and says how the first ended: a first press
    // whose answer was lost on the way back is drawn as done, not as failed.
    expect(await decide(messageId, "confirm")).toEqual({
      status: 409,
      body: {
        error: "This change was already confirmed.",
        status: "done",
        text: "Note added.",
        links: [{ label: "Open contact", href: `/contacts/${lead.contactId}` }],
      },
    });
    expect(await notes()).toHaveLength(1);

    // The chat shows how it ended.
    const reopened = await (await threadGET(new Request("http://localhost"), { params: Promise.resolve({ id: String(lines[0]!.threadId) }) })).json();
    expect(reopened.messages.at(-1).proposal).toMatchObject({ status: "done", result: { text: "Note added." } });
  });

  it("cancels a proposal without running it, and will not run it afterwards", async () => {
    signIn(DANA);
    gateway({ kind: "propose", tool: "create_task", args: { title: "Send the conveyor quote", contactId: lead.contactId }, summary: "Create a task." });
    const { lines } = await turn({ message: "Remind me to send the quote", screen: null });
    const messageId = String(lines.at(-1)!.messageId);
    expect(await decide(messageId, "cancel")).toEqual({ status: 200, body: { status: "cancelled", text: "Cancelled. Nothing was changed.", links: [] } });
    expect(await decide(messageId, "confirm")).toEqual({
      status: 409,
      body: { error: "This change was cancelled.", status: "cancelled", text: "Cancelled. Nothing was changed.", links: [] },
    });
    const tasks = await db.select().from(schema.tasks).where(drizzle.eq(schema.tasks.title, "Send the conveyor quote"));
    expect(tasks).toHaveLength(0);
  });

  it("shows a change stuck at running for minutes as failed, with a word to check the record, and never runs it again", async () => {
    signIn(DANA);
    const threadId = newId("cpt");
    await db.insert(schema.copilotThreads).values({ id: threadId, userId: DANA.id, title: "Stuck" });
    const running = (startedAt: number) => ({
      tool: "add_note",
      args: { contactId: lead.contactId, body: "Stuck note." },
      summary: "Add a note.",
      status: "running" as const,
      startedAt: new Date(startedAt).toISOString(),
    });
    const [stuck, fresh] = [newId("cpm"), newId("cpm")];
    await db.insert(schema.copilotMessages).values([
      { id: stuck, threadId, role: "assistant", content: "Add a note.", proposal: running(Date.now() - 10 * 60_000) },
      { id: fresh, threadId, role: "assistant", content: "Add a note.", proposal: running(Date.now()) },
    ]);
    const read = (await (await threadGET(new Request("http://localhost"), { params: Promise.resolve({ id: threadId }) })).json()) as {
      messages: Array<{ id: string; proposal: { status: string; result?: { text: string } } }>;
    };
    const proposalOf = (id: string) => read.messages.find((m) => m.id === id)!.proposal;
    expect(proposalOf(stuck)).toMatchObject({ status: "failed", result: { text: service.STUCK_TEXT } });
    expect(proposalOf(fresh)).toMatchObject({ status: "running" });
    expect(proposalOf(fresh).result).toBeUndefined();
    // A press on the stuck one says the same, and the note is not written.
    expect(await decide(stuck, "confirm")).toMatchObject({ status: 409, body: { status: "failed", text: service.STUCK_TEXT } });
    expect(await db.select().from(schema.activities).where(drizzle.eq(schema.activities.body, "Stuck note."))).toHaveLength(0);
  });

  it("keeps a slow turn's connection open with a blank line every fifteen seconds", async () => {
    signIn(DANA);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      gateway(() => {
        // The gateway thinks for 31 seconds: two keep-alive lines go out meanwhile.
        vi.advanceTimersByTime(31_000);
        return { kind: "answer", text: "Done thinking." };
      });
      const res = await turnPOST(
        new NextRequest("http://localhost/api/copilot/turn", { method: "POST", body: JSON.stringify({ message: "A slow one", screen: null }) }),
      );
      const text = await res.text();
      expect(text).toMatch(/^\{"type":"thread"[^\n]*\}\n\n\n\{"type":"answer"[^\n]*"text":"Done thinking\."\}\n$/);
      // The interval stops with the turn.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers 404 everywhere, and asks the gateway nothing, when the module or the switch is off", async () => {
    signIn(DANA);
    const asked = gateway();
    const [thread] = await threadsOf(DANA);
    const everyRoute = async () => [
      (await turn({ message: "Hello", screen: null })).status,
      (await threadsGET()).status,
      (await threadGET(new Request("http://localhost"), { params: Promise.resolve({ id: thread!.id }) })).status,
      (await decide("cpm_1", "confirm")).status,
    ];

    process.env.DISABLED_MODULES = "copilot";
    expect(await everyRoute()).toEqual([404, 404, 404, 404]);
    delete process.env.DISABLED_MODULES;

    await db.transaction((tx) => settings.setSetting(tx, "copilot", "no", ADA.id));
    try {
      expect(await everyRoute()).toEqual([404, 404, 404, 404]);
    } finally {
      await db.transaction((tx) => settings.setSetting(tx, "copilot", "yes", ADA.id));
    }
    expect(asked).toEqual([]);
    expect((await threadsGET()).status).toBe(200);
  });

  it("is not there at all, every route a 404, when the server has no AI", async () => {
    signIn(SIPHO);
    const asked = gateway();
    const { features } = await import("@/config/env");
    const off = vi.spyOn(features, "llm").mockReturnValue(false);
    try {
      expect(await service.copilotOn(db)).toBe(false);
      expect((await turn({ message: "Hello?", screen: null })).status).toBe(404);
      expect((await threadsGET()).status).toBe(404);
      expect((await decide("cpm_1", "confirm")).status).toBe(404);
    } finally {
      off.mockRestore();
    }
    expect(asked).toEqual([]);
    expect(await service.copilotOn(db)).toBe(true);
  });

  it("says who turns AI on, not 'try again', when Codefox Admin refuses for Fennec", async () => {
    signIn(SIPHO);
    const { AiError } = await import("@codefox/shared/ai/index.ts");
    for (const [message, status, refusal] of [
      ["admin_403:app_disabled", 403, "ai_off"],
      ["admin_503:gateway_not_configured", 503, "no_model"],
      ["admin_503:provider_not_configured:groq", 503, "no_model"],
    ] as const) {
      gateway(new AiError("admin", "upstream", message, status));
      const { status: code, lines } = await turn({ message: "Hello?", screen: null });
      expect(code).toBe(200);
      expect(lines.at(-1)).toEqual({ type: "error", text: service.GATEWAY_REFUSED[refusal] });
    }
    expect(service.GATEWAY_REFUSED.ai_off).toBe(
      "AI is switched off for Fennec in Foxden Admin. A manager can turn it on in Admin's AI settings.",
    );
  });

  it("offers a member no admin tool, and a manager theirs", async () => {
    const systemFor = async (who: Person) => {
      signIn(who);
      const asked = gateway({ kind: "answer", text: "Hello." });
      await turn({ message: "What can you do?", screen: null });
      return asked[0]!.system;
    };
    const member = await systemFor(DANA);
    const admin = await systemFor(ADA);
    for (const tool of ["list_automations", "list_pending_invites"]) {
      expect(member).not.toContain(`### ${tool}\n`);
      expect(admin).toContain(`### ${tool}\n`);
    }
    for (const tool of ["set_setting", "delete_lead", "merge_companies", "list_jobs"]) {
      expect(admin).not.toContain(`### ${tool}\n`);
    }
    expect(member).toContain("### add_note\n");
  });

  it("keeps each person's chats to themselves", async () => {
    signIn(DANA);
    const [mine] = await threadsOf(DANA);
    signIn(SIPHO);
    const listed = (await (await threadsGET()).json()) as { threads: Array<{ id: string }> };
    expect(listed.threads.map((t) => t.id)).not.toContain(mine!.id);
    expect((await threadGET(new Request("http://localhost"), { params: Promise.resolve({ id: mine!.id }) })).status).toBe(404);
    // Writing into it is refused too, and nothing is added.
    const count = (await messagesOf(mine!.id)).length;
    gateway();
    const { lines } = await turn({ threadId: mine!.id, message: "Let me in", screen: null });
    expect(lines).toEqual([{ type: "error", text: "That chat is not one of yours any more. Start a new one." }]);
    expect(await messagesOf(mine!.id)).toHaveLength(count);
    // Dana sees hers, newest first.
    signIn(DANA);
    const own = (await (await threadsGET()).json()) as { threads: Array<{ id: string; title: string }> };
    expect(own.threads.map((t) => t.id)).toContain(mine!.id);
  });

  it("answers a retry after a failed turn without storing the message twice", async () => {
    signIn(SIPHO);
    gateway(new Error("admin_502:upstream"));
    const failed = await turn({ message: "Summarise my week", screen: null });
    expect(failed.lines.at(-1)).toEqual({ type: "error", text: "The copilot could not finish that just now. Try again in a moment." });
    const threadId = String(failed.lines[0]!.threadId);
    gateway({ kind: "answer", text: "A quiet week." });
    const again = await turn({ threadId, message: "Summarise my week", screen: null });
    expect(again.lines.at(-1)).toMatchObject({ type: "answer", text: "A quiet week." });
    expect((await messagesOf(threadId)).map((m) => `${m.role}:${m.content}`)).toEqual(["user:Summarise my week", "assistant:A quiet week."]);
  });

  it("runs one turn at a time on a chat, so a second tab cannot interleave the transcript", async () => {
    const twoTabs = person("member", "Two Tabs");
    await db.insert(schema.users).values(twoTabs);
    signIn(twoTabs);
    /**
     * A gateway that holds its first call until `open()` and answers any other
     * at once, each with the question it was asked.
     */
    const held = () => {
      let open!: () => void;
      let asked!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      const inside = new Promise<void>((r) => (asked = r));
      let calls = 0;
      state.client = {
        configured: true,
        provider: "fake-gateway",
        async complete(request) {
          asked();
          if (calls++ === 0) await gate;
          return JSON.stringify({ kind: "answer", text: `Answer to ${request.user.split("'s message\n")[1]!.split("\n")[0]}` });
        },
        async completeDetailed() {
          throw new Error("unused");
        },
      };
      return { open, inside };
    };
    const busy = { status: 200, lines: [{ type: "error", text: service.BUSY }] };

    // A new chat is held from the moment it exists.
    let gate = held();
    const first = turn({ message: "q1", screen: null });
    await gate.inside;
    const [thread] = await threadsOf(twoTabs);
    expect(await turn({ threadId: thread!.id, message: "from the other tab", screen: null })).toEqual(busy);
    gate.open();
    expect((await first).lines.at(-1)).toMatchObject({ type: "answer", text: "Answer to q1" });

    // Two turns sent together on the same chat: one runs, the other is told to wait.
    gate = held();
    const both = [turn({ threadId: thread!.id, message: "q2", screen: null }), turn({ threadId: thread!.id, message: "q3", screen: null })];
    expect(await Promise.race(both)).toEqual(busy);
    gate.open();
    const answered = (await Promise.all(both)).map((r) => r.lines.at(-1)!).find((l) => l.type === "answer")!;
    const asked = String(answered.text).replace("Answer to ", "");

    // Each answer sits under its own question, and the refused ones were never stored.
    expect((await messagesOf(thread!.id)).map((m) => `${m.role}:${m.content}`)).toEqual([
      "user:q1",
      "assistant:Answer to q1",
      `user:${asked}`,
      `assistant:Answer to ${asked}`,
    ]);
  });

  it("holds a person to twenty turns a minute, with a sentence when they hit it", async () => {
    const busy = person("member", "Busy Rep");
    await db.insert(schema.users).values(busy);
    signIn(busy);
    state.client = unconfigured;
    for (let i = 0; i < service.TURNS_PER_MINUTE; i++) {
      expect((await turn({ message: `Question ${i}`, screen: null })).status).toBe(200);
    }
    expect(await turn({ message: "One more", screen: null })).toEqual({
      status: 429,
      lines: [],
      body: { error: "That is a lot of questions in one minute. Give the copilot a moment, then try again." },
    });
  });
});
