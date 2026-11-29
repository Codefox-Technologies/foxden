/**
 * `save_page`'s `made_from` (0058; build phase release 2, item 1; lib/history/made-from.ts): the page versions a
 * version was built from, checked before the save and kept with the version it makes, so a deck says which notes,
 * figures and earlier decks it came from without a run id in its note. Read back by `read_page` (in `version`) and
 * `page_history` (per version), with a render's source beside them, under the reader's own access.
 *
 * A save that makes no version (a proposal, an unchanged save) keeps nothing, and says so; a proposal's sources wait
 * for the version a person's acceptance makes, which names none. A retry keeps what the first call kept.
 */
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { getDb } from "@/lib/db/client";
import { checkSources, MAX_SOURCES, recordSources, sourceJson, sourcesOf, type SourceRef } from "@/lib/history/made-from";
import { madeFrom } from "@/lib/render/provenance";
import type { McpCtx } from "./auth";
import { json, refuse, viewerOf } from "./answer";

export const MADE_FROM_PARAM = {
  type: "array",
  maxItems: MAX_SOURCES,
  description: `The page versions this version was made from (notes, figures, an earlier deck), each { page_id, version }: versions you can read, at most ${MAX_SOURCES}. Kept with the version it makes; read_page and page_history return them.`,
  items: {
    type: "object",
    properties: { page_id: { type: "string", description: "The source page's id." }, version: { type: "integer", minimum: 1, description: "The version of it you used." } },
    required: ["page_id", "version"],
    additionalProperties: false,
  },
} as const;

const MADE = new Set(["version", "merged", "clash"]);

function refsOf(raw: unknown): SourceRef[] | string {
  if (!Array.isArray(raw) || raw.length > MAX_SOURCES) return `made_from is a list of at most ${MAX_SOURCES} sources, each { page_id, version }.`;
  const refs: SourceRef[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    if (typeof r?.page_id !== "string" || !r.page_id || typeof r.version !== "number" || !Number.isInteger(r.version) || r.version < 1) return "Each source in made_from is { page_id, version }: a page's id and one of its version numbers.";
    refs.push({ pageId: r.page_id, version: r.version });
  }
  return refs;
}

/** `save_page` with `made_from`: the sources checked, the save run without them, and kept with the version it made. */
export async function withMadeFrom(ctx: McpCtx, args: Record<string, unknown>, save: (args: Record<string, unknown>) => Promise<McpToolResult>): Promise<McpToolResult> {
  if (args.made_from === undefined) return save(args);
  const { made_from: raw, ...rest } = args;
  const refs = refsOf(raw);
  if (typeof refs === "string") return refuse("invalid-argument", refs);
  if (rest.upload_size !== undefined) return refuse("invalid-argument", "A version made through an upload link is made when its bytes arrive, so made_from cannot go with it. Send the file in the call, or leave made_from out.");
  if (rest.from_template !== undefined) return refuse("invalid-argument", "from_template copies a template as it is: send it without made_from, and name the sources when you save the copy.");
  const checked = await checkSources(getDb(), { ...viewerOf(ctx), kind: ctx.user.kind }, refs);
  if (!checked.ok) return refuse("invalid-source", checked.message, { source: { page_id: checked.source.pageId, version: checked.source.version } });

  const result = await save(rest);
  if (result.isError) return result;
  const data = (result.structuredContent ?? {}) as Record<string, unknown>;
  if (!MADE.has(data.outcome as string) || typeof data.page_id !== "string" || typeof data.version !== "number") {
    const said = "made_from names a new version's sources, and this save made none, so they were not kept.";
    return json({ ...data, message: [data.message, said].filter((m) => typeof m === "string" && m).join(" ") });
  }
  await recordSources(getDb(), { organisationId: ctx.user.organisationId, pageId: data.page_id, version: data.version }, checked.sources);
  const kept = (await sourcesOf(getDb(), viewerOf(ctx), data.page_id, [data.version])).get(data.version) ?? [];
  return json({ ...data, made_from: kept.map(sourceJson) });
}

/**
 * What each of these versions was made from, as MCP answers it: the sources `made_from` named, and for a PDF the
 * renderer made, the page it was printed from. Only what the reader may be told of; a version with none is absent.
 */
export async function madeFromOf(ctx: McpCtx, pageId: string, window: Array<{ number: number; channel: string }>): Promise<Map<number, ReturnType<typeof sourceJson>[]>> {
  const viewer = viewerOf(ctx);
  const named = await sourcesOf(getDb(), viewer, pageId, window.map((v) => v.number));
  const out = new Map([...named].map(([n, list]) => [n, list.map(sourceJson)]));
  const printed = window.filter((v) => v.channel === "render").map((v) => v.number);
  if (printed.length) {
    for (const [n, m] of await madeFrom(getDb(), viewer, pageId, printed)) {
      if (m.state === "hidden") continue;
      out.set(n, [...(out.get(n) ?? []), { page_id: m.pageId, title: m.title, version: m.version, ...(m.state === "gone" ? { removed: true } : {}) }]);
    }
  }
  return out;
}
