import { z } from "zod/v3";
import { limitsPost, profileBoundsPost, providerCapPost, readCalling, setLimits, setProfileBounds, setProviderCap, updateCalling } from "./calling";
import { activeSetupApi } from "@/lib/provider";
import { env } from "@/lib/config/env";
import { boundsPatch, OUTBOUND_PROFILE_NAME, type OutboundProfile } from "@/lib/provider/telnyx/plan";
import type { OutboundProfileBounds } from "@/lib/outbound/provider-profile";
import { LIMIT_RANGES } from "@/lib/outbound/limits";
import { countryName, dailyCapFor } from "@/lib/outbound/rule-words";
import { PHONE } from "@/lib/place-names";

export const repairBody = z.object({
  driver: z.enum(["twilio", "telnyx"]).describe("The live provider in the selected repairs[].input from get_calling_settings."),
  action: z.enum(["fallback", "country", "account", "profile", "client"]).describe("The single repair offered in that input, such as replacing the fallback line or raising the account cap."),
  key: z.string().max(64).describe("The country code, client ID or empty string from the selected repair input."),
  before: z.string().max(64).describe("The current value from the selected repair input, used to reject a stale choice."),
  value: z.string().max(64).describe("The proposed line ID, country code or daily USD amount exactly as supplied in the selected repair input."),
}).strict();
type Repair = z.infer<typeof repairBody>;
type Page = Awaited<ReturnType<typeof readCalling>>;
const usd = (n: number) => "USD " + n.toFixed(2);

/** Offer one explicit change per press. A client, Cape and Telnyx can each
 * stop the same call. Never bundle an increase with a country permission. */
export function callingRepairs(page: Page) {
  const { driver, fallbackIssue, settings, lines, budget, providerProfile, status, limits } = page;
  const actions: { layer: string; label: string; explanation: string; input: Repair }[] = [];
  const replacement = lines.find(n => n.id === fallbackIssue?.replacementId);
  if (fallbackIssue && replacement) actions.push({ layer: "line", label: "Use " + replacement.label + " · " + replacement.number,
    explanation: fallbackIssue.label + " (" + fallbackIssue.number + ") can’t call out here.",
    input: { driver, action: "fallback", key: "", before: settings.defaultNumberId!, value: replacement.id } });
  if (providerProfile) for (const country of status.provider.blocked) {
    if (providerProfile.bounds.countries.length >= providerProfile.ranges.countries.max) break;
    const ex = budget.examples.find(e => e.country === country);
    const price = ex?.terminationUsdPerMin != null && ex.rateSource !== "unrated-bound"
      ? "Stored mobile rate USD " + ex.terminationUsdPerMin + "/min." : "Mobile rate unknown.";
    actions.push({ layer: "provider", label: "Add " + countryName(country) + " to Telnyx",
      explanation: "Telnyx blocks " + countryName(country) + ". " + price + " The daily limit stays at " + usd(providerProfile.bounds.dailySpendLimitUsd) + ".",
      input: { driver, action: "country", key: country, before: "blocked", value: country } });
  }
  const required = dailyCapFor(status.budget.dearestTypicalUsd ?? 0);
  const add = (action: "account" | "profile" | "client", key: string, name: string, amount: number, max: number) => {
    if (required <= amount || required > max) return;
    const also = action === "account" && providerProfile && providerProfile.bounds.dailySpendLimitUsd < required
      ? " Telnyx also has a separate " + usd(providerProfile.bounds.dailySpendLimitUsd) + " limit." : "";
    actions.push({ layer: "budget", label: "Raise " + name + " to " + usd(required),
      explanation: name + " is " + usd(amount) + " a day. This allows " + usd(required - amount) + " more each day." + also,
      input: { driver, action, key, before: String(amount), value: String(required) } });
  };
  // With the daily budget off no cap refuses a call, so there is nothing to raise.
  if (!settings.dailyBudget) return actions;
  add("account", "", `${PHONE}’s cap`, budget.providerCap.usdPerDay, budget.providerCap.range.max);
  // Telnyx's daily limit also supplies the default account cap until one is saved.
  if (providerProfile && budget.providerCap.usdPerDay >= required)
    add("profile", "", "Telnyx’s limit", providerProfile.bounds.dailySpendLimitUsd, providerProfile.ranges.dailySpendLimitUsd.max);
  for (const c of limits.clients) add("client", c.clientId, c.name + "’s budget", c.budgetUsdPerDay, LIMIT_RANGES.budgetUsdPerDay.max);
  return actions;
}

export async function applyProfileChange(before: OutboundProfileBounds, next: OutboundProfileBounds) {
  const account = await activeSetupApi(env());
  if ("refused" in account) return false;
  const { api, texmlAppId } = account;
  const { data: app } = await api.get<{ data: { outbound?: { outbound_voice_profile_id?: string } } }>(
    "/v2/texml_applications/" + encodeURIComponent(texmlAppId));
  const id = app.outbound?.outbound_voice_profile_id;
  if (!id) return false;
  const path = "/v2/outbound_voice_profiles/" + encodeURIComponent(id);
  const read = async () => (await api.get<{ data: OutboundProfile }>(path)).data;
  const matches = (p: OutboundProfile, bounds: OutboundProfileBounds) => p.id === id && p.name === OUTBOUND_PROFILE_NAME &&
    p.enabled === true && !boundsPatch(p, bounds);
  const profile = await read();
  if (matches(profile, next)) return true;
  // Do not widen a foreign or more tightly constrained profile as a side effect.
  if (!matches(profile, before)) return false;
  const patch = boundsPatch(profile, next);
  if (!patch) return false;
  await api.patchJson(path, patch);
  return matches(await read(), next);
}

export async function repairCalling(tenantId: string, actor: { userId: string; req: Request }, input: Repair) {
  const page = await readCalling(tenantId);
  const match = callingRepairs(page).find(({ input: r }) => r.action === input.action && r.driver === input.driver &&
    r.key === input.key && r.value === input.value && r.before === input.before);
  if (!match) return "stale";
  if (input.action === "fallback")
    return (await updateCalling(actor, tenantId, { defaultNumberId: input.value })).status === "ok" ? "ok" : "stale";
  if (input.action === "account") {
    await setProviderCap(actor, providerCapPost.parse({ usdPerDay: Number(input.value) }));
  } else if (input.action === "client") {
    const { clientId, liveCalls, dialsPerDay } = page.limits.clients.find(c => c.clientId === input.key)!;
    const change = limitsPost.parse({ clientId, liveCalls, dialsPerDay, budgetUsdPerDay: Number(input.value) });
    if ((await setLimits(actor, tenantId, change)).status !== "ok") return "stale";
  } else {
    const before = page.providerProfile!.bounds;
    const next = profileBoundsPost.parse(input.action === "country" ? { ...before, countries: [...before.countries, input.key] }
      : { ...before, dailySpendLimitUsd: Number(input.value) });
    if (!await applyProfileChange(before, next).catch(() => false)) return "unverified";
    await setProfileBounds(actor, next);
  }
  return "ok";
}
