import type { Actor } from "@/lib/access/actor";
import { logError } from "@/lib/ops/log";
import type { CommandContext } from "@/lib/core/records/commands";
import { isDomainError, type DomainErrorCode } from "@/lib/core/errors";
import { withCommandTx, type Tx } from "@/lib/db/tx";

/**
 * Domain refusals carry their own message; anything else is logged and shown as a generic line, never as
 * SQL.
 */
export interface UiState<T = unknown> {
  ok?: boolean;
  data?: T;
  error?: string;
  code?: DomainErrorCode;
  details?: Record<string, unknown>;
}

export const GENERIC_ERROR = "That didn't work. Please try again.";

export function toUiError(e: unknown): UiState<never> {
  if (isDomainError(e)) {
    // `forbidden` never says more than this; `not_found` never says whether the thing exists.
    const error = e.code === "forbidden" ? "You don't have permission to do that." : e.message;
    return { error, code: e.code, ...(e.details ? { details: e.details } : {}) };
  }
  logError("[work] ui command failed", e);
  return { error: GENERIC_ERROR };
}

export async function runCommand<T>(actor: Actor, fn: (ctx: CommandContext) => Promise<T>): Promise<UiState<T>> {
  try {
    return { ok: true, data: await withCommandTx((tx) => fn({ tx, actor, cause: "command" })) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function runConfig<T>(fn: (tx: Tx) => Promise<T>): Promise<UiState<T>> {
  try {
    return { ok: true, data: await withCommandTx(fn) };
  } catch (e) {
    return toUiError(e);
  }
}
