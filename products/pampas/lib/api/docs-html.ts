import type { buildOpenApiDocument } from "./openapi";
import { escapeHtml } from "@codefox/shared/email/html.ts";

/**
 * The /api/docs page: one server-rendered HTML reference (§11, plan ruling
 * 13). The endpoint table is generated from the OpenAPI document — it cannot
 * drift from the wire. String-built like lib/og/render.ts: no client JS, no external assets; the fonts
 * are named with system fallbacks, never fetched.
 */

type OpenApiDocument = ReturnType<typeof buildOpenApiDocument>;
type Operation = { summary?: string; description?: string };

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

/**
 * The key scope an operation demands, derived from the document itself: GETs
 * are read; mutations are readwrite — unless the operation's description
 * declares itself read scope (the async CSV export: §11 classes exporting as
 * a read, and the handler passes "read").
 */
function scopeOf(method: string, op: Operation): "read" | "readwrite" {
  if (method === "get") return "read";
  return op.description?.includes("read scope") ? "read" : "readwrite";
}

function endpointTable(doc: OpenApiDocument): string {
  const paths = (doc.paths ?? {}) as Record<string, Partial<Record<(typeof METHODS)[number], Operation>>>;
  const rows: string[] = [];
  for (const [path, item] of Object.entries(paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (op === undefined) continue;
      rows.push(
        `<tr><td class="method">${method.toUpperCase()}</td>` +
        `<td><code>${escapeHtml(path)}</code></td>` +
        `<td>${escapeHtml(op.summary ?? "")}</td>` +
        `<td><code>${scopeOf(method, op)}</code></td></tr>`,
      );
    }
  }
  return (
    '<div class="scroll"><table>' +
    "<thead><tr><th>Method</th><th>Path</th><th>Summary</th><th>Key scope</th></tr></thead>" +
    `<tbody>${rows.join("\n")}</tbody>` +
    "</table></div>"
  );
}

/** The app's palettes (app/globals.css) and font stack, inlined — no assets. */
const STYLE = `
:root { --bg: #faf7f0; --card: #ffffff; --fg: #2d2320; --muted: #675b51; --border: #e0d6c6; --accent: #a06a49; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #201a16; --card: #2d2320; --fg: #eee5d2; --muted: #b5a38f; --border: #443a32; --accent: #c08760; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font-family: "Source Sans 3", system-ui, sans-serif; line-height: 1.55; }
main { max-width: 58rem; margin: 0 auto; padding: 2.5rem 1.5rem 5rem; }
h1, h2, h3, h4 { font-family: Sora, system-ui, sans-serif; line-height: 1.25; }
h1 { font-size: 1.9rem; margin: 0 0 0.25rem; }
h2 { font-size: 1.4rem; margin-top: 2.5rem; border-bottom: 2px solid var(--accent); padding-bottom: 0.3rem; }
h3 { font-size: 1.15rem; margin-top: 2rem; }
h4 { font-size: 1rem; margin-top: 1.5rem; }
p.lede { color: var(--muted); margin-top: 0; }
code, pre { font-family: "Fragment Mono", ui-monospace, monospace; font-size: 0.9em; }
code { background: var(--card); border: 1px solid var(--border); border-radius: 4px; padding: 0.05rem 0.3rem; }
pre { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 0.8rem 1rem; overflow-x: auto; }
pre code { background: none; border: none; padding: 0; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 0.4rem 0.75rem; border-bottom: 1px solid var(--border); vertical-align: top; }
th { font-family: Sora, system-ui, sans-serif; font-size: 0.85rem; }
td.method { font-family: "Fragment Mono", ui-monospace, monospace; font-size: 0.85rem; white-space: nowrap; }
hr { border: none; border-top: 1px solid var(--border); margin: 2.5rem 0; }
ul, ol { padding-left: 1.4rem; }
li { margin: 0.35rem 0; }
`.trim();

/** The whole /api/docs page as one HTML string. Pure: callers pass the doc. */
export function renderApiDocsHtml(doc: OpenApiDocument): string {
  const title = escapeHtml(doc.info.title);
  const description = escapeHtml(doc.info.description ?? "");
  const baseUrl = escapeHtml(doc.servers?.[0]?.url ?? "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<h1>${title}</h1>
<p class="lede">${description}</p>
</header>
<section>
<h2>Endpoints</h2>
<p>Base URL <code>${baseUrl}</code>. Every endpoint authenticates with an API key: <code>Authorization: Bearer pfk_…</code>. A <code>read</code>-scope key may call the read column below; mutations need <code>readwrite</code>. The machine-readable document is <code>GET /api/v1/openapi.json</code>.</p>
${endpointTable(doc)}
</section>
</main>
</body>
</html>
`;
}
