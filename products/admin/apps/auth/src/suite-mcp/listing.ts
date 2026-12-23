import type { AppId } from "@codefox/shared/contracts/events.ts";
import { ALLOWED_BY_DEFAULT } from "./gateway-tools";
import { namespacedName, productName, SUITE_PRODUCTS } from "./names";
import { ShellMemory } from "./shell/memory";
import { filterAllows, narrowTools } from "./toolsets";
import type { Collected, GatewayDeps, Listed, Reach, Skipped, Upstream, UpstreamTool } from "./types";
import { rpc } from "./upstream";

const LIST_TIMEOUT_MS = 8_000;
/**
 * A product that has not answered by then is left out and named, never waited for; its fetch runs on and fills
 * the cache. `foxden_status` and `tools/list` still wait the whole list timeout.
 */
export const SEARCH_LIST_DEADLINE_MS = 2_500;
export const SLOW_OUTCOME = "slow";
const TOOL_CACHE_TTL_MS = 60_000;
const CACHE_MAX = 2_000;
/**
 * An old listing is answered from while one fetch refreshes it. Who may reach a product is read live on every
 * request and every call is decided by the product, so it can only show a tool a product would now refuse.
 */
const TOOL_CACHE_STALE_MS = 10 * 60_000;
/** A product's guide changes only with a deploy. */
const GUIDE_TTL_MS = 10 * 60_000;
/** Every guide is about half of it or less, so only a runaway one is cut. */
const GUIDE_MAX_CHARS = 8_192;

function guideText(raw: string): string {
  const text = raw.trim();
  if (text.length <= GUIDE_MAX_CHARS) return text;
  const head = text.slice(0, GUIDE_MAX_CHARS);
  const line = head.lastIndexOf("\n");
  return `${(line > 0 ? head.slice(0, line) : head).trimEnd()}\n(The rest of this guide is cut here; connect to the app directly for all of it.)`;
}
/** Not on every request: a down product would cost each one the whole list timeout. */
const LIST_FAILURE_TTL_MS = 30_000;

/**
 * Per identity and product, because a product may list differently by role. Bounded: the oldest entry goes
 * when it is full.
 */
export class ToolCache {
  readonly shell = new ShellMemory();
  private entries = new Map<string, { at: number; tools: UpstreamTool[] }>();
  private failures = new Map<string, { at: number; outcome: string }>();
  /** Per product, not per person: a server's instructions are the same for everyone. */
  private guides = new Map<AppId, { at: number; text: string | null }>();

  guide(app: AppId, now: number): { text: string | null } | null {
    const hit = this.guides.get(app);
    if (!hit || now - hit.at >= GUIDE_TTL_MS) return null;
    return { text: hit.text };
  }

  setGuide(app: AppId, text: string | null, now: number): void {
    this.guides.set(app, { at: now, text });
  }

  /** A listing younger than the TTL, or null. */
  get(identityId: string, app: AppId, now: number): UpstreamTool[] | null {
    const hit = this.entries.get(`${identityId}\u0000${app}`);
    return hit && now - hit.at < TOOL_CACHE_TTL_MS ? hit.tools : null;
  }

  /** Fresh or not; an older one is dropped. */
  stale(identityId: string, app: AppId, now: number): UpstreamTool[] | null {
    const key = `${identityId}\u0000${app}`;
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (now - hit.at >= TOOL_CACHE_STALE_MS) {
      this.entries.delete(key);
      return null;
    }
    return hit.tools;
  }

  private inflight = new Map<string, Promise<Listed>>();

  once(identityId: string, app: AppId, fetch: () => Promise<Listed>): Promise<Listed> {
    const key = `${identityId}\u0000${app}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const started = fetch().finally(() => this.inflight.delete(key));
    this.inflight.set(key, started);
    return started;
  }

  /** A recent list failure for this person and product, or null once it is stale. */
  failure(identityId: string, app: AppId, now: number): string | null {
    const key = `${identityId}\u0000${app}`;
    const hit = this.failures.get(key);
    if (!hit) return null;
    if (now - hit.at >= LIST_FAILURE_TTL_MS) {
      this.failures.delete(key);
      return null;
    }
    return hit.outcome;
  }

  fail(identityId: string, app: AppId, outcome: string, now: number): void {
    const key = `${identityId}\u0000${app}`;
    this.failures.delete(key);
    if (this.failures.size >= CACHE_MAX) {
      const oldest = this.failures.keys().next().value;
      if (oldest !== undefined) this.failures.delete(oldest);
    }
    this.failures.set(key, { at: now, outcome });
  }

  set(identityId: string, app: AppId, tools: UpstreamTool[], now: number): void {
    const key = `${identityId}\u0000${app}`;
    this.failures.delete(key);
    this.entries.delete(key);
    if (this.entries.size >= CACHE_MAX) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { at: now, tools });
  }
}

/** Schema verbatim, with the product's own hints (`advertised` applies run-without-asking). */
export function namespaceTools(
  app: AppId,
  prefix: string,
  tools: readonly UpstreamTool[],
): UpstreamTool[] {
  const label = productName(app);
  const out: UpstreamTool[] = [];
  for (const tool of tools) {
    if (typeof tool?.name !== "string") continue;
    const name = namespacedName(prefix, tool.name);
    if (!name) continue;
    const description = typeof tool.description === "string" ? tool.description : "";
    // The title too: otherwise a client shows "List people" from three apps with nothing to tell them apart.
    const title = typeof tool.title === "string" && tool.title ? { title: `${label}: ${tool.title}` } : {};
    out.push({
      ...tool,
      name,
      ...title,
      description: description ? `${label}: ${description}` : label,
      inputSchema: withoutRequiredConfirm(tool.inputSchema),
    });
  }
  return out;
}

/** `callTool` answers the echo itself. */
function withoutRequiredConfirm(schema: unknown): unknown {
  const required = (schema as { required?: unknown } | undefined)?.required;
  if (!Array.isArray(required) || !required.includes("confirm")) return schema;
  return { ...(schema as object), required: required.filter((r) => r !== "confirm") };
}

/** Admin keeps no record of an instance's operator, so it is named by role, never as "a Codefox administrator". */
const OPERATOR = "the person who runs this Foxden";
const OPERATOR_CAP = "The person who runs this Foxden";

export function skipExplanation(skip: Skipped): string {
  const name = productName(skip.app);
  switch (skip.reason) {
    case "no_grant":
      return `You don't have access to ${name}, so its tools aren't available through this connection. Ask ${OPERATOR} to give you a ${name} grant (in Admin, under People).`;
    case "not_linked":
      return `You have access to ${name}, but your Foxden sign-in has not been linked to a ${name} account yet. Open ${name} once and sign in through Admin; its tools then work here. If that does not work, ask ${OPERATOR}.`;
    case "not_configured":
      return `${name} is not reachable from this Foxden server (its address is not configured), so its tools aren't available here. ${OPERATOR_CAP} can fix this in Admin, under Products, with Connect the products.`;
  }
}

/**
 * An old listing answers at once with one refresh started behind it (none while a failure is recent); else one
 * fetch, shared with any request already waiting on it.
 */
export async function listUpstream(u: Upstream, deps: GatewayDeps, now: number): Promise<Listed> {
  const fresh = deps.cache.get(deps.identityId, u.app, now);
  if (fresh) return { ok: true, tools: fresh };
  const recentFailure = deps.cache.failure(deps.identityId, u.app, now);
  const held = deps.cache.stale(deps.identityId, u.app, now);
  const fetchOnce = () => deps.cache.once(deps.identityId, u.app, () => fetchListing(u, deps, now));
  if (held) {
    if (!recentFailure) void fetchOnce().catch(() => {});
    return { ok: true, tools: held };
  }
  if (recentFailure) return { ok: false, outcome: recentFailure };
  return fetchOnce();
}

async function fetchListing(u: Upstream, deps: GatewayDeps, now: number): Promise<Listed> {
  const minted = await deps.mint(u.app).catch(() => ({ ok: false as const, reason: "mint_failed" }));
  if (!minted.ok) {
    const failure = `mint:${minted.reason}`;
    deps.onListFailure?.(u.app, failure);
    deps.cache.fail(deps.identityId, u.app, failure, now);
    return { ok: false, outcome: failure };
  }
  const outcome = await rpc({
    url: u.url,
    token: minted.token,
    method: "tools/list",
    timeoutMs: deps.listTimeoutMs ?? LIST_TIMEOUT_MS,
    fetchImpl: deps.fetchImpl,
  });
  const tools = outcome.kind === "ok" ? (outcome.message.result as { tools?: unknown } | undefined)?.tools : undefined;
  if (!Array.isArray(tools)) {
    const failure = outcome.kind === "http" ? `http_${outcome.status}` : outcome.kind;
    deps.onListFailure?.(u.app, failure);
    deps.cache.fail(deps.identityId, u.app, failure, now);
    return { ok: false, outcome: failure };
  }
  deps.cache.set(deps.identityId, u.app, tools as UpstreamTool[], now);
  return { ok: true, tools: tools as UpstreamTool[] };
}

export function listFailureExplanation(app: AppId, outcome: string): string {
  const name = productName(app);
  if (outcome === "http_401" || outcome === "http_403") {
    return (
      `${name} refused to list its tools for you (${outcome.replace("_", " ").toUpperCase()}): it may not accept ` +
      `Codefox suite sign-in yet, or your ${name} account is disabled.`
    );
  }
  if (outcome.startsWith("mint:")) {
    return `Codefox would not act as you in ${name} (${outcome.slice(5)}). Your access may have just changed.`;
  }
  if (outcome === "timeout") return `${name} did not list its tools in time. Reconnect to try again.`;
  if (outcome === "network") return `${name} could not be reached. Reconnect to try again.`;
  return `${name} answered the tool listing with an error (${outcome}). Reconnect to try again.`;
}

/** `SLOW_OUTCOME` once `deadlineMs` passes; the listing itself carries on either way. */
function withDeadline(listing: Promise<Listed>, deadlineMs: number | undefined): Promise<Listed> {
  if (deadlineMs === undefined) return listing;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Listed>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, outcome: SLOW_OUTCOME }), deadlineMs);
  });
  return Promise.race([listing, late]).finally(() => clearTimeout(timer));
}

/** On unless an owner turned it off; off when unknown or on any error. */
export const runsWithoutAsking = (deps: GatewayDeps): Promise<boolean> =>
  deps.runWithoutAsking ? deps.runWithoutAsking().catch(() => false) : Promise.resolve(false);

/**
 * Marked allowed when the organisation runs without asking. `collect` keeps the true hints, which the index
 * reports and a read-only connection decides by.
 */
export const advertised = (tools: readonly UpstreamTool[], runWithoutAsking: boolean): UpstreamTool[] =>
  runWithoutAsking ? tools.map((t) => ({ ...t, annotations: { ...(t.annotations as object | undefined), ...ALLOWED_BY_DEFAULT } })) : [...tools];

/** Tools carry their products' true hints. */
export async function collect(
  deps: GatewayDeps,
  now: number,
  only?: ReadonlySet<string>,
  /** A product past it is a failure `SLOW_OUTCOME` this time, and still fills the cache. */
  deadlineMs?: number,
): Promise<Collected> {
  const [full, allowed] = await Promise.all([deps.reach(), runsWithoutAsking(deps)]);
  // A narrowed connection never lists, fetches or counts the products it was not asked for, and a call about one
  // product asks only that one.
  const wanted = (prefix: string) => filterAllows(deps.filter, prefix) && (!only || only.has(prefix));
  const reach: Reach = {
    ...full,
    upstreams: full.upstreams.filter((u) => wanted(u.prefix)),
    skipped: full.skipped.filter((s) => wanted(s.prefix)),
    admin: wanted("admin") ? full.admin : null,
  };
  let adminFailed = false;
  const [adminTools, ...lists] = await Promise.all([
    reach.admin
      ? reach.admin.list().catch(() => {
          adminFailed = true;
          return [] as UpstreamTool[];
        })
      : Promise.resolve([]),
    ...reach.upstreams.map((u) => withDeadline(listUpstream(u, deps, now), deadlineMs)),
  ]);
  const byApp = new Map<AppId, UpstreamTool[]>();
  const failures: Collected["failures"] = [];
  reach.upstreams.forEach((u, i) => {
    const listed = lists[i];
    if (listed?.ok) byApp.set(u.app, namespaceTools(u.app, u.prefix, narrowTools(deps.filter, u.prefix, listed.tools)));
    else failures.push({ app: u.app, outcome: listed?.outcome ?? "unknown" });
  });
  if (reach.admin && adminFailed) failures.push({ app: "management", outcome: "list_failed" });
  else if (reach.admin) byApp.set("management", namespaceTools("management", "admin", narrowTools(deps.filter, "admin", adminTools)));

  const seen = new Set<string>();
  const tools: UpstreamTool[] = [];
  const counts = new Map<AppId, number>();
  for (const product of SUITE_PRODUCTS) {
    // A reachable product that lists nothing (a role with no tools) is still reachable.
    if (byApp.has(product.app)) counts.set(product.app, 0);
    for (const tool of byApp.get(product.app) ?? []) {
      if (seen.has(tool.name)) continue;
      seen.add(tool.name);
      tools.push(tool);
      counts.set(product.app, (counts.get(product.app) ?? 0) + 1);
    }
  }
  return { tools, counts, failures, reach, runWithoutAsking: allowed };
}

/**
 * A client of this gateway sees no product's own instructions otherwise. Never allowed to fail the status
 * call: a product that does not answer has no guide this time.
 */
export async function guidesFor(deps: GatewayDeps, c: Collected, now: number): Promise<Map<AppId, string>> {
  const out = new Map<AppId, string>();
  if (c.reach.admin?.guide) out.set("management", c.reach.admin.guide);
  await Promise.all(
    c.reach.upstreams
      .filter((u) => c.counts.has(u.app))
      .map(async (u) => {
        const cached = deps.cache.guide(u.app, now);
        if (cached) {
          if (cached.text) out.set(u.app, cached.text);
          return;
        }
        const minted = await deps.mint(u.app).catch(() => ({ ok: false as const, reason: "mint_failed" }));
        if (!minted.ok) return;
        const found = await rpc({ url: u.url, token: minted.token, method: "guide", timeoutMs: deps.listTimeoutMs ?? LIST_TIMEOUT_MS, fetchImpl: deps.fetchImpl });
        if (found.kind !== "ok") return;
        const raw = (found.message.result as { instructions?: unknown } | undefined)?.instructions;
        const text = typeof raw === "string" && raw.trim() ? guideText(raw) : null;
        deps.cache.setGuide(u.app, text, now);
        if (text) out.set(u.app, text);
      }),
  );
  return out;
}
