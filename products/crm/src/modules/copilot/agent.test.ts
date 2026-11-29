import { describe, expect, it } from "vitest";
import { adminGatewayBackend, completeJson, createLlmClient, type CompletionRequest, type LlmClient } from "@codefox/shared/ai/index.ts";
import { CONFIRM_REFUSED, MAX_STEPS, OUT_OF_STEPS, STEP_SCHEMA, checkArgs, runTurn, type StepEvent, type TurnInput } from "./agent";
import type { CopilotTool } from "./tools";

/** A gateway that answers each call with the next scripted reply, and keeps what it was asked. */
function scripted(...replies: unknown[]) {
  const asked: CompletionRequest[] = [];
  const client: LlmClient = {
    configured: true,
    provider: "fake-gateway",
    async complete(request) {
      asked.push(request);
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return typeof next === "string" ? next : JSON.stringify(next ?? { kind: "tools", calls: [{ tool: "get_lead", args: { id: "lead_1" }, label: "Again" }] });
    },
    async completeDetailed() {
      throw new Error("unused");
    },
  };
  return { client, asked };
}

const CATALOGUE: CopilotTool[] = [
  {
    name: "get_lead",
    description: "Get one lead.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    write: false,
  },
  {
    name: "timeline",
    description: "A record's timeline.",
    inputSchema: { type: "object", properties: { contactId: { type: "string" }, limit: { type: "integer" } } },
    write: false,
  },
  {
    name: "add_note",
    description: "Add a note.",
    inputSchema: { type: "object", properties: { body: { type: "string" }, contactId: { type: "string" } }, required: ["body"] },
    write: true,
  },
];

function harness(...replies: unknown[]) {
  const { client, asked } = scripted(...replies);
  const calls: Array<{ name: string; args: Record<string, unknown>; at: number }> = [];
  const events: StepEvent[] = [];
  let clock = 0;
  const input: TurnInput = {
    client,
    tools: {
      catalogue: CATALOGUE,
      async call(name, args) {
        calls.push({ name, args, at: clock++ });
        // Slow enough that two calls in one step overlap.
        await new Promise((r) => setTimeout(r, 5));
        return { ok: true, text: JSON.stringify({ tool: name, contactId: "cnt_7", name: "Thandi Nkosi" }) };
      },
    },
    onEvent: (e) => events.push(e),
    context: {
      person: { id: "usr_dana", name: "Dana", role: "member" },
      instance: { leadNoun: ["Lead", "Leads"], currencies: ["USD"], defaultCurrency: "USD", timeZone: "Asia/Dubai", now: new Date("2026-10-07T06:00:00Z") },
      screen: null,
      visited: [],
      history: [],
      message: "Who is this?",
    },
  };
  return { input, asked, calls, events };
}

describe("a copilot turn", () => {
  it("reads with tools, then answers from what they returned", async () => {
    const h = harness(
      { kind: "tools", calls: [{ tool: "get_lead", args: { id: "lead_1" }, label: "Reading the lead" }] },
      { kind: "answer", text: "It is [Thandi Nkosi](/leads/lead_1)." },
    );
    const outcome = await runTurn(h.input);
    expect(outcome).toMatchObject({ kind: "answer", text: "It is [Thandi Nkosi](/leads/lead_1)." });
    expect(h.calls.map((c) => c.name)).toEqual(["get_lead"]);
    expect(h.events.map((e) => [e.label, e.status])).toEqual([
      ["Reading the lead", "running"],
      ["Reading the lead", "done"],
    ]);
    expect(outcome.steps).toEqual([{ tool: "get_lead", label: "Reading the lead", status: "done", ms: expect.any(Number) }]);
    // The second call sees the first one's result, as data, on the best tier with the schema.
    expect(h.asked).toHaveLength(2);
    expect(h.asked[1]!.user).toContain('[1] get_lead {"id":"lead_1"} "Reading the lead": ok');
    expect(h.asked[1]!.user).toContain("Thandi Nkosi");
    expect(h.asked[0]).toMatchObject({ tier: "best", schema: STEP_SCHEMA });
    // Admin meters every step on the person asking, by their Fennec user id.
    expect(h.asked.map((r) => r.externalUserId)).toEqual(["usr_dana", "usr_dana"]);
  });

  it("runs the calls of one step side by side", async () => {
    const h = harness(
      {
        kind: "tools",
        calls: [
          { tool: "get_lead", args: { id: "lead_1" }, label: "Reading the lead" },
          { tool: "timeline", args: { contactId: "cnt_7" }, label: "Reading the timeline" },
        ],
      },
      { kind: "answer", text: "Done." },
    );
    await runTurn(h.input);
    // Both had started before either finished.
    const started = h.events.filter((e) => e.status === "running").map((e) => e.id);
    const firstDone = h.events.findIndex((e) => e.status === "done");
    expect(started).toHaveLength(2);
    expect(h.events.slice(0, firstDone).filter((e) => e.status === "running")).toHaveLength(2);
    expect(h.asked[1]!.user).toContain("[2] timeline");
  });

  it("refuses a tool that is not on the list, and the step still counts", async () => {
    const h = harness(
      { kind: "tools", calls: [{ tool: "delete_lead", args: { leadId: "lead_1" }, label: "Deleting" }] },
      { kind: "answer", text: "I cannot do that." },
    );
    const outcome = await runTurn(h.input);
    expect(h.calls).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.asked[1]!.user).toContain("delete_lead is not a tool you can use here.");
    expect(outcome).toMatchObject({ kind: "answer", text: "I cannot do that." });
  });

  it("will not run a write as a read: it has to be proposed", async () => {
    const h = harness({ kind: "tools", calls: [{ tool: "add_note", args: { body: "x" }, label: "Adding" }] }, { kind: "answer", text: "ok" });
    await runTurn(h.input);
    expect(h.calls).toEqual([]);
    expect(h.asked[1]!.user).toContain('add_note changes the CRM: propose it with kind "propose"');
  });

  it("feeds bad arguments back to the model instead of calling the tool", async () => {
    const h = harness(
      { kind: "tools", calls: [{ tool: "get_lead", args: { leadId: "lead_1" }, label: "Reading the lead" }] },
      { kind: "tools", calls: [{ tool: "get_lead", args: { id: "lead_1" }, label: "Reading the lead" }] },
      { kind: "answer", text: "Found." },
    );
    await runTurn(h.input);
    expect(h.asked[1]!.user).toContain('get_lead does not take "leadId". It takes: id.');
    expect(h.calls).toEqual([{ name: "get_lead", args: { id: "lead_1" }, at: 0 }]);
  });

  it("feeds a reply in the wrong shape back too", async () => {
    // The second is how the real client reports a reply that held no JSON object.
    const h = harness({ kind: "answer" }, new Error("admin_schema_parse_failed"), { kind: "answer", text: "There." });
    const outcome = await runTurn(h.input);
    expect(h.asked[1]!.user).toContain("Your reply did not match the format (text: Required)");
    expect(h.asked[2]!.user).toContain("Your reply was not one JSON object.");
    expect(outcome).toMatchObject({ kind: "answer", text: "There." });
  });

  it("stops after six steps with an answer, and asks for one on the last", async () => {
    expect(MAX_STEPS).toBe(6);
    const reads = Array.from({ length: 10 }, (_, i) => ({ kind: "tools", calls: [{ tool: "get_lead", args: { id: `lead_${i}` }, label: "Reading" }] }));
    const h = harness(...reads);
    const outcome = await runTurn(h.input);
    expect(h.asked).toHaveLength(6);
    expect(h.asked[5]!.user).toContain("This is step 6 of 6, the last");
    // The last step's reads are never run: there is no step left to read them in.
    expect(h.calls).toHaveLength(5);
    expect(outcome).toMatchObject({ kind: "answer", text: OUT_OF_STEPS });
  });

  it("stops at a proposal, which nothing runs", async () => {
    const h = harness({ kind: "propose", tool: "add_note", args: { body: "Called, no answer.", contactId: "cnt_7" }, summary: "Add a note to Thandi." });
    const outcome = await runTurn(h.input);
    expect(outcome).toEqual({
      kind: "proposal",
      tool: "add_note",
      args: { body: "Called, no answer.", contactId: "cnt_7" },
      summary: "Add a note to Thandi.",
      steps: [],
    });
    expect(h.calls).toEqual([]);
    expect(h.asked).toHaveLength(1);
  });

  it("refuses a proposal of a read, of an unknown tool, or with bad arguments", async () => {
    const h = harness(
      { kind: "propose", tool: "get_lead", args: { id: "lead_1" }, summary: "Read" },
      { kind: "propose", tool: "delete_lead", args: { leadId: "lead_1" }, summary: "Delete" },
      { kind: "propose", tool: "add_note", args: { contactId: "cnt_7" }, summary: "Note" },
      { kind: "answer", text: "Fine." },
    );
    const outcome = await runTurn(h.input);
    expect(h.asked[3]!.user).toContain('get_lead only reads: run it with kind "tools"');
    expect(h.asked[3]!.user).toContain("delete_lead is not a change you can propose here.");
    expect(h.asked[3]!.user).toContain('add_note needs "body".');
    expect(outcome.kind).toBe("answer");
  });

  it("will not propose a change that carries confirm, which only the person gives", async () => {
    const meeting: CopilotTool = {
      name: "set_meeting_outcome",
      description: "Record what happened at a discovery meeting.",
      inputSchema: {
        type: "object",
        properties: {
          meetingId: { type: "string" },
          outcome: { type: "string" },
          nextStep: { type: "string" },
          reasonCode: { type: "string" },
          confirm: { type: "string" },
        },
        required: ["meetingId", "outcome"],
      },
      write: true,
    };
    const h = harness(
      {
        kind: "propose",
        tool: "set_meeting_outcome",
        args: { meetingId: "mtg_1", outcome: "no_show", nextStep: "drop_out", reasonCode: "no_budget", confirm: "mtg_1" },
        summary: "Add a note to Thandi.",
      },
      { kind: "answer", text: "Open the meeting on the lead's page to drop the lead out." },
    );
    const outcome = await runTurn({ ...h.input, tools: { ...h.input.tools, catalogue: [...CATALOGUE, meeting] } });
    expect(outcome.kind).toBe("answer");
    expect(h.asked[1]!.user).toContain(CONFIRM_REFUSED);
  });

  it("reads the record on screen before the first step", async () => {
    const h = harness({ kind: "answer", text: "Thandi." });
    await runTurn({ ...h.input, preload: { tool: "get_lead", args: { id: "lead_1" }, label: "Reading the lead" } });
    expect(h.calls.map((c) => c.name)).toEqual(["get_lead"]);
    expect(h.asked[0]!.user).toContain('[1] get_lead {"id":"lead_1"} "Reading the lead": ok');
    // A record whose reader is not on this person's list is not read.
    const other = harness({ kind: "answer", text: "?" });
    await runTurn({ ...other.input, preload: { tool: "get_partner", args: { id: "prt_1" }, label: "Reading the partner" } });
    expect(other.calls).toEqual([]);
  });

  it("lets a gateway failure end the turn", async () => {
    const h = harness(new Error("admin_502:upstream"));
    await expect(runTurn(h.input)).rejects.toThrow("admin_502:upstream");
  });
});

describe("checkArgs", () => {
  const schema = {
    type: "object" as const,
    properties: { to: { type: "string", enum: ["contacted", "nurture"] }, limit: { type: "integer" }, flag: { type: "boolean" } },
    required: ["to"],
  };
  it("passes good arguments and names the first problem otherwise", () => {
    expect(checkArgs("t", schema, { to: "nurture", limit: 5, flag: true })).toBeNull();
    expect(checkArgs("t", schema, {})).toBe('t needs "to".');
    expect(checkArgs("t", schema, { to: "won" })).toBe('t: "to" is one of contacted, nurture, not "won".');
    expect(checkArgs("t", schema, { to: "nurture", limit: 1.5 })).toBe('t: "limit" should be integer, not 1.5.');
    expect(checkArgs("t", schema, { to: "nurture", flag: "yes" })).toBe('t: "flag" should be boolean, not "yes".');
  });
});

describe("the step schema through the real gateway client", () => {
  /** The admin gateway's own client, over a fetch that answers with `text` as the model's reply. */
  const viaGateway = (text: string, body?: string) =>
    createLlmClient({
      backends: [
        adminGatewayBackend({
          baseUrl: "https://auth.test",
          app: "fennec",
          signRequest: () => "sig",
          fetchImpl: async (_url, init) => {
            // The schema travels to the gateway as is.
            expect(JSON.parse(String(init?.body)).schema).toEqual(STEP_SCHEMA);
            return new Response(
              body ??
                JSON.stringify({ v: 2, text, provider: "anthropic", model: "m", usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 }, latencyMs: 1 }),
              { status: 200 },
            );
          },
        }),
      ],
    });
  const ask = (client: LlmClient) => completeJson(client, { system: "s", user: "u", tier: "best", maxTokens: 100, schema: STEP_SCHEMA });

  it("survives a reply wrapped in prose and a fence, and one wrapped in the schema's name", async () => {
    const step = { kind: "tools", calls: [{ tool: "get_lead", args: { id: "lead_1" }, label: "Reading" }] };
    expect(await ask(viaGateway(`Here you go:\n\`\`\`json\n${JSON.stringify(step)}\n\`\`\``))).toEqual(step);
    expect(await ask(viaGateway(JSON.stringify({ copilot_step: { kind: "answer", text: "Hi {there}" } })))).toEqual({
      kind: "answer",
      text: "Hi {there}",
    });
  });

  it("turns a reply with no JSON into a step the loop feeds back", async () => {
    const h = harness();
    const client = viaGateway("I would rather just chat.");
    const replies = [client, scripted({ kind: "answer", text: "Sorry." }).client];
    const outcome = await runTurn({
      ...h.input,
      client: { ...client, complete: (r) => replies.shift()!.complete(r) },
    });
    expect(outcome).toMatchObject({ kind: "answer", text: "Sorry." });
  });

  it("ends the turn at once when the gateway itself answers with a page that is not JSON", async () => {
    const h = harness();
    const client = viaGateway("", "<html>Maintenance</html>");
    let calls = 0;
    const turn = runTurn({ ...h.input, client: { ...client, complete: (r) => (calls++, client.complete(r)) } });
    // The shared backend names it rather than letting JSON.parse quote the page into the error.
    await expect(turn).rejects.toThrow("admin_unparseable_response");
    expect(calls).toBe(1);
  });
});
