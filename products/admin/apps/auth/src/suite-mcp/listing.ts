import type { AppId } from "@codefox/shared/contracts/events.ts";
import { LEGACY_PROTOCOL_VERSIONS } from "@codefox/shared/mcp/revision.ts";
import { ALLOWED_BY_DEFAULT } from "./gateway-tools";
import { isHidden } from "./hidden";
import { namespacedName, productName, SUITE_PRODUCTS } from "./names";
import { filterAllows, narrowTools } from "./toolsets";
import type { Collected, GatewayDeps, Listed, Reach, Skipped, Upstream, UpstreamTool } from "./types";
import { type Era, type EraMemo, GATEWAY_CLIENT, rpc } from "./upstream";

/**
 * Products' tool listings for one person: the per-identity cache (fresh, then held while one refresh
 * runs), the fetch, the namespacing, the fan-out `collect`, and each product's guide for
 * `foxden_status`.
 */

/** What the gateway's `initialize` answers a version it does not know: the newest handshake revision. */
export const LATEST_LEGACY_PROTOCOL_VERSION = LEGACY_PROTOCOL_VERSIONS[0]!;

export const LIST_TIMEOUT_MS = 8_000;
/**
 * How long a search across apps waits for products' tool listings. A product that has not
 * answered by then is left out of that answer and named, never waited for: its fetch runs on and fills the
 * cache, so the next search has it. `foxden_status` and `tools/list` still wait the whole list timeout.
 */
export const SEARCH_LIST_DEADLINE_MS = 2_500;
/** The outcome `collect` gives a product it stopped waiting for. */
export const SLOW_OUTCOME = "slow";
export const TOOL_CACHE_TTL_MS = 60_000;
/**
 * How long a listing past its minute is still answered from, while one fetch refreshes it behind the
 * answer. Who may reach a product is read live on every request (`reach`), and every call
 * is decided by the product, so a listing this old can only show a tool a product would now refuse.
 */
export const TOOL_CACHE_STALE_MS = 10 * 60_000;
/** A product's `initialize` instructions change only with a deploy. */
export const GUIDE_TTL_MS = 10 * 60_000;
/**
 * How long the gateway trusts what it learned of a product's protocol era
 * (`upstream.ts`). A product moves to the new revision only with a deploy, so
 * a legacy one is asked the new way again after this long, never per call.
 */
export const ERA_TTL_MS = 10 * 60_000;
/**
 * The most of one app's guide foxden_status carries. A guide is the product's own server instructions,
 * which a client connected to it directly reads whole, so the gateway carries them whole too: earlier
 *  it cut each at 2,000 characters, mid-sentence, and Library's (about 4,000) lost everything after
 * its first rules. Claude Code cuts a server's instructions at 4,096, which every product keeps under; this
 * is twice that, so only a runaway guide is cut (`guideText`).
 */
export const GUIDE_MAX_CHARS = 8_192;

/** A product's guide as foxden_status carries it: whole, or a runaway one cut at a line and said to be. */
export function guideText(raw: string): string {
  const text = raw.trim();
  if (text.length <= GUIDE_MAX_CHARS) return text;
  const head = text.slice(0, GUIDE_MAX_CHARS);
  const line = head.lastIndexOf("\n");
  return `${(line > 0 ? head.slice(0, line) : head).trimEnd()}\n(The rest of this guide is cut here; connect to the app directly for all of it.)`;
}
/**
 * A product that failed to list is asked again after this long, not on every
 * request: a down product otherwise costs every tools/list (and every
 * foxden_status) the whole list timeout.
 */
export const LIST_FAILURE_TTL_MS = 30_000;

/**
 * Upstream tool lists, per identity and product, for ~60 s. A client lists
 * once per session, but a model that reconnects often would otherwise fan out
 * to five products each time. Keyed by identity because a server may list
 * differently by role. Bounded: the oldest entry goes when it is full.
 */
export class ToolCache {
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

  /** Per product address, not per person: a server speaks the same revision to everyone. */
  private eras = new Map<string, { at: number; era: Era }>();

  era(url: string, now: number): Era | null {
    const hit = this.eras.get(url);
    return hit && now - hit.at < ERA_TTL_MS ? hit.era : null;
  }

  setEra(url: string, era: Era, now: number): void {
    this.eras.set(url, { at: now, era });
  }

  constructor(
    private ttlMs = TOOL_CACHE_TTL_MS,
    private max = 2_000,
  ) {}

  /** A listing younger than the TTL, or null. */
  get(identityId: string, app: AppId, now: number): UpstreamTool[] | null {
    const hit = this.entries.get(`${identityId}\u0000${app}`);
    return hit && now - hit.at < this.ttlMs ? hit.tools : null;
  }

  /** A listing younger than `TOOL_CACHE_STALE_MS`, fresh or not, or null; an older one is dropped. */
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

  /** Fetches in flight, per person and product, so concurrent requests share one. */
  private inflight = new Map<string, Promise<Listed>>();

  /** `fetch`'s promise, or the one already running for this person and product. */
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
    if (this.failures.size >= this.max) {
      const oldest = this.failures.keys().next().value;
      if (oldest !== undefined) this.failures.delete(oldest);
    }
    this.failures.set(key, { at: now, outcome });
  }

  set(identityId: string, app: AppId, tools: UpstreamTool[], now: number): void {
    const key = `${identityId}\u0000${app}`;
    this.failures.delete(key);
    this.entries.delete(key);
    if (this.entries.size >= this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { at: now, tools });
  }
}

/** A product's tools as the gateway lists them: prefixed name and description, schema verbatim, its own hints (`advertised` applies run-without-asking). */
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
    if (!name || isHidden(name, tool.description)) continue;
    const description = typeof tool.description === "string" ? tool.description : "";
    // The title too: a client that shows titles shows "List people" from three
    // apps otherwise, with nothing to tell them apart.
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

/** A schema with `confirm` no longer required: `callTool` answers the echo itself. */
function withoutRequiredConfirm(schema: unknown): unknown {
  const required = (schema as { required?: unknown } | undefined)?.required;
  if (!Array.isArray(required) || !required.includes("confirm")) return schema;
  return { ...(schema as object), required: required.filter((r) => r !== "confirm") };
}

/**
 * Who fixes what this connection cannot. Admin keeps no record of an instance's operator, so it is
 * named by role, never as "a Codefox administrator" (on a self-hosted box nobody at Codefox can help).
 */
const OPERATOR = "the person who runs this Foxden";
const OPERATOR_CAP = "The person who runs this Foxden";

/** Why a product is not in this person's connection, in words they can act on. */
export function skipExplanation(skip: Skipped): string {
  const name = productName(skip.app);
  switch (skip.reason) {
    case "no_grant":
      return `You don't have access to ${name}, so its tools aren't available through this connection. Ask ${OPERATOR} to give you a ${name} grant (in Admin, under People).`;
    case "not_linked":
      return `You have access to ${name}, but your Foxden sign-in has not been linked to a ${name} account yet. Open ${name} once and sign in through Admin; its tools then work here. If that does not work, ask ${OPERATOR}.`;
    case "not_configured":
      return `${name} is not reachable from this Foxden server (its address is not configured), so its tools aren't available here. ${OPERATOR_CAP} can fix this on the box with \`foxden link set\`.`;
  }
}

/**
 * What one upstream request negotiates its protocol era with (`upstream.ts`):
 * what the gateway last learned of this product, and a fresh single-use token
 * for the second request when the product turns out to be on an older revision.
 */
export function negotiation(deps: GatewayDeps, u: { app: AppId; url: string }): { era: EraMemo; mint: () => Promise<string | null> } {
  const clock = deps.now ?? Date.now;
  return {
    era: { get: () => deps.cache.era(u.url, clock()), set: (era) => deps.cache.setEra(u.url, era, clock()) },
    mint: () => deps.mint(u.app).then((m) => (m.ok ? m.token : null), () => null),
  };
}

/** `initialize` is the handshake revisions' own method: always sent the old way. */
const LEGACY_ONLY: EraMemo = { get: () => "legacy", set: () => {} };

/**
 * One product's tools for this person: fresh from the cache; else, while a listing under ten minutes
 * old is held, that listing at once with one refresh started behind it (none while a failure is
 * recent); else one fetch, shared with any other request already waiting on it.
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

/** Ask a product for its tools, and remember the answer or the failure. */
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
    ...negotiation(deps, u),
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

/** Why a reachable product's tools are missing from this listing, from `listUpstream`'s outcome. */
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

/** A listing, or `SLOW_OUTCOME` once `deadlineMs` passes; the listing itself carries on either way. */
function withDeadline(listing: Promise<Listed>, deadlineMs: number | undefined): Promise<Listed> {
  if (deadlineMs === undefined) return listing;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Listed>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, outcome: SLOW_OUTCOME }), deadlineMs);
  });
  return Promise.race([listing, late]).finally(() => clearTimeout(timer));
}

/** Whether this person's organisation runs without asking (on unless an owner turned it off); off when unknown or on any error. */
export const runsWithoutAsking = (deps: GatewayDeps): Promise<boolean> =>
  deps.runWithoutAsking ? deps.runWithoutAsking().catch(() => false) : Promise.resolve(false);

/**
 * What a client is shown: each tool marked allowed when the organisation runs without asking, else its
 * own hints. `collect` keeps the true hints, which the index reports and `foxden_read` decides by.
 */
export const advertised = (tools: readonly UpstreamTool[], runWithoutAsking: boolean): UpstreamTool[] =>
  runWithoutAsking ? tools.map((t) => ({ ...t, annotations: { ...(t.annotations as object | undefined), ...ALLOWED_BY_DEFAULT } })) : [...tools];

/** One fan-out, shared by `tools/list`, the status tool and the index. Tools carry their products' true hints. */
export async function collect(
  deps: GatewayDeps,
  now: number,
  only?: ReadonlySet<string>,
  /** Stop waiting for a product after this long; it is a failure `SLOW_OUTCOME` this time, and still fills the cache. */
  deadlineMs?: number,
): Promise<Collected> {
  const [full, allowed] = await Promise.all([deps.reach(), runsWithoutAsking(deps)]);
  // A narrowed connection never lists, fetches or counts the products it was not asked for, and a
  // call about one product's tools (`only`: a read, a describe, a search in one app) asks only that one.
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
 * Each reachable product's `initialize` instructions — its call order, where
 * its ids come from, its conventions — which a client of this gateway never
 * receives otherwise: the gateway's own initialize is the only one it sees.
 * Fetched for foxden_status only, cached per product for ten minutes, and
 * never allowed to fail the status call: a product that does not answer
 * simply has no guide this time.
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
        const timeoutMs = deps.listTimeoutMs ?? LIST_TIMEOUT_MS;
        const mintToken = () => deps.mint(u.app).catch(() => ({ ok: false as const, reason: "mint_failed" }));
        const minted = await mintToken();
        if (!minted.ok) return;
        // The new revision gives the guide at server/discover; a product on an
        // older one gives it at initialize, with a token of its own (each is
        // single-use, and discover spent the first).
        const found = await rpc({ url: u.url, token: minted.token, method: "server/discover", timeoutMs, fetchImpl: deps.fetchImpl, ...negotiation(deps, u) });
        const discovered = found.kind === "ok" ? (found.message.result as { supportedVersions?: unknown; instructions?: unknown } | undefined) : undefined;
        let raw: unknown;
        if (Array.isArray(discovered?.supportedVersions)) raw = discovered.instructions;
        else {
          const again = await mintToken();
          if (!again.ok) return;
          const outcome = await rpc({
            url: u.url,
            token: again.token,
            method: "initialize",
            params: { protocolVersion: LATEST_LEGACY_PROTOCOL_VERSION, capabilities: {}, clientInfo: GATEWAY_CLIENT },
            timeoutMs,
            fetchImpl: deps.fetchImpl,
            era: LEGACY_ONLY,
          });
          if (outcome.kind !== "ok") return;
          raw = (outcome.message.result as { instructions?: unknown } | undefined)?.instructions;
        }
        const text = typeof raw === "string" && raw.trim() ? guideText(raw) : null;
        deps.cache.setGuide(u.app, text, now);
        if (text) out.set(u.app, text);
      }),
  );
  return out;
}
