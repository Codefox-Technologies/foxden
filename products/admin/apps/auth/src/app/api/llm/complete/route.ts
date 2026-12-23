import { NextResponse } from "next/server";
import { z } from "zod/v3";
import type { AdminGatewayRequest } from "@codefox/shared/ai/core.ts";
import { completeForApp } from "@/modules/llm/complete";
import { REPLAY_HEADERS } from "@/modules/llm/kept-answers";
import { authenticateGatewayRequest } from "../gateway-auth";

/**
 * The LLM gateway, which keeps every vendor key behind a signature: the raw body is signed with the calling
 * app's own feed secret.
 * It must never become a passthrough proxy (vendor-shaped headers are refused), a client never picks its own
 * spend (no `model` on the wire, only `tier`), and a crash mid-flight still leaves a `started` usage row
 * (`beginUsage` before the call, `finishUsage` after).
 * A repeated request id is answered from what was already done, never by a second vendor call
 * (`modules/llm/kept-answers.ts`). The vendor call is held inside the caller's `deadlineMs`.
 */
export const dynamic = "force-dynamic";

/** Must equal the path `adminGatewayBackend` signs. */
const GATEWAY_PATH = "/api/llm/complete";

/**
 * Headers for a vendor's own API: carrying one means a caller that thinks this is a proxy, or a second
 * credential being smuggled in.
 */
const PROVIDER_HEADERS = ["x-api-key", "anthropic-version"] as const;

// These maxima must stay well under MAX_BODY_BYTES (1 MB), which is enforced before this schema runs. The
// blocks are the suite's own, never a vendor's. The counts bound the work one signed request can ask of a
// vendor.
const textBlock = z.object({ type: z.literal("text"), text: z.string().max(600_000) });
const toolUseBlock = z.object({
  type: z.literal("tool_use"),
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(128),
  input: z.record(z.string(), z.unknown()),
});
const toolResultBlock = z.object({
  type: z.literal("tool_result"),
  toolUseId: z.string().min(1).max(200),
  content: z.string().max(600_000),
  isError: z.boolean().optional(),
});
const chatMessage = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.union([z.string().max(600_000), z.array(z.discriminatedUnion("type", [textBlock, toolUseBlock, toolResultBlock])).max(256)]),
});
const toolSpec = z.object({
  // The name rule every vendor accepts (OpenAI's is the narrowest).
  name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  description: z.string().max(4_000).optional(),
  inputSchema: z.record(z.string(), z.unknown()),
});
const toolChoice = z.discriminatedUnion("type", [
  z.object({ type: z.literal("auto") }),
  z.object({ type: z.literal("any") }),
  z.object({ type: z.literal("tool"), name: z.string().min(1).max(64) }),
]);

const gatewayRequestSchema = z.object({
  // v2 adds the optional `temperature`. v3 is a tool-use turn: `messages`, `tools`, `toolChoice` and `cache`,
  // refused on v1 and v2 below.
  v: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  system: z.string().max(300_000),
  user: z.string().max(600_000),
  maxTokens: z.number().int().positive(),
  tier: z.enum(["fast", "best", "realtime"]),
  schema: z
    .object({
      name: z.string().min(1).max(100),
      schema: z.record(z.string(), z.unknown()),
    })
    .optional(),
  temperature: z.number().min(0).max(2).optional(),
  // Same values as the shared `Effort` type. A model that does not support it ignores it (`service.ts`).
  effort: z.enum(["low", "medium", "high"]).optional(),
  requestId: z.string().min(1).max(200),
  // The caller's own patience in ms, optional: the vendor call is held inside it (`vendorTimeoutMs`).
  deadlineMs: z.number().positive().finite().optional(),
  // Keep the final answer, briefly, for a repeat of the same id (`kept-answers.ts`).
  keepForRepeat: z.boolean().optional(),
  // Attribution only: the calling product's own user id, resolved to an org by `beginUsage`.
  externalUserId: z.string().min(1).max(200).optional(),
  messages: z.array(chatMessage).min(1).max(200).optional(),
  tools: z.array(toolSpec).min(1).max(128).optional(),
  toolChoice: toolChoice.optional(),
  cache: z.boolean().optional(),
});

function turnProblem(body: z.infer<typeof gatewayRequestSchema>): boolean {
  const turn = body.messages !== undefined || body.tools !== undefined || body.toolChoice !== undefined || body.cache !== undefined;
  // Tool fields travel only as v3, so an Admin that predates them never meets them.
  if (turn !== (body.v === 3)) return true;
  if (body.v !== 3) return false;
  // The history replaces `user`, and a tool turn never asks for a schema.
  if (!body.messages || body.user !== "") return true;
  if (body.tools && body.schema) return true;
  if (body.toolChoice && !body.tools) return true;
  const choice = body.toolChoice;
  if (choice?.type === "tool" && !body.tools?.some((tool) => tool.name === choice.name)) return true;
  return new Set(body.tools?.map((tool) => tool.name)).size !== (body.tools?.length ?? 0);
}

export async function POST(request: Request) {
  // Every gate shared with the other routes (`../gateway-auth.ts`), so they cannot drift.
  const auth = await authenticateGatewayRequest(request, { path: GATEWAY_PATH, forbiddenHeaders: PROVIDER_HEADERS });
  if (!auth.ok) return auth.response;
  const { app, json, refuse } = auth;

  const wireVersion = typeof json === "object" && json !== null ? (json as { v?: unknown }).v : undefined;
  if (typeof json !== "object" || json === null || (wireVersion !== 1 && wireVersion !== 2 && wireVersion !== 3)) {
    // Distinct from `bad_body`: a well-formed request in a contract version this deployment does not know is
    // refused, never guessed at.
    return refuse("contract_version_mismatch", 400);
  }

  const parsedBody = gatewayRequestSchema.safeParse(json);
  if (!parsedBody.success || turnProblem(parsedBody.data)) {
    return refuse("bad_body", 400);
  }
  // Annotated against the shared contract, so a drift from the zod schema fails `tsc`.
  const body: AdminGatewayRequest = parsedBody.data;

  const outcome = await completeForApp(app, body);
  if (!outcome.ok) return refuse(outcome.code, outcome.status, outcome.headers);
  if (outcome.replayed !== undefined) return new NextResponse(outcome.replayed, { status: 200, headers: REPLAY_HEADERS });
  return NextResponse.json(outcome.response);
}
