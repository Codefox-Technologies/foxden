import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { spaceReceipts, users } from "@/lib/db/schema";
import { NotFoundError } from "@/lib/spaces/access";
import type { McpCtx } from "./auth";
import { findSpace, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_SPACE, refuse, refuseThrown, viewerOf, type Tool } from "./answer";

/**
 * The parity tools' shared shape (product owner: everything a screen does, a tool does). Each of
 * those tools is one server action or route of a screen, run through the same function with the caller as the
 * person, so what this file adds is only the MCP half every write here shares:
 *
 * - **Kept once per idempotency key** (`space_receipts`, as every keyed Library write): the receipt is written
 *   first, the screen's function runs, and a refusal frees the key again, so a retry is answered without anything
 *   applied twice and a refused call can be sent again once fixed. A change that is the organisation's, in no
 *   space, keeps its receipt against the caller's personal space, as set_hybrid_search and set_suite_links do.
 * - **A refusal in the function's own words** (`refuseThrown`): the screen's sentence, with who can get past it.
 */

export const KEY_ARG = { type: "string", description: keyDescription } as const;
export const READ = { readOnlyHint: true, openWorldHint: false } as const;
/** A change that stays inside Library and can be retried with its key. */
export const CHANGE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** A change that cannot be taken back as it was (a delete, a revoke, a link that stops). */
export const DESTROY = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;
/** A change that reaches someone outside Library: an email, a link that opens to them, a call to another product. */
export const OUTWARD = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

/** The caller's personal space, where an organisation-wide change keeps its receipt. */
export async function personalSpaceOf(ctx: McpCtx): Promise<string> {
  const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, ctx.user.id));
  return ensurePersonalSpace(getDb(), { id: ctx.user.id, organisationId: ctx.user.organisationId, email: me!.email });
}

const isResult = (v: unknown): v is McpToolResult => typeof v === "object" && v !== null && Array.isArray((v as { content?: unknown }).content);

/**
 * One keyed change: the receipt is written, then `apply` runs (it opens its own transactions, as the screen's
 * function does), and a throw or a refusal it answers frees the receipt and is answered as the refusal. A retry
 * with the same key and request is `{ replayed: true }`; the same key on another request is refused.
 */
export async function onceThen<T>(
  ctx: McpCtx,
  key: string,
  spaceId: string,
  request: unknown[],
  apply: () => Promise<T | McpToolResult>,
  fallback: string,
): Promise<{ ok: true; replayed: false; value: T } | { ok: true; replayed: true } | { ok: false; result: McpToolResult }> {
  const db = getDb();
  const viewer = viewerOf(ctx);
  const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
  const stored = await db
    .insert(spaceReceipts)
    .values({ organisationId: viewer.organisationId, actorId: viewer.id, idempotencyKey: key, spaceId, requestHash: hash })
    .onConflictDoNothing()
    .returning({ key: spaceReceipts.idempotencyKey });
  if (!stored.length) {
    const [receipt] = await db
      .select({ requestHash: spaceReceipts.requestHash })
      .from(spaceReceipts)
      .where(and(eq(spaceReceipts.organisationId, viewer.organisationId), eq(spaceReceipts.actorId, viewer.id), eq(spaceReceipts.idempotencyKey, key)));
    return receipt?.requestHash === hash ? { ok: true, replayed: true } : { ok: false, result: KEY_REUSED() };
  }
  const free = () => db.delete(spaceReceipts).where(and(eq(spaceReceipts.organisationId, viewer.organisationId), eq(spaceReceipts.actorId, viewer.id), eq(spaceReceipts.idempotencyKey, key)));
  try {
    const value = await apply();
    if (isResult(value)) {
      await free();
      return { ok: false, result: value };
    }
    return { ok: true, replayed: false, value };
  } catch (e) {
    await free();
    if (e instanceof NotFoundError) return { ok: false, result: refuse("not-found", e.message) };
    return { ok: false, result: refuseThrown(e, fallback) };
  }
}

export interface KeyedTool {
  name: string;
  title: string;
  description: string;
  properties: Record<string, unknown>;
  required: string[];
  annotations: Record<string, boolean>;
  /** Arguments checked before anything is read: a sentence when they are wrong. */
  check?: (args: Record<string, unknown>) => string | null;
  /** The space the change is in, for its receipt, or a refusal. Left out: the caller's personal space (an organisation's change). */
  where?: (ctx: McpCtx, args: Record<string, unknown>) => Promise<string | McpToolResult>;
  /** The screen's function, as the caller: what the answer says, or a refusal. */
  run: (ctx: McpCtx, args: Record<string, unknown>) => Promise<Record<string, unknown> | McpToolResult>;
  /** What a retry answers, beside `replayed: true`; by default only that nothing was applied twice. */
  replay?: (ctx: McpCtx, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  fallback: string;
}

/** A keyed write tool from its parts: `idempotency_key` is added to its parameters and required. */
export function keyedTool(spec: KeyedTool): Tool {
  return {
    def: {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      inputSchema: { type: "object", properties: { ...spec.properties, idempotency_key: KEY_ARG }, required: [...spec.required, "idempotency_key"], additionalProperties: false },
      annotations: spec.annotations,
    },
    handler: async (ctx, args) => {
      const key = keyOf(args);
      if (!key) return KEY_REFUSED();
      const wrong = spec.check?.(args);
      if (wrong) return refuse("invalid-argument", wrong);
      const where = spec.where ? await spec.where(ctx, args) : await personalSpaceOf(ctx);
      if (typeof where !== "string") return where;
      const { idempotency_key: _, ...request } = args;
      const done = await onceThen(ctx, key, where, [spec.name, request], () => spec.run(ctx, args), spec.fallback);
      if (!done.ok) return done.result;
      if (done.replayed) return json({ ...(spec.replay ? await spec.replay(ctx, args) : {}), replayed: true, message: "This key already ran, and nothing was applied twice." });
      return json({ ...done.value, replayed: false });
    },
  };
}

/** The space an argument names, by id or slug, among those the caller reads; a refusal when there is none. */
export async function spaceWhere(ctx: McpCtx, ref: unknown): Promise<string | McpToolResult> {
  const space = typeof ref === "string" && ref ? await findSpace(ctx, ref) : null;
  return space ? space.id : NOT_FOUND_SPACE();
}

/** A person's tool: an agent identity is refused, with who does it instead. */
export const PERSON_ONLY = (what: string) =>
  refuse("forbidden", `${what} is a person's: an agent identity does not do it.`, {}, { fix: "Ask the person you work for to do it, on their own connection or on screen.", who: "a-person" });

/** Arguments readers that answer a sentence for a wrong type, for `check`. */
export const want = {
  str: (args: Record<string, unknown>, k: string, required = false): string | null =>
    args[k] === undefined || args[k] === null ? (required ? `Send ${k}.` : null) : typeof args[k] !== "string" ? `${k} is text.` : required && !(args[k] as string).trim() ? `Send ${k}.` : null,
  bool: (args: Record<string, unknown>, k: string, required = false): string | null => (args[k] === undefined ? (required ? `Send ${k}, true or false.` : null) : typeof args[k] !== "boolean" ? `${k} is true or false.` : null),
  int: (args: Record<string, unknown>, k: string, min: number, max?: number): string | null =>
    args[k] === undefined || args[k] === null ? null : typeof args[k] !== "number" || !Number.isInteger(args[k]) || (args[k] as number) < min || (max !== undefined && (args[k] as number) > max) ? `${k} is a whole number from ${min}${max !== undefined ? ` to ${max}` : ""}.` : null,
  strs: (args: Record<string, unknown>, k: string, required = false): string | null =>
    args[k] === undefined ? (required ? `Send ${k}, a list.` : null) : !Array.isArray(args[k]) || (args[k] as unknown[]).some((x) => typeof x !== "string") ? `${k} is a list of text.` : null,
  oneOf: (args: Record<string, unknown>, k: string, values: readonly string[], required = false): string | null =>
    args[k] === undefined ? (required ? `Send ${k}: ${values.join(", ")}.` : null) : !values.includes(args[k] as string) ? `${k} is ${values.join(", ")}.` : null,
};

/** The first sentence among several checks, or null. */
export const firstWrong = (...checks: Array<string | null>): string | null => checks.find((c) => c !== null) ?? null;

/** Base64 as sent, decoded, or a sentence. */
export function bytesOf(v: unknown, name: string, maxBytes: number): Buffer | string {
  if (typeof v !== "string" || !v) return `${name} is the file's bytes as base64.`;
  const buf = Buffer.from(v, "base64");
  if (!buf.length) return `${name} is the file's bytes as base64.`;
  if (buf.length > maxBytes) return `${name} is ${buf.length} bytes; the most is ${maxBytes}.`;
  return buf;
}
