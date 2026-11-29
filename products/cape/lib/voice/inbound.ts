import { request } from "node:http";
import { env } from "@/lib/config/env";
import type { PowerAction } from "@/lib/campaigns/power";
import type { PowerActionResult, PowerNextResult } from "@/lib/engine/power";
import type { InboundContext } from "@/lib/engine/inbound";
import type { AcceptResult, HangUpResult, LineResult, ReleaseResult, WrapUpResult } from "@/lib/engine/agent";
import type { AgentJoinReply, deviceTokenService, MenuReply, WorkerReply } from "@/lib/worker/service";
import type { WorklistResult } from "@/lib/engine/worklist";
import type { HoldResult } from "@/lib/engine/hold";
import type { DeclineResult, TransferResult, TransferTarget } from "@/lib/engine/transfer";
import type { ConsultActionResult, ConsultResult, ConsultTarget, LeaveResult } from "@/lib/engine/consult";
import type { PauseResult } from "@/lib/engine/recording-pause";
import type { ForceOfflineResult } from "@/lib/engine/agent-status";
import type { WrapUpAi } from "@/lib/ai/draft-types";
import type { DialResult } from "@/lib/engine/outbound";
import type { CallbackDialRefusal, CallbackDoneResult, ReassignResult } from "@/lib/engine/callbacks";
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

// G7a is a measured latency gate, not permission for an unbounded RPC. This
// hard refusal is below Twilio's ceiling; it never falls back to deciding here.
export const ENGINE_RPC_TIMEOUT_MS = 1500;
/** Telnyx slice 3: a device credential is minted through Telnyx's API (up to four round trips) and is not on a call path. */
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
/**
 * Why the engine refused, as the console's routes name it: full review m5, reconnecting to the phone system after a
 * takeover (its inventory), not down; review F5, idle because no phone provider is connected; driver parity, a line
 * with no join app to put agents on calls. Anything else is down.
 * The TCP and socket paths share it — the socket's (production's, F2) had dropped both to `engine_unavailable`.
 */
const NAMED_REFUSALS = new Set(["phone_system_reconnecting", "provider_unconfigured", "softphone_unconfigured", "agent_connection_unsafe"]);
function engineRefusal(status: number | undefined, body: string): string {
  if (status !== 503) return "engine_unavailable";
  try { const said = (JSON.parse(body) as { error?: unknown }).error; return typeof said === "string" && NAMED_REFUSALS.has(said) ? said : "engine_unavailable"; }
  catch { return "engine_unavailable"; }
}
/** Review F2 I1: in compose, app and engine are separate containers sharing a volume, not a loopback; the engine
 * listens on a Unix socket there (`CAPE_ENGINE_SOCKET`, mode 0600, Cape's uid). Same bound, same refusals. */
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

/** Stage 11 P1d: the engine's commit and whether its dispatch is open, for `/api/healthz/deploy`. */
export async function engineHealth(): Promise<{ version: string | null; dispatchOpen: boolean; executorEpoch: number; provider?: "unconfigured" }> {
  return await rpc("/health", {}) as { version: string | null; dispatchOpen: boolean; executorEpoch: number; provider?: "unconfigured" };
}

/** The route is only a relay. A timed-out committed decision is found/refused
 * on the next call; it is never reminted in this process (OB-8 / XP-13). */
export async function planInboundCall(ctx: InboundContext): Promise<WorkerReply> {
  return await rpc("/plan", { inboxId: String(ctx.inboxId) }) as WorkerReply;
}
export async function reportInboundDelivery(submissionId: string): Promise<void> {
  await rpc("/delivered", { submissionId });
}

/** OR-2 relays. Same rule as `/plan`: the route never decides. */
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
/** Stage 5c relays: consult a colleague, its Hand over / Three-way / Back to caller, and Leave call. The route never decides. */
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
/** Stage 5d relay: Pause recording / Resume recording (a sensitive-details pause). The route never decides. */
export async function recordingPauseAction(args: { userId: string; agentSessionId: string; generation: number; interactionId: string;
  action: "pause" | "resume" }): Promise<PauseResult> {
  return await rpc("/recording", args) as PauseResult;
}
/**
 * 0081: the engine's own outbound switches (`CAPE_OUTBOUND`, the line's evidence, D9's install switch) for Settings → Calling
 * and Setup, or null when the engine isn't answering — a screen then says it can't tell, never guesses.
 */
export async function outboundServer(): Promise<OutboundServer | null> {
  try { return await rpc("/outbound-status", {}) as OutboundServer; }
  catch (error) {
    return error instanceof Error && error.message === "provider_unconfigured" ? { on: false, placesOutbound: false, ownB2bSales: false, providerUnconfigured: true } : null;
  }
}
/** Plan 03 P1: the dial pad's call. Same rule as `/plan`: the route never decides. */
export async function dialCall(args: { userId: string; agentSessionId: string; generation: number; to: string; fromNumberId?: string | null;
  purpose: "reply" | "service" | "sales"; source: "dialpad" | "worklist" | "callback" | "list" | "fennec"; sourceRef?: string | null }): Promise<DialResult> {
  return await rpc("/dial", args) as DialResult;
}
/** Plan 03 P2: a worklist item's Call back — claim and dial, one engine decision. Same rule as `/plan`: the route never decides. */
export async function callBackCall(args: { userId: string; agentSessionId: string; generation: number; itemId: string; fromNumberId?: string | null }): Promise<DialResult> {
  return await rpc("/call-back", args) as DialResult;
}
/** Plan 03 P5 relays: a callback's Call now and Mark done, and a lead's bulk reassign. The route never decides. */
export async function callCallback(args: { userId: string; agentSessionId: string; generation: number; callbackId: string }): Promise<CallbackDialResult> {
  return await rpc("/callback-call", args) as CallbackDialResult;
}
/** REVIEW-2 m7: the Preview card's read waits this long — a few reads per number — and the worker's socket as long. */
export const PREVIEW_RPC_TIMEOUT_MS = 5000;
/** The Preview card's read, in the worker (where the outbound switches are). */
export async function previewCard(args: { userId: string; tenantId: string; claim: boolean; listId?: string | null;
  meta: { ip: string | null; userAgent: string | null } }): Promise<PreviewResponse> {
  return await rpc("/preview", args, PREVIEW_RPC_TIMEOUT_MS) as PreviewResponse;
}
/** Plan 03 P6: Call on the Preview card. The route never decides. */
export async function callLead(args: { userId: string; agentSessionId: string; generation: number; leadId: string; numberId: string }): Promise<LeadCallResult> {
  return await rpc("/lead-call", args) as LeadCallResult;
}
/** Plan 07 P3: a power run's Start / Pause / Resume / Stop, and its next call. The route never decides. */
export async function powerAct(args: { userId: string; agentSessionId: string; generation: number } & PowerAction): Promise<PowerActionResult> {
  return await rpc("/power", args) as PowerActionResult;
}
export async function powerNext(args: { userId: string; agentSessionId: string; generation: number; dial?: boolean }): Promise<PowerNextResult> {
  // Review F4 C1: the step asks Fennec before it dials (outside its decisions): the Preview read's wait, not the 1.5 s cut.
  return await rpc("/power-next", args, PREVIEW_RPC_TIMEOUT_MS) as PowerNextResult;
}
export async function markCallbackDone(args: { userId: string; callbackId: string }): Promise<CallbackDoneResult> {
  return await rpc("/callback-done", args) as CallbackDoneResult;
}
export async function reassignCallbacksCall(args: { byUserId: string; ids: string[]; to: { kind: "team" } | { kind: "user"; userId: string };
  ip: string | null; userAgent: string | null }): Promise<ReassignResult> {
  return await rpc("/callback-reassign", args) as ReassignResult;
}
/** EC console watchdog relays. Same rule as `/plan`: the route never decides. */
export async function releaseAccept(args: { userId: string; agentSessionId: string; generation: number; interactionId: string; reason: "no-leg" | "line-down" }): Promise<ReleaseResult> {
  return await rpc("/release", args) as ReleaseResult;
}
export async function noteLine(args: { userId: string; agentSessionId: string; generation: number; up: boolean; reason: string | null }): Promise<LineResult> {
  return await rpc("/line", args) as LineResult;
}
/** 0013: the menu's choice. Same rule as `/plan`: the route never decides. */
export async function planMenuChoice(inboxId: bigint): Promise<MenuReply> {
  return await rpc("/menu", { inboxId: String(inboxId) }) as MenuReply;
}
/** M1 slice 4a relays. Same rule as `/plan`: the route never decides. */
export async function forceAgentOffline(args: { userId: string; byUserId: string; reason: string; ip: string | null; userAgent: string | null }): Promise<ForceOfflineResult> {
  return await rpc("/force-offline", args) as ForceOfflineResult;
}
export async function endDeactivatedSessions(args: { userId: string; byUserId: string }): Promise<{ ended: string[] }> {
  return await rpc("/end-deactivated", args) as { ended: string[] };
}
/** Plan 04 Phase 1 relays: the lead's queue control and alerts, and the agent's "I'm back". The route never decides. */
type Distribute<T> = T extends unknown ? Omit<T, "ip" | "userAgent"> : never;
export async function leadAction(args: Distribute<LeadAction> & { ip: string | null; userAgent: string | null }): Promise<AssignResult | PriorityResult | BackResult | AckResult> {
  return await rpc("/lead", args) as AssignResult | PriorityResult | BackResult | AckResult;
}
/** Stage 5e relays: a lead's Listen / Whisper / Barge (the start mints her browser credential: the device-token timeout),
 * its mode keys, and Stop listening. The route never decides. */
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
 * Stage 5e: the line's modes as the ENGINE sees them, for Team's keys and the strip. Only its process applies the
 * harness's seam — the web runs as production, where the seam is refused (5d review I4's rule). The board reads every
 * 5 s and the strip every second, so an answer is kept 30 s; no answer is null, asked again after 5 s, and the caller
 * falls back to its own reading (evidence only: never more than the engine would say).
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
