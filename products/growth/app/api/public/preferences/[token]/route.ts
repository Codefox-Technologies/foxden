import { savePreferences } from "@/lib/campaigns/reader";
import { backTo, doesNotWork, formOf, mayAct, tooMany } from "@/lib/campaigns/reader-http";
import { readPreferencesToken, tokenOf } from "@/lib/campaigns/tokens";
import { getDb } from "@/lib/db/client";
import { saveAdsPreference } from "@/lib/paid/preferences";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  if (!mayAct(req, token)) return tooMany();
  const form = await formOf(req);
  // The person's own choice about their website visits: theirs alone to make.
  const visits = form.get("visits");
  if (visits === "stop" || visits === "connect") {
    const parts = readPreferencesToken(tokenOf(token));
    if (!parts) return doesNotWork();
    const people = await import("@/lib/revenue/people");
    if (visits === "stop") await people.stopContactVisits(getDb(), null, parts.contactId, "person");
    else await people.connectContactVisits(getDb(), parts.contactId);
    return backTo(`/p/${token}?saved=${visits === "stop" ? "visits-stopped" : "yes"}`);
  }
  // The person's own objection to being scored: theirs alone, never held.
  const score = form.get("score");
  if (score === "stop" || score === "again") {
    const parts = readPreferencesToken(tokenOf(token));
    if (!parts) return doesNotWork();
    const people = await import("@/lib/scoring/people");
    if (score === "stop") await people.stopScoring(getDb(), null, parts.contactId, "person");
    else await people.scoreAgain(getDb(), null, parts.contactId);
    return backTo(`/p/${token}?saved=${score === "stop" ? "score-stopped" : "yes"}`);
  }
  const everything = form.get("everything") === "yes";
  const on = form.getAll("topic").filter((v): v is string => typeof v === "string");
  if ((await savePreferences(getDb(), token, { on, everything })) === "invalid") return doesNotWork();
  const parts = readPreferencesToken(tokenOf(token));
  if (!everything && parts) await saveAdsPreference(getDb(), parts.contactId, { answer: form.get("ads"), shown: form.get("ads_shown"), version: form.get("ads_version"), campaignId: parts.campaignId });
  return backTo(`/p/${token}?saved=${everything ? "everything" : "yes"}`);
}
