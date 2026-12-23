import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, withCommandTx, type Tx } from "@/lib/db/tx";
import { ASSISTANT_TURN_CALLS, type AiCaps, type AiFeature, type AiRefusal, type PreSendRefusal, type QuotaTicket } from "./contract";
import { countRefusal } from "./ledger";
import { aiMode } from "./mode";
import { admissionRefusal, loadAiSettings } from "./settings";

/**
 * Sechura's own caps: counts, never money. Over a cap the call is refused, never queued. Taken under the
 * counter row's lock in a short transaction of its own: a unit taken is spent whatever the call then does.
 * An assistant TURN takes one unit of both its scopes, or neither, for up to ASSISTANT_TURN_CALLS calls.
 * A cap's refusal is counted in a separate transaction, because the refusal rolls the quota one back.
 */

type Scope = "column_day" | "step_day" | "assistant_minute" | "assistant_day" | "column_manual_day";
interface Take { scope: Scope; subject: Id; limit: number }

const DAY = sql`(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
const MINUTE = sql`date_trunc('minute', now())`;

const fmt = (n: number) => n.toLocaleString("en-GB");
const OVER: Record<Scope, (n: number) => string> = {
  column_day: (n) => `This workspace has used its ${fmt(n)} AI column computations for today (UTC).`,
  step_day: (n) => `This automation has used its ${fmt(n)} AI steps for today (UTC).`,
  assistant_minute: (n) => `You've used your ${fmt(n)} assistant turns for this minute. Try again shortly.`,
  assistant_day: (n) => `You've used your ${fmt(n)} assistant turns for today (UTC).`,
  column_manual_day: (n) => `You've asked for ${fmt(n)} AI values again today (UTC). A manager can run the column again for more.`,
};

function takesFor(feature: AiFeature, caps: AiCaps, ids: { workspaceId: Id; principalId: Id; automationId?: Id }): Take[] {
  switch (feature) {
    case "column": return [{ scope: "column_day", subject: ids.workspaceId, limit: caps.columnDaily }];
    case "step":
      if (!ids.automationId) throw new Error("takeQuota: an ai_step's quota is per automation (automationId)");
      return [{ scope: "step_day", subject: ids.automationId, limit: caps.stepDaily }];
    case "assistant":
      return [
        { scope: "assistant_minute", subject: ids.principalId, limit: caps.assistantPerMinute },
        { scope: "assistant_day", subject: ids.principalId, limit: caps.assistantDaily },
      ];
  }
}

async function takeOne(tx: Tx, workspaceId: Id, t: Take): Promise<boolean> {
  if (t.limit < 1) return false;
  const window = t.scope === "assistant_minute" ? MINUTE : DAY;
  const r = await one<{ used: number }>(tx, sql`
    INSERT INTO ai_quota AS q (workspace_id, scope, subject_id, window_start, used)
    VALUES (${workspaceId}, ${t.scope}, ${t.subject}, ${window}, 1)
    ON CONFLICT (workspace_id, scope, subject_id) DO UPDATE SET
      used = CASE WHEN q.window_start = EXCLUDED.window_start THEN q.used + 1 ELSE 1 END,
      window_start = EXCLUDED.window_start
    WHERE q.window_start <> EXCLUDED.window_start OR q.used + 1 <= ${t.limit}
    RETURNING used`);
  return !!r;
}

class OverCap extends Error {
  constructor(readonly take: Take) { super("over_cap"); }
}

const tickets = new WeakMap<QuotaTicket, { left: number }>();

/** Refuses first with the same admission callModel applies, so a refused call spends nothing. */
export async function takeQuota(input: { feature: AiFeature; principal: Actor; automationId?: Id }): Promise<{ ok: true; ticket: QuotaTicket } | AiRefusal> {
  const workspaceId = input.principal.principal.workspaceId;
  const principalId = input.principal.principal.id;
  const mode = aiMode();
  try {
    const refusal = await withCommandTx(async (tx) => {
      const settings = await loadAiSettings(tx, workspaceId);
      const no = admissionRefusal(settings, input.feature, mode);
      if (no) {
        await countRefusal(tx, { workspaceId, feature: input.feature, reason: no.code as PreSendRefusal });
        return no;
      }
      for (const t of takesFor(input.feature, settings.caps, { workspaceId, principalId, automationId: input.automationId })) {
        if (!(await takeOne(tx, workspaceId, t))) throw new OverCap(t); // rolls back every unit taken
      }
      return null;
    });
    if (refusal) return refusal;
  } catch (e) {
    if (e instanceof OverCap) {
      await withCommandTx((tx) => countRefusal(tx, { workspaceId, feature: input.feature, reason: "rate_limited" }));
      return { ok: false, code: "rate_limited", message: OVER[e.take.scope](e.take.limit), callId: null };
    }
    throw e;
  }
  const state = { left: input.feature === "assistant" ? ASSISTANT_TURN_CALLS : 1 };
  const ticket: QuotaTicket = {
    feature: input.feature, workspaceId, principalId,
    get callsLeft() { return state.left; },
  };
  tickets.set(ticket, state);
  return { ok: true, ticket };
}

/**
 * One unit of the person's own daily allowance, in the caller's transaction, before anything is queued:
 * the workspace's computations stay for everyone else.
 */
export async function takeManualRecompute(tx: Tx, workspaceId: Id, principalId: Id, limit: number): Promise<void> {
  const t: Take = { scope: "column_manual_day", subject: principalId, limit };
  if (!(await takeOne(tx, workspaceId, t))) throw new DomainError("rate_limited", OVER.column_manual_day(limit));
}

/** False for a spent ticket; throws for anything takeQuota didn't make. */
export function spendTicket(ticket: QuotaTicket): boolean {
  const state = tickets.get(ticket);
  if (!state) throw new Error("callModel: that quota ticket wasn't made by takeQuota");
  if (state.left < 1) return false;
  state.left -= 1;
  return true;
}

export async function quotaUsed(tx: Tx, workspaceId: Id, scope: Scope, subjectId: Id): Promise<number> {
  const window = scope === "assistant_minute" ? MINUTE : DAY;
  const r = await one<{ used: number }>(tx, sql`
    SELECT used FROM ai_quota WHERE workspace_id = ${workspaceId} AND scope = ${scope} AND subject_id = ${subjectId} AND window_start = ${window}`);
  return r?.used ?? 0;
}
