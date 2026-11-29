import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { GatewayDeps, Reach, Skipped, ToolCache, UpstreamTool } from "./gateway";
import { resolveLegacyGatewayName } from "./legacy-names";
import { namespacedName, productName, routeName, SUITE_PRODUCTS } from "./names";
import { filterAllows } from "./toolsets";
import { rpc, type EraMemo } from "./upstream";
import { missingTools, renderWorkflow, SUITE_WORKFLOWS, workflowAvailable, type SuiteWorkflow } from "./workflows";

/**
 * MCP prompts on the `foxden` gateway: `prompts/list` and `prompts/get`. A client shows
 * them as slash commands, so a person picks a ready-made job and the agent runs it across products.
 *
 * Two kinds, one listing:
 * - **The suite's workflows** (`workflows.ts`, `foxden_<job>`), written once here. One is listed only
 *   on a connection that carries every tool its steps name: a product the person cannot reach, a role
 *   without the tool, `?apps`, a toolset or `?readonly` each take it away.
 * - **Each product's own prompts** (Pampas', Library's), named `<prefix>_<prompt>` like its tools,
 *   listed for each product this connection reaches and fetched from it per person, cached like tools.
 *   `prompts/get` forwards to the product with a fresh token, both eras, and returns its messages
 *   unchanged. A product that speaks no prompts (Method not found) simply lists none.
 *
 * Admin's own console server has no prompts, so the in-process Admin adds none. Nothing here is
 * recorded as a call: a prompt reads no data, it only says which tools to call, and each of those is
 * checked, minted and audited when it runs.
 *
 * The gateway hands in what it already computes (`PromptHost`), so this module needs no value from
 * `gateway.ts` and the two never import each other at runtime.
 */

/** What `handleSuiteMessage` lends this module for one request. */
export interface PromptHost {
  deps: GatewayDeps;
  now: () => number;
  /** The gateway's one fan-out: the tools this connection lists (true hints) and the products it reached. */
  collect(): Promise<{ tools: UpstreamTool[]; counts: Map<AppId, number>; reach: Reach }>;
  /** The gateway's own tools as this connection lists them. */
  ownTools: readonly string[];
  /** A product's answer without the fields a product on the new revision adds (`asGatewayResult`). */
  asResult(result: unknown): unknown;
  /** Why a product is not on this connection (`skipExplanation`). */
  explainSkip(skip: Skipped): string;
}

export type PromptAnswer = { result: unknown } | { error: { code: number; message: string } };

export interface PromptDef {
  name: string;
  title?: string;
  description?: string;
  arguments?: unknown;
  [key: string]: unknown;
}

/** Prompts a page of `prompts/list` carries; the rest follow by `nextCursor`. */
export const PROMPT_PAGE_SIZE = 50;
/** As long as the gateway trusts a product's tool list, for the same reason. */
export const PROMPT_CACHE_TTL_MS = 60_000;
/**
 * How long a product's last good prompt list is still answered from when asking it again fails, as
 * long as a stale tool list is (`TOOL_CACHE_STALE_MS`): one slow answer never makes its prompts vanish.
 */
export const PROMPT_STALE_MS = 10 * 60_000;
/**
 * A product whose prompt list failed is asked again after this long, not on every `prompts/list`: a
 * down product otherwise costs each one the whole timeout. Short, because a failure is never cached as
 * an answer (the last good list, or none, is what this connection lists meanwhile).
 */
export const PROMPT_FAILURE_TTL_MS = 5_000;
/** A prompt list is as cheap to answer as a tool list (`LIST_TIMEOUT_MS`), every page of it together. */
export const PROMPT_LIST_TIMEOUT_MS = 8_000;
/** Pages of one product's `prompts/list` followed by its `nextCursor`, within that one timeout. */
export const PROMPT_LIST_MAX_PAGES = 5;

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL = -32603;

/**
 * Products' prompt lists, per identity and product. It lives as long as the gateway's `ToolCache` it
 * hangs off, so a route and the scheduler each keep their own, and a test's fresh cache starts empty.
 * A list is fresh for `PROMPT_CACHE_TTL_MS` and kept for `PROMPT_STALE_MS` to answer from when asking
 * again fails; a failure is remembered apart, briefly, and never replaces a list.
 */
class PromptCache {
  private entries = new Map<string, { at: number; prompts: PromptDef[] }>();
  private failures = new Map<string, number>();
  constructor(private max = 2_000) {}

  /** The last good list younger than `PROMPT_STALE_MS`, and whether it is still fresh; an older one is dropped. */
  get(identityId: string, app: AppId, now: number): { prompts: PromptDef[]; fresh: boolean } | null {
    const key = `${identityId}\u0000${app}`;
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (now - hit.at >= PROMPT_STALE_MS) {
      this.entries.delete(key);
      return null;
    }
    return { prompts: hit.prompts, fresh: now - hit.at < PROMPT_CACHE_TTL_MS };
  }

  set(identityId: string, app: AppId, prompts: PromptDef[], now: number): void {
    const key = `${identityId}\u0000${app}`;
    this.failures.delete(key);
    bounded(this.entries, key, this.max).set(key, { at: now, prompts });
  }

  /** Whether asking this product failed under `PROMPT_FAILURE_TTL_MS` ago. */
  failedRecently(identityId: string, app: AppId, now: number): boolean {
    const key = `${identityId}\u0000${app}`;
    const at = this.failures.get(key);
    if (at === undefined) return false;
    if (now - at >= PROMPT_FAILURE_TTL_MS) {
      this.failures.delete(key);
      return false;
    }
    return true;
  }

  fail(identityId: string, app: AppId, now: number): void {
    const key = `${identityId}\u0000${app}`;
    bounded(this.failures, key, this.max).set(key, now);
  }

  /** Asks in flight, per person and product, so requests that overlap share one (`ToolCache.once`'s rule). */
  private inflight = new Map<string, Promise<PromptDef[] | null>>();

  /** `fetch`'s promise, or the one already running for this person and product. */
  once(identityId: string, app: AppId, fetch: () => Promise<PromptDef[] | null>): Promise<PromptDef[] | null> {
    const key = `${identityId}\u0000${app}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const started = fetch().finally(() => this.inflight.delete(key));
    this.inflight.set(key, started);
    return started;
  }
}

/** `map` without `key`, and without its oldest entry when it is full: room for `key`, newest last. */
function bounded<V>(map: Map<string, V>, key: string, max: number): Map<string, V> {
  map.delete(key);
  if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  return map;
}

const caches = new WeakMap<ToolCache, PromptCache>();
const promptCache = (tools: ToolCache): PromptCache => {
  let c = caches.get(tools);
  if (!c) caches.set(tools, (c = new PromptCache()));
  return c;
};

/** The era memo `upstream.ts` negotiates with, on the gateway's per-product record. */
function negotiation(deps: GatewayDeps, app: AppId, url: string, now: () => number): { era: EraMemo; mint: () => Promise<string | null> } {
  return {
    era: { get: () => deps.cache.era(url, now()), set: (era) => deps.cache.setEra(url, era, now()) },
    mint: () => deps.mint(app).then((m) => (m.ok ? m.token : null), () => null),
  };
}

const isPromptDef = (p: unknown): p is PromptDef => typeof (p as PromptDef | null)?.name === "string";

/**
 * Ask a product for every page of its prompts, following `nextCursor` up to `PROMPT_LIST_MAX_PAGES`
 * pages, all within one `PROMPT_LIST_TIMEOUT_MS`. Each page goes with a fresh token (a suite token is
 * single-use). A product that speaks no prompts (Method not found) answers none; null is a failure:
 * no token, no answer in time, an error, or a page that is not a prompt list. A cursor the product
 * already gave ends the walk (what it listed is kept), and a name it lists twice is listed once.
 */
async function fetchPrompts(host: PromptHost, u: { app: AppId; url: string }): Promise<PromptDef[] | null> {
  const { deps } = host;
  const deadline = host.now() + (deps.listTimeoutMs ?? PROMPT_LIST_TIMEOUT_MS);
  const prompts = new Map<string, PromptDef>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < PROMPT_LIST_MAX_PAGES; page++) {
    const timeoutMs = deadline - host.now();
    if (timeoutMs <= 0) return null;
    const minted = await deps.mint(u.app).catch(() => ({ ok: false as const }));
    if (!minted.ok) return null;
    const outcome = await rpc({
      url: u.url,
      token: minted.token,
      method: "prompts/list",
      ...(cursor === null ? {} : { params: { cursor } }),
      timeoutMs,
      fetchImpl: deps.fetchImpl,
      ...negotiation(deps, u.app, u.url, host.now),
    });
    const refusal = outcome.kind === "ok" ? outcome.message.error : outcome.kind === "http" ? outcome.message : undefined;
    if (page === 0 && refusal?.code === METHOD_NOT_FOUND) return [];
    if (outcome.kind !== "ok" || outcome.message.error) return null;
    const result = outcome.message.result as { prompts?: unknown; nextCursor?: unknown } | undefined;
    if (!Array.isArray(result?.prompts)) return null;
    for (const p of result.prompts.filter(isPromptDef)) if (!prompts.has(p.name)) prompts.set(p.name, p);
    if (typeof result.nextCursor !== "string" || !result.nextCursor || seen.has(result.nextCursor)) break;
    seen.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  return [...prompts.values()];
}

/**
 * One product's prompts for this person: a fresh list from the cache, else asked. Only an answer is
 * cached; when asking fails (or failed a moment ago) the last good list is listed if one is held, else
 * none, and the product is asked again `PROMPT_FAILURE_TTL_MS` after the failed ask ended (stamped when
 * it ended, not when it began: a product that hangs for the whole timeout, longer than that window,
 * would otherwise be asked again by the very next request). Requests that overlap share one ask.
 */
async function productPrompts(host: PromptHost, u: { app: AppId; url: string }): Promise<PromptDef[]> {
  const { deps } = host;
  const cache = promptCache(deps.cache);
  const at = host.now();
  const held = cache.get(deps.identityId, u.app, at);
  if (held?.fresh) return held.prompts;
  if (cache.failedRecently(deps.identityId, u.app, at)) return held?.prompts ?? [];
  const prompts = await cache.once(deps.identityId, u.app, async () => {
    const asked = host.now();
    const got = await fetchPrompts(host, u);
    if (got === null) cache.fail(deps.identityId, u.app, host.now());
    else cache.set(deps.identityId, u.app, got, asked);
    return got;
  });
  return prompts ?? held?.prompts ?? [];
}

/** A product's prompts as the gateway lists them: prefixed name, title and description, arguments verbatim. */
export function namespacePrompts(app: AppId, prefix: string, prompts: readonly PromptDef[]): PromptDef[] {
  const label = productName(app);
  return prompts.flatMap((p) => {
    const name = namespacedName(prefix, p.name);
    if (!name) return [];
    const description = typeof p.description === "string" && p.description ? `${label}: ${p.description}` : label;
    const title = typeof p.title === "string" && p.title ? { title: `${label}: ${p.title}` } : {};
    return [{ ...p, name, ...title, description }];
  });
}

/** A workflow as `prompts/list` carries it. */
const workflowDef = (w: SuiteWorkflow): PromptDef => ({
  name: w.name,
  title: w.title,
  description: w.description,
  arguments: w.arguments.map((a) => ({ ...a })),
});

/** Every tool name this connection lists, the gateway's own included. */
async function listedTools(host: PromptHost): Promise<{ names: Set<string>; collected: Awaited<ReturnType<PromptHost["collect"]>> }> {
  const collected = await host.collect();
  return { names: new Set([...collected.tools.map((t) => t.name), ...host.ownTools]), collected };
}

/** `nextCursor` is the offset of the next page, opaque to the client. */
const encodeCursor = (offset: number): string => Buffer.from(`p:${offset}`, "utf8").toString("base64url");
function decodeCursor(raw: unknown): number | null {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== "string") return null;
  const m = /^p:(\d{1,6})$/.exec(Buffer.from(raw, "base64url").toString("utf8"));
  return m ? Number(m[1]) : null;
}

/** `prompts/list`: the suite's workflows this connection can run, then each reached product's own. */
export async function listPrompts(params: Record<string, unknown>, host: PromptHost): Promise<PromptAnswer> {
  const offset = decodeCursor(params.cursor);
  if (offset === null) return { error: { code: INVALID_PARAMS, message: "Invalid cursor: list again without one." } };
  const { names, collected } = await listedTools(host);
  const reached = collected.reach.upstreams.filter((u) => collected.counts.has(u.app));
  const byApp = new Map<AppId, PromptDef[]>();
  await Promise.all(
    reached.map(async (u) => byApp.set(u.app, namespacePrompts(u.app, u.prefix, await productPrompts(host, u)))),
  );
  const all = [
    ...SUITE_WORKFLOWS.filter((w) => workflowAvailable(w, names)).map(workflowDef),
    ...SUITE_PRODUCTS.flatMap((p) => byApp.get(p.app) ?? []),
  ];
  const page = all.slice(offset, offset + PROMPT_PAGE_SIZE);
  const next = offset + PROMPT_PAGE_SIZE < all.length ? { nextCursor: encodeCursor(offset + PROMPT_PAGE_SIZE) } : {};
  return { result: { prompts: page, ...next } };
}

/** Prompt arguments are strings on the wire; anything else is dropped, never stringified. */
function stringArgs(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string"));
}

const unknownPrompt = (name: string): PromptAnswer => ({
  error: { code: INVALID_PARAMS, message: `Unknown prompt: ${name.slice(0, 64)}. List the prompts again to see this connection's.` },
});

/** `prompts/get`: a suite workflow rendered for this connection, or the product's own answer, unchanged. */
export async function getPrompt(params: Record<string, unknown>, host: PromptHost): Promise<PromptAnswer> {
  // A workflow named in the pre-rename spelling renders the same recipe (`legacy-names.ts`).
  const name = resolveLegacyGatewayName(typeof params.name === "string" ? params.name : "");
  const args = stringArgs(params.arguments);
  const { deps } = host;

  const workflow = SUITE_WORKFLOWS.find((w) => w.name === name);
  if (workflow) {
    const { names } = await listedTools(host);
    const missing = missingTools(workflow, names);
    if (missing.length) {
      return {
        error: {
          code: INVALID_PARAMS,
          message:
            `${workflow.title} needs ${missing.join(", ")}, which this connection does not carry. ` +
            "Call foxden_status to see which apps it reaches and why any other is missing.",
        },
      };
    }
    return {
      result: {
        description: workflow.description,
        messages: [{ role: "user", content: { type: "text", text: renderWorkflow(workflow, args, { tools: names, compact: !!deps.compact }) } }],
      },
    };
  }

  const route = routeName(name);
  // Admin's console server has no prompts, and `foxden_` is the gateway's own.
  if (!route || route.product.app === "management") return unknownPrompt(name);
  const { product, tool: prompt } = route;
  if (!filterAllows(deps.filter, product.prefix)) {
    return { error: { code: INVALID_PARAMS, message: `${name.slice(0, 64)} belongs to ${productName(product.app)}, which this connection is not limited to.` } };
  }
  const reach = await deps.reach();
  const upstream = reach.upstreams.find((u) => u.app === product.app);
  if (!upstream) {
    const skip = reach.skipped.find((s) => s.app === product.app);
    return skip ? { error: { code: INVALID_PARAMS, message: host.explainSkip(skip) } } : unknownPrompt(name);
  }
  const minted = await deps.mint(product.app).catch(() => ({ ok: false as const, reason: "mint_failed" }));
  if (!minted.ok) {
    return { error: { code: INTERNAL, message: `Codefox would not act as you in ${productName(product.app)} right now (${minted.reason}).` } };
  }
  const outcome = await rpc({
    url: upstream.url,
    token: minted.token,
    method: "prompts/get",
    params: { name: prompt, arguments: args },
    timeoutMs: deps.listTimeoutMs ?? PROMPT_LIST_TIMEOUT_MS,
    fetchImpl: deps.fetchImpl,
    ...(deps.session ? { session: deps.session } : {}),
    ...negotiation(deps, product.app, upstream.url, host.now),
  });
  if (outcome.kind === "ok" && outcome.message.error) {
    return { error: { code: outcome.message.error.code, message: `${productName(product.app)}: ${outcome.message.error.message}` } };
  }
  if (outcome.kind === "http" && outcome.message) {
    return { error: { code: outcome.message.code, message: `${productName(product.app)}: ${outcome.message.message}` } };
  }
  if (outcome.kind !== "ok") {
    return { error: { code: INTERNAL, message: `${productName(product.app)} did not answer for its prompt (${outcome.kind}). Try again shortly.` } };
  }
  return { result: host.asResult(outcome.message.result) };
}
