import { needsRebind } from "@/lib/config/selection";
import type { Server } from "node:http";
import { peopleAdminUrl, type Env } from "@/lib/config/env";
import { loadProviderConfig, type ProviderConfig } from "@/lib/config/provider";
import { acquireExecutorLease, ExecutorGate, heartbeatExecutor } from "@/lib/executor/lease";
import { listenForDecisions } from "@/lib/worker/http";
import { instanceIdentity } from "@/lib/worker/instance";
import type { decisionService } from "@/lib/worker/service";
import { acquireEngineLease, heartbeatEngine, stopEngine } from "./lease";
import { backgroundPass } from "./background-pass";
import { configureOutbound, outboundSwitches } from "./outbound";
import { processLists } from "@/lib/lists/process";
import { projectReports } from "@/lib/reports/project";
import { projectorAlerts } from "@/lib/reports/alerts";
import { syncPeopleFromAdmin } from "@/lib/admin/people-from-admin";
import { logSafe } from "@/lib/log-safe";

/**
 * An engine with no phone account starts anyway: it holds both leases, keeps dispatch closed, serves only `/health`
 * (`provider: "unconfigured"`) and waits. Otherwise a new box restart-loops, because the account is saved in Settings
 * → Provider only once the app is up. Once a saved account is complete it exits cleanly and the restart binds it.
 * Twilio's keys arrive only with a recreated container. What needs no phone line still runs: call lists, the people
 * fold and Reports. Still refused at boot: an environment holding part of an account, and a saved key the box no
 * longer opens.
 */
type TwilioKeys = "TWILIO_ACCOUNT_SID" | "TWILIO_AUTH_TOKEN" | "TWILIO_API_KEY_SID" | "TWILIO_API_KEY_SECRET";
export function providerUnconfigured(e: Pick<Env, "CAPE_VOICE_DRIVER"> & Partial<Pick<Env, TwilioKeys>>, provider: ProviderConfig | null): boolean {
  // A partial Twilio set never reaches here: the schema refuses it (all four or none).
  if (e.CAPE_VOICE_DRIVER === "twilio") return !e.TWILIO_ACCOUNT_SID && !e.TWILIO_AUTH_TOKEN && !e.TWILIO_API_KEY_SID && !e.TWILIO_API_KEY_SECRET;
  return e.CAPE_VOICE_DRIVER === "telnyx" && provider !== null && provider.source !== "env" && provider.credentials === null;
}

export function unconfiguredWords(e: Env): string {
  return e.CAPE_VOICE_DRIVER === "twilio"
    ? "no Twilio account yet. Dispatch stays closed and no call is taken until TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, " +
      "TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET are set in the environment and the engine is recreated (docker compose up -d)"
    : "no phone account yet. Dispatch stays closed until one is saved in Settings → Phone provider (this engine then restarts to bind it)";
}

export const noSavedAccount = async (): Promise<ProviderConfig> => ({ source: "none", credentials: null, accountSid: null, generation: null });

const RENEW_MS = 1000, PROVIDER_POLL_MS = 5000;

export interface IdleEngine {
  server: Server;
  /** Settles when the engine should exit: with the reason a saved account now binds, or rejects on lost authority. */
  done: Promise<string>;
  stop(): Promise<void>;
}

export async function idleWithoutProvider(e: Env, opts: { renewMs?: number; pollMs?: number; load?: () => Promise<ProviderConfig> } = {}): Promise<IdleEngine> {
  configureOutbound(outboundSwitches(e, process.env.NODE_ENV));
  const identity = await instanceIdentity();
  const engine = await acquireEngineLease(identity);
  let gate: ExecutorGate;
  try { gate = new ExecutorGate(await acquireExecutorLease(identity, engine)); }
  catch (error) { await stopEngine(engine); throw error; }
  gate.owner.recoveryRequired = true; // nothing is ever dispatched without an account
  const refuse = (async () => { throw new Error("provider_unconfigured"); }) as unknown as ReturnType<typeof decisionService>;
  let server: Server;
  try { server = await listenForDecisions({ port: e.CAPE_ENGINE_PORT, secret: e.CAPE_ENGINE_SECRET, gate, version: e.GIT_SHA || null, providerUnconfigured: true, plan: refuse }); }
  catch (error) { await gate.stop(engine); await stopEngine(engine); throw error; }
  const load = opts.load ?? (() => loadProviderConfig(e));
  let settle!: (reason: string) => void, fail!: (error: unknown) => void;
  const done = new Promise<string>((resolve, reject) => { settle = resolve; fail = reject; });
  let renewing = false, polling = false;
  const renewTimer = setInterval(() => {
    if (renewing) return;
    renewing = true;
    void (async () => { await heartbeatEngine(engine); await heartbeatExecutor(gate.owner); })().catch(fail).finally(() => { renewing = false; });
  }, opts.renewMs ?? RENEW_MS);
  const pollTimer = setInterval(() => {
    if (polling) return;
    polling = true;
    void load().then(async config => {
      if (config.credentials || await needsRebind(e.CAPE_VOICE_DRIVER, null)) settle("provider_saved");
    }).catch(fail).finally(() => { polling = false; });
  }, opts.pollMs ?? PROVIDER_POLL_MS);
  // A list mid-check goes back to `queued` on stop.
  const lists = backgroundPass(stopped => processLists({ storageDir: e.STORAGE_DIR, stopped }),
    error => console.error(`Cape list pass failed: ${logSafe(error)}`));
  const listTimer = setInterval(() => { lists.kick(); }, 2000);
  lists.kick();
  // It writes only `report_*`, so it needs no phone line either.
  const reports = backgroundPass(stopped => projectReports({ stopped, alert: projectorAlerts(engine) }),
    error => console.error(`Cape reports projector pass failed: ${logSafe(error)}`));
  const reportsTimer = setInterval(() => { reports.kick(); }, 2000);
  reports.kick();
  const people = peopleAdminUrl(e) ? backgroundPass(async () => {
    const r = await syncPeopleFromAdmin();
    if (r && (r.changed || r.refused || r.reactivated)) console.log(`Cape people from Foxden Admin: ${JSON.stringify(r)}`);
  }, error => console.error(`Cape people fold failed: ${logSafe(error)}`)) : null;
  const peopleTimer = people ? setInterval(() => { people.kick(); }, 5 * 60_000) : undefined;
  people?.kick();
  let stopped: Promise<void> | undefined;
  return { server, done, stop: () => stopped ??= (async () => {
    clearInterval(renewTimer); clearInterval(pollTimer); clearInterval(listTimer); clearInterval(reportsTimer); clearInterval(peopleTimer);
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeIdleConnections();
    await closed;
    await lists.stop();
    await reports.stop();
    await people?.stop();
    await gate.stop(engine);
    await stopEngine(engine);
  })() };
}
