import { appForPrefix, isSuitePrefix } from "@codefox/shared/contracts/suite-graph.ts";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { pickableRecords } from "@/lib/suite/links";

/**
 * GET /api/suite/find?in=<fennec|arctic|corsac>&q=: what the editor's `[[` picker offers from one product, found
 * there as the writer (lib/suite/links.ts `pickableRecords`): at most 20 companies, contacts and deals, meetings,
 * or Corsac documents, each as the link the picker writes. Nothing where the product's links are not live. Never
 * cached.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "cache-control": "private, no-store" };

export async function GET(request: Request): Promise<Response> {
  const user = await routeUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  const params = new URL(request.url).searchParams;
  const prefix = params.get("in") ?? "";
  if (!isSuitePrefix(prefix)) return Response.json({ error: "invalid_query" }, { status: 400, headers: NO_STORE });
  return Response.json(await pickableRecords(viewerOf(user), appForPrefix(prefix), params.get("q") ?? ""), { headers: NO_STORE });
}
