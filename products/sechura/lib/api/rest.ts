import { withIdempotency } from "@codefox/shared/http/idempotency.ts";
import type { Actor } from "@/lib/access/actor";
import { ApiError, problemOf, wireError } from "./errors";
import { authenticate, readBody } from "./gate";
import { idempotencyStore } from "./idempotency";

type Params = Record<string, string>;
export type RouteCtx = { params: Promise<Params> };
type Op = (actor: Actor, input: unknown) => Promise<unknown>;

interface RouteOpts {
  /** Read a JSON body (1 MB cap) and merge the path params over it. */
  body?: boolean;
  status?: number;
  /** Build the operation's input (default: body + path params). */
  input?: (a: { req: Request; params: Params; body: Record<string, unknown> }) => unknown;
  /** Pick the operation from the input (e.g. /move: stage or board). */
  pick?: (input: Record<string, unknown>) => Op;
  /** A POST that only reads (a query in the body): a repeat is simply asked again. */
  reads?: boolean;
}

export function route(op: Op | null, opts: RouteOpts = {}) {
  return async (req: Request, ctx?: RouteCtx): Promise<Response> => {
    const gate = await authenticate(req);
    if (gate instanceof Response) return gate;
    const params = (await ctx?.params) ?? {};
    let body: Record<string, unknown> = {};
    if (opts.body) {
      const b = await readBody(req, gate.headers);
      if (!b.ok) return b.res;
      if (typeof b.value !== "object" || b.value === null || Array.isArray(b.value))
        return problemOf({ status: 422, code: "validation", message: "The body must be a JSON object." }, gate.headers);
      body = b.value as Record<string, unknown>;
    }
    try {
      const input = opts.input ? opts.input({ req, params, body }) : { ...body, ...params };
      const fn = opts.pick ? opts.pick(input as Record<string, unknown>) : op!;
      const answer = async () => Response.json(await fn(gate.actor, input), { status: opts.status ?? 200, headers: gate.headers });
      if (opts.reads || req.method === "GET") return await answer();
      const { credentialId, principal } = gate.actor;
      return await withIdempotency(idempotencyStore, { req, rawBody: JSON.stringify(body), owner: credentialId ?? principal.id, headers: gate.headers }, answer);
    } catch (e) {
      return problemOf(wireError(e), gate.headers);
    }
  };
}

/** A query-string parameter holding JSON (where, sort, group_by). */
export function jsonParam(url: URL, name: string): unknown {
  const v = url.searchParams.get(name);
  if (v === null || v === "") return undefined;
  try {
    return JSON.parse(v);
  } catch {
    throw new ApiError(422, "validation", `\`${name}\` must be JSON.`);
  }
}

/** Query-string list parameters → the find input. */
export function findInputFromQuery(req: Request): Record<string, unknown> {
  const url = new URL(req.url);
  const s = (k: string) => url.searchParams.get(k) ?? undefined;
  const out: Record<string, unknown> = {
    board: s("board"), object_type: s("object_type"), search: s("search"), cursor: s("cursor"),
    where: jsonParam(url, "where"), sort: jsonParam(url, "sort"), group_by: jsonParam(url, "group_by"),
  };
  const limit = s("limit");
  if (limit !== undefined) out.limit = /^\d+$/.test(limit) ? Number(limit) : limit;
  const arch = s("include_archived");
  if (arch !== undefined) out.include_archived = arch === "true" ? true : arch === "false" ? false : arch;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}
