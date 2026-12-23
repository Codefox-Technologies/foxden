import type { AppId } from "@codefox/shared/contracts/events.ts";
import { asGatewayResult } from "./call";
import { gatewayToolsFor } from "./gateway-tools";
import { collect, skipExplanation, type ToolCache } from "./listing";
import { namespacedName, productName, routeName, SUITE_PRODUCTS } from "./names";
import { filterAllows } from "./toolsets";
import type { Collected, GatewayDeps, Upstream } from "./types";
import { rpc } from "./upstream";
import { missingTools, renderWorkflow, SUITE_WORKFLOWS, workflowAvailable, workflowForConnection, type SuiteWorkflow } from "./workflows";

/**
 * Two kinds in one listing: the suite's workflows (`workflows.ts`), each listed only on a connection that
 * carries every tool its steps name; and each product's own prompts, `<prefix>_<prompt>`, fetched per person
 * and returned unchanged.
 * Nothing here is recorded as a call: a prompt reads no data, and each tool it names is checked, minted and
 * audited when it runs.
 */

type PromptAnswer = { result: unknown } | { error: { code: number; message: string } };

interface PromptDef {
  name: string;
  title?: string;
  description?: string;
  arguments?: unknown;
  [key: string]: unknown;
}

const CACHE_MAX = 2_000;
const PROMPT_PAGE_SIZE = 50;
const PROMPT_CACHE_TTL_MS = 60_000;
/** So one slow answer never makes a product's prompts vanish. */
const PROMPT_STALE_MS = 10 * 60_000;
/**
 * Not on every `prompts/list`: a down product would cost each one the whole timeout. Short, because a failure
 * is never cached as an answer.
 */
const PROMPT_FAILURE_TTL_MS = 5_000;
/** Every page of it together. */
const PROMPT_LIST_TIMEOUT_MS = 8_000;
const PROMPT_LIST_MAX_PAGES = 5;

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL = -32603;

/**
 * Hangs off the gateway's `ToolCache`, so a route and the scheduler each keep their own. A failure is
 * remembered apart, briefly, and never replaces a list.
 */
class PromptCache {
  private entries = new Map<string, { at: number; prompts: PromptDef[] }>();
  private failures = new Map<string, number>();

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
    bounded(this.entries, key).set(key, { at: now, prompts });
  }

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
    bounded(this.failures, key).set(key, now);
  }

  /** Requests that overlap share one. */
  private inflight = new Map<string, Promise<PromptDef[] | null>>();

  once(identityId: string, app: AppId, fetch: () => Promise<PromptDef[] | null>): Promise<PromptDef[] | null> {
    const key = `${identityId}\u0000${app}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const started = fetch().finally(() => this.inflight.delete(key));
    this.inflight.set(key, started);
    return started;
  }
}

function bounded<V>(map: Map<string, V>, key: string): Map<string, V> {
  map.delete(key);
  if (map.size >= CACHE_MAX) {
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

function clientCode(code: string | number): number {
  if (typeof code === "number") return code;
  if (code === "unknown_method") return METHOD_NOT_FOUND;
  return code === "unknown_prompt" || code === "bad_request" ? INVALID_PARAMS : INTERNAL;
}

const isPromptDef = (p: unknown): p is PromptDef => typeof (p as PromptDef | null)?.name === "string";

/**
 * All pages within one `PROMPT_LIST_TIMEOUT_MS`, each with a fresh token (a suite token is single-use). A
 * product that speaks no prompts answers none; null is a failure. A cursor the product already gave ends the
 * walk, and a name listed twice is listed once.
 */
async function fetchPrompts(deps: GatewayDeps, now: () => number, u: Upstream): Promise<PromptDef[] | null> {
  const deadline = now() + (deps.listTimeoutMs ?? PROMPT_LIST_TIMEOUT_MS);
  const prompts = new Map<string, PromptDef>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < PROMPT_LIST_MAX_PAGES; page++) {
    const timeoutMs = deadline - now();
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
    });
    const refusal = outcome.kind === "ok" ? outcome.message.error : outcome.kind === "http" ? outcome.message : undefined;
    if (page === 0 && (refusal?.code === "unknown_method" || refusal?.code === METHOD_NOT_FOUND)) return [];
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
 * Only an answer is cached; when asking fails the last good list is listed, else none. A failure is stamped
 * when the ask ended, not when it began: a product that hangs for the whole timeout, longer than that window,
 * would be asked again by the very next request.
 */
async function productPrompts(deps: GatewayDeps, now: () => number, u: Upstream): Promise<PromptDef[]> {
  const cache = promptCache(deps.cache);
  const at = now();
  const held = cache.get(deps.identityId, u.app, at);
  if (held?.fresh) return held.prompts;
  if (cache.failedRecently(deps.identityId, u.app, at)) return held?.prompts ?? [];
  const prompts = await cache.once(deps.identityId, u.app, async () => {
    const asked = now();
    const got = await fetchPrompts(deps, now, u);
    if (got === null) cache.fail(deps.identityId, u.app, now());
    else cache.set(deps.identityId, u.app, got, asked);
    return got;
  });
  return prompts ?? held?.prompts ?? [];
}

function namespacePrompts(app: AppId, prefix: string, prompts: readonly PromptDef[]): PromptDef[] {
  const label = productName(app);
  return prompts.flatMap((p) => {
    const name = namespacedName(prefix, p.name);
    if (!name) return [];
    const description = typeof p.description === "string" && p.description ? `${label}: ${p.description}` : label;
    const title = typeof p.title === "string" && p.title ? { title: `${label}: ${p.title}` } : {};
    return [{ ...p, name, ...title, description }];
  });
}

const workflowDef = (w: SuiteWorkflow): PromptDef => ({
  name: w.name,
  title: w.title,
  description: w.description,
  arguments: w.arguments.map((a) => ({ ...a })),
});

async function listedTools(deps: GatewayDeps, at: number): Promise<{ names: Set<string>; collected: Collected }> {
  const collected = await collect(deps, at);
  return { names: new Set([...collected.tools, ...gatewayToolsFor(deps, false)].map((t) => t.name)), collected };
}

const encodeCursor = (offset: number): string => Buffer.from(`p:${offset}`, "utf8").toString("base64url");
function decodeCursor(raw: unknown): number | null {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== "string") return null;
  const m = /^p:(\d{1,6})$/.exec(Buffer.from(raw, "base64url").toString("utf8"));
  return m ? Number(m[1]) : null;
}

export async function listPrompts(params: Record<string, unknown>, deps: GatewayDeps, now: () => number): Promise<PromptAnswer> {
  const offset = decodeCursor(params.cursor);
  if (offset === null) return { error: { code: INVALID_PARAMS, message: "Invalid cursor: list again without one." } };
  const { names, collected } = await listedTools(deps, now());
  const reached = collected.reach.upstreams.filter((u) => collected.counts.has(u.app));
  const byApp = new Map<AppId, PromptDef[]>();
  await Promise.all(
    reached.map(async (u) => byApp.set(u.app, namespacePrompts(u.app, u.prefix, await productPrompts(deps, now, u)))),
  );
  const all = [
    ...SUITE_WORKFLOWS.map((w) => workflowForConnection(w, names)).filter((w) => workflowAvailable(w, names)).map(workflowDef),
    ...SUITE_PRODUCTS.flatMap((p) => byApp.get(p.app) ?? []),
  ];
  const page = all.slice(offset, offset + PROMPT_PAGE_SIZE);
  const next = offset + PROMPT_PAGE_SIZE < all.length ? { nextCursor: encodeCursor(offset + PROMPT_PAGE_SIZE) } : {};
  return { result: { prompts: page, ...next } };
}

/** Anything that is not a string is dropped, never stringified. */
function stringArgs(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string"));
}

const unknownPrompt = (name: string): PromptAnswer => ({
  error: { code: INVALID_PARAMS, message: `Unknown prompt: ${name.slice(0, 64)}. List the prompts again to see this connection's.` },
});

export async function getPrompt(params: Record<string, unknown>, deps: GatewayDeps, now: () => number): Promise<PromptAnswer> {
  const name = typeof params.name === "string" ? params.name : "";
  const args = stringArgs(params.arguments);

  const recipe = SUITE_WORKFLOWS.find((w) => w.name === name);
  if (recipe) {
    const { names } = await listedTools(deps, now());
    const workflow = workflowForConnection(recipe, names);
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
    return skip ? { error: { code: INVALID_PARAMS, message: skipExplanation(skip) } } : unknownPrompt(name);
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
  });
  if (outcome.kind === "ok" && outcome.message.error) {
    return { error: { code: clientCode(outcome.message.error.code), message: `${productName(product.app)}: ${outcome.message.error.message}` } };
  }
  if (outcome.kind === "http" && outcome.message) {
    return { error: { code: clientCode(outcome.message.code), message: `${productName(product.app)}: ${outcome.message.message}` } };
  }
  if (outcome.kind !== "ok") {
    return { error: { code: INTERNAL, message: `${productName(product.app)} did not answer for its prompt (${outcome.kind}). Try again shortly.` } };
  }
  return { result: asGatewayResult(outcome.message.result) };
}
