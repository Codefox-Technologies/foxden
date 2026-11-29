import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { chmod, unlink } from "node:fs/promises";
import { env } from "@/lib/config/env";
import { z } from "zod/v3";
import { constantTimeEquals } from "@/lib/constant-time";
import { markPossiblyDelivered } from "@/lib/executor/submissions";
import type { ExecutorGate } from "@/lib/executor/lease";
import { wrapUpAi } from "@/lib/ai/draft-types";
import type { acceptService, agentJoinService, agentStatusService, callbackService, claimService, consultService, decisionService, deviceTokenService, dialService, hangUpService, holdService, leadCallService, leadService, lineService, releaseService, transferService, declineService, menuService, worklistService, wrapUpService } from "./service";
import type { previewService, recordingPauseService } from "./service";
import type { superviseService } from "./service";
import type { powerService } from "./service";
import { OUTCOME_CODE_PATTERN } from "@/lib/campaigns/types";
import type { CountryPermission } from "@/lib/outbound/provider-countries";
import { DEVICE_TOKEN_RPC_TIMEOUT_MS, PREVIEW_RPC_TIMEOUT_MS } from "@/lib/voice/inbound";

/** G7a: a decision RPC that has said nothing for this long is cut. */
const RPC_IDLE_MS = 2000;

/** Why a device token was not issued, for the engine log: an error's name and
 * message, and a provider API error's path with ids elided — never a token or key. */
function mintFailure(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const path = (error as { path?: unknown }).path;
  return `${error.name}: ${error.message}${typeof path === "string" ? ` on ${path.replace(/\/[0-9a-f-]{20,}/gi, "/:id")}` : ""}`.slice(0, 200);
}

/** Thin, authenticated loopback (or Unix socket) relay; no policy or decision logic lives here. */
export async function listenForDecisions(args: {
  port: number; secret: string | undefined; gate: ExecutorGate;
  /** Review F2 I1: a Unix socket path to listen on instead of 127.0.0.1:port (default: `CAPE_ENGINE_SOCKET`). */
  socket?: string;
  /** Stage 11 P1d: the commit this engine runs (`GIT_SHA`), for `/health` — what `/api/healthz/deploy` compares. */
  version?: string | null;
  /** Review F2 I7 (a): an engine started with no phone account (`lib/engine/unconfigured.ts`): `/health` says so. */
  providerUnconfigured?: boolean;
  /**
   * Driver parity: a line with no join app (Twilio: TWILIO_TWIML_APP_SID unset) serves inbound but no agent
   * leg, so none of the console's services below is given. Every console request it cannot serve is then refused by name,
   * `softphone_unconfigured` (503) — not a bare 404 the console read as "Cape isn't answering", for ever.
   */
  softphoneUnconfigured?: boolean;
  plan: ReturnType<typeof decisionService>;
  /** The agent leg (OR-2). Optional so a worker without a TwiML App still serves inbound. */
  agentJoin?: ReturnType<typeof agentJoinService>;
  accept?: ReturnType<typeof acceptService>;
  claim?: ReturnType<typeof claimService>;
  hangUp?: ReturnType<typeof hangUpService>;
  wrapUp?: ReturnType<typeof wrapUpService>;
  deviceToken?: ReturnType<typeof deviceTokenService>;
  worklist?: ReturnType<typeof worklistService>;
  hold?: ReturnType<typeof holdService>;
  transfer?: ReturnType<typeof transferService>;
  decline?: ReturnType<typeof declineService>;
  /** Stage 5c: consult a colleague, its three keys, and Leave call. */
  consult?: ReturnType<typeof consultService>;
  /** Stage 5d: Pause recording / Resume recording. */
  recordingPause?: ReturnType<typeof recordingPauseService>;
  /** EC console watchdog. */
  release?: ReturnType<typeof releaseService>;
  line?: ReturnType<typeof lineService>;
  /** Plan 03 P1: an outbound call from the dial pad. */
  dial?: ReturnType<typeof dialService>;
  menu?: ReturnType<typeof menuService>;
  /** M1 slice 4a: forced offline (lead) and deactivation (admin). */
  agentStatus?: ReturnType<typeof agentStatusService>;
  /** Plan 04 Phase 1: the lead's queue control and alerts, and the agent's "I'm back". */
  lead?: ReturnType<typeof leadService>;
  /** Plan 03 P5: a callback's Call now and Mark done, and a lead's bulk reassign. */
  callbacks?: ReturnType<typeof callbackService>;
  /** Plan 03 P6: Call on the Preview card. */
  leadCall?: ReturnType<typeof leadCallService>;
  /** The Preview card's read (its lead and each number's verdict), where the outbound switches are. */
  preview?: ReturnType<typeof previewService>;
  /** Stage 5e: a lead's Listen / Whisper / Barge, its mode keys and Stop listening. */
  supervise?: ReturnType<typeof superviseService>;
  /** Plan 07 P3: a power run's Start / Pause / Resume / Stop, and its next call. */
  power?: ReturnType<typeof powerService>;
  /** 0081: the engine's own outbound switches (`CAPE_OUTBOUND`, the line's evidence, D9's install switch), for Settings →
   * Calling and Setup — the true state, not the web process's reading of its own environment. */
  outboundStatus?: () => { on: boolean; placesOutbound: boolean; ownB2bSales: boolean; countries?: Record<string, CountryPermission> };
}): Promise<Server> {
  if (!args.secret) throw new Error("engine_rpc_secret_missing");
  const secret = args.secret;
  const socket = args.socket ?? env().CAPE_ENGINE_SOCKET;
  // The console's call-scoped requests: the route authenticated the user, the
  // worker re-reads the session and refuses anything not current for THAT user.
  const agentCall = { userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), agentSessionId: z.string().regex(/^ses_[A-Za-z0-9]{16}$/),
    generation: z.number().int().positive(), interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/) };
  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    // On a Unix socket the file's mode (0600, Cape's uid) is the transport boundary that loopback is on TCP.
    if ((!socket && req.socket.remoteAddress !== "127.0.0.1") || !constantTimeEquals(req.headers.authorization ?? "", `Bearer ${secret}`)) {
      res.writeHead(403).end(); return;
    }
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    // Flake: a Telnyx mint is several API round trips, plus a sweep of
    // expired credentials when it creates one (~0.12 s per credential). The
    // relay waits DEVICE_TOKEN_RPC_TIMEOUT_MS for it; the socket must wait as
    // long, or the 2 s cut answers the console 503 for a mint that succeeded.
    // Stage 5e: a supervision's start mints the lead's browser credential too.
    const deviceToken = req.url === "/device-token" || req.url === "/supervise", started = performance.now();
    // REVIEW-2 m7: the Preview card's read (an admission read per number) gets the 5 s its relay waits, not the 2 s cut.
    // Review F4 C1: a power step asks Fennec about up to `FENNEC_ROUNDS` leads (800 ms each at most) between its decisions.
    const previewRead = req.url === "/preview" || req.url === "/power-next";
    if (deviceToken) req.socket.setTimeout(DEVICE_TOKEN_RPC_TIMEOUT_MS);
    else if (previewRead) req.socket.setTimeout(PREVIEW_RPC_TIMEOUT_MS);
    try {
      const handle = async () => {
        let bytes = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 4096) throw new Error("rpc_body_too_large");
          chunks.push(Buffer.from(chunk));
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        let reply: unknown;
        if (req.url === "/health") {
          // Stage 11 P1d: the deploy health gate's question — which commit, and is dispatch open (FX-7 recovery done)?
          z.object({}).strict().parse(body);
          // Review F2 I2: and which executor lease is this engine's, so the gate can read how long it has been up and
          // whether its tick still renews it — from the database, which a dead engine cannot answer for.
          reply = { version: args.version ?? null, dispatchOpen: args.gate.dispatchOpen, executorEpoch: args.gate.owner.executorEpoch,
            ...(args.providerUnconfigured ? { provider: "unconfigured" } : {}) };
        } else if (req.url === "/outbound-status") {
          z.object({}).strict().parse(body);
          // An engine idle for want of a phone provider places nothing, whatever its environment says.
          reply = args.outboundStatus ? args.outboundStatus() : { on: false, placesOutbound: false, ownB2bSales: false, providerUnconfigured: true };
        } else if (req.url === "/plan") {
          const input = z.object({ inboxId: z.string().regex(/^[1-9]\d{0,18}$/) }).strict().parse(body);
          reply = await args.plan(BigInt(input.inboxId));
        } else if (req.url === "/menu" && args.menu) {
          const input = z.object({ inboxId: z.string().regex(/^[1-9]\d{0,18}$/) }).strict().parse(body);
          reply = await args.menu(BigInt(input.inboxId));
        } else if (req.url === "/agent-join" && args.agentJoin) {
          const input = z.object({ inboxId: z.string().regex(/^[1-9]\d{0,18}$/) }).strict().parse(body);
          reply = await args.agentJoin(BigInt(input.inboxId));
        } else if (req.url === "/session" && args.claim) {
          const input = z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), userAgent: z.string().max(256).nullable(),
            resume: z.boolean().optional() }).strict().parse(body);
          reply = await args.claim(input);
        } else if ((req.url === "/accept" && args.accept) || (req.url === "/device-token" && args.deviceToken)) {
          // The route authenticated the user; the worker re-reads the session
          // and refuses anything not current for THAT user.
          const agent = { userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), agentSessionId: z.string().regex(/^ses_[A-Za-z0-9]{16}$/),
            generation: z.number().int().positive() };
          if (req.url === "/accept") {
            const input = z.object({ ...agent, interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/) }).strict().parse(body);
            reply = await args.accept!(input);
          } else reply = await args.deviceToken!(z.object({ ...agent, purpose: z.enum(["call", "preflight"]).optional() }).strict().parse(body));
        } else if (req.url === "/wrapup" && args.wrapUp) {
          reply = await args.wrapUp(z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), agentSessionId: z.string().regex(/^ses_[A-Za-z0-9]{16}$/),
            generation: z.number().int().positive(), interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), outcome: z.string().regex(OUTCOME_CODE_PATTERN),
            note: z.string().max(500).nullable(), markDone: z.boolean().optional(),
            callback: z.object({ dueAt: z.string().datetime({ offset: true }), owner: z.enum(["me", "team"]), requested: z.boolean() }).strict().optional(),
            ai: wrapUpAi.optional(), outcomeSetId: z.string().min(1).max(64).optional(), outcomeSetVersion: z.number().int().min(1).optional(),
            optOut: z.boolean().optional() }).strict().parse(body)); // review F4 M4
        } else if (req.url === "/hangup" && args.hangUp) {
          reply = await args.hangUp(z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), agentSessionId: z.string().regex(/^ses_[A-Za-z0-9]{16}$/),
            generation: z.number().int().positive(), interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/) }).strict().parse(body));
        } else if (req.url === "/hold" && args.hold) {
          reply = await args.hold(z.object({ ...agentCall, hold: z.boolean() }).strict().parse(body));
        } else if (req.url === "/transfer" && args.transfer) {
          reply = await args.transfer(z.object({ ...agentCall, note: z.string().max(280).nullable(),
            target: z.discriminatedUnion("kind", [z.object({ kind: z.literal("agent"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict(),
              z.object({ kind: z.literal("queue"), queueId: z.string().regex(/^que_[A-Za-z0-9]{16}$/) }).strict(),
              z.object({ kind: z.literal("external"), destinationId: z.string().regex(/^xtd_[A-Za-z0-9]{16}$/) }).strict()]) }).strict().parse(body));
        } else if (req.url === "/consult" && args.consult) {
          reply = await args.consult.ask(z.object({ ...agentCall, note: z.string().max(280).nullable(),
            target: z.discriminatedUnion("kind", [z.object({ kind: z.literal("agent"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict(),
              z.object({ kind: z.literal("external"), destinationId: z.string().regex(/^xtd_[A-Za-z0-9]{16}$/) }).strict()]) }).strict().parse(body));
        } else if (req.url === "/consult-action" && args.consult) {
          reply = await args.consult.act(z.object({ userId: agentCall.userId, agentSessionId: agentCall.agentSessionId, generation: agentCall.generation,
            consultId: z.string().regex(/^csl_[A-Za-z0-9]{16}$/), action: z.enum(["complete", "conference", "cancel", "take"]) }).strict().parse(body));
        } else if (req.url === "/leave" && args.consult) {
          reply = await args.consult.leave(z.object(agentCall).strict().parse(body));
        } else if (req.url === "/recording" && args.recordingPause) {
          reply = await args.recordingPause(z.object({ ...agentCall, action: z.enum(["pause", "resume"]) }).strict().parse(body));
        } else if (req.url === "/decline" && args.decline) {
          reply = await args.decline(z.object(agentCall).strict().parse(body));
        } else if (req.url === "/release" && args.release) {
          reply = await args.release(z.object({ ...agentCall, reason: z.enum(["no-leg", "line-down"]) }).strict().parse(body));
        } else if (req.url === "/line" && args.line) {
          reply = await args.line(z.object({ userId: agentCall.userId, agentSessionId: agentCall.agentSessionId, generation: agentCall.generation,
            up: z.boolean(), reason: z.string().max(200).nullable() }).strict().parse(body));
        } else if (req.url === "/dial" && args.dial) {
          reply = await args.dial(z.object({ userId: agentCall.userId, agentSessionId: agentCall.agentSessionId, generation: agentCall.generation,
            to: z.string().min(1).max(40), fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).nullable().optional(),
            purpose: z.enum(["reply", "service", "sales"]), source: z.enum(["dialpad", "worklist", "callback", "list", "fennec"]),
            // Stage 9: a `fennec` dial's ref is the Fennec contact id (up to 120); the others' are Cape's own ids.
            sourceRef: z.string().max(120).nullable().optional() }).strict().parse(body));
        } else if (req.url === "/call-back" && args.dial) {
          reply = await args.dial(z.object({ userId: agentCall.userId, agentSessionId: agentCall.agentSessionId, generation: agentCall.generation,
            itemId: z.string().regex(/^wli_[A-Za-z0-9]{16}$/), fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).nullable().optional() }).strict().parse(body));
        } else if (req.url === "/callback-call" && args.callbacks) {
          reply = await args.callbacks.call(z.object({ userId: agentCall.userId, agentSessionId: agentCall.agentSessionId, generation: agentCall.generation,
            callbackId: z.string().regex(/^cbk_[A-Za-z0-9]{16}$/) }).strict().parse(body));
        } else if (req.url === "/preview" && args.preview) {
          reply = await args.preview(z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), tenantId: z.string().min(1).max(64), claim: z.boolean(),
            listId: z.string().regex(/^lst_[A-Za-z0-9]{16}$/).nullable().optional(),
            meta: z.object({ ip: z.string().max(64).nullable(), userAgent: z.string().max(512).nullable() }).strict() }).strict().parse(body));
        } else if (req.url === "/power" && args.power) {
          const ref = { userId: agentCall.userId, agentSessionId: agentCall.agentSessionId, generation: agentCall.generation };
          reply = await args.power.act(z.discriminatedUnion("action", [
            z.object({ ...ref, action: z.literal("start"), campaignId: z.string().regex(/^cmp_[A-Za-z0-9]{16}$/) }).strict(),
            z.object({ ...ref, action: z.enum(["pause", "resume", "stop"]) }).strict()]).parse(body));
        } else if (req.url === "/power-next" && args.power) {
          reply = await args.power.next(z.object({ userId: agentCall.userId, agentSessionId: agentCall.agentSessionId, generation: agentCall.generation,
            dial: z.boolean().optional() }).strict().parse(body));
        } else if (req.url === "/lead-call" && args.leadCall) {
          reply = await args.leadCall(z.object({ userId: agentCall.userId, agentSessionId: agentCall.agentSessionId, generation: agentCall.generation,
            leadId: z.string().regex(/^led_[A-Za-z0-9]{16}$/), numberId: z.string().regex(/^lnm_[A-Za-z0-9]{16}$/) }).strict().parse(body));
        } else if (req.url === "/callback-done" && args.callbacks) {
          reply = await args.callbacks.done(z.object({ userId: agentCall.userId, callbackId: z.string().regex(/^cbk_[A-Za-z0-9]{16}$/) }).strict().parse(body));
        } else if (req.url === "/callback-reassign" && args.callbacks) {
          reply = await args.callbacks.reassign(z.object({ byUserId: agentCall.userId, ids: z.array(z.string().regex(/^cbk_[A-Za-z0-9]{16}$/)).min(1).max(200),
            to: z.discriminatedUnion("kind", [z.object({ kind: z.literal("team") }).strict(), z.object({ kind: z.literal("user"), userId: agentCall.userId }).strict()]),
            ip: z.string().max(64).nullable(), userAgent: z.string().max(256).nullable() }).strict().parse(body));
        } else if (req.url === "/worklist" && args.worklist) {
          reply = await args.worklist(z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), itemId: z.string().regex(/^wli_[A-Za-z0-9]{16}$/),
            action: z.enum(["claim", "release", "done"]), note: z.string().max(500).nullable().optional() }).strict().parse(body));
        } else if (req.url === "/force-offline" && args.agentStatus) {
          reply = await args.agentStatus.forceOffline(z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/),
            byUserId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), reason: z.string().min(1).max(200),
            ip: z.string().max(64).nullable(), userAgent: z.string().max(256).nullable() }).strict().parse(body));
        } else if (req.url === "/end-deactivated" && args.agentStatus) {
          reply = await args.agentStatus.endDeactivated(z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/),
            byUserId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict().parse(body));
        } else if (req.url === "/lead" && args.lead) {
          const by = { byUserId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), ip: z.string().max(64).nullable(), userAgent: z.string().max(256).nullable() };
          const visitId = z.string().regex(/^qvs_[A-Za-z0-9]{16}$/);
          reply = await args.lead.lead(z.discriminatedUnion("action", [
            z.object({ action: z.literal("assign"), visitId, userId: agentCall.userId, ...by }).strict(),
            z.object({ action: z.literal("pull"), visitId, ...by }).strict(),
            z.object({ action: z.literal("priority"), visitId, priority: z.number().int().min(0).max(100), ...by }).strict(),
            z.object({ action: z.literal("reset-away"), userId: agentCall.userId, ...by }).strict(),
            z.object({ action: z.literal("ack"), eventId: z.string().regex(/^evt_[A-Za-z0-9]{16}$/), ...by }).strict()]).parse(body));
        } else if ((req.url === "/supervise" || req.url === "/supervise-mode" || req.url === "/supervise-end") && args.supervise) {
          // Stage 5e: the route authenticated a lead; the engine re-reads her role, account and scope in its decision.
          const lead = { leadUserId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/), ip: z.string().max(64).nullable(), userAgent: z.string().max(256).nullable() };
          const mode = z.enum(["listen", "whisper", "barge"]), supervisionId = z.string().regex(/^spv_[A-Za-z0-9]{16}$/);
          reply = req.url === "/supervise" ? await args.supervise.start(z.object({ ...lead, interactionId: agentCall.interactionId, mode }).strict().parse(body))
            : req.url === "/supervise-mode" ? await args.supervise.mode(z.object({ ...lead, supervisionId, mode }).strict().parse(body))
            : await args.supervise.end(z.object({ ...lead, supervisionId }).strict().parse(body));
        } else if (req.url === "/supervise-availability" && args.supervise) {
          // Stage 5e: what each mode can do on this line, for the web's Team board and strip (they cannot see this process's seam).
          z.object({}).strict().parse(body);
          reply = args.supervise.availability();
        } else if (req.url === "/back" && args.lead) {
          reply = await args.lead.back(z.object({ userId: agentCall.userId, agentSessionId: agentCall.agentSessionId, generation: agentCall.generation }).strict().parse(body));
        } else if (req.url === "/delivered") {
          const input = z.object({ submissionId: z.string().regex(/^sub_[A-Za-z0-9]{16}$/) }).strict().parse(body);
          await markPossiblyDelivered(input.submissionId);
          reply = { ok: true };
        } else if (args.softphoneUnconfigured && req.url !== "/agent-join") throw new Error("softphone_unconfigured");
        else { res.writeHead(404).end(); return; }
        // Draining includes handing the plan to the relay. A previously sent
        // plan may execute later: FX-4 leaves that downstream effect unknown.
        await new Promise<void>((resolve, reject) => {
          // The caller gave up, or the socket was cut, before the reply: there
          // is nothing left to hand over. Waiting for a "close" that already
          // happened would leave this task pending and SIGTERM never self-fences.
          if (res.destroyed) { resolve(); return; }
          res.once("error", reject);
          res.once("close", resolve);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(reply), resolve);
        });
      };
      // FX-7 fences new effects during recovery, not incoming evidence about
      // handoffs that already happened. Keep accepting their delivery markers.
      // `/health` too: it reports whether dispatch is open, so it must answer while it is not.
      // 0081: `/outbound-status` reads switches and decides nothing, so it answers while dispatch is closed too.
      if (req.url === "/delivered" || req.url === "/health" || req.url === "/outbound-status") await handle();
      // Full review m5: a wrap-up is a decision with no provider request, so a console is not shut out of it while a
      // takeover's inventory runs (up to 30 s an attempt; indefinitely while the provider's API is down).
      else if (req.url === "/wrapup" && args.gate.owner.recoveryRequired) await handle();
      else await args.gate.run(handle);
    } catch (error) {
      // Neither plaintext plans nor auth material go to process logs/errors.
      // A device token's failure carries neither, and is named: otherwise the
      // console's 503 agent_leg_unavailable has no cause anywhere.
      if (deviceToken) console.error(`[cape] device token not issued after ${Math.round(performance.now() - started)} ms: ${mintFailure(error)}`);
      // Full review m5: refused only because the takeover inventory has not finished — said, so the console can say so.
      // Review F5: an engine idle for want of a phone provider is "recovering" for ever, so it says which it is.
      const reconnecting = error instanceof Error && error.message === "executor_inventory_required";
      // Driver parity: a Twilio line with no softphone app, and a Telnyx credential connection not safe for this server
      // (`assertConnectionSafe`), are the server's settings — named, so the console says so instead of "Cape is down".
      const said = args.providerUnconfigured ? "provider_unconfigured" : reconnecting ? "phone_system_reconnecting"
        : error instanceof Error && error.message === "softphone_unconfigured" ? "softphone_unconfigured"
        : error instanceof Error && error.message.startsWith("telnyx_connection_unsafe") ? "agent_connection_unsafe" : "engine_unavailable";
      if (!res.headersSent) res.writeHead(503).end(JSON.stringify({ error: said }));
      else res.destroy();
    } finally {
      if (deviceToken || previewRead) req.socket.setTimeout(RPC_IDLE_MS); // a kept-alive socket's next RPC is a decision again
    }
  });
  server.requestTimeout = RPC_IDLE_MS;
  server.headersTimeout = RPC_IDLE_MS;
  server.setTimeout(RPC_IDLE_MS, socket => socket.destroy());
  if (!socket) {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(args.port, "127.0.0.1", resolve); });
    return server;
  }
  // A socket file that answers belongs to a live engine (the stop proof should have refused this one first): never
  // take it. One that does not is what a killed engine leaves behind (a clean close removes it), and is replaced.
  // Review RV2 M3: only "nobody listens" (ECONNREFUSED) or "nothing there" (ENOENT) is a dead engine's leftover; any
  // other answer (EACCES: a file we may not use) is refused, never unlinked.
  const probed = await new Promise<"live" | "dead" | string>(resolve => {
    const probe = connect(socket, () => { probe.destroy(); resolve("live"); });
    probe.on("error", (error: NodeJS.ErrnoException) => resolve(error.code === "ECONNREFUSED" || error.code === "ENOENT" ? "dead" : error.code ?? "unknown"));
  });
  if (probed === "live") throw new Error("engine_socket_in_use");
  if (probed !== "dead") throw new Error(`engine_socket_unusable: ${probed}`);
  await unlink(socket).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  // Born 0600: the bind happens inside listen(), synchronously, under this umask, so there is no window before the
  // chmod below (which stays, for a filesystem that ignores the umask). /run/cape itself is 0700 in the image.
  const umask = process.umask(0o177);
  let listening: Promise<void>;
  try { listening = new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socket, resolve); }); }
  finally { process.umask(umask); }
  await listening;
  await chmod(socket, 0o600);
  return server;
}
