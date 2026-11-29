/**
 * The body of every product's `/api/suite-links` route, the one thing a product adds for the rail's app switcher
 * (`packages/brand/react/AppSwitcher.tsx` fetches it). Origin variables stay on the server; the switcher gets the
 * registry's rows for this deployment, and `home`: the way back to the playground's landing page when this app is
 * one of the playground's (`suiteHome`), else null. Pass the raw environment, as `suiteLinks` documents. Every
 * product answers the same way: a sibling with an origin is a tile, and with none the switcher draws nothing.
 * Dependency-free (a Request-less `Response`), so any product's bundler takes it.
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
