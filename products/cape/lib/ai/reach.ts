import type { Env } from "@/lib/config/env";
import { adminUsageUrl, CONNECT_ADMIN, gatewayOn, limitProblem, summaryRoute, SUMMARY_TIER, transcriptionRoute, type GatewayState } from "./gateway";
import type { ReachProblem, RouteReach } from "./api-types";

/**
 * Whether Cape can transcribe and summarise right now, and if not, why — in the words Settings → AI and Setup show. It
 * goes through the Foxden Admin AI gateway (`./gateway.ts`) or not at all (the suite's one AI rule, `./mode.ts`). Pure:
 * the gateway's answer is read by the caller.
 *
 * `blocking` is what a policy save refuses on: a state only an operator can change (Admin not connected, Admin holding
 * no key, no model routed to Cape's tier, Cape switched off at Admin, the signature refused). A state that may pass on
 * its own — Admin not answering, a ceiling reached — is shown, never refused on: the jobs meet it, fail visibly with
 * its code, and Retry sends them again.
 */
type ReachEnv = Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">>;

const BLOCKING: ReadonlySet<ReachProblem> = new Set(["not_connected", "gateway_refused", "gateway_has_no_key", "gateway_not_routed", "gateway_app_disabled"]);

const reach = (problem: ReachProblem | null, detail: string): RouteReach =>
  ({ ok: problem === null, problem, blocking: problem !== null && BLOCKING.has(problem), detail });

/** The gateway's own state, worded — shared by transcripts and summaries. Null when the gateway answered and lets Cape call. */
export function gatewayWords(gw: GatewayState): { problem: ReachProblem; detail: string } | null {
  const usage = `Foxden Admin → Usage (${adminUsageUrl(gw.origin)})`;
  if (!gw.reached) return gw.problem === "gateway_refused"
    ? { problem: gw.problem, detail: `Foxden Admin (${gw.origin}) refused Cape's signature: CODEFOX_AUTH_FEED_SECRET here must equal FEED_SECRET_CAPE there.` }
    : gw.problem === "gateway_outdated"
      ? { problem: gw.problem, detail: `Foxden Admin (${gw.origin}) doesn't answer Cape's status check (it predates it), so its keys, limits and routing can't be shown here. Calls are still sent through it; update Foxden Admin to see why one would fail.` }
      : { problem: gw.problem, detail: `Foxden Admin (${gw.origin}) didn't answer Cape's status check. Calls are still sent through it; if it stays down, each fails and says so.` };
  const { limit, limits } = gw.status;
  if (limit.allowed) return null;
  const problem = limitProblem(limit.code);
  if (problem === "gateway_app_disabled") return { problem, detail: `Foxden Admin has switched AI off for Cape. Switch it back on in ${usage}.` };
  return { problem, detail: limit.code === "monthly_spend_limit_exceeded"
    ? `Foxden Admin's spend limit for Cape is reached: USD ${limits.monthlySpendUsd.toFixed(2)} of ${limits.monthlySpendLimitUsd?.toFixed(2)} in the last 30 days. Raise it in ${usage}.`
    : `Foxden Admin's daily limit for Cape is reached: ${limits.dailyCalls} of ${limits.dailyCallLimit} requests in the last 24 hours (each call takes one per channel and one for its summary). Raise it in ${usage}.` };
}

/** Whether calls can be transcribed: Admin connected, answering, with a key for the model it routes Cape's transcripts to. */
export function transcriptionReach(e: ReachEnv, gw: GatewayState | null): RouteReach {
  if (!gatewayOn(e) || !gw) return reach("not_connected", CONNECT_ADMIN);
  const words = gatewayWords(gw);
  if (gw.reached) {
    const route = transcriptionRoute(gw.status), usage = `Foxden Admin → Usage (${adminUsageUrl(gw.origin)})`;
    // An Admin from before audio routing says nothing of it, and refuses the request Cape now sends: shown, not refused
    // on — deploying Admin fixes it, and the jobs wait for that.
    if (!route) return reach("gateway_outdated", `Foxden Admin (${gw.origin}) is older than this Cape: it doesn't route transcription yet, so calls wait until it is updated.`);
    if (!route.configured)
      return reach("gateway_has_no_key", `Foxden Admin (${gw.origin}) routes Cape's transcripts to ${route.model} but holds no key for its vendor. Set it there, or choose another model in ${usage}.`);
  }
  return words ? reach(words.problem, words.detail) : reach(null, `Through Foxden Admin (${gw.origin}), on the model Admin routes Cape's transcripts to.`);
}

/** Whether calls can be summarised: Admin connected, answering, routing Cape's tier to a model it holds a key for. */
export function summaryReach(e: ReachEnv, gw: GatewayState | null): RouteReach {
  if (!gatewayOn(e) || !gw) return reach("not_connected", CONNECT_ADMIN);
  if (!gw.reached) { const w = gatewayWords(gw)!; return reach(w.problem, w.detail); }
  const route = summaryRoute(gw.status), usage = `Foxden Admin → Usage (${adminUsageUrl(gw.origin)})`;
  if (!route) return reach("gateway_not_routed", `Foxden Admin routes no model to Cape's ${SUMMARY_TIER} tier. Choose one in ${usage}.`);
  if (!route.configured)
    return reach("gateway_has_no_key", `Foxden Admin routes Cape's summaries to ${route.model} but holds no key for its vendor. Set it there, or choose another model in ${usage}.`);
  const words = gatewayWords(gw);
  return words ? reach(words.problem, words.detail) : reach(null, `Through Foxden Admin (${gw.origin}), on the model Admin routes Cape's summaries to.`);
}
