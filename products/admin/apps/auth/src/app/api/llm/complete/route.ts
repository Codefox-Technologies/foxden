import { NextResponse } from "next/server";
import { z } from "zod/v3";
import type { AdminGatewayRequest } from "@codefox/shared/ai/core.ts";
import { completeForApp } from "@/modules/llm/complete";
import { authenticateGatewayRequest } from "../gateway-auth";

/**
 * `POST /api/llm/complete` — the centralized LLM gateway. Modeled on
 * `/api/apps/link`: signed over the **raw** body via the calling app's own
 * feed secret (`feedSecretFor`), the same HMAC-reuse pattern, so this
 * endpoint needed zero new credentials on either side.
 *
 * The one Anthropic key in the whole estate lives behind this route. Every
 * refusal below exists to keep it that way: this can never become an
 * accidental passthrough proxy (provider-shaped headers are refused outright),
 * a client can never pick its own spend (no `model` field exists on the wire
 * contract — only `tier`, resolved by `policy.ts`), and a crash mid-flight
 * still leaves a `started` usage row behind (`beginUsage` before the call,
 * `finishUsage` after — see `usage.ts`).
 */
export const dynamic = "force-dynamic";

/** Matches `adminGatewayBackend`'s default `path` option — must agree with
 *  what the client actually signs via `signedGatewayPayload`, since this
 *  route's own URL isn't otherwise available to bind into the signature. */
const GATEWAY_PATH = "/api/llm/complete";

/** Headers that would only make sense on a request going straight to
 *  Anthropic's own API — carrying one here means either a caller that thinks
 *  this is a passthrough proxy, or an attempt to smuggle a second credential
 *  through a channel that is supposed to carry exactly one. */
const PROVIDER_HEADERS = ["x-api-key", "anthropic-version"] as const;

// These two maxima must stay well under MAX_BODY_BYTES (1 MB) — the overall
// body cap is enforced before this schema ever runs, so a limit here that the
// cap already forecloses is not a real bound. Leaves headroom for JSON
// structure, the schema field, and everything else on the wire contract.
// A tool-use turn (contract v3): the suite's own blocks, never a vendor's.
// The counts bound the work one signed request can ask of a vendor; the body
// cap (1 MB) bounds the bytes.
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
  // v1, v2 and v3 accepted (AGENTS.md rule 1). v2 adds the optional
  // `temperature` field; a v1 body simply omits it. v3 is a tool-use turn:
  // `messages`, `tools`, `toolChoice` and `cache`, refused on v1 and v2 below.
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
  // Same three values as the shared `Effort` type. Only reaches a model that
  // supports it (`service.ts`); every other model ignores it.
  effort: z.enum(["low", "medium", "high"]).optional(),
  requestId: z.string().min(1).max(200),
  // Attribution only (optional, so not a version bump): the calling product's
  // own user id, resolved to an org through `app_identities` by `beginUsage`.
  externalUserId: z.string().min(1).max(200).optional(),
  messages: z.array(chatMessage).min(1).max(200).optional(),
  tools: z.array(toolSpec).min(1).max(128).optional(),
  toolChoice: toolChoice.optional(),
  cache: z.boolean().optional(),
});

/** What a v3 body must and must not carry, beyond the field shapes. */
function turnProblem(body: z.infer<typeof gatewayRequestSchema>): boolean {
  const turn = body.messages !== undefined || body.tools !== undefined || body.toolChoice !== undefined || body.cache !== undefined;
  // Tool fields only travel as v3, so an Admin that predates them never meets
  // them, and a v3 body always says what it is.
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
  // Body cap, provider-header refusal, app, feed secret, replay window,
  // signature over the raw body, JSON parse — shared with /classify
  // (`../gateway-auth.ts`) so the two gates cannot drift.
  const auth = await authenticateGatewayRequest(request, { path: GATEWAY_PATH, forbiddenHeaders: PROVIDER_HEADERS });
  if (!auth.ok) return auth.response;
  const { app, json, refuse } = auth;

  const wireVersion = typeof json === "object" && json !== null ? (json as { v?: unknown }).v : undefined;
  if (typeof json !== "object" || json === null || (wireVersion !== 1 && wireVersion !== 2 && wireVersion !== 3)) {
    // Distinct from `bad_body`: a well-formed request from a client speaking a
    // contract version this deployment does not recognize. v1 and v2 are both
    // accepted during the temperature rollout (AGENTS.md rule 1) — anything else
    // is refused loudly rather than guessed at.
    return refuse("contract_version_mismatch", 400);
  }

  const parsedBody = gatewayRequestSchema.safeParse(json);
  if (!parsedBody.success || turnProblem(parsedBody.data)) {
    return refuse("bad_body", 400);
  }
  // Annotated against the shared contract type so a drift between this
  // route's zod schema and `AdminGatewayRequest` fails `tsc`, not just review.
  const body: AdminGatewayRequest = parsedBody.data;

  const outcome = await completeForApp(app, body);
  return outcome.ok ? NextResponse.json(outcome.response) : refuse(outcome.code, outcome.status);
}
