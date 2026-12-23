import { originFor, SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { reachableTools, searchApps, type AppSearchAnswer, type GatewayDeps, type UpstreamTool } from "./gateway";
import { productName, routeName } from "./names";
import { searchRows, type SearchRow } from "./search-rows";
import { cachedIndex, effect, search } from "./toolindex";

/**
 * Every product's ⌘K calls this from the browser with the person's Admin session, never on a product's request
 * path. All of it takes the gateway's own path.
 * **A write never runs without the person's click**, whatever the organisation's run-without-asking setting: a
 * write is answered with a card and a one-time id, and only that id runs it. A read is a tool the product
 * marks read-only in its own listing, never what the browser or the model claims.
 */

export const SEARCH_LIMIT = 5;
const ACTIONS_LIMIT = 8;

/** Admin's own and every suite product this deployment knows. */
export function allowedOrigins(e: Record<string, string | undefined>): Set<string> {
  const out = new Set<string>();
  const own = (e.APP_ORIGIN ?? "").replace(/\/+$/, "");
  if (own) out.add(own);
  for (const app of SUITE_APPS) {
    const o = originFor(app.id, e);
    if (o) out.add(o);
  }
  return out;
}

export interface PaletteContext {
  deps: GatewayDeps;
  /** Null when this deployment does not know it. */
  origin(app: AppId): string | null;
  /** By its `Origin`. Only Admin's own pages may change Admin itself. */
  fromAdmin: boolean;
  /** Only before a confirmed write, for that one call. */
  confirmedDeps?(): GatewayDeps;
}

export type ToolResult = { isError?: unknown; content?: Array<{ type?: unknown; text?: unknown }> } | null | undefined;

export const resultText = (result: unknown): string =>
  ((result as ToolResult)?.content ?? [])
    .map((c) => (typeof c.text === "string" ? c.text : ""))
    .join("\n")
    .trim();

export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}… (cut)` : text);

export const isRead = (tool: UpstreamTool): boolean => (tool.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint === true;

function toolTitle(name: string): string {
  const bare = name.replace(/^[a-z0-9]+_/, "").replace(/_/g, " ");
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}

/** The product's own title, else its name as words. Never its `description`, which is written for a model. */
export function actionTitle(tool: UpstreamTool, app: AppId): string {
  const own = typeof tool.title === "string" ? tool.title.replace(`${productName(app)}: `, "").trim() : "";
  return own || toolTitle(tool.name);
}

export const appOf = (name: string): AppId | null => routeName(name)?.product.app ?? null;

/**
 * Another product's page can ask this endpoint for a card's id and send it back, so a hole in any one of them
 * would otherwise hand out access to all of them. All of Admin's writes, not a list of the dangerous ones: a
 * new tool is refused before anybody thinks to add it.
 */
export const onlyInAdmin = (tool: UpstreamTool, ctx: Pick<PaletteContext, "fromAdmin">): boolean =>
  !ctx.fromAdmin && appOf(tool.name) === "management" && !isRead(tool);

interface PaletteSearchResult {
  app: AppId;
  appName: string;
  rows: SearchRow[];
  text?: string;
}

/** The raw text for a shape `search-rows.ts` does not know, `null` for nothing worth a group, or "failed". */
function asSearchResult(a: AppSearchAnswer, ctx: PaletteContext): PaletteSearchResult | null | "failed" {
  if (a.failed) return "failed";
  const origin = ctx.origin(a.app);
  const rows = origin ? searchRows(a.tool, a.text, origin) : null;
  if (rows && rows.length === 0) return null;
  if (!rows && !a.text) return null;
  return { app: a.app, appName: productName(a.app), rows: rows ?? [], ...(rows ? {} : { text: clip(a.text, 1_500) }) };
}

export interface PaletteAction {
  tool: string;
  app: AppId;
  appName: string;
  title: string;
  effect: string;
  inputSchema: unknown;
}

/**
 * Never listed as a palette action: a name typed in passing must not put a delete one click away. It stays
 * callable by name.
 */
const isDestructiveTool = (tool: UpstreamTool): boolean => effect(tool.annotations).startsWith("destructive");

/** Over exactly what this person reaches. */
export async function paletteActions(q: string, ctx: PaletteContext): Promise<{ actions: PaletteAction[] }> {
  const tools = (await reachableTools(ctx.deps)).filter((tool) => !isDestructiveTool(tool) && !onlyInAdmin(tool, ctx));
  const hits = search(cachedIndex(tools), q, { limit: ACTIONS_LIMIT }).tools as UpstreamTool[];
  return {
    actions: hits.flatMap((t) => {
      const app = appOf(t.name);
      if (!app) return [];
      return [
        {
          tool: t.name,
          app,
          appName: productName(app),
          title: actionTitle(t, app),
          effect: effect(t.annotations),
          inputSchema: t.inputSchema ?? { type: "object" },
        },
      ];
    }),
  };
}

/** Past it the app is named as slow; a search only reads, so nothing is lost. */
const SEARCH_DEADLINE_MS = 3_500;

export type QueryEvent =
  | { type: "actions"; actions: PaletteAction[] }
  | { type: "app"; result: PaletteSearchResult }
  | { type: "done"; failed: string[] };

/**
 * Events in the order they are ready, so the fast apps are drawn without waiting for the slowest. `done` names
 * any app that failed or was too slow.
 */
export async function paletteQuery(q: string, ctx: PaletteContext, emit: (event: QueryEvent) => void): Promise<void> {
  const failed: string[] = [];
  const searchDeps: GatewayDeps = { ...ctx.deps, callTimeoutMs: Math.min(ctx.deps.callTimeoutMs ?? SEARCH_DEADLINE_MS, SEARCH_DEADLINE_MS) };
  await Promise.all([
    paletteActions(q, ctx).then(
      ({ actions }) => emit({ type: "actions", actions }),
      () => emit({ type: "actions", actions: [] }),
    ),
    searchApps(q, SEARCH_LIMIT, searchDeps, {
      onAnswer: (answer) => {
        const result = asSearchResult(answer, ctx);
        // An app with two searches is named once.
        if (result === "failed") {
          if (!failed.includes(productName(answer.app))) failed.push(productName(answer.app));
        } else if (result) emit({ type: "app", result });
      },
    }).catch(() => null),
  ]);
  emit({ type: "done", failed });
}

/** Fills the gateway's cache, so the first keystroke is fast. */
export async function paletteWarm(ctx: PaletteContext): Promise<{ ok: true; tools: number }> {
  return { ok: true, tools: (await reachableTools(ctx.deps)).length };
}
