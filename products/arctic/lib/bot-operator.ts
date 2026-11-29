import "server-only";
import { getDb } from "./db";
import { isAdminEmail } from "./tenancy";
import { PLAYGROUND_INSTALL_REFUSAL, playgroundOn } from "./playground";
import type { SessionCtx } from "./auth";

export const BOT_OPERATOR_ONLY =
  "The notetaker's accounts are shared by every organization on this box, so only its operator can connect them.";

/**
 * Who may drive the notetaker's sign-in (`/connect` and its live browser).
 *
 * The bot's Google, Zoom and Microsoft sessions belong to the deployment, not
 * to an organization: one fleet joins every org's meetings. On a box with one
 * organization (every Cloud instance, every self-host) its admins are the
 * operator, as before. On a box several organizations share, an org admin
 * must not be able to replace or watch everyone's bot session, so only an
 * address in `ADMIN_EMAILS` (the deployment's own operators) may.
 *
 * Returns the refusal, or null when allowed. Callers check sign-in and the
 * admin role first.
 */
export async function botOperatorRefusal(ctx: SessionCtx): Promise<string | null> {
  if (ctx.role !== "admin") return BOT_OPERATOR_ONLY;
  if (isAdminEmail(ctx.email)) return null;
  // The playground (lib/playground.ts): every person is the admin of a
  // workspace of one, so "one organization" says nothing about who runs the
  // box, even on the first sign-in. Its operators only.
  if (playgroundOn()) return PLAYGROUND_INSTALL_REFUSAL;
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ n: number }[]>`select count(*)::int as n from organizations`;
  return (row?.n ?? 0) <= 1 ? null : BOT_OPERATOR_ONLY;
}
