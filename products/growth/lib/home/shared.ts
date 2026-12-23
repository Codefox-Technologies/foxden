import { createHash, createHmac } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { homeChecks } from "@/lib/db/schema";
import { gatewayNotReady } from "@codefox/shared/ai";
import { OWNER_CHIP } from "@codefox/shared/access/copy.ts";
import { env } from "@/lib/config/env";
import { enforcementMode, lastAccessPoll } from "@/lib/access/feed";
import { aiMode, draftGatewayStatus } from "@/lib/ai/client";
import { HEAD } from "@/lib/brand/head";
import type { DbOrTx } from "@/lib/db/client";
import { fennecLinkView } from "@/lib/fennec/link";
import { incomplete, missing, result, unverified, type Answers, type Connection } from "./health";

/** Scope diagnostic evidence to the feed that answered without keeping its secret. */
export function feedCheckId() {
  const { CODEFOX_AUTH_ORIGIN: origin, CODEFOX_AUTH_FEED_SECRET: secret } = env();
  return `people:${createHmac("sha256", secret ?? "").update(origin ?? "").digest("hex")}`;
}

export function accessHealth(answers: Answers) {
  const check = answers.get(feedCheckId());
  if (enforcementMode() === "off") return missing("Access updates from Foxden Admin are off. Ask whoever runs this server to enable them.");
  const polled = lastAccessPoll();
  if (polled && (!check?.checkedAt || polled > check.checkedAt)) {
    return result("feed", polled, true, "Foxden Admin answered the access check.");
  }
  return result("feed", check?.checkedAt ?? null, check?.result ? check.result === "answered" : null,
    !check?.result ? "Check that Foxden Admin can send access changes." : check.result === "answered" ? "Foxden Admin answered the access check."
      : "Foxden Admin refused the access check. Ask the server operator to check the connection to Foxden Admin.");
}

const observed = new WeakMap<object, Date>();
const stored = new WeakSet<object>();

export async function aiHealth(db: DbOrTx, fresh: boolean, persist: boolean): Promise<Connection> {
  const state = await draftGatewayStatus(fresh);
  if (!state) return aiMode() === "practice"
    ? unverified("practice", "Practice AI is on. There is no gateway to check.")
    : missing(`AI is off. The ${OWNER_CHIP} can connect Foxden Admin and set up AI under Server, Connections.`);
  // The shared client reuses the same response for 30 seconds. Keep the time we first saw that answer.
  const seen = observed.get(state);
  const at = seen ?? new Date();
  observed.set(state, at);
  if (!state.reached && state.problem === "gateway_outdated") return unverified("gateway", "This version of Foxden Admin cannot report AI status.");
  const problem = gatewayNotReady(state, "best");
  const why = {
    gateway_off: "AI is off.",
    gateway_app_disabled: `AI is turned off for ${HEAD.name}.`,
    gateway_limit_reached: "The AI usage limit has been reached.",
    gateway_has_no_key: "The draft model needs a provider key.",
    gateway_refused: "Foxden Admin refused the connection.",
    gateway_unreachable: "The gateway did not answer.",
  };
  // Keep the last definite answer across server restarts, separately for each gateway.
  const id = `ai:${createHash("sha256").update(state.origin).digest("hex")}`;
  if (problem === "gateway_unreachable" || problem === "gateway_limit_reached") {
    const [prior] = await db.select().from(homeChecks).where(eq(homeChecks.id, id));
    const last = prior?.result === "no_link" ? { ...missing(why[problem]), id: "gateway", checkedAt: prior.checkedAt?.toISOString() ?? null }
      : result("gateway", prior?.checkedAt ?? null, prior?.result ? prior.result === "answered" : null, why[problem]);
    return incomplete(last, at);
  }
  const answer = !problem ? "answered" : problem === "gateway_refused" ? "failed" : "no_link";
  if (persist && !stored.has(state)) {
    await db.insert(homeChecks).values({ id, checkedAt: at, result: answer }).onConflictDoUpdate({
      target: homeChecks.id, set: { checkedAt: at, result: answer },
      setWhere: sql`home_checks.checked_at IS NULL OR home_checks.checked_at < excluded.checked_at`,
    });
    stored.add(state);
  }
  const finding = problem ? `${why[problem]} Ask the ${OWNER_CHIP} to check AI under Server, Connections.`
    : "Foxden Admin reports that AI is ready to draft.";
  return answer === "no_link" ? { ...missing(finding), id: "gateway", checkedAt: at.toISOString() }
    : result("gateway", at, answer === "answered", finding);
}

export async function fennecHealth(db: DbOrTx) {
  const link = await fennecLinkView(db);
  if (!link.linked) return missing("Ask whoever runs this server to connect Fennec.");
  const name = link.practice ? "Practice Fennec" : "Fennec";
  const last = result("mirror", link.lastAnswered, !!link.lastAnswered || null,
    link.lastAnswered ? `${name} answered the last contact read.` : `Request a contact read from ${name}.`);
  return incomplete(last, link.error ? link.errorAt : null);
}
