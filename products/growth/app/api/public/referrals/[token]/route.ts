import { clientIp } from "@/lib/auth/request-guard";
import { backTo, doesNotWork, tooMany } from "@/lib/campaigns/reader-http";
import { getDb } from "@/lib/db/client";
import { whereReferralGoes } from "@/lib/feedback/referral-links";
import { readReferralToken } from "@/lib/feedback/tokens";
import { limitAfterVerify, publicToken } from "@/lib/public/guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Verified before the limit (a valid link is limited by itself). No cookie, no row: nothing is counted until the
 * friend confirms.
 */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const raw = (await params).token;
  const token = publicToken(raw);
  const valid = token !== null && readReferralToken(token) !== null;
  if (!limitAfterVerify("referrals", { valid, ip: clientIp(req) ?? null, token: token ?? raw })) return tooMany();
  if (!valid) return doesNotWork();
  const to = await whereReferralGoes(getDb(), token);
  return to ? backTo(to) : doesNotWork();
}
