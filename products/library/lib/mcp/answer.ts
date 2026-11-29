import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { McpToolResult, McpToolset } from "@codefox/shared/mcp/server.ts";
import { strArg, structuredResult } from "@codefox/shared/mcp/tool-kit.ts";
import { actionError } from "@codefox/shared/http/action.ts";
import { env } from "@/lib/config/env";
import { getDb, type Tx } from "@/lib/db/client";
import { spaceReceipts, writeReceipts } from "@/lib/db/schema";
import { getSpace, type SpaceView, type Viewer } from "@/lib/spaces/access";
import type { WriteRefused } from "@/lib/write/write";
import type { ProposeRefused } from "@/lib/proposals/write";
import type { NewPageRefused } from "@/lib/proposals/new-page";
import type { ArtifactRefusal } from "@/lib/artifacts/write";
import type { UnpackRefusal } from "@/lib/artifacts/zip";
import type { McpCtx } from "./auth";
import type { FileRefusal } from "./save";
import { refusal, type RefusalCode, type RefusalHelp } from "./refusals";

/**
 * What every Library tool answers with, and reads its arguments by (lib/mcp/tools.ts and the phase 3
 * tools beside it: propose.ts, comment.ts, revert.ts, settings.ts).
 */

export type Tool = McpToolset<McpCtx>[number];

/** The payload as text and as `structuredContent`, the same object (`@codefox/shared/mcp/tool-kit`). */
export const json = (payload: Record<string, unknown>): McpToolResult => structuredResult(payload);

/**
 * A refusal the model can act on (lib/mcp/refusals.ts): a fixed reason, why, what would fix it and who can, and whatever
 * it needs to try again. The reason's own fix and who are `REFUSALS`'; `help` gives a call site's better ones.
 */
export const refuse = (error: RefusalCode, message: string, extra: Record<string, unknown> = {}, help?: RefusalHelp): McpToolResult => refusal(error, message, extra, help);

/** A change only an admin makes: who can is named (lib/mcp/refusals.ts). */
export const ADMIN_ONLY = (message: string) =>
  refuse("forbidden", message, {}, { fix: "Ask a manager to make this change, on screen or over MCP as themselves.", who: "admins" });

/**
 * A change the shell refused by throwing (`actionError`'s words): answered `refused`, with who can read from what it says,
 * since the shell's refusals name the role they need ("Only an admin ...", "Only the people managing this space ...").
 */
export function refuseThrown(e: unknown, fallback: string): McpToolResult {
  const message = actionError(e, fallback).error;
  const who = /^Only a manager/i.test(message) ? "admins" : /managing (this|the) space|manager of (this|the) space/i.test(message) ? "space-managers" : /answers for the agent/i.test(message) ? "your-owner" : "you";
  return refuse("refused", message, {}, { fix: null, who });
}

export const NOT_FOUND_PAGE = () => refuse("not-found", "There is no page with that id that you can open.");
export const NOT_FOUND_SPACE = () => refuse("not-found", "There is no space by that id or slug that you can open.");
export const KEY_REFUSED = () => refuse("invalid-idempotency-key", "Send an idempotency key of 1 to 200 characters with every write.");

export const str = strArg;

/** A whole number in [min, max], the fallback when absent, or a refusal sentence. */
export function int(v: unknown, name: string, opts: { min: number; max?: number; fallback?: number }): number | string | undefined {
  if (v === undefined || v === null) return opts.fallback;
  if (typeof v !== "number" || !Number.isInteger(v) || v < opts.min) return `${name} must be a whole number of at least ${opts.min}.`;
  return opts.max === undefined ? v : Math.min(v, opts.max);
}

/** The idempotency key as sent, or null when it is not 1 to 200 characters. */
export const keyOf = (args: Record<string, unknown>): string | null => {
  const key = typeof args.idempotency_key === "string" ? args.idempotency_key : "";
  return key.length >= 1 && key.length <= 200 ? key : null;
};

export const viewerOf = (ctx: McpCtx): Viewer => ({ id: ctx.user.id, organisationId: ctx.user.organisationId, role: ctx.user.role, kind: ctx.user.kind });
export const actorOf = (ctx: McpCtx) => ({ id: ctx.user.id, kind: ctx.user.kind });
/** An address on this install: a page's, or any path the app serves (a review, a session). */
export const appUrl = (path: string) => `${env().BASE_URL.replace(/\/+$/, "")}${path}`;
export const pageUrl = (id: string) => appUrl(`/p/${id}`);
export const iso = (d: Date) => d.toISOString();

export const keyDescription = "1 to 200 characters, new for each write; send the same one only to retry, and a retry never applies twice.";

/** A write that changes nothing outside Library and can be retried with its key. */
export const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

/** A space by id or slug, among those the caller can read. */
export async function findSpace(ctx: McpCtx, ref: string): Promise<SpaceView | null> {
  if (!ref) return null;
  const viewer = viewerOf(ctx);
  return (await getSpace(getDb(), viewer, { id: ref })) ?? getSpace(getDb(), viewer, { slug: ref });
}

/**
 * A change made once per idempotency key, its receipt in `space_receipts` (create_space's, kept against the
 * space the change is in): `apply` runs only with a new key, in the receipt's transaction, so a retry is
 * answered without setting anything again over a newer change, and the same key on another request is
 * refused. Whatever `apply` throws rolls the receipt back with it.
 */
export async function oncePerKey(
  viewer: Viewer,
  key: string,
  spaceId: string,
  request: unknown[],
  apply: (tx: Tx) => Promise<unknown>,
): Promise<{ ok: true; replayed: boolean } | { ok: false }> {
  const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
  return getDb().transaction(async (tx) => {
    const stored = await tx
      .insert(spaceReceipts)
      .values({ organisationId: viewer.organisationId, actorId: viewer.id, idempotencyKey: key, spaceId, requestHash: hash })
      .onConflictDoNothing()
      .returning({ key: spaceReceipts.idempotencyKey });
    if (stored.length) {
      await apply(tx);
      return { ok: true, replayed: false } as const;
    }
    const [receipt] = await tx
      .select({ requestHash: spaceReceipts.requestHash })
      .from(spaceReceipts)
      .where(and(eq(spaceReceipts.organisationId, viewer.organisationId), eq(spaceReceipts.actorId, viewer.id), eq(spaceReceipts.idempotencyKey, key)));
    return receipt?.requestHash === hash ? ({ ok: true, replayed: true } as const) : ({ ok: false } as const);
  });
}

export const KEY_REUSED = () =>
  refuse("idempotency-key-reused", "That idempotency key was already used for a different request. Send a new key with each change, and the same key only to retry.");

export const FLAGGED_FOR_AGENT = () =>
  refuse(
    "credential-flagged",
    "This version holds a credential-shaped value, so an agent identity cannot read it until the value is removed (for a file, until a manager releases it on the file's page after looking). A person can read it on their own connection.",
  );

/**
 * Question 3, and release 3's proposed pages: where AI only proposes, a change to a doc, and a new doc, are filed as proposals
 * for a person to accept; a file, an artifact or a template copy cannot be one. Where else to save, and who can switch it,
 * is the refusal's fix (lib/mcp/refusals.ts).
 */
export const PROPOSALS_ONLY =
  "This space takes AI edits as proposals for a person to review: a change to a doc, or a new doc, is filed as one, but a file, an artifact or a template's copy cannot be proposed.";

/** What gets past a type that lets AI only read: an admin's choice, on screen. */
export const AI_READ_ONLY_HELP: RefusalHelp = {
  fix: "Ask a manager to let AI suggest or write in this kind of space (Settings, Space types), or work in a space where AI may.",
  who: "admins",
};

/**
 * §16.4 for the sentences links carry: among `ids`, the pages whose latest version (the one their links
 * were written from) is credential-flagged. An agent is told such a link exists, never its sentence.
 */
export async function flaggedPages(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = (await getDb().execute(sql`
    SELECT DISTINCT ON (page_id) page_id, credential_flagged FROM versions
     WHERE page_id = ANY(${sql.param([...new Set(ids)])}::text[]) ORDER BY page_id, number DESC`)) as unknown as Array<{ page_id: string; credential_flagged: boolean }>;
  return new Set(rows.filter((r) => r.credential_flagged).map((r) => r.page_id));
}

/** A write path's or the files' refusal as a tool result. */
export function writeRefusal(result: WriteRefused | FileRefusal | ArtifactRefusal | UnpackRefusal | ProposeRefused | NewPageRefused): McpToolResult {
  const { ok: _, reason, message, ...extra } = result;
  if (reason === "proposals-only") return refuse(reason, PROPOSALS_ONLY);
  // Where the space's type lets AI only read (lib/write/access.ts `aiReadOnly`): an admin changes that, never its managers.
  if (reason === "forbidden" && "who" in result && result.who === "admins") return refuse(reason, message, {}, AI_READ_ONLY_HELP);
  if (reason === "over-quota") {
    const { used, quota } = extra as { used: number; quota: number };
    return refuse(reason, message, { used_bytes: used, quota_bytes: quota });
  }
  if (reason === "flagged") return FLAGGED_FOR_AGENT();
  if (reason === "stale-base" || reason === "clash") {
    const { currentVersion, ...rest } = extra as { currentVersion: number | null; openClashes?: number };
    return refuse(reason, message, { current_version: currentVersion, ...(rest.openClashes !== undefined ? { open_clashes: rest.openClashes, retryable: true } : {}) });
  }
  return refuse(reason, message);
}

/** Whether this key already answered one of the caller's saves (`write_receipts`, every kind's). */
export async function retried(ctx: McpCtx, key: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ key: writeReceipts.idempotencyKey })
    .from(writeReceipts)
    .where(and(eq(writeReceipts.organisationId, ctx.user.organisationId), eq(writeReceipts.actorId, ctx.user.id), eq(writeReceipts.idempotencyKey, key)));
  return !!row;
}
