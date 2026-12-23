import "server-only";
import { getDb } from "./db";
import { botServiceSecret } from "./deployment";
import { isAdminEmail } from "./tenancy";
import { PLAYGROUND_INSTALL_REFUSAL, playgroundOn } from "./playground";
import type { SessionCtx } from "./auth";

export const BOT_FLEET_SHARED =
  "This workspace's notetaker is shared and run by your provider, who keeps its accounts connected.";

export const BOT_OPERATOR_ONLY =
  "The notetaker's accounts are shared by every organization on this box, so only its operator can connect them.";

/**
 * The bot's sessions belong to the deployment, not to an organization. On a box with one organization its
 * admins may; on a shared box only `ADMIN_EMAILS` may, or an org admin could replace or watch everyone's bot.
 * Null when allowed. Callers check sign-in and the admin role first.
 */
export async function botOperatorRefusal(ctx: SessionCtx): Promise<string | null> {
  if (ctx.role !== "admin") return BOT_OPERATOR_ONLY;
  // A tenant's key on a shared fleet: the fleet's operator signs its accounts in.
  if (botServiceSecret()?.startsWith("ft1.")) return BOT_FLEET_SHARED;
  if (isAdminEmail(ctx.email)) return null;
  // On the playground everyone is the admin of a workspace of one, so only its operators may.
  if (playgroundOn()) return PLAYGROUND_INSTALL_REFUSAL;
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ n: number }[]>`select count(*)::int as n from organizations`;
  return (row?.n ?? 0) <= 1 ? null : BOT_OPERATOR_ONLY;
}
