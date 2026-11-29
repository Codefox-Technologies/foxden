import { env, peopleAdminUrl } from "@/lib/config/env";
import { connectDriver } from "@/lib/driver";
import { bindProviderAtBoot, markProviderBound } from "@/lib/config/provider";
import { billReads, numberOrderPass } from "@/lib/provider";
import { twilioLegBill } from "@/lib/outbound/billing";
import { configureTerminationLookup, warmAllowedRates } from "@/lib/outbound/rate-warm";
import { checkCountryPermissions, configureCountryPermissions, countryPermissions } from "@/lib/outbound/country-permissions";
import { settleReservations } from "@/lib/executor/reservations";
import { acquireExecutorLease, ExecutorGate, heartbeatExecutor } from "@/lib/executor/lease";
import { dispatchPass } from "@/lib/executor/cleanup";
import { configureSupervision, readSupervisorLegs, supervisionSwitches, sweepSupervisions } from "./supervise";
import { readAgentLegs } from "./agent-legs";
import { readRoomEnds } from "./room-ends";
import { idleWithoutProvider, noSavedAccount, providerUnconfigured, unconfiguredWords } from "./unconfigured";
import { sweepUnsentHolds, sweepUnsentTerminations } from "./reattach";
import { configureMaxWait, configureVoicemail, sweepQueueVisits } from "./voicemail";
import { sweepTransfers } from "./transfer";
import { sweepAssignments } from "./assign";
import { sweepHoldCaps } from "./hold";
import { importCompletedSegments } from "@/lib/recording/import";
import { importOutageVoicemails } from "@/lib/recording/outage";
import { sweepNoteRetention, sweepRecordingRetention } from "@/lib/recording/retention";
import { sweepInboxRetention } from "@/lib/inbox/retention";
import { deleteProviderCopies, providerCopyDeletion } from "@/lib/recording/provider-copy";
import { applyPendingRecordingStatuses } from "./recording";
import { listenForDecisions } from "@/lib/worker/http";
import { instanceIdentity } from "@/lib/worker/instance";
import { acceptService, agentJoinService, agentStatusService, callbackService, claimService, consultService, decisionService, deviceTokenService, dialService, hangUpService, holdService, leadCallService, leadService, lineService, previewService, releaseService, transferService, declineService, menuService, worklistService, wrapUpService } from "@/lib/worker/service";
import { powerService } from "@/lib/worker/service";
import { pausePowerRunsAtBoot } from "./power";
import { configureOutbound, outboundServerStatus, outboundSwitches, sweepOutbound } from "./outbound";
import { processLists } from "@/lib/lists/process";
import { sweepCallbacks } from "./callbacks";
import { configureConsult, consultSwitches, sweepConsults } from "./consult";
import { configureRecordingPause, readRecordingPauses, recordingPauseSwitches, sweepRecordingPauses } from "./recording-pause";
import { recordingPauseService } from "@/lib/worker/service";
import { superviseService } from "@/lib/worker/service";
import { acquireEngineLease, heartbeatEngine, stopEngine } from "./lease";
import { correlateInbox } from "./observe";
import { tickItem } from "./tick-item";
import { sweepDeadlines } from "./deadlines";
import { takeoverRecovery } from "@/lib/executor/inventory";
import { readEarlyJoins, readUnobservedHolds, reconcileUncertain } from "@/lib/executor/reconcile";
import { backgroundPass } from "./background-pass";
import { syncPeopleFromAdmin } from "@/lib/admin/people-from-admin";
import { applyPendingOffline, sweepDeactivatedSessions } from "./agent-status";
import { sql } from "@/lib/db/client";
import { runtimeRoleProblems } from "@/lib/db/runtime-role";
import { healFirstTenant } from "@/lib/auth/first-tenant";
import { callerNumberKeysMatch, rekeyCallerNumbers } from "@/lib/calls/rekey";
import { projectReports } from "@/lib/reports/project";
import { projectorAlerts } from "@/lib/reports/alerts";
import { aiRunner } from "@/lib/ai/jobs";
import { transcribeHandler } from "@/lib/ai/transcribe";
import { sttAdapter } from "@/lib/ai/stt";
import { analyzeHandler } from "@/lib/ai/analyze";
import { summaryClient } from "@/lib/ai/llm";
import { aiStateLines, ignoredKeysWarning } from "@/lib/ai/mode";
import { gatewayState } from "@/lib/ai/gateway";

import { sweepInstructionReceipts } from "./instruction-receipts";
import { fennecRunner } from "@/lib/fennec/deliver";
import { flushSuiteEvents } from "@/lib/suite-events/producer";
import { lookUpRingingCallers } from "@/lib/fennec/lookup";
import { logSafe } from "@/lib/log-safe";
import { refusalHint } from "./refusal-hints";

/** Ruling 26: one long-lived host, two roles and two independent leases.
 * E8 targets this topology. E9 executor-only kills remain PENDING until split. */
async function main() {
  const e = env();
  if (!e.CAPE_ENGINE_SECRET) throw new Error("engine_rpc_secret_missing");
  // The suite's one AI rule: a retired AI key left in .env is read by nothing, connected or not; said once, by name.
  const ignoredAi = ignoredKeysWarning(process.env);
  if (ignoredAi) console.warn(`Cape engine: ${ignoredAi}`);
  for (const line of aiStateLines(e)) console.log(`Cape engine: AI ${line}`);
  // Stage 6 B1: the phone account is bound here, once — the environment's, or the one saved in Settings → Provider.
  // A saved key whose box no longer opens (APP_SECRET changed) refuses boot as `provider_credentials_unreadable`.
  const provider = await bindProviderAtBoot(e);
  const driver = connectDriver(e);
  // Stage 11 P2: in production the engine never runs as a login that could switch the lease triggers off or empty a
  // ledger — one that owns a table (or is a superuser, or may TRUNCATE or add a trigger). Deployments use `cape_app`.
  if (process.env.NODE_ENV === "production") {
    const problems = await runtimeRoleProblems(sql);
    if (problems.length) throw new Error(`engine_runtime_role_refused: ${problems.join(", ")}`);
  }
  if (await healFirstTenant()) console.log("Cape engine: this instance had a manager and no tenant; made its tenant, client and queue");
  // Review F2 I7 (a): no phone account at all yet (a new box, before Settings → Provider, or a Twilio install before its
  // keys are in .env): up with dispatch closed, the deploy gate told so, until one is saved — then a clean exit, and
  // the restart binds it. Twilio's keys arrive only with a recreated container, so its idle engine polls nothing.
  // It still reads uploaded call lists, which need no phone line (`unconfigured.ts`).
  if (!driver && providerUnconfigured(e, provider)) {
    console.warn(`Cape engine: ${unconfiguredWords(e)}`);
    const idle = await idleWithoutProvider(e, e.CAPE_VOICE_DRIVER === "twilio" ? { load: noSavedAccount } : {});
    const exit = (code: number) => { void idle.stop().then(() => process.exit(code), () => process.exit(1)); };
    void idle.done.then(reason => { console.log(`Cape engine: ${reason}; exiting so that the restart binds the phone account`); exit(0); },
      error => { console.error(`Cape engine worker lost authority while waiting for a phone account: ${error instanceof Error ? error.message : String(error)}`); exit(1); });
    process.once("SIGTERM", () => exit(0));
    process.once("SIGINT", () => exit(0));
    return;
  }
  if (!driver) throw new Error(`${e.CAPE_VOICE_DRIVER}_credentials_missing`);
  // The founder's ruling: on unless `off` where the driver can delete; a setting it cannot honour is refused at boot.
  const deleteProviderCopy = providerCopyDeletion(e.CAPE_PROVIDER_RECORDING_DELETE, driver.deleteRecording);
  const identity = await instanceIdentity();
  const engine = await acquireEngineLease(identity);
  let gate: ExecutorGate;
  try {
    const owner = await acquireExecutorLease(identity, engine);
    // Review E7 C4: the tick renews both leases at its start and, between sends, before any send the rest could not cover.
    gate = new ExecutorGate(owner, { renew: async () => { await heartbeatEngine(engine); await heartbeatExecutor(owner); }, sendBudgets: driver.sendBudgets });
  }
  catch (error) { await stopEngine(engine); throw error; }
  // 0079: calls are recorded by the recording policy (Settings → Recording), never by this M0 switch, which now does nothing.
  if (e.CAPE_M0_RECORDING_EXPERIMENT)
    console.warn("Cape engine: CAPE_M0_RECORDING_EXPERIMENT is set and does nothing; calls are recorded as Settings → Recording says; remove it from the environment");
  // Plan 07 P3: no power run survives an engine restart running — each is paused, and its agent presses Resume.
  const pausedRuns = await pausePowerRunsAtBoot(engine);
  if (pausedRuns) console.log(`Cape paused ${pausedRuns} power run(s) at start`);
  // Plan 03 P1: outbound calls only where the instance says so.
  configureOutbound(outboundSwitches(e, process.env.NODE_ENV));
  // Stage 5c: consult on a driver whose held-member isolation is unproven only under the harness's test seam.
  configureConsult(consultSwitches(e, process.env.NODE_ENV));
  if (e.CAPE_TEST_ONLY_ASSUME_EXTERNAL_CONSULT)
    console.warn("Cape engine: the outside-consult TEST SEAM is on (CAPE_TEST_ONLY_ASSUME_EXTERNAL_CONSULT); consulting an outside number is unproven on this line; never on a line that takes real callers");
  // Stage 5d: Pause recording on a driver whose pause is unproven, and a short limit, only under the harness's test seams.
  configureRecordingPause(recordingPauseSwitches(e, process.env.NODE_ENV));
  // Review M3: never quietly — a worker running with either test seam says so at boot (and each pause it decides says so).
  if (e.CAPE_TEST_ONLY_ASSUME_RECORDING_PAUSE || e.CAPE_TEST_ONLY_PAUSE_LIMIT_SECONDS)
    console.warn("Cape engine: a recording-pause TEST SEAM is on (CAPE_TEST_ONLY_ASSUME_RECORDING_PAUSE / _PAUSE_LIMIT_SECONDS); never on a line that takes real callers");
  // Stage 5e: listen / whisper / barge on a driver whose modes are unproven only under the harness's test seam.
  configureSupervision(supervisionSwitches(e, process.env.NODE_ENV));
  // 5e review M6: never quietly, as the pause seams — a worker that lets leads listen, whisper and barge on an unproven line says so.
  if (e.CAPE_TEST_ONLY_ASSUME_SUPERVISION)
    console.warn("Cape engine: the supervision TEST SEAM is on (CAPE_TEST_ONLY_ASSUME_SUPERVISION); listen, whisper and barge are unproven on this line; never on a line that takes real callers");
  const config = { baseUrl: e.BASE_URL, accountSid: driver.scope, region: driver.region ?? undefined, planSecret: e.APP_SECRET,
    ...(e.CAPE_TEST_ONLY_MAX_WAIT_SECONDS ? { maxWait: { seconds: e.CAPE_TEST_ONLY_MAX_WAIT_SECONDS, source: "test-only-override" as const } } : {}) };
  configureVoicemail(e.BASE_URL);
  // Every visit the engine opens after entry (TX-6 step 2, TX-7) gets the same max wait as entry.
  configureMaxWait(config.maxWait);
  const { joinApp, deviceCredentials } = driver;
  const server = await listenForDecisions({ port: e.CAPE_ENGINE_PORT, secret: e.CAPE_ENGINE_SECRET, gate, version: e.GIT_SHA || null,
    plan: decisionService(engine, gate.owner, config), worklist: worklistService(engine), menu: menuService(engine, gate.owner, config), agentStatus: agentStatusService(engine), lead: leadService(engine), callbacks: callbackService(engine),
    // No join app (Twilio: TwiML App), no agent leg: inbound still works and the console says why (`softphone_unconfigured`).
    softphoneUnconfigured: !(joinApp && deviceCredentials),
    ...(joinApp && deviceCredentials ? { agentJoin: agentJoinService(engine, gate.owner, { ...config, twimlAppSid: joinApp }), accept: acceptService(engine), claim: claimService(engine), hangUp: hangUpService(engine), wrapUp: wrapUpService(engine),
      hold: holdService(engine), transfer: transferService(engine), decline: declineService(engine), release: releaseService(engine), line: lineService(engine),
      consult: consultService(engine),
      recordingPause: recordingPauseService(engine),
      dial: dialService(engine), leadCall: leadCallService(engine), preview: previewService(), power: powerService(engine),
      deviceToken: deviceTokenService(deviceCredentials), supervise: superviseService(engine, deviceCredentials) } : {}),
    outboundStatus: () => { const countries = countryPermissions(); return { ...outboundServerStatus(), ...(countries ? { countries } : {}) }; } })
    .catch(async error => { await gate.stop(engine); await stopEngine(engine); throw error; });
  // Stage 6 B1: serving on the saved account's generation — `/api/healthz` `providerConfigPending` reads it.
  if (provider) await markProviderBound(provider).catch(error => console.error(`Cape could not record the provider generation it bound: ${logSafe(error)}`));
  // 0023 / PD-4: the caller-number keys no migration could compute (they need APP_SECRET), filled in batches
  // beside the engine once it is serving — never ahead of the first call (review 2a M1); a row not keyed yet is
  // "not yet indexed" to a lookup. A stored key made under another secret means APP_SECRET was rotated
  // without `scripts/caller-number-keys.ts --rekey`: said, never fatal.
  void (async () => {
    if (await callerNumberKeysMatch(sql, e.APP_SECRET) === false)
      console.error("Cape caller-number keys were made under another APP_SECRET: run scripts/caller-number-keys.ts --rekey");
    const { keyed } = await rekeyCallerNumbers(sql, e.APP_SECRET, { all: false });
    if (keyed) console.log(`Cape keyed ${keyed} caller number(s) for lookup`);
  })().catch(error => console.error(`Cape caller-number keying failed: ${logSafe(error)}`));
  const { reads, mutations: rest } = driver;
  // FX-6/FX-7: a takeover inventories and reconciles before it dispatches; a
  // failed inventory keeps dispatch closed and is retried every 10 s, never
  // skipped. Telnyx slice 7 (review E7 C4): its provider reads run BESIDE the
  // tick, like the RN-8 reconciler's — only its decisions run in the tick.
  // Review EB B2: each stranded receipt through `tickItem`, so one that cannot be normalized never stops the tick.
  const eachReceipt = (sweep: string, itemId: string, work: () => Promise<unknown>) => tickItem(engine, sweep, itemId, work);
  const recovery = takeoverRecovery(engine, gate.owner, reads, { retryMs: 10_000, applyBuffered: async () => {
    await driver.normalizePending(eachReceipt);
    await correlateInbox(engine); await applyPendingRecordingStatuses(engine);
  } });
  let stopping = false;
  let tick: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    if (stopping) return;
    stopping = true; // Serial ticks; a slow DB must not build an unbounded queue.
    tick = (async () => {
      await gate.renew(); // both leases
      await driver.normalizePending(eachReceipt);
      await correlateInbox(engine);
      await sweepDeadlines(engine);
      await sweepQueueVisits(engine);
      await sweepHoldCaps(engine);
      await sweepTransfers(engine);
      await sweepConsults(engine);
      await sweepRecordingPauses(engine);
      await sweepSupervisions(engine);
      await sweepUnsentTerminations(engine);
      await sweepUnsentHolds(engine);
      await sweepAssignments(engine);
      await sweepOutbound(engine);
      await sweepCallbacks(engine);
      await applyPendingOffline(engine);
      await sweepInstructionReceipts(engine);
      await applyPendingRecordingStatuses(engine);
      if (gate.owner.recoveryRequired) await recovery.step();
      await dispatchPass(engine, gate, rest, reads);
    })().then(() => { stopping = false; }).catch(error => {
      // Fail-stop (ruling 26): a tick that throws gives up authority. Say why,
      // and exit non-zero so a supervisor restarts the worker (a
      // tick error stopped the spike's engine with exit 0 and no log line).
      // One item's failure — a decision, a receipt, a dispatch — no longer
      // reaches here (`tickItem`): what does is lost authority, or a failure of
      // the tick's own batch reads (the database itself).
      console.error(`Cape engine worker stopping after a tick error: ${logSafe(error, { stack: true })}`);
      process.exitCode = 1;
      // Review EB C5: exit once shutdown settles, as SIGTERM does, not when the pool's idle timeout lets the process go.
      void shutdown().then(() => process.exit(1), () => process.exit(1));
    });
  }, 1000);
  // RC-5 downloads run beside the tick, never inside it: a slow provider must
  // not delay the lease heartbeats. One pass at a time.
  let importing = false;
  const importer = setInterval(() => {
    if (importing || shutdownTask) return;
    importing = true;
    void importCompletedSegments(engine, { downloadRecording: driver.downloadRecording, storageDir: e.STORAGE_DIR })
      .catch(error => console.error(`Cape recording import pass failed: ${logSafe(error)}`))
      .finally(() => { importing = false; });
  }, 5000);
  // RN-8's scheduled lookups: reads only (but for review C1's re-sent Twilio pause), and they run in recovery too. Up to
  // 50 provider reads a pass, each up to its timeout, so they run beside the
  // tick like the imports (DB A4) — never where they could outlast the leases
  // the tick renews. Each result is still applied under both lease checks.
  const reconciler = backgroundPass(stopped => reconcileUncertain(engine, gate.owner, reads, { stopped, mutations: rest,
    sendBudgetMs: driver.sendBudgets.setRecordingPaused }),
    error => console.error(`Cape reconciliation pass failed: ${logSafe(error)}`));
  const reconcileTimer = setInterval(() => { reconciler.kick(); }, 1000);
  // The joining state (ruling): an agent's join read 0.7 s after her document, then at 2.5 s and 10 s, so her
  // console leaves "Joining" without waiting for Telnyx's notification. Beside the tick, like RN-8's reads; a
  // quarter-second kick keeps the first read near its 0.7 s (an idle pass is one query).
  const earlyJoins = backgroundPass(stopped => readEarlyJoins(engine, gate.owner, reads, { stopped }),
    error => console.error(`Cape early join read pass failed: ${logSafe(error)}`));
  const earlyJoinTimer = setInterval(() => { earlyJoins.kick(); }, 250);
  // Full review m2: a hold the provider took whose event has not come within 3 s is read back once (Twilio). Beside the tick.
  const holdReads = backgroundPass(stopped => readUnobservedHolds(engine, gate.owner, reads, { stopped }),
    error => console.error(`Cape hold read-back pass failed: ${error instanceof Error ? error.message : String(error)}`));
  const holdReadTimer = setInterval(() => { holdReads.kick(); }, 1000);
  // Stage 5d: open recording pauses read back — a pause not yet proven (or held unproven by an unresolved Resume) about
  // once a second, a proven one every few seconds so a recording the provider resumed is caught. Beside the tick.
  const pauseReads = backgroundPass(stopped => readRecordingPauses(engine, gate.owner, reads, { stopped }),
    error => console.error(`Cape recording pause read pass failed: ${logSafe(error)}`));
  const pauseReadTimer = setInterval(() => { pauseReads.kick(); }, 500);
  // 5e review C1 / M2: each lead's participant read back — the join's listen proven, a late-applied mode seen and muted.
  const supervisorReads = backgroundPass(stopped => readSupervisorLegs(engine, gate.owner, reads, { stopped }),
    error => console.error(`Cape supervisor read pass failed: ${logSafe(error)}`));
  const supervisorReadTimer = setInterval(() => { supervisorReads.kick(); }, 500);
  // Full review I-2: each agent leg confirmed in a live call's room read back (every 5 s once her console is quiet, else
  // every 30 s) — a participant gone is her leave, applied as one, when its single webhook was lost. Beside the tick.
  const agentLegReads = backgroundPass(stopped => readAgentLegs(engine, gate.owner, reads, { stopped }),
    error => console.error(`Cape agent leg read pass failed: ${error instanceof Error ? error.message : String(error)}`));
  const agentLegReadTimer = setInterval(() => { agentLegReads.kick(); }, 1000);
  // Review F1b: each live call's room read back (every 60 s, every 5 s once its caller is leaving) — a room the provider
  // has ended is its end, applied as one, when its single `conference-end` was lost; and a roomless caller's own call.
  const roomEndReads = backgroundPass(stopped => readRoomEnds(engine, gate.owner, reads, { stopped }),
    error => console.error(`Cape room end read pass failed: ${error instanceof Error ? error.message : String(error)}`));
  const roomEndReadTimer = setInterval(() => { roomEndReads.kick(); }, 1000);
  // M0.5 retention: deletes expired audio (file I/O plus leased decisions), so
  // it runs beside the tick like the reconciler. On start, then every 10 min.
  // Stage 11 P0c: and the wrap-up notes of calls past their retention, on the same pass; and (review F3, db M6) raw webhook
  // bodies past 30 days and refused deliveries.
  const retention = backgroundPass(async stopped => { await sweepRecordingRetention(engine, { storageDir: e.STORAGE_DIR, stopped });
    if (!stopped()) await sweepNoteRetention({ stopped });
    if (!stopped()) await sweepInboxRetention({ stopped }); },
    error => console.error(`Cape retention pass failed: ${logSafe(error)}`));
  const retentionTimer = setInterval(() => { retention.kick(); }, 10 * 60_000);
  retention.kick();
  // Plan 02 P3: the Reports projector — the log into facts and 15-minute buckets. Beside the tick (it writes only
  // `report_*`); one call or slot that fails is retried with backoff, never fatal, and failures reach the engine
  // lease only as one alert decision a minute at most (review 4a I3: never one per failing item per pass).
  const reports = backgroundPass(stopped => projectReports({ stopped, alert: projectorAlerts(engine) }),
    error => console.error(`Cape reports projector pass failed: ${logSafe(error)}`));
  const reportsTimer = setInterval(() => { reports.kick(); }, 2000);
  reports.kick();
  // Slice 7 / the founder's ruling: unless CAPE_PROVIDER_RECORDING_DELETE=off,
  // the provider's copy of each verified import is deleted (where the driver can delete). Beside the tick
  // (provider requests, file reads); every minute. Off, nothing is scheduled.
  const providerCopies = deleteProviderCopy ? backgroundPass(stopped => deleteProviderCopies(engine,
    { deleteRecording: deleteProviderCopy, storageDir: e.STORAGE_DIR, stopped }),
  error => console.error(`Cape provider-copy deletion pass failed: ${logSafe(error)}`)) : null;
  const providerCopyTimer = providerCopies ? setInterval(() => { providerCopies.kick(); }, 60_000) : undefined;
  // DI A2: a deactivated user's console session is ended even when the admin
  // route's RPC to us failed. Beside the tick, one pass at a time.
  const deactivation = backgroundPass(stopped => sweepDeactivatedSessions(engine, { stopped }),
    error => console.error(`Cape deactivation sweep failed: ${logSafe(error)}`));
  const deactivationTimer = setInterval(() => { deactivation.kick(); }, 5000);
  deactivation.kick();
  // PEOPLE_MANAGED_BY=admin: Codefox Admin is the master for people. Every role brought to what its live Cape grant
  // names, and a person Cape deactivated switched back on by a grant given since, through Settings → People' own service.
  // Beside the tick (database writes only, the feed read from its cache); on start, then every 5 minutes, as Fennec's
  // worker does. Unset, nothing is scheduled. A lead it demotes stops monitoring on the supervision sweep.
  const people = peopleAdminUrl(e) ? backgroundPass(async () => {
    const r = await syncPeopleFromAdmin();
    if (r && (r.changed || r.refused || r.reactivated)) console.log(`Cape people from Codefox Admin: ${JSON.stringify(r)}`);
  }, error => console.error(`Cape people fold failed: ${logSafe(error)}`)) : null;
  const peopleTimer = people ? setInterval(() => { people.kick(); }, 5 * 60_000) : undefined;
  people?.kick();
  // Reliability A: expired browser credentials (Telnyx) are deleted here — one pass at a time, paced under the
  // endpoint's limit — never inside a console's device-token mint. On start, then every minute.
  const sweepCredentials = deviceCredentials?.sweepExpired?.bind(deviceCredentials);
  const credentialSweep = sweepCredentials ? backgroundPass(stopped => sweepCredentials({ stopped }),
    error => console.error(`Cape credential sweep failed: ${logSafe(error)}`)) : null;
  const credentialSweepTimer = credentialSweep ? setInterval(() => { credentialSweep.kick(); }, 60_000) : undefined;
  credentialSweep?.kick();
  // Stage 6 B3: numbers bought in Settings → Provider, followed to active / requirements needed / failed on the account
  // bound above. Beside the tick (provider reads); every 15 s; nothing scheduled without a Telnyx account.
  const pollOrders = numberOrderPass(e);
  const orders = pollOrders ? backgroundPass(pollOrders, error => console.error(`Cape number-order pass failed: ${logSafe(error)}`)) : null;
  const ordersTimer = orders ? setInterval(() => { orders.kick(); }, 15_000) : undefined;
  orders?.kick();
  // Plan 05 A1: the AI jobs (transcription) on `job_outbox`, beside the tick like the imports — gateway requests can take
  // minutes, and their commits take the lease checks through `decide()`. Every 5 s, two jobs a pass at most.
  // Stage 7c: and each transcript's summary. All of it through the Codefox Admin gateway (not connected ⇒
  // `route_unconfigured` / `llm_unconfigured`); each job asks first (cached 30 s) what Admin would refuse.
  const gateway = () => gatewayState(e);
  const aiJobs = aiRunner(engine, { transcribe: transcribeHandler(engine, { stt: sttAdapter(e), storageDir: e.STORAGE_DIR, gateway }),
    analyze: analyzeHandler(engine, { llm: summaryClient(e), gateway }) });
  const ai = backgroundPass(stopped => aiJobs.pass(stopped), error => console.error(`Cape AI job pass failed: ${logSafe(error)}`));
  const aiTimer = setInterval(() => { ai.kick(); }, 5000);
  // Plan 03 P4: the cost ledger settled — never-executed proofs, ended legs, spent rate tokens, bills read from the
  // provider and lapsed leases alerted. Beside the tick (provider reads); every 30 s.
  // tw-parity review I1/I2: Twilio's bill is each Call's price; an unrated Twilio destination is looked up live.
  const bill = billReads(e) ?? (driver.callPrice ? (sid: string) => twilioLegBill(driver.callPrice!, sid) : null);
  configureTerminationLookup(driver.terminationPrices ?? null);
  const ledger = backgroundPass(stopped => settleReservations(engine, { ...(bill ? { bill } : {}) }, { stopped }),
    error => console.error(`Cape reservation settle pass failed: ${logSafe(error)}`));
  const ledgerTimer = setInterval(() => { ledger.kick(); }, 30_000);
  // tw-parity REVIEW-2 IA: a rate for every country Settings → Calling allows (Twilio: from its Pricing API), so a newly
  // allowed country is rated before anyone dials it, and a looked-up rate read again after 30 days. Never in a request.
  const rates = backgroundPass(() => warmAllowedRates(driver.driver),
    error => console.error(`Cape rate warm-up pass failed: ${logSafe(error)}`));
  const ratesTimer = setInterval(() => { rates.kick(); }, 60_000);
  rates.kick();
  configureCountryPermissions(driver.countryPermission ?? null);
  const countries = backgroundPass(() => checkCountryPermissions(),
    error => console.error(`Cape geo-permission pass failed: ${logSafe(error)}`));
  const countriesTimer = setInterval(() => { countries.kick(); }, 60_000);
  countries.kick();
  ledger.kick();
  // Plan 03 P6: lists of people to call — every read of an uploaded file (its header, then every row mapped, checked
  // and written) runs here, beside the tick (file reads and the lists' own tables), never in the request that uploaded
  // it. A list is dialable only once this pass marks it ready. Every 2 s; one list a pass.
  const listPass = backgroundPass(stopped => processLists({ storageDir: e.STORAGE_DIR, stopped }),
    error => console.error(`Cape list pass failed: ${logSafe(error)}`));
  const listTimer = setInterval(() => { listPass.kick(); }, 2000);
  listPass.kick();
  // Plan 06 P1 (stage 9): calls to Fennec — the settled calls queued, then up to five POSTs, on `job_outbox`'s
  // `fennec.deliver` jobs (the AI runner leases only its own kinds). Beside the tick (HTTP to another product); every
  // 5 s. Nothing runs while CAPE_FENNEC_SECRET is unset.
  const fennec = fennecRunner(engine, { storageDir: e.STORAGE_DIR });
  const fennecPass = backgroundPass(stopped => fennec.pass(stopped),
    error => console.error(`Cape Fennec pass failed: ${logSafe(error)}`));
  const fennecTimer = setInterval(() => { fennecPass.kick(); }, 5000);
  // H14: the suite event feed (a customer call's end, a call's recording deleted), written in the decisions above and
  // pushed to Codefox Admin here, beside the tick (HTTP to another product); every 15 s. Inert without Admin.
  const suiteEvents = backgroundPass(async () => { await flushSuiteEvents(); },
    error => console.error(`Cape suite events pass failed: ${logSafe(error)}`));
  const suiteEventsTimer = setInterval(() => { suiteEvents.kick(); }, 15_000);
  // Plan 06 P3: who is ringing, asked of Fennec once per caller (800 ms at most) so the ringing card can name them — never
  // in the offer's path. Every second, beside the tick.
  const ringingNames = backgroundPass(() => lookUpRingingCallers(),
    error => console.error(`Cape Fennec lookup pass failed: ${logSafe(error)}`));
  const ringingNamesTimer = setInterval(() => { ringingNames.kick(); }, 1000);
  let shutdownTask: Promise<void> | undefined;
  // `00` §2.4 / VM-1: voicemails the out-of-domain fallback recorded while we
  // were down, found through the provider (their callbacks failed). On start,
  // then every 5 minutes; reads and leased decisions only, one pass at a time.
  let recovering = false;
  const recoverOutage = () => {
    if (recovering || shutdownTask) return;
    recovering = true;
    void importOutageVoicemails(engine, driver.outage, { lookbackHours: e.CAPE_OUTAGE_LOOKBACK_HOURS })
      .then(r => { if (r.outageImported || r.recovered) console.log(`Cape outage voicemail recovery: ${JSON.stringify(r)}`); })
      .catch(error => console.error(`Cape outage voicemail recovery failed: ${logSafe(error)}`))
      .finally(() => { recovering = false; });
  };
  const outageTimer = setInterval(recoverOutage, 5 * 60_000);
  recoverOutage();
  function shutdown(): Promise<void> {
    return shutdownTask ??= (async () => {
      clearInterval(timer);
      clearInterval(importer);
      clearInterval(outageTimer);
      clearInterval(reconcileTimer);
      clearInterval(earlyJoinTimer);
      clearInterval(holdReadTimer);
      clearInterval(pauseReadTimer);
      clearInterval(supervisorReadTimer);
      clearInterval(agentLegReadTimer);
      clearInterval(roomEndReadTimer);
      clearInterval(retentionTimer);
      clearInterval(reportsTimer);
      clearInterval(deactivationTimer);
      clearInterval(peopleTimer);
      clearInterval(credentialSweepTimer);
      clearInterval(providerCopyTimer);
      clearInterval(ordersTimer);
      clearInterval(ledgerTimer);
      clearInterval(ratesTimer);
      clearInterval(countriesTimer);
      clearInterval(aiTimer);
      clearInterval(listTimer);
      clearInterval(fennecTimer);
      clearInterval(ringingNamesTimer);
      clearInterval(suiteEventsTimer);
      stopping = true;
      // Close admission to new RPCs, finish existing handoffs, then drain the
      // executor gate. Never claim self-fenced merely because a timer elapsed.
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeIdleConnections();
      await closed;
      await tick;
      await recovery.stop(); // an inventory's reads, if any are in flight
      await reconciler.stop(); // at most the one read in flight
      await earlyJoins.stop(); // at most the one read in flight
      await holdReads.stop(); // at most the one read in flight
      await pauseReads.stop(); // at most the one read in flight
      await supervisorReads.stop();
      await agentLegReads.stop(); // at most the one read in flight
      await roomEndReads.stop(); // at most the one read in flight
      await retention.stop(); // at most the one deletion in flight
      await reports.stop(); // at most the one projector transaction in flight
      await providerCopies?.stop(); // at most the one provider delete in flight
      await deactivation.stop();
      await people?.stop(); // at most the one fold in flight
      await credentialSweep?.stop(); // at most the one delete in flight
      await orders?.stop(); // at most the one order read in flight
      await ledger.stop(); // at most the one bill read in flight
      await rates.stop();
      await countries.stop(); // at most one read per allowed country in flight (10 s)
      await listPass.stop(); // a list mid-check goes back to `queued` between batches
      await fennecPass.stop(); // at most the one POST in flight (10 s); an unfinished one is retried
      await ringingNames.stop(); // at most one round of lookups (800 ms)
      await suiteEvents.stop(); // at most the one POST in flight; an unposted row goes on the next start
      aiJobs.abort(); await ai.stop(); // a vendor request in flight is aborted and its job released, not failed
      await gate.stop(engine);
      await stopEngine(engine);
    })();
  }
  process.once("SIGTERM", () => { void shutdown().then(() => process.exit(0), () => process.exit(1)); });
  process.once("SIGINT", () => { void shutdown().then(() => process.exit(0), () => process.exit(1)); });
}
// The reason is an error *name* (`twilio_credentials_missing`, `engine_lease_held`),
// never a value: an operator must be able to tell "no credentials" from "another
// worker holds the lease" without reading the source.
void main().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`Cape engine worker refused startup or lost authority: ${reason}`);
  const hint = refusalHint(reason);
  if (hint) console.error(`  To fix: ${hint}`);
  process.exitCode = 1;
  // X13: a refused standby holds nothing; without this its idle database pool
  // kept the process alive for another 30 s, alive to any supervisor.
  void sql.end({ timeout: 5 }).catch(() => {});
});
