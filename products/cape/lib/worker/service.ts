import { and, eq } from "drizzle-orm";
import { nextPowerCall, powerAction } from "@/lib/engine/power";
import { endDeactivatedSessions, forceOffline } from "@/lib/engine/agent-status";
import { acknowledgeAlert, assignWaiting, clearAway, pullWaiting, setPriority } from "@/lib/engine/assign";
import { db } from "@/lib/db/client";
import { observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { agentSessions } from "@/lib/db/schema/scope";
import { abandonUnsentJoin, acceptOffer, claimSession, hangUp, noteLine, planAgentJoin, releaseAccept, skipWrapUp, wrapUp } from "@/lib/engine/agent";
import { planInboundCall } from "@/lib/engine/inbound";
import { planMenuChoice } from "@/lib/engine/menu";
import { callBack, changeWorklistItem, type WorklistAction } from "@/lib/engine/worklist";
import { closeCallback, dialCallback, reassignCallbacks, rescheduleCallback } from "@/lib/engine/callbacks";
import { dialLead } from "@/lib/engine/leads";
import { holdCall } from "@/lib/engine/hold";
import { pauseRecording, recordingPauseAvailability, resumeRecording } from "@/lib/engine/recording-pause";
import { dialDecision, placesOutbound } from "@/lib/engine/outbound";
import { declineOffer, transferCall } from "@/lib/engine/transfer";
import { cancelConsult, completeConsult, conferenceConsult, consultAvailability, consultCall, externalConsultAvailability, leaveCall, takeCaller } from "@/lib/engine/consult";
import { abandonSupervision, endSupervision, setSupervisionMode, startSupervision, supervisionModes } from "@/lib/engine/supervise";
import type { EngineLease } from "@/lib/engine/lease";
import { driverConfig, getDriver, renderer } from "@/lib/driver";
import type { DeviceCredential, DeviceCredentials } from "@/lib/driver/types";
import type { ExecutorLease } from "@/lib/executor/lease";
import { prepareSubmission } from "@/lib/executor/submissions";
import { preview } from "@/lib/lists/preview";
import { attributeInboundNumber } from "@/lib/routing/attribution";

/**
 * A receipt from any other driver's route is refused here, before a reader of the wrong driver can interpret its
 * bytes.
 */
function instanceDriverReceipt(driver: string): void {
  if (driver !== driverConfig().id) throw new Error("receipt_driver_not_instance_driver");
}

export interface WorkerConfig { baseUrl: string; region?: string | null; accountSid: string; planSecret: string;
  maxWait?: { seconds: number; source: "default" | "test-only-override" } }
export function decisionService(engine: EngineLease, executor: ExecutorLease, config: WorkerConfig) {
  return async (inboxId: bigint) => {
    const [receipt] = await db.select().from(observationInbox).where(eq(observationInbox.id, inboxId));
    if (!receipt || receipt.signatureVerified !== "yes" || receipt.eventType !== "instruction-request:incoming") throw new Error("verified_instruction_receipt_required");
    const [raw] = await db.select().from(rawPayloads).where(eq(rawPayloads.id, receipt.rawPayloadRef));
    if (!raw?.body || raw.erasedAt || typeof raw.body.bytes !== "string") throw new Error("instruction_evidence_missing");
    instanceDriverReceipt(raw.driver);
    const call = getDriver().instruction.inbound(Buffer.from(raw.body.bytes, "base64").toString("utf8"), config.accountSid);
    const attribution = await attributeInboundNumber(call.to);
    if (attribution.state !== "attributed") throw new Error("unattributed");
    // Only the receipt reference crosses RPC. Scope/configuration cannot be
    // replaced by request JSON; the worker resolves them from its own stores.
    const result = await planInboundCall(engine, { inboxId, accountSid: config.accountSid, callSid: call.callId,
      attribution, baseUrl: config.baseUrl, region: config.region, from: call.from,
      maxWait: config.maxWait }, config.planSecret);
    if (result.status === "refused") return result;
    const render = renderer();
    const submission = await prepareSubmission(engine, executor, result.commandId,
      result.status === "voicemail" ? render.voicemail(result.plan) : result.status === "menu" ? render.menu(result.plan) : render.inbound(result.plan));
    return { ...result, ...submission };
  };
}
export type WorkerReply = Awaited<ReturnType<ReturnType<typeof decisionService>>>;

export function menuService(engine: EngineLease, executor: ExecutorLease, config: WorkerConfig) {
  return async (inboxId: bigint) => {
    const [receipt] = await db.select().from(observationInbox).where(eq(observationInbox.id, inboxId));
    if (!receipt || receipt.signatureVerified !== "yes" || receipt.eventType !== "instruction-request:menu") throw new Error("verified_instruction_receipt_required");
    const [raw] = await db.select().from(rawPayloads).where(eq(rawPayloads.id, receipt.rawPayloadRef));
    if (!raw?.body || raw.erasedAt || typeof raw.body.bytes !== "string") throw new Error("instruction_evidence_missing");
    instanceDriverReceipt(raw.driver);
    const call = getDriver().instruction.menu(Buffer.from(raw.body.bytes, "base64").toString("utf8"), config.accountSid);
    const result = await planMenuChoice(engine, { inboxId, accountSid: config.accountSid, callSid: call.callId,
      digits: call.digits, baseUrl: config.baseUrl, region: config.region, maxWait: config.maxWait }, config.planSecret);
    if (result.status === "refused") return result;
    const render = renderer();
    const submission = await prepareSubmission(engine, executor, result.commandId,
      result.status === "voicemail" ? render.voicemail(result.plan) : render.inbound(result.plan));
    return { ...result, ...submission };
  };
}
export type MenuReply = Awaited<ReturnType<ReturnType<typeof menuService>>>;

/**
 * Only the receipt reference crosses RPC; identity and the token hash are read back from the verified, redacted
 * receipt.
 */
export function agentJoinService(engine: EngineLease, executor: ExecutorLease, config: WorkerConfig & { twimlAppSid: string | null }) {
  return async (inboxId: bigint) => {
    const [receipt] = await db.select().from(observationInbox).where(eq(observationInbox.id, inboxId));
    if (!receipt || receipt.signatureVerified !== "yes" || receipt.eventType !== "instruction-request:agent-join") throw new Error("verified_instruction_receipt_required");
    const [raw] = await db.select().from(rawPayloads).where(eq(rawPayloads.id, receipt.rawPayloadRef));
    if (!raw?.body || raw.erasedAt || typeof raw.body.bytes !== "string" || typeof raw.body.tokenHash !== "string") throw new Error("instruction_evidence_missing");
    instanceDriverReceipt(raw.driver);
    const call = getDriver().instruction.agentJoin(Buffer.from(raw.body.bytes, "base64").toString("utf8"), config.accountSid, config.twimlAppSid);
    // Telnyx asserts no device identity (null): the token alone names the session.
    const result = await planAgentJoin(engine, { inboxId, accountSid: config.accountSid, callSid: call.callId,
      identity: call.identity, tokenHash: raw.body.tokenHash, baseUrl: config.baseUrl, region: config.region });
    if (result.status === "refused") return result;
    let submission: Awaited<ReturnType<typeof prepareSubmission>>;
    const doc = result.document === "supervisor" ? renderer().supervisor(result.plan) : renderer().agent(result.plan);
    try { submission = await prepareSubmission(engine, executor, result.commandId, doc); }
    catch (error) {
      await abandonUnsentJoin(engine, result.commandId, error instanceof Error ? error.message : "dispatch_refused");
      throw error;
    }
    return { ...result, ...submission };
  };
}
export type AgentJoinReply = Awaited<ReturnType<ReturnType<typeof agentJoinService>>>;

export function claimService(engine: EngineLease) {
  return (args: { userId: string; userAgent: string | null; resume?: boolean }) => claimSession(engine, args.userId, args.userAgent, args.resume === true);
}
export function acceptService(engine: EngineLease) {
  return (args: { userId: string; agentSessionId: string; generation: number; interactionId: string }) => acceptOffer(engine, args);
}
export function releaseService(engine: EngineLease) {
  return (args: Parameters<typeof releaseAccept>[1]) => releaseAccept(engine, args);
}
export function lineService(engine: EngineLease) {
  return (args: Parameters<typeof noteLine>[1]) => noteLine(engine, args);
}
export function wrapUpService(engine: EngineLease) {
  return (args: Parameters<typeof wrapUp>[1]) => wrapUp(engine, args);
}
export function skipWrapUpService(engine: EngineLease) {
  return (args: Parameters<typeof skipWrapUp>[1]) => skipWrapUp(engine, args);
}
export function worklistService(engine: EngineLease) {
  return (args: { userId: string; itemId: string; action: WorklistAction; note?: string | null }) => changeWorklistItem(engine, args);
}
export function hangUpService(engine: EngineLease) {
  return (args: { userId: string; agentSessionId: string; generation: number; interactionId: string }) => hangUp(engine, args);
}

export function dialService(engine: EngineLease) {
  return (args: Parameters<typeof dialDecision>[1] | Parameters<typeof callBack>[1]) => "itemId" in args ? callBack(engine, args) : dialDecision(engine, args);
}

export function leadCallService(engine: EngineLease) {
  return (args: Parameters<typeof dialLead>[1]) => dialLead(engine, args);
}

/**
 * Read in the worker, the one process that holds the outbound switches, so the card judges a number exactly as the
 * dial will.
 */
export function previewService() {
  return (args: Parameters<typeof preview>[0]) => preview(args);
}

export function powerService(engine: EngineLease) {
  return {
    act: (args: Parameters<typeof powerAction>[1]) => powerAction(engine, args),
    next: (args: Parameters<typeof nextPowerCall>[1]) => nextPowerCall(engine, args),
  };
}

export function callbackService(engine: EngineLease) {
  return {
    call: (args: Parameters<typeof dialCallback>[1]) => dialCallback(engine, args),
    done: (args: Parameters<typeof closeCallback>[1]) => closeCallback(engine, args),
    reschedule: (args: Parameters<typeof rescheduleCallback>[1]) => rescheduleCallback(engine, args),
    reassign: (args: Parameters<typeof reassignCallbacks>[1]) => reassignCallbacks(engine, args),
  };
}

export function holdService(engine: EngineLease) {
  return (args: Parameters<typeof holdCall>[1]) => holdCall(engine, args);
}

export function recordingPauseService(engine: EngineLease) {
  return (args: Parameters<typeof pauseRecording>[1] & { action: "pause" | "resume" }) => {
    const { action, ...rest } = args;
    return action === "pause" ? pauseRecording(engine, rest) : resumeRecording(engine, rest);
  };
}

export function transferService(engine: EngineLease) {
  return (args: Parameters<typeof transferCall>[1]) => transferCall(engine, args);
}
export function declineService(engine: EngineLease) {
  return (args: Parameters<typeof declineOffer>[1]) => declineOffer(engine, args);
}

export function consultService(engine: EngineLease) {
  return {
    ask: (args: Parameters<typeof consultCall>[1]) => consultCall(engine, args),
    act: (args: Parameters<typeof completeConsult>[1] & { action: "complete" | "conference" | "cancel" | "take" }) => {
      const { action, ...rest } = args;
      return action === "complete" ? completeConsult(engine, rest) : action === "conference" ? conferenceConsult(engine, rest)
        : action === "take" ? takeCaller(engine, rest) : cancelConsult(engine, rest);
    },
    leave: (args: Parameters<typeof leaveCall>[1]) => leaveCall(engine, args),
  };
}

export function superviseService(engine: EngineLease, credentials: DeviceCredentials | null) {
  return {
    start: async (args: Parameters<typeof startSupervision>[1]) => {
      const result = await startSupervision(engine, args);
      if (result.status !== "started") return result;
      if (!credentials?.canMint("monitor")) {
        await abandonSupervision(engine, result.supervisionId, "no monitor credential on this instance");
        return { status: "refused", reason: "mode_unsupported" } as const;
      }
      try {
        const credential: DeviceCredential = await credentials.mint({ agentSessionId: result.monitorSessionId, purpose: "monitor" });
        return { ...result, credential };
      } catch (error) {
        await abandonSupervision(engine, result.supervisionId, `credential mint failed: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`);
        throw error;
      }
    },
    mode: (args: Parameters<typeof setSupervisionMode>[1]) => setSupervisionMode(engine, args),
    end: (args: Parameters<typeof endSupervision>[1]) => endSupervision(engine, args),
    /** The line's modes as this process sees them: only this process applies the harness's test seam. */
    availability: () => supervisionModes(),
  };
}

/**
 * The token service. The driver mints (its credential, its grant); this checks the purpose is available and the
 * session is the caller's live one.
 */
export function deviceTokenService(credentials: DeviceCredentials) {
  return async (args: { userId: string; agentSessionId: string; generation: number; purpose?: "call" | "preflight" }) => {
    const purpose = args.purpose === "preflight" ? "preflight" : "call";
    if (!credentials.canMint(purpose)) return { status: "refused", reason: "preflight_unavailable" } as const;
    const [session] = await db.select().from(agentSessions).where(and(eq(agentSessions.id, args.agentSessionId),
      eq(agentSessions.userId, args.userId), eq(agentSessions.state, "active"), eq(agentSessions.generation, args.generation)));
    if (!session) return { status: "refused", reason: "stale_session" } as const;
    const credential: DeviceCredential = await credentials.mint({ agentSessionId: session.id, purpose });
    // The console offers no Hold where the driver cannot hold, and no Consult where a held caller is not proven cut off
    // from the room.
    const consult = consultAvailability();
    const consultExternal = externalConsultAvailability();
    // Only this process knows its test seam, so the line's capability rides the token.
    const recordingPause = recordingPauseAvailability();
    return { status: "issued", ...credential, places: placesOutbound(), ...(getDriver().holdsMembers ? {} : { holds: false as const }),
      ...(consult === "yes" ? {} : { consult }), ...(consultExternal === "yes" ? {} : { consultExternal }),
      ...(recordingPause === "yes" ? {} : { recordingPause }) } as const;
  };
}

export function agentStatusService(engine: EngineLease) {
  return {
    forceOffline: (args: Parameters<typeof forceOffline>[1]) => forceOffline(engine, args),
    endDeactivated: (args: Parameters<typeof endDeactivatedSessions>[1]) => endDeactivatedSessions(engine, args),
  };
}

export type LeadAction =
  | { action: "assign"; visitId: string; userId: string; byUserId: string; ip: string | null; userAgent: string | null }
  | { action: "pull"; visitId: string; byUserId: string; ip: string | null; userAgent: string | null }
  | { action: "priority"; visitId: string; priority: number; byUserId: string; ip: string | null; userAgent: string | null }
  | { action: "reset-away"; userId: string; byUserId: string; ip: string | null; userAgent: string | null }
  | { action: "ack"; eventId: string; byUserId: string; ip: string | null; userAgent: string | null };
export function leadService(engine: EngineLease) {
  return {
    lead: (args: LeadAction) => {
      const meta = { ip: args.ip, userAgent: args.userAgent };
      if (args.action === "assign") return assignWaiting(engine, { visitId: args.visitId, userId: args.userId, byUserId: args.byUserId, ...meta });
      if (args.action === "pull") return pullWaiting(engine, { visitId: args.visitId, byUserId: args.byUserId, ...meta });
      if (args.action === "priority") return setPriority(engine, { visitId: args.visitId, priority: args.priority, byUserId: args.byUserId, ...meta });
      if (args.action === "reset-away") return clearAway(engine, { by: "lead", userId: args.userId, byUserId: args.byUserId, ...meta });
      return acknowledgeAlert(engine, { eventId: args.eventId, byUserId: args.byUserId, ...meta });
    },
    back: (args: { userId: string; agentSessionId: string; generation: number }) => clearAway(engine, { by: "agent", ...args }),
  };
}
