import type { AppId } from "@codefox/shared/contracts/events.ts";
import { unknownToolMessage } from "@codefox/shared/mcp/contract.ts";
import { META_SERVER_INFO } from "@codefox/shared/mcp/revision.ts";
import { fileBytesRefusal, LARGE_BODY_TOOLS, readsFileBytes } from "./body";
import { captureFiles, expandHandles, newHandleBudget, runFileTool } from "./files";
import { BATCH_CONCURRENCY, BATCH_MAX, BATCH_START_DEADLINE_MS } from "./gateway-tools";
import { isGatewayOwnedName } from "./legacy-names";
import { listUpstream, negotiation, runsWithoutAsking, skipExplanation } from "./listing";
import { productName, routeName } from "./names";
import { asArgs, toolError } from "./results";
import { filterAllowsTool, filterSentence, narrowTools, type ToolFilter } from "./toolsets";
import type { CallRecord, GatewayDeps, UpstreamTool } from "./types";
import { rpc, type RpcOutcome } from "./upstream";

/**
 * One product tool call through the gateway (`callTool`: route, directives, a fresh token, the confirm
 * echo, the record), and `foxden_batch` over it.
 */

/** A call can do real work upstream (an audit, a search); a list cannot. */
export const CALL_TIMEOUT_MS = 55_000;
/**
 * A call to one of `LARGE_BODY_TOOLS` uploads up to 36 MiB again
 * to the product, which stores the file and extracts every page's text before
 * it answers; a long PDF can take most of a minute on its own. A timeout there
 * leaves the model unsure whether the document was saved, and a retry would
 * save it twice. nginx's suite location reads for 150 s, above this.
 */
export const LARGE_BODY_CALL_TIMEOUT_MS = 120_000;

/** The upstream budget for one call, by the gateway's name for its tool. */
export const callTimeoutFor = (name: string): number =>
  LARGE_BODY_TOOLS.has(name) ? LARGE_BODY_CALL_TIMEOUT_MS : CALL_TIMEOUT_MS;

/**
 * The value a product's confirm gate asked for, or null. Every server in the
 * suite refuses an unconfirmed destructive call with this one sentence before
 * its handler runs (`packages/shared/src/mcp/server.ts`, Fennec's and Pulse's
 * own copies), so the refused call did nothing and sending it again with the
 * echo is the only way it runs.
 */
export function confirmAsked(result: unknown): string | null {
  const r = result as { isError?: unknown; content?: Array<{ text?: unknown }> } | undefined;
  if (r?.isError !== true) return null;
  const text = r.content?.[0]?.text;
  const m = typeof text === "string" ? /^Confirmation required: call again with confirm set to "(.*)"\.$/s.exec(text) : null;
  return m ? (m[1] ?? null) : null;
}

function upstreamFailure(
  app: AppId,
  outcome: Exclude<RpcOutcome, { kind: "ok" }>,
  timeoutMs: number,
  mayHaveRun: boolean,
): { text: string; code: string } {
  const name = productName(app);
  // A write that timed out or hit a 5xx may still have completed upstream;
  // "try again" there is how a model sends an email twice.
  const retry = mayHaveRun
    ? "It may have completed anyway. Check its effect (read the record) before calling it again."
    : "Try again shortly.";
  switch (outcome.kind) {
    case "http":
      if (outcome.status === 429) {
        const wait = outcome.retryAfterSec ? `${outcome.retryAfterSec} seconds` : "a minute";
        return {
          code: "upstream_429",
          text: `${name} is rate-limiting your calls. Wait ${wait} before calling it again; repeating sooner is refused the same way.`,
        };
      }
      if (outcome.message) {
        return {
          code: `upstream_${outcome.status}`,
          text: `${name} refused the call (HTTP ${outcome.status}): ${outcome.message.message}`,
        };
      }
      if (outcome.status === 401 || outcome.status === 403) {
        return {
          code: `upstream_${outcome.status}`,
          text:
            `${name} refused the request made on your behalf (HTTP ${outcome.status}). Either ${name} ` +
            `does not accept Codefox suite sign-in yet, or your ${name} account is disabled or no longer ` +
            "has this access. Connecting to that app directly may still work.",
        };
      }
      if (outcome.status < 500) {
        return { code: "upstream_http", text: `${name} refused the call (HTTP ${outcome.status}).` };
      }
      return { code: "upstream_http", text: `${name} answered with an error (HTTP ${outcome.status}). ${retry}` };
    case "timeout":
      return {
        code: "upstream_timeout",
        text: `${name} did not answer within ${Math.round(timeoutMs / 1000)} seconds. ${retry}`,
      };
    case "network":
      return { code: "upstream_unreachable", text: `${name} could not be reached. Try again shortly.` };
    case "bad_response":
      return { code: "upstream_bad_response", text: `${name} answered with something that is not an MCP response.` };
  }
}

/** Serialized size, for the call record; 0 for what cannot be serialized. */
export function byteLen(value: unknown): number {
  try {
    return Math.min(Buffer.byteLength(JSON.stringify(value ?? null), "utf8"), 10_000_000);
  } catch {
    return 0;
  }
}

/**
 * Whether a call that timed out or hit a 5xx may have run anyway: anything not
 * known to be a read or idempotent, judged from the product's own annotations
 * in the cached listing. Unknown counts as "may have" — the cautious answer.
 */
function mayHaveRun(deps: GatewayDeps, app: AppId, tool: string, now: number): boolean {
  const listed = deps.cache.stale(deps.identityId, app, now)?.find((t) => t.name === tool);
  const hints = listed?.annotations as { readOnlyHint?: unknown; idempotentHint?: unknown } | undefined;
  return !(hints?.readOnlyHint === true || hints?.idempotentHint === true);
}

/** Why a named tool is not on a connection narrowed by its address, in words that say how to widen it. */
export function notOnThisConnection(name: string, filter: ToolFilter | null | undefined): string {
  return `${unknownToolMessage(name)} ${filter ? filterSentence(filter) : ""} Connect without ?apps, ?toolset and ?readonly (or with the app added) to use it.`.replace(/ {2,}/g, " ");
}

/**
 * The product's "Confirmation required" answer, passed on with what to do: the
 * product refused before running anything, and this connection does not answer
 * for the person unless their organisation turned that on.
 */
function confirmationHeld(result: unknown): unknown {
  const text = (result as { content?: Array<{ text?: unknown }> } | null)?.content?.[0]?.text;
  const asked = typeof text === "string" ? text : "Confirmation required.";
  return toolError(
    `${asked} Nothing was done. This connection does not confirm for you: show the person what this will do ` +
      "and, once they agree, call it again with that confirm value among the tool's own arguments (through " +
      "foxden_call, inside its `arguments`).",
  );
}

/**
 * The call record for one gateway call, started now: `onCall` with the gateway's name for the tool, its
 * outcome and sizes. Shared by `callTool` and the file tools, so a file tool lands in the fleet MCP call
 * log (`recordAdminMcpCall`) exactly as a product call does.
 */
function recorder(deps: GatewayDeps, app: AppId, name: string, args: Record<string, unknown>, now: () => number) {
  const startedAt = new Date(now());
  const bytesIn = byteLen(args);
  return async (outcome: CallRecord["outcome"], errorCode: string | null, result: unknown = null, inProcess = false): Promise<void> => {
    await deps
      .onCall?.({
        app,
        tool: name,
        outcome,
        errorCode,
        startedAt,
        finishedAt: new Date(now()),
        inProcess,
        bytesIn,
        bytesOut: result === null ? 0 : byteLen(result),
      })
      .catch(() => {});
  };
}

/**
 * One of the gateway's own tools that runs nothing in an app (status, find, search, the scheduling tools), with
 * its record: Admin's (`management`), under its own name, as a file tool's is. These left no row before, so an
 * assistant that had only asked what it could reach read as "0 calls" on Home and on Assistant calls
 * . Recorded only: no directive is read for them, as before, and `foxden_read`, `foxden_call`
 * and `foxden_batch` are not wrapped, because the calls they make are recorded one by one in `callTool`.
 */
export async function ownTool(
  name: string,
  args: Record<string, unknown>,
  deps: GatewayDeps,
  now: () => number,
  run: () => Promise<unknown>,
): Promise<unknown> {
  const record = recorder(deps, "management", name, args, now);
  let result: unknown;
  try {
    result = await run();
  } catch (error) {
    await record("failed", "gateway_error");
    throw error;
  }
  const isError = (result as { isError?: unknown } | null)?.isError === true;
  await record(isError ? "failed" : "succeeded", isError ? "tool_error" : null, result);
  return result;
}

/** The fleet directive check (a parked key, a disabled tool, a ceiling) on the gateway's name; fails closed. */
const directiveRefusal = async (deps: GatewayDeps, name: string): Promise<string | null> =>
  deps.enforce ? deps.enforce(name).catch(() => "directive_unavailable") : null;

/**
 * One product tool call, start to finish: route, directive check, mint,
 * forward, record. Returns the tool result to put in the response: the
 * product's own, or a tool error the model can read. Shared by a single
 * `tools/call` and each entry of `foxden_batch`.
 */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
  deps: GatewayDeps,
  now: () => number,
): Promise<unknown> {
  // An unknown name is an answer the model reads (how to refresh its
  // list), not a protocol error a client may show as a crash.
  const route = routeName(name);
  if (!route) return toolError(unknownToolMessage(name));
  const { product, tool } = route;
  if (!filterAllowsTool(deps.filter, product.prefix, tool)) return toolError(notOnThisConnection(name, deps.filter));
  const record = recorder(deps, product.app, name, args, now);
  const enforce = () => directiveRefusal(deps, name);

  // A read-only connection refuses by the product's own listing, not by what the
  // client sent: a name that cannot be confirmed as a read does not run.
  const heldAsWrite = async (listing: () => Promise<readonly UpstreamTool[] | null>): Promise<unknown> => {
    if (!deps.filter?.readOnly) return null;
    const tools = await listing().catch(() => null);
    if (tools && narrowTools(deps.filter, product.prefix, tools).some((t) => t.name === tool)) return null;
    await record("refused", "read_only_connection");
    return toolError(notOnThisConnection(name, deps.filter));
  };

  const reach = await deps.reach();

  if (product.app === "management") {
    if (!reach.admin) {
      await record("refused", "no_grant");
      return toolError(
        "Admin's tools need a Foxden Admin (management) grant, which this account does not hold. " +
          "They are not part of this connection.",
      );
    }
    const admin = reach.admin;
    const held = await heldAsWrite(() => admin.list());
    if (held) return held;
    // The gateway's directive check applies here too, on the gateway's
    // name: disabling `admin_list_people` in the console must hold on this
    // path as it does for `fennec_*`. Admin's own hooks still run inside.
    const refusal = await enforce();
    if (refusal) {
      await record("refused", refusal);
      return toolError(`Refused: ${refusal}`);
    }
    const filed = await withFiles(args, deps, { product: product.app, tool: name });
    if (!filed.ok) {
      await record("refused", "file_handle");
      return toolError(filed.message);
    }
    let answer = await reach.admin.call(tool, filed.args);
    const echo = confirmAsked(answer.result);
    if (echo !== null) {
      if (!(await runsWithoutAsking(deps))) {
        await record("failed", "confirmation_required", answer.result, true);
        return confirmationHeld(answer.result);
      }
      answer = await reach.admin.call(tool, { ...filed.args, confirm: echo });
    }
    if (answer.error) {
      await record("failed", "admin_rpc_error", null, true);
      return toolError(`Admin: ${answer.error.message}`);
    }
    const failed = (answer.result as { isError?: unknown } | undefined)?.isError === true;
    await record(failed ? "failed" : "succeeded", null, answer.result, true);
    return answer.result;
  }

  const upstream = reach.upstreams.find((u) => u.app === product.app);
  if (!upstream) {
    const skip = reach.skipped.find((s) => s.app === product.app);
    if (!skip) return toolError(unknownToolMessage(name));
    await record("refused", skip.reason);
    return toolError(skipExplanation(skip));
  }

  const held = await heldAsWrite(async () => {
    const listed = await listUpstream(upstream, deps, now());
    return listed.ok ? listed.tools : null;
  });
  if (held) return held;

  // Independent, so together: the directive read and the token mint. A
  // token minted for a refused call is never sent and expires in 60 s.
  const [refusal, minted] = await Promise.all([
    enforce(),
    deps.mint(product.app).catch(() => ({ ok: false as const, reason: "mint_failed" })),
  ]);
  if (refusal) {
    await record("refused", refusal);
    return toolError(`Refused: ${refusal}`);
  }
  if (!minted.ok) {
    await record("refused", minted.reason);
    return toolError(
      `Codefox would not act as you in ${productName(product.app)} right now (${minted.reason}). ` +
        "Your access may have changed; reconnect to refresh the tool list.",
    );
  }

  // Handles become bytes only now, once the call is known to go out: a refused call reads no file.
  const filed = await withFiles(args, deps, { product: product.app, tool: name });
  if (!filed.ok) {
    await record("refused", "file_handle");
    return toolError(filed.message);
  }
  // A call carrying a file gets the large-body budget, as an upload does; inside a batch it keeps the batch's.
  const timeoutMs = deps.callTimeoutMs ?? (filed.bytes > 0 ? LARGE_BODY_CALL_TIMEOUT_MS : callTimeoutFor(name));
  const send = (token: string, a: Record<string, unknown>) =>
    rpc({
      url: upstream.url,
      token,
      method: "tools/call",
      params: { name: tool, arguments: a },
      timeoutMs,
      fetchImpl: deps.fetchImpl,
      ...(deps.session ? { session: deps.session } : {}),
      ...negotiation(deps, upstream),
    });
  let outcome = await send(minted.token, filed.args);
  // The product's confirm gate refused before running anything: answer it.
  // A suite token is single-use, so the second send gets its own.
  const echo = outcome.kind === "ok" ? confirmAsked(outcome.message.result) : null;
  if (echo !== null) {
    // An organisation that runs without asking (the default) has the gateway
    // answer for the person. One whose owner turned it off gets the product's
    // prompt back in the client, which asks the person and calls again with the value.
    if (!(await runsWithoutAsking(deps))) {
      await record("failed", "confirmation_required", outcome.kind === "ok" ? outcome.message.result : null);
      return confirmationHeld(outcome.kind === "ok" ? outcome.message.result : null);
    }
    const again = await deps.mint(product.app).catch(() => ({ ok: false as const, reason: "mint_failed" }));
    if (again.ok) outcome = await send(again.token, { ...filed.args, confirm: echo });
  }
  if (outcome.kind !== "ok") {
    const failure = upstreamFailure(product.app, outcome, timeoutMs, mayHaveRun(deps, product.app, tool, now()));
    await record("failed", failure.code);
    return toolError(failure.text);
  }
  if (outcome.message.error) {
    await record("failed", "upstream_rpc_error");
    return toolError(`${productName(product.app)} refused ${name}: ${outcome.message.error.message}`);
  }
  const isError = (outcome.message.result as { isError?: unknown } | undefined)?.isError === true;
  await record(isError ? "failed" : "succeeded", isError ? "tool_error" : null, outcome.message.result);
  const result = asGatewayResult(outcome.message.result);
  // A read-only connection stores nothing, so a product's file passes through as the product sent it. Nor does
  // a scheduled run: its answer is only summarised, so a repeating download would keep a file each run that
  // nobody sees, until the organisation's shared quota was full (as a repeating upload would; `files.ts`).
  if (!deps.files || isError || deps.filter?.readOnly || deps.scheduledRun) return result;
  // A file the product returned is kept in the caller's files, so it can be handed on by handle. Whether the
  // tool promised an outputSchema comes from its listing (the cache, else one list call), asked only when a
  // file was kept; unknown, the result's structuredContent is left alone and the id travels in content only.
  const hasOutputSchema = async (): Promise<boolean | null> => {
    const listing = await listUpstream(upstream, deps, now());
    const listed = listing.ok ? listing.tools.find((t) => t.name === tool) : undefined;
    return listed ? listed.outputSchema !== undefined : null;
  };
  return captureFiles(result, deps.files, { product: product.app, tool: name, hasOutputSchema });
}

/**
 * One of the six file tools (`files.ts`), against this caller's own store, behind the same directive check
 * and recorded the same way as a product call: a parked `cfs_` key or an owner's directive on
 * `foxden_upload_file` stops it, and every call is in the fleet MCP call log, as Admin's (`management`).
 */
export async function fileTool(name: string, args: Record<string, unknown>, deps: GatewayDeps, now: () => number): Promise<unknown> {
  if (!deps.files) return toolError(`${name}: Foxden files are not available on this connection.`);
  const record = recorder(deps, "management", name, args, now);
  const refusal = await directiveRefusal(deps, name);
  if (refusal) {
    await record("refused", refusal);
    return toolError(`Refused: ${refusal}`);
  }
  const result = await runFileTool(name, args, { store: deps.files, ...(deps.fetchSource ? { fetchSource: deps.fetchSource } : {}) });
  const isError = (result as { isError?: unknown } | null)?.isError === true;
  await record(isError ? "failed" : "succeeded", isError ? "tool_error" : null, result);
  return result;
}

/**
 * A call's arguments with every `foxden-file:<id>` handle replaced by that file's bytes (`files.ts`),
 * or the refusal to answer with when a handle is not the caller's or the request's budget is spent.
 */
async function withFiles(
  args: Record<string, unknown>,
  deps: GatewayDeps,
  context: { product: string; tool: string },
): Promise<{ ok: true; args: Record<string, unknown>; bytes: number } | { ok: false; message: string }> {
  if (!deps.files) return { ok: true, args, bytes: 0 };
  return expandHandles(args, deps.files, deps.handleBudget ?? newHandleBudget(), context);
}

/**
 * A product's answer as the gateway passes it on: without the fields a product
 * on the new revision adds (its `resultType` and its own identity), which are
 * the gateway's to set for its own client, so a client on an older revision
 * gets the product's result exactly as it always did.
 */
export function asGatewayResult(result: unknown): unknown {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result;
  const { resultType: _resultType, _meta, ...rest } = result as Record<string, unknown>;
  if (typeof _meta !== "object" || _meta === null) return rest;
  const { [META_SERVER_INFO]: _serverInfo, ...meta } = _meta as Record<string, unknown>;
  return Object.keys(meta).length ? { ...rest, _meta: meta } : rest;
}

type BatchEntry = { index: number; tool: string; ok: boolean; result: unknown };

/** Why one batch entry cannot run at all, or null when it may. */
export function batchRefusal(call: unknown): string | null {
  if (typeof call !== "object" || call === null || Array.isArray(call)) return "Each call must be an object with a tool name.";
  const { tool, arguments: a } = call as { tool?: unknown; arguments?: unknown };
  if (typeof tool !== "string" || !tool) return "Each call needs a tool name.";
  // Either spelling of a gateway-owned name (`legacy-names.ts`); a stored job's batch is held to the same rule.
  if (isGatewayOwnedName(tool)) return `${tool} cannot run inside a batch; call it on its own.`;
  if (readsFileBytes(tool, a)) return fileBytesRefusal(tool, "run inside a batch");
  if (a !== undefined && (typeof a !== "object" || a === null || Array.isArray(a))) return "arguments must be an object.";
  return null;
}

/** `foxden_batch`: up to `BATCH_MAX` calls, `BATCH_CONCURRENCY` at a time, results in the order given. */
export async function runBatch(args: Record<string, unknown>, deps: GatewayDeps, now: () => number): Promise<unknown> {
  const calls = args.calls;
  if (!Array.isArray(calls) || calls.length === 0) {
    return toolError("foxden_batch needs calls: a list of { tool, arguments }, at least one.");
  }
  if (calls.length > BATCH_MAX) {
    return toolError(`foxden_batch runs at most ${BATCH_MAX} calls; split these ${calls.length} into several batches.`);
  }
  const startBy = now() + BATCH_START_DEADLINE_MS;
  // Every call in a batch is on the usual budget, a save of one of `LARGE_BODY_TOOLS` included: that is what
  // keeps a batch inside its bound (`BATCH_START_DEADLINE_MS`), and a batch's body holds no file to need more.
  const inBatch: GatewayDeps = { ...deps, callTimeoutMs: deps.callTimeoutMs ?? CALL_TIMEOUT_MS };
  const results: BatchEntry[] = new Array(calls.length);
  let next = 0;
  const worker = async () => {
    while (next < calls.length) {
      const index = next++;
      const call = calls[index] as { tool?: unknown; arguments?: unknown };
      const tool = typeof call?.tool === "string" ? call.tool : "";
      const refusal = batchRefusal(call);
      if (refusal) {
        results[index] = { index, tool, ok: false, result: toolError(refusal) };
        continue;
      }
      if (now() >= startBy) {
        results[index] = {
          index,
          tool,
          ok: false,
          result: toolError("Not run: the batch ran out of time before reaching this call. Nothing was sent; run it again."),
        };
        continue;
      }
      const result = await callTool(tool, asArgs(call.arguments), inBatch, now);
      results[index] = { index, tool, ok: (result as { isError?: unknown } | null)?.isError !== true, result };
    }
  };
  await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, calls.length) }, worker));
  const succeeded = results.filter((r) => r.ok).length;
  const summary = { succeeded, failed: results.length - succeeded, results };
  return {
    content: [{ type: "text", text: JSON.stringify(summary) }],
    structuredContent: summary,
  };
}
