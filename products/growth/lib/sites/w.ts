import { LOADER_TEXT, LOADER_VERSION, loaderSource, moduleFile, SITE_MODULES, type SiteModule } from "./loader";

/**
 * Served to any origin: a cross-origin script with an integrity hash needs CORS. Anything else under `/w/` is left to
 * revenue's handler (null).
 */
const HEADERS = {
  "content-type": "text/javascript; charset=utf-8",
  "cache-control": "public, max-age=31536000, immutable",
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
  "x-content-type-options": "nosniff",
} as const;

const script = (text: string): Response => new Response(text, { status: 200, headers: HEADERS });

export async function answerSiteW(req: Request, rest: readonly string[], modules: readonly SiteModule[] = SITE_MODULES): Promise<Response | null> {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  if (rest.length === 1 && rest[0] === `${LOADER_VERSION}.js`) return script(modules === SITE_MODULES ? LOADER_TEXT : loaderSource(modules));
  if (rest.length === 2 && rest[0] === "m") {
    const m = modules.find((x) => moduleFile(x) === rest[1]);
    return m ? script(m.text) : new Response(null, { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  }
  return null;
}
