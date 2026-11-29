import { isSameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/config/env";

/**
 * The bell's routes are console chrome, called by this console's own pages. A write refuses a request a browser
 * says came from another site: the session cookie is SameSite=Lax, which already withholds it from a cross-site
 * POST, and this is the second lock (as Corsac's preferences route has). The rule is the suite's one
 * (`@codefox/shared/auth/same-origin`), on its stricter policy: with no Origin, Fetch Metadata must say same-origin.
 */
export function sameOrigin(req: Request): boolean {
  return isSameOrigin(
    { origin: req.headers.get("origin"), secFetchSite: req.headers.get("sec-fetch-site") },
    env().APP_ORIGIN,
    "fetch-metadata",
  );
}

/** `{ ids: string[] }` from a body, or undefined (no body, no list) for "all of them". Never an id from anywhere else. */
export async function readIds(req: Request): Promise<string[] | undefined> {
  try {
    const body = (await req.json()) as { ids?: unknown };
    if (Array.isArray(body?.ids)) return body.ids.filter((x): x is string => typeof x === "string").slice(0, 500);
  } catch {
    // No or invalid body: all of them.
  }
  return undefined;
}

export const NO_STORE = { "cache-control": "no-store" } as const;
