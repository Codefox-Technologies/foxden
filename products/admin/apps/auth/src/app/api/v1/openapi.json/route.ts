import { problem } from "@codefox/shared/http/problems.ts";
import { env } from "@/config/env";
import { apiCaller } from "@/lib/api-gate";
import { apiApps, describeApi } from "@/suite-mcp/api";

export const dynamic = "force-dynamic";

/** `GET /api/v1/openapi.json`: every operation this key can reach now, or one app's with `?app=`. */
export async function GET(request: Request): Promise<Response> {
  const gate = await apiCaller(request);
  if (gate instanceof Response) return gate;
  const app = new URL(request.url).searchParams.get("app");
  if (app && !apiApps().includes(app)) return problem(404, "Not found", `There is no app of that name. Use one of ${apiApps().join(", ")}.`, gate.headers, { code: "no_such_app" });
  return Response.json(await describeApi(gate.deps, env().APP_ORIGIN.replace(/\/+$/, ""), app), { headers: gate.headers });
}
