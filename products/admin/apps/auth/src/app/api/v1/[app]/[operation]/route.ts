import { exceedsShapeLimits, readCapped } from "@codefox/shared/http/body.ts";
import { withIdempotency } from "@codefox/shared/http/idempotency.ts";
import { problem } from "@codefox/shared/http/problems.ts";
import { apiCaller } from "@/lib/api-gate";
import { idempotencyStore } from "@/lib/api-idempotency";
import { noSuchOperation, operationName, runOperation } from "@/suite-mcp/api";
import { bodyCapFor } from "@/suite-mcp/body";

export const dynamic = "force-dynamic";

/**
 * `POST /api/v1/<app>/<operation>`: the suite's public API (`src/suite-mcp/api.ts`), the operation's arguments as a JSON
 * object. What reaches somebody outside the company answers 202 and waits for an Owner on `/waiting`.
 */
export async function POST(request: Request, ctx: { params: Promise<{ app: string; operation: string }> }): Promise<Response> {
  const gate = await apiCaller(request);
  if (gate instanceof Response) return gate;
  const { caller, deps, headers } = gate;
  const { app, operation } = await ctx.params;
  const name = operationName(app, operation);
  if (!name) return noSuchOperation(headers);

  const raw = await readCapped(request, bodyCapFor(name));
  if (!raw) return problem(413, "Payload too large", "That is more than this operation takes. Send a large file with foxden/upload_file, and name it here by its id.", headers, { code: "payload_too_large" });
  let args: unknown;
  try {
    args = raw.length ? JSON.parse(Buffer.from(raw).toString("utf8")) : {};
  } catch {
    args = null;
  }
  if (typeof args !== "object" || args === null || Array.isArray(args) || exceedsShapeLimits(args)) {
    return problem(400, "Bad request", "The body must be a JSON object: the operation's arguments.", headers, { code: "invalid_json" });
  }

  // A key with limits is never handed the stored answer of one without them.
  const owner = [caller.identityId, ...(caller.onlyApps ?? []), ...(caller.readOnly ? ["read"] : [])].join(" ");
  let mayHaveRun = false;
  return withIdempotency(
    idempotencyStore,
    // A call that may have been made ends the matter too: asked again under its key, it is told so and not made twice.
    { req: request, rawBody: raw, owner, headers, settled: (res) => res.ok || mayHaveRun },
    async () => {
      const answer = await runOperation(name, args as Record<string, unknown>, deps, headers);
      mayHaveRun = answer.mayHaveRun;
      return answer.response;
    },
  );
}
