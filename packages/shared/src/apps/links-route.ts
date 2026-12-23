/**
 * The body of every product's `/api/suite-links` route. Origin variables stay on the server. Pass the raw
 * environment, as `suiteLinks` needs. `home` is the way back to the playground, else null.
 */
import { grantedLinks, suiteHome, suiteLinks } from "./registry.ts";
import type { AppId } from "../contracts/events.ts";

export function suiteLinksResponse(
  app: string,
  env: Record<string, string | undefined>,
  /** The apps the viewer holds a grant to (`accountFace(...).apps`); absent lists every app. */
  apps?: readonly string[] | null,
): Response {
  const links = grantedLinks(suiteLinks(app as AppId, env), apps);
  const home = suiteHome(env);
  return Response.json({ links, home }, { headers: { "cache-control": "no-store" } });
}
