import type { Role } from "@codefox/shared/access/membership.ts";
import type { McpToolDef, McpToolHandler, McpToolResult } from "@codefox/shared/mcp/server.ts";
import { errorResult, structuredResult } from "@codefox/shared/mcp/tool-kit.ts";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import type { McpCtx } from "./suite-auth";

/**
 * A tool runs the same function its screen runs, as the person the call acts as (`ctx.user`), and refuses in that
 * screen's words; it never answers with a credential (an invitation link, a session, a key, a secret).
 */

export type Tool = { def: McpToolDef; handler: McpToolHandler<McpCtx> };

export const READ = { readOnlyHint: true, openWorldHint: false } as const;
/** Lands on the same state however often it is sent. */
export const CHANGE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** Makes something new each time it is sent. */
export const ADD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
export const DESTROY = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;
export const OUTWARD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
/**
 * Something that goes out of the company and cannot be called back. While the hold is on, a call asks instead
 * (`lib/outward/hold.ts`).
 */
export const SEND = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;

/** The shared contract's wording. */
export const confirmProp = (arg: string) => ({
  confirm: { type: "string", description: `Repeat the ${arg} value to confirm this irreversible action.` },
});

export const answer = structuredResult;

export const refuse = (sentence: string): McpToolResult => errorResult(sentence);

/** The page answers 404. */
export const MANAGE_SEE_REFUSAL = `Only a person who can manage ${HEAD.name} can see this.`;

/** `see` is what only a manager may read, `change` what only one may do. */
export const managersOnly = (ctx: McpCtx, what: "see" | "change" = "see"): McpToolResult | null =>
  canManage(ctx.user) ? null : refuse(what === "see" ? MANAGE_SEE_REFUSAL : MANAGE_REFUSAL);

/** Never the stored word. */
export const levelOf = (role: Role): "manager" | "member" => (role === "admin" ? "manager" : "member");

/** The stored role a tool's `level` names, or null for anything else. */
export const roleOf = (level: unknown): Role | null => (level === "manager" ? "admin" : level === "member" ? "member" : null);

/** So a send is refused if the campaign changed since it was read (lib/campaigns/fingerprint.ts). */
export const FINGERPRINT = {
  type: "string",
  description: "Optional: the fingerprint get_campaign answered. Refused, with nothing sent, if the campaign, its audience's rules or its time changed since.",
} as const;

/** "draft" for what the document holds now. */
export function readSide(raw: unknown, fallback: "live" | "draft"): number | "draft" | "live" | { error: string } {
  const v = raw === undefined || raw === null || raw === "" ? fallback : raw;
  if (v === "draft" || v === "live") return v;
  if (typeof v === "number" && Number.isInteger(v) && v >= 1) return v;
  return { error: 'A side is a version number, "live" (the live version) or "draft" (what the draft holds now).' };
}
