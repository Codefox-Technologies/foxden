import { carriesOver, queryName, type QueryAnswer, type TypeDescription, type TypeSummary } from "@codefox/shared/query/contract.ts";
import { nearest } from "@codefox/shared/query/names.ts";
import { parseQuery, QueryError, typesOf } from "@codefox/shared/query/parse.ts";
import { QUERY_LANGUAGE, schemaText } from "@codefox/shared/query/schema.ts";
import { asGatewayResult, callTimeoutFor, directiveRefusal, recorder, upstreamFailure } from "./call";
import { skipExplanation } from "./listing";
import { mountName, productName, SUITE_PRODUCTS, type SuiteProduct } from "./names";
import { textResult, toolError } from "./results";
import { filterAllows, filterAllowsTool, filterSentence } from "./toolsets";
import type { GatewayDeps } from "./types";
import { rpc } from "./upstream";

/**
 * The query is read here only to know which record types it names; the app reads it again and decides what the
 * person may see. Each type is one tool, `<app>_query.<type>`: the name a toolset carries, an owner's rule
 * switches off or caps, and the call log shows. An owner's rule that switches off a tool showing the same
 * records holds for the type too; the app names those tools.
 */

type Ran = { ok: true; answer: QueryAnswer } | { ok: false; message: string; exitCode: number };
const no = (message: string, exitCode = 1): Ran => ({ ok: false, message, exitCode });

const carries = (deps: GatewayDeps, product: SuiteProduct, type: string) => filterAllowsTool(deps.filter, product.prefix, queryName(type));
const productAt = (deps: GatewayDeps, app: string) => SUITE_PRODUCTS.find((p) => (mountName(p) === app || p.prefix === app) && filterAllows(deps.filter, p.prefix));
const wordsOf = (result: unknown) => ((result as { content?: Array<{ text?: unknown }> } | null)?.content ?? []).map((c) => (typeof c.text === "string" ? c.text : "")).join("\n");

/** Recorded once for each record type it names. `spend` counts it as one call. */
export async function runSql(sql: string, deps: GatewayDeps, now: () => number, spend: () => void, timeoutMs: number): Promise<Ran> {
  let types: string[];
  let app: string;
  try {
    const query = parseQuery(sql);
    types = typesOf(query);
    app = query.from.app;
    const other = query.sources.find((s) => s.app !== app);
    if (other) return no(`one query reads one app; this one names ${app} and ${other.app}. Run one for each and put them together with jq.`, 2);
  } catch (error) {
    if (error instanceof QueryError) return no(error.message, 2);
    throw error;
  }
  const product = productAt(deps, app);
  if (!product) return no(`there is no app ${app.slice(0, 40)} on this connection. foxden schema lists what can be read.`, 2);
  const missing = types.find((t) => !carries(deps, product, t));
  if (missing) return no(`${app}.${missing} is not on this connection. ${deps.filter ? filterSentence(deps.filter) : ""}`);
  spend();

  const names = types.map((t) => `${product.prefix}_${queryName(t)}`);
  const records = names.map((name) => recorder(deps, product.app, name, { sql }, now));
  const record = (...of: Parameters<(typeof records)[number]>) => Promise.all(records.map((r) => r(...of)));
  const reach = await deps.reach();
  const upstream = reach.upstreams.find((u) => u.app === product.app);
  if (!upstream) {
    const skip = reach.skipped.find((s) => s.app === product.app);
    await record("refused", skip?.reason ?? "no_queries");
    return no(skip ? skipExplanation(skip) : `${productName(product.app)} answers no queries.`);
  }
  const known = await typesAt(deps, product, now());
  if (!known) {
    await record("failed", "upstream_unreachable");
    return no(`${productName(product.app)} did not answer. Try again shortly.`);
  }
  for (const [i, name] of names.entries()) {
    const own = await directiveRefusal(deps, name);
    const shown = known.find((t) => t.name === types[i])?.tools ?? [];
    const behind = own ? [] : await Promise.all(shown.map(async (tool) => ({ tool, code: await directiveRefusal(deps, `${product.prefix}_${tool}`) })));
    const off = behind.find((b) => carriesOver(b.code));
    const refusal = own ?? off?.code;
    if (!refusal) continue;
    // The others were not refused; the query did not run.
    await Promise.all(records.map((r, j) => (j === i ? r("refused", refusal) : r("failed", "not_run"))));
    return no(`Refused: ${refusal} (${name})${off ? `. It reads what ${product.prefix}_${off.tool} shows, and that is switched off.` : ""}`);
  }
  const minted = await deps.mint(product.app).catch(() => ({ ok: false as const, reason: "mint_failed" }));
  if (!minted.ok) {
    await record("refused", minted.reason);
    return no(`Foxden would not act as you in ${productName(product.app)} right now (${minted.reason}).`);
  }
  const budget = Math.min(deps.callTimeoutMs ?? callTimeoutFor(names[0]!), timeoutMs);
  const outcome = await rpc({ url: upstream.url, token: minted.token, method: "query/run", params: { sql }, timeoutMs: budget, fetchImpl: deps.fetchImpl });
  if (outcome.kind !== "ok") {
    const failure = upstreamFailure(product.app, outcome, budget, false);
    await record("failed", failure.code);
    return no(failure.text);
  }
  if (outcome.message.error) {
    await record("failed", "upstream_rpc_error");
    // An app with no record types, or on an older build.
    return no(`${productName(product.app)} answers no queries. foxden schema lists what can be read.`);
  }
  const result = asGatewayResult(outcome.message.result) as { isError?: unknown; structuredContent?: Partial<QueryAnswer> & { code?: unknown } } | null;
  const answer = result?.structuredContent;
  const failed = result?.isError === true || !Array.isArray(answer?.columns) || !Array.isArray(answer.rows);
  await record(failed ? "failed" : "succeeded", failed ? "tool_error" : null, result);
  if (failed) return no(wordsOf(result) || "the app did not answer the query", answer?.code === "invalid" ? 2 : answer?.code === "slow" ? 3 : 1);
  return { ok: true, answer: { columns: answer.columns!, rows: answer.rows!, more: answer.more ?? null, notes: answer.notes ?? [] } };
}

/** The rows as JSON Lines; on stderr how many there are and whether they are all. */
export function printed(answer: QueryAnswer): { stdout: string; stderr: string } {
  const n = `${answer.rows.length} ${answer.rows.length === 1 ? "row" : "rows"}`;
  const count = {
    none: n,
    limit: `${n}, the limit asked for; there are more`,
    rows: `${n}, more: add limit (1000 at most) and offset, or narrow it`,
    size: `${n}, more: the answer is too large; select less text, or go on with offset`,
  }[answer.more ?? "none"];
  return {
    stdout: answer.rows.map((row) => `${JSON.stringify(Object.fromEntries(answer.columns.map((c, i) => [c, row[i] ?? null])))}\n`).join(""),
    stderr: [count, ...answer.notes, ""].join("\n"),
  };
}

type Described = { types: TypeSummary[]; type?: TypeDescription };

async function describe(deps: GatewayDeps, product: SuiteProduct, type?: string): Promise<Described | null> {
  const upstream = (await deps.reach()).upstreams.find((u) => u.app === product.app);
  const minted = upstream ? await deps.mint(product.app).catch(() => null) : null;
  if (!upstream || !minted?.ok) return null;
  const outcome = await rpc({ url: upstream.url, token: minted.token, method: "query/describe", params: type ? { type } : {}, timeoutMs: deps.listTimeoutMs ?? 8_000, fetchImpl: deps.fetchImpl });
  if (outcome.kind !== "ok") return null;
  // An app on an older build has no such method, and no record types.
  const result = outcome.message.result as Described | undefined;
  const all = (Array.isArray(result?.types) ? result.types : [])
    .filter((t) => typeof t?.name === "string" && typeof t.rowIs === "string")
    .map(({ name, rowIs, tools }) => ({ name, rowIs, tools: Array.isArray(tools) ? tools.filter((n) => typeof n === "string") : [] }));
  const types = all.filter((t) => carries(deps, product, t.name));
  return { types, ...(result?.type && types.some((t) => t.name === type) ? { type: result.type } : {}) };
}

/** Null when it did not answer. */
async function typesAt(deps: GatewayDeps, product: SuiteProduct, now: number): Promise<TypeSummary[] | null> {
  const key = `${deps.identityId}\u0000${product.app}`;
  const held = deps.cache.shell.types.get(key, now);
  if (held) return held;
  const found = (await describe({ ...deps, filter: null }, product))?.types ?? null;
  if (found) deps.cache.shell.types.set(key, found, now);
  return found;
}

export async function schemaTool(asked: readonly string[], deps: GatewayDeps) {
  if (asked.length > 10) return toolError("Name at most 10 record types at once.");
  const parts: string[] = [];
  for (const name of asked) {
    const [app = "", type] = name.toLowerCase().split(".");
    const product = productAt(deps, app);
    const found = product ? await describe(deps, product, type) : null;
    if (!product || !found) return toolError(`${name.slice(0, 80)}: ${product ? `${productName(product.app)} did not answer` : "there is no such app on this connection"}. foxden schema lists the record types.`);
    const lines = found.types.map((t) => `${app}.${t.name}  ${t.rowIs}`);
    if (type === undefined && lines.length) parts.push(lines.join("\n"));
    else if (found.type) parts.push(schemaText(app, found.type));
    else {
      const near = nearest(type ?? "", found.types.map((t) => t.name));
      return toolError(lines.length ? `There is no ${name.slice(0, 80)}. ${near.length ? `Nearest: ${near.map((n) => `${app}.${n}`).join(", ")}.` : `There are ${found.types.map((t) => `${app}.${t.name}`).join(", ")}.`}` : `${productName(product.app)} has no records to query on this connection.`);
    }
  }
  if (asked.length) return textResult(parts.join("\n\n"));
  const reach = await deps.reach();
  const apps = SUITE_PRODUCTS.filter((p) => filterAllows(deps.filter, p.prefix) && reach.upstreams.some((u) => u.app === p.app));
  const found = await Promise.all(apps.map(async (p) => ({ p, d: await describe(deps, p) })));
  const lines = found.flatMap(({ p, d }) => (d?.types ?? []).map((t) => `${mountName(p)}.${t.name}  ${t.rowIs}`));
  const silent = found.filter((f) => f.d === null).map((f) => productName(f.p.app));
  return textResult([
    lines.length ? lines.join("\n") : "No app on this connection has records to query.",
    ...(silent.length ? [`Did not answer: ${silent.join(", ")}.`] : []),
    ...(lines.length ? [`\nfoxden schema ${lines[0]!.split(" ")[0]} gives a type's fields, links and an example.\n${QUERY_LANGUAGE}`] : []),
  ].join("\n"));
}
