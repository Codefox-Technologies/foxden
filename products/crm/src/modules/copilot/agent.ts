import { z } from "zod/v3";
import { completeJson, type LlmClient } from "@codefox/shared/ai/index.ts";
import type { CopilotStep } from "@/db/schema";
import { fennecGatewayClient } from "@/modules/llm/gateway-node";
import { buildPrompt, type PromptInput, type ToolResult } from "./prompt";
import type { CopilotTool, ToolAnswer, ToolSchema } from "./tools";

/**
 * One turn of the CRM Copilot: up to `MAX_STEPS` gateway calls, each answering
 * with exactly one of three things: read tools to run now, one change to
 * propose, or the answer. No React, no route, no database: the tools and the
 * model are handed in, so a test drives the whole loop with a scripted client.
 *
 * The model chooses; the host decides. Every call is checked against the
 * tools this person may use and the tool's own schema before anything runs,
 * and a refused call goes back to the model as a result (the step still
 * counts), so a wrong guess costs a step rather than the turn.
 */

export const MAX_STEPS = 6;
const MAX_CALLS = 4;

/**
 * Deliberately flat and free of `oneOf`: the admin gateway inlines the schema
 * into the prompt and extracts the outermost JSON object, so the simplest shape
 * a model can follow is the one that survives. zod below is the real check.
 */
export const STEP_SCHEMA = {
  name: "copilot_step",
  schema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["tools", "propose", "answer"] },
      calls: {
        type: "array",
        maxItems: MAX_CALLS,
        items: {
          type: "object",
          properties: { tool: { type: "string" }, args: { type: "object" }, label: { type: "string" } },
          required: ["tool", "args", "label"],
        },
      },
      tool: { type: "string" },
      args: { type: "object" },
      summary: { type: "string" },
      text: { type: "string" },
    },
    required: ["kind"],
  },
} as const;

const args = z.record(z.unknown()).default({});
const stepSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("tools"),
    calls: z
      .array(z.object({ tool: z.string().min(1), args, label: z.string().trim().min(1).max(80) }))
      .min(1)
      .max(MAX_CALLS),
  }),
  z.object({ kind: z.literal("propose"), tool: z.string().min(1), args, summary: z.string().trim().min(1).max(600) }),
  z.object({ kind: z.literal("answer"), text: z.string().trim().min(1).max(20_000) }),
]);

/** What the panel is told while a turn runs. `id` pairs a step's finish with its start. */
export interface StepEvent {
  type: "step";
  id: number;
  tool: string;
  label: string;
  status: "running" | "done" | "failed";
}

/** One line of the stream the turn route sends and the panel reads. */
export type TurnLine =
  | { type: "thread"; threadId: string }
  | StepEvent
  | { type: "proposal"; messageId: string; tool: string; summary: string; args: Record<string, unknown> }
  | { type: "answer"; messageId: string; text: string }
  | { type: "error"; text: string };

export type TurnOutcome =
  | { kind: "answer"; text: string; steps: CopilotStep[] }
  | { kind: "proposal"; tool: string; args: Record<string, unknown>; summary: string; steps: CopilotStep[] };

export interface TurnInput {
  /** Everything the prompt needs except what the loop adds (results, step). */
  context: Omit<PromptInput, "tools" | "results" | "step" | "maxSteps">;
  tools: { catalogue: readonly CopilotTool[]; call: (name: string, args: Record<string, unknown>) => Promise<ToolAnswer> };
  /** The record on screen, read before the first step so "this lead" needs no round trip. */
  preload?: { tool: string; args: Record<string, unknown>; label: string } | null;
  onEvent?: (event: StepEvent) => void;
  client?: LlmClient;
  maxSteps?: number;
}

/** What the person reads when the model never got to an answer. */
export const OUT_OF_STEPS =
  "I ran out of steps before I could answer that. Try a narrower question, or ask about one record at a time.";

type Prop = { type?: string | string[]; enum?: unknown[] };

const KINDS: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number" && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === "boolean",
  array: Array.isArray,
  object: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
  null: (v) => v === null,
};

/**
 * The arguments against the tool's own schema, at the top level: a key it
 * does not take (which the server would drop without a word), one it needs,
 * a wrong type or an option it does not have. Null when they pass; the server
 * still validates everything, nested values included, when the call runs.
 */
export function checkArgs(tool: string, schema: ToolSchema, given: Record<string, unknown>): string | null {
  const props = (schema.properties ?? {}) as Record<string, Prop>;
  const names = Object.keys(props);
  for (const key of Object.keys(given)) {
    if (!(key in props)) {
      return `${tool} does not take "${key}". It takes: ${names.join(", ") || "nothing"}.`;
    }
  }
  for (const key of schema.required ?? []) {
    if (given[key] === undefined) return `${tool} needs "${key}".`;
  }
  for (const [key, value] of Object.entries(given)) {
    const prop = props[key]!;
    if (value === undefined) continue;
    if (prop.enum && !prop.enum.includes(value)) {
      return `${tool}: "${key}" is one of ${prop.enum.map(String).join(", ")}, not ${JSON.stringify(value)}.`;
    }
    const types = prop.type === undefined ? [] : Array.isArray(prop.type) ? prop.type : [prop.type];
    if (types.length && !types.some((t) => KINDS[t]?.(value) ?? true)) {
      return `${tool}: "${key}" should be ${types.join(" or ")}, not ${JSON.stringify(value)}.`;
    }
  }
  return null;
}

/**
 * Why a proposal may not carry `confirm`. A tool takes it where the server
 * wants the person to repeat an id before a change it cannot undo (a meeting's
 * drop_out disqualifies the lead, as disqualify_lead does). The model could
 * fill it in itself, which would turn the person's own say into the model's,
 * so such a change is never proposed: the person makes it on the page.
 */
export const CONFIRM_REFUSED =
  'Never send "confirm": it is the person\'s to give, not yours. A change that needs it (a meeting\'s drop_out disqualifies the lead) is made by the person: tell them to open the meeting on the lead\'s page and record it there.';

/**
 * A gateway failure that is the model's reply, not the gateway: worth another
 * step. Not `_unparseable_response`: the client has already checked the
 * reply's JSON (that is `_schema_parse_failed`), so that one comes only from a
 * gateway body that is not JSON, a broken gateway another step would not mend.
 */
function badReply(err: unknown): string | null {
  const message = err instanceof Error ? err.message : "";
  if (message.endsWith("_schema_parse_failed")) return "Your reply was not one JSON object.";
  if (message.endsWith("_output_truncated")) return "Your reply was cut off: keep it shorter.";
  return null;
}

export async function runTurn(input: TurnInput): Promise<TurnOutcome> {
  const { context, tools, onEvent } = input;
  const client = input.client ?? fennecGatewayClient();
  const maxSteps = input.maxSteps ?? MAX_STEPS;
  const byName = new Map(tools.catalogue.map((t) => [t.name, t]));
  const results: ToolResult[] = [];
  const steps: CopilotStep[] = [];
  let nextId = 0;

  const refuse = (tool: string, given: Record<string, unknown>, label: string, text: string) =>
    results.push({ tool, args: given, label, ok: false, text });

  const run = async (call: { tool: string; args: Record<string, unknown>; label: string }) => {
    const id = nextId++;
    onEvent?.({ type: "step", id, tool: call.tool, label: call.label, status: "running" });
    const started = Date.now();
    let answer: ToolAnswer;
    try {
      answer = await tools.call(call.tool, call.args);
    } catch {
      answer = { ok: false, text: `${call.tool} could not be run.` };
    }
    const status = answer.ok ? "done" : "failed";
    onEvent?.({ type: "step", id, tool: call.tool, label: call.label, status });
    steps.push({ tool: call.tool, label: call.label, status, ms: Date.now() - started });
    return { ...call, ok: answer.ok, text: answer.text };
  };

  if (input.preload && byName.has(input.preload.tool)) results.push(await run(input.preload));

  for (let step = 1; step <= maxSteps; step++) {
    const prompt = buildPrompt({ ...context, tools: tools.catalogue, results, step, maxSteps });
    let raw: unknown;
    try {
      // Admin meters the turn on the person asking (their Fennec user id, nothing else about them).
      raw = await completeJson(client, { ...prompt, tier: "best", maxTokens: 2_000, schema: STEP_SCHEMA, externalUserId: context.person.id });
    } catch (err) {
      const why = badReply(err);
      if (!why) throw err;
      refuse("(reply)", {}, "Reply format", `${why} Reply with one JSON object in one of the three shapes.`);
      continue;
    }
    const parsed = stepSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      refuse(
        "(reply)",
        {},
        "Reply format",
        `Your reply did not match the format (${issue ? `${issue.path.join(".") || "kind"}: ${issue.message}` : "unknown"}). Reply with one JSON object in one of the three shapes.`,
      );
      continue;
    }
    const reply = parsed.data;

    if (reply.kind === "answer") return { kind: "answer", text: reply.text, steps };

    if (reply.kind === "propose") {
      const tool = byName.get(reply.tool);
      const why = !tool
        ? `${reply.tool} is not a change you can propose here.`
        : !tool.write
          ? `${reply.tool} only reads: run it with kind "tools" instead of proposing it.`
          : Object.hasOwn(reply.args, "confirm")
            ? CONFIRM_REFUSED
            : checkArgs(reply.tool, tool.inputSchema, reply.args);
      if (why) {
        refuse(reply.tool, reply.args, "Proposal", why);
        continue;
      }
      return { kind: "proposal", tool: reply.tool, args: reply.args, summary: reply.summary, steps };
    }

    // On the last step there is no step left to read the results in.
    if (step === maxSteps) break;
    const runnable: Array<{ tool: string; args: Record<string, unknown>; label: string }> = [];
    for (const call of reply.calls) {
      const tool = byName.get(call.tool);
      const why = !tool
        ? `${call.tool} is not a tool you can use here. Use one from the list.`
        : tool.write
          ? `${call.tool} changes the CRM: propose it with kind "propose", and the person confirms it.`
          : checkArgs(call.tool, tool.inputSchema, call.args);
      if (why) refuse(call.tool, call.args, call.label, why);
      else runnable.push(call);
    }
    results.push(...(await Promise.all(runnable.map(run))));
  }

  return { kind: "answer", text: OUT_OF_STEPS, steps };
}
