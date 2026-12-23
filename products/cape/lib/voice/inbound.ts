import { request } from "node:http";
import { env } from "@/lib/config/env";
import type { PowerAction } from "@/lib/campaigns/power";
import type { PowerActionResult, PowerNextResult } from "@/lib/engine/power";
import type { InboundContext } from "@/lib/engine/inbound";
import type { AcceptResult, HangUpResult, LineResult, ReleaseResult, SkipWrapUpResult, WrapUpResult } from "@/lib/engine/agent";
import type { AgentJoinReply, deviceTokenService, MenuReply, WorkerReply } from "@/lib/worker/service";
import type { WorklistResult } from "@/lib/engine/worklist";
import type { HoldResult } from "@/lib/engine/hold";
import type { DeclineResult, TransferResult, TransferTarget } from "@/lib/engine/transfer";
import type { ConsultActionResult, ConsultResult, ConsultTarget, LeaveResult } from "@/lib/engine/consult";
import type { PauseResult } from "@/lib/engine/recording-pause";
import type { ForceOfflineResult } from "@/lib/engine/agent-status";
import type { WrapUpAi } from "@/lib/ai/draft-types";
import type { DialResult } from "@/lib/engine/outbound";
import type { CallbackDialRefusal, CallbackDoneResult, CallbackRescheduleResult, ReassignResult } from "@/lib/engine/callbacks";
import type { CallbackBooking } from "@/lib/outbound/callbacks";
import type { OutboundServer } from "@/lib/admin/calling";
type CallbackDialResult = DialResult | { status: "refused"; reason: CallbackDialRefusal; detail?: string };
import type { LeadCallRefusal, PreviewResponse } from "@/lib/lists/types";
type LeadCallResult = DialResult | { status: "refused"; reason: LeadCallRefusal; detail?: string };
import type { AckResult, AssignResult, BackResult, PriorityResult } from "@/lib/engine/assign";
import type { LeadAction } from "@/lib/worker/service";
import type { superviseService } from "@/lib/worker/service";
import type { EndResult, ModeResult, SupervisionAvailability } from "@/lib/engine/supervise";
import type { SupervisionMode } from "@/lib/db/schema/supervision";

// This hard refusal is below Twilio's ceiling; it never falls back to deciding here.
const ENGINE_RPC_TIMEOUT_MS = 1500;
/** A device credential is minted through Telnyx's API (up to four round trips) and is not on a call path. */
export const DEVICE_TOKEN_RPC_TIMEOUT_MS = 10_000;
async function rpc(path: string, body: Record<string, unknown>, timeoutMs = ENGINE_RPC_TIMEOUT_MS): Promise<unknown> {
  const e = env();
  if (!e.CAPE_ENGINE_SECRET) throw new Error("engine_rpc_secret_missing");
  if (e.CAPE_ENGINE_SOCKET) return await socketRpc(e.CAPE_ENGINE_SOCKET, path, e.CAPE_ENGINE_SECRET, JSON.stringify(body), timeoutMs);
  const response = await fetch(`http://127.0.0.1:${e.CAPE_ENGINE_PORT}${path}`, {
    method: "POST", headers: { authorization: `Bearer ${e.CAPE_ENGINE_SECRET}`, "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), cache: "no-store", redirect: "error",
  });
  if (!response.ok) throw new Error(engineRefusal(response.status, await response.text().catch(() => "")));
  return response.json();
}
/** The refusals the console's routes name. Anything else is reported as down. */
const NAMED_REFUSALS = new Set(["phone_system_reconnecting", "provider_unconfigured", "softphone_unconfigured", "agent_connection_unsafe"]);
function engineRefusal(status: number | undefined, body: string): string {
  if (status !== 503) return "engine_unavailable";
  try { const said = (JSON.parse(body) as { error?: unknown }).error; return typeof said === "string" && NAMED_REFUSALS.has(said) ? said : "engine_unavailable"; }
  catch { return "engine_unavailable"; }
}
function socketRpc(socketPath: string, path: string, secret: string, payload: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method: "POST", signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "content-length": Buffer.byteLength(payload) } }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => { chunks.push(chunk); });
      res.on("error", reject);
      res.on("end", () => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode > 299) { reject(new Error(engineRefusal(res.statusCode, Buffer.concat(chunks).toString("utf8")))); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (error) { reject(error); }
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
}

export async function engineHealth(): Promise<{ version: string | null; dispatchOpen: boolean; executorEpoch: number; provider?: "unconfigured" }> {
  return await rpc("/health", {}) as { version: string | null; dispatchOpen: boolean; executorEpoch: number; provider?: "unconfigured" };
}

/**
 * The route is only a relay. A timed-out committed decision is found/refused on the next call; it is never reminted
 * in this process.
 */
export async function planInboundCall(ctx: InboundContext): Promise<WorkerReply> {
  return await rpc("/plan", { inboxId: String(ctx.inboxId) }) as WorkerReply;
}
export async function reportInboundDelivery(submissionId: string): Promise<void> {
  await rpc("/delivered", { submissionId });
}

/** The route never decides. */
export async function planAgentJoin(inboxId: bigint): Promise<AgentJoinReply> {
  return await rpc("/agent-join", { inboxId: String(inboxId) }) as AgentJoinReply;
}
export async function acceptOffer(args: { userId: string; agentSessionId: string; generation: number; interactionId: string }): Promise<AcceptResult> {
  return await rpc("/accept", args) as AcceptResult;
}
export async function deviceToken(args: { userId: string; agentSessionId: string; generation: number; purpose?: "call" | "preflight" }) {
  return await rpc("/device-token", args, DEVICE_TOKEN_RPC_TIMEOUT_MS) as Awaited<ReturnType<ReturnType<typeof deviceTokenService>>>;
}
export async function claimAgentSession(args: { userId: string; userAgent: string | null; resume?: boolean }): Promise<{ agentSessionId: string; generation: number }> {
  return await rpc("/session", args) as { agentSessionId: string; generation: number };
}
export async function hangUpCall(args: { userId: string; agentSessionId: string; generation: number; interactionId: string }): Promise<HangUpResult> {
  return await rpc("/hangup", args) as HangUpResult;
}
export async function changeWorklist(args: { userId: string; itemId: string; action: "claim" | "release" | "done"; note?: string | null }): Promise<WorklistResult> {
  return await rpc("/worklist", args) as WorklistResult;
}
export async function wrapUpCall(args: { userId: string; agentSessionId: string; generation: number; interactionId: string; outcome: string; note: string | null;
  markDone?: boolean; callback?: CallbackBooking; ai?: WrapUpAi; outcomeSetId?: string; outcomeSetVersion?: number; optOut?: boolean }): Promise<WrapUpResult> {
  return await rpc("/wrapup", args) as WrapUpResult;
}
export async function skipWrapUpCall(args: { userId: string; agentSessionId: string; generation: number; interactionId: string }): Promise<SkipWrapUpResult> {
  return await rpc("/wrapup-skip", args) as SkipWrapUpResult;
}
export async function holdCustomer(args: { userId: string; agentSessionId: string; generation: number; interactionId: string; hold: boolean }): Promise<HoldResult> {
  return await rpc("/hold", args) as HoldResult;
}
export async function transferCall(args: { userId: string; agentSessionId: string; generation: number; interactionId: string;
  target: TransferTarget; note: string | null }): Promise<TransferResult> {
  return await rpc("/transfer", args) as TransferResult;
}
export async function declineOffer(args: { userId: string; agentSessionId: string; generation: number; interactionId: string }): Promise<DeclineResult> {
  return await rpc("/decline", args) as DeclineResult;
}
export async function consultColleague(args: { userId: string; agentSessionId: string; generation: number; interactionId: string;
  target: ConsultTarget; note: string | null }): Promise<ConsultResult> {
  return await rpc("/consult", args) as ConsultResult;
}
export async function consultAction(args: { userId: string; agentSessionId: string; generation: number; consultId: string;
  action: "complete" | "conference" | "cancel" | "take" }): Promise<ConsultActionResult> {
  return await rpc("/consult-action", args) as ConsultActionResult;
}
export async function leaveCall(args: { userId: string; agentSessionId: string; generation: number; interactionId: string }): Promise<LeaveResult> {
  return await rpc("/leave", args) as LeaveResult;
}
export async function recordingPauseAction(args: { userId: string; agentSessionId: string; generation: number; interactionId: string;
  action: "pause" | "resume" }): Promise<PauseResult> {
  return await rpc("/recording", args) as PauseResult;
}
/** Null when the engine isn't answering: a screen then says it can't tell, never guesses. */
export async function outboundServer(): Promise<OutboundServer | null> {
  try { return await rpc("/outbound-status", {}) as OutboundServer; }
  catch (error) {
    return error instanceof Error && error.message === "provider_unconfigured" ? { on: false, placesOutbound: false, ownB2bSales: false, providerUnconfigured: true } : null;
  }
}
export async function dialCall(args: { userId: string; agentSessionId: string; generation: number; to: string; fromNumberId?: string | null;
  purpose: "reply" | "service" | "sales"; source: "dialpad" | "worklist" | "callback" | "list" | "fennec"; sourceRef?: string | null }): Promise<DialResult> {
  return await rpc("/dial", args) as DialResult;
}
export async function callBackCall(args: { userId: string; agentSessionId: string; generation: number; itemId: string; fromNumberId?: string | null }): Promise<DialResult> {
  return await rpc("/call-back", args) as DialResult;
}
export async function callCallback(args: { userId: string; agentSessionId: string; generation: number; callbackId: string }): Promise<CallbackDialResult> {
  return await rpc("/callback-call", args) as CallbackDialResult;
}
/** A few reads per number, and the worker's socket waits as long. */
export const PREVIEW_RPC_TIMEOUT_MS = 5000;
/** In the worker, where the outbound switches are. */
export async function previewCard(args: { userId: string; tenantId: string; claim: boolean; listId?: string | null;
  meta: { ip: string | null; userAgent: string | null } }): Promise<PreviewResponse> {
  return await rpc("/preview", args, PREVIEW_RPC_TIMEOUT_MS) as PreviewResponse;
}
export async function callLead(args: { userId: string; agentSessionId: string; generation: number; leadId: string; numberId: string }): Promise<LeadCallResult> {
  return await rpc("/lead-call", args) as LeadCallResult;
}
export async function powerAct(args: { userId: string; agentSessionId: string; generation: number } & PowerAction): Promise<PowerActionResult> {
  return await rpc("/power", args) as PowerActionResult;
}
export async function powerNext(args: { userId: string; agentSessionId: string; generation: number; dial?: boolean }): Promise<PowerNextResult> {
  // The step asks Fennec before it dials, so it gets the Preview read's wait.
  return await rpc("/power-next", args, PREVIEW_RPC_TIMEOUT_MS) as PowerNextResult;
}
export async function markCallbackDone(args: { userId: string; callbackId: string }): Promise<CallbackDoneResult> {
  return await rpc("/callback-done", args) as CallbackDoneResult;
}
export async function rescheduleCallbackCall(args: { userId: string; callbackId: string; dueAt: string; requested: boolean }): Promise<CallbackRescheduleResult> {
  return await rpc("/callback-reschedule", args) as CallbackRescheduleResult;
}
export async function reassignCallbacksCall(args: { byUserId: string; ids: string[]; to: { kind: "team" } | { kind: "user"; userId: string };
  ip: string | null; userAgent: string | null }): Promise<ReassignResult> {
  return await rpc("/callback-reassign", args) as ReassignResult;
}
export async function releaseAccept(args: { userId: string; agentSessionId: string; generation: number; interactionId: string; reason: "no-leg" | "line-down" }): Promise<ReleaseResult> {
  return await rpc("/release", args) as ReleaseResult;
}
export async function noteLine(args: { userId: string; agentSessionId: string; generation: number; up: boolean; reason: string | null }): Promise<LineResult> {
  return await rpc("/line", args) as LineResult;
}
export async function planMenuChoice(inboxId: bigint): Promise<MenuReply> {
  return await rpc("/menu", { inboxId: String(inboxId) }) as MenuReply;
}
export async function forceAgentOffline(args: { userId: string; byUserId: string; reason: string; ip: string | null; userAgent: string | null }): Promise<ForceOfflineResult> {
  return await rpc("/force-offline", args) as ForceOfflineResult;
}
export async function endDeactivatedSessions(args: { userId: string; byUserId: string }): Promise<{ ended: string[] }> {
  return await rpc("/end-deactivated", args) as { ended: string[] };
}
type Distribute<T> = T extends unknown ? Omit<T, "ip" | "userAgent"> : never;
export async function leadAction(args: Distribute<LeadAction> & { ip: string | null; userAgent: string | null }): Promise<AssignResult | PriorityResult | BackResult | AckResult> {
  return await rpc("/lead", args) as AssignResult | PriorityResult | BackResult | AckResult;
}
export async function superviseStart(args: { leadUserId: string; interactionId: string; mode: SupervisionMode; ip: string | null; userAgent: string | null }) {
  return await rpc("/supervise", args, DEVICE_TOKEN_RPC_TIMEOUT_MS) as Awaited<ReturnType<ReturnType<typeof superviseService>["start"]>>;
}
export async function superviseMode(args: { leadUserId: string; supervisionId: string; mode: SupervisionMode; ip: string | null; userAgent: string | null }): Promise<ModeResult> {
  return await rpc("/supervise-mode", args) as ModeResult;
}
export async function superviseEnd(args: { leadUserId: string; supervisionId: string; ip: string | null; userAgent: string | null }): Promise<EndResult> {
  return await rpc("/supervise-end", args) as EndResult;
}
/**
 * Only the engine's process applies the test seam, so its answer is the one used, kept 30 s. No answer is null, and
 * the caller falls back to its own reading, never more than the engine would say.
 */
let modesHeld: { until: number; modes: Record<SupervisionMode, SupervisionAvailability> | null } | null = null;
export async function superviseAvailability(): Promise<Record<SupervisionMode, SupervisionAvailability> | null> {
  if (modesHeld && performance.now() < modesHeld.until) return modesHeld.modes;
  let modes: Record<SupervisionMode, SupervisionAvailability> | null = null;
  try {
    const reply = await rpc("/supervise-availability", {}, 1000) as Record<string, unknown>;
    const known = (v: unknown): v is SupervisionAvailability => v === "yes" || v === "unproven" || v === "unsupported";
    if (known(reply.listen) && known(reply.whisper) && known(reply.barge)) modes = { listen: reply.listen, whisper: reply.whisper, barge: reply.barge };
  } catch { /* the engine is away: the caller's own reading */ }
  modesHeld = { until: performance.now() + (modes ? 30_000 : 5_000), modes };
  return modes;
}
export async function agentBack(args: { userId: string; agentSessionId: string; generation: number }): Promise<BackResult> {
  return await rpc("/back", args) as BackResult;
}
