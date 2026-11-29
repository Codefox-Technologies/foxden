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
 * Review F2 I7, option (a). The engine refused to start without a phone account (`telnyx_credentials_missing`), and on
 * a new box the account is saved in Settings → Provider only once the app is up (D38): the very first rollout's engine
 * crash-looped, the deploy gate never saw its commit, and the updater ended `rollback-failed` with no version to go
 * back to. (Option (c), a first install outside the updater, was a workflow step still to be written, and left the
 * engine restart-looping, and the monitor alerting on it, until the account was saved.)
 *
 * So an engine with no account at all — nothing in the environment, and no saved account, or one saved without its
 * TeXML app and connection yet — starts anyway, with nothing to do: it holds both leases (renewed every second, so the
 * gate sees it up and ticking), keeps dispatch closed, serves only `/health`, which says `provider: "unconfigured"`,
 * and reads the saved account every few seconds. Once one is complete it exits cleanly, and its restart (compose's
 * `unless-stopped`, the spike's supervisor) binds it at boot as before. The gate (`/api/healthz/deploy`) passes such
 * an engine only where no call was ever taken.
 *
 * Twilio too: its account is the environment's only, so a fresh install's first `docker compose up`
 * had no way to bring the engine up before the operator had a Twilio account. It restart-looped on
 * `twilio_credentials_missing` while the app was already serving /setup. With none of the four keys it now idles the
 * same way. Nothing it could poll for ever completes the account, so it waits for the container to be recreated with
 * them (`docker compose up -d`), which binds them at boot.
 *
 * It also reads call lists. Settings → Lists hung at "Reading the file's
 * header row…" for ever on a box with no phone account, because only the full engine ran the list pass. Nothing in it
 * needs a phone line (the file, the scrub's rules and the lists' own tables), so the idle engine runs it the same way,
 * beside its renewals, with the same outbound switches the scrub reads; a list is ready to call once an account is saved.
 * And, with Codefox Admin managing people, the same people fold: a fresh install is when the Owner adds people in Admin,
 * and Settings → People should not wait for each of them to sign in again.
 *
 * And it projects Reports. Every fresh install logs an event before any phone account
 * (the executor stopping on a restart), and with only the full engine projecting, Reports greyed every figure as
 * "behind the calls" and the console's Today waited on it at every read, until a provider was connected.
 *
 * Still refused at boot, as before: an environment holding part of an account (an operator's half-edited `.env`), and
 * a saved key the box no longer opens (`provider_credentials_unreadable`).
 */
type TwilioKeys = "TWILIO_ACCOUNT_SID" | "TWILIO_AUTH_TOKEN" | "TWILIO_API_KEY_SID" | "TWILIO_API_KEY_SECRET";
export function providerUnconfigured(e: Pick<Env, "CAPE_VOICE_DRIVER"> & Partial<Pick<Env, TwilioKeys>>, provider: ProviderConfig | null): boolean {
  // A partial Twilio set never reaches here: the schema refuses it (all four or none).
  if (e.CAPE_VOICE_DRIVER === "twilio") return !e.TWILIO_ACCOUNT_SID && !e.TWILIO_AUTH_TOKEN && !e.TWILIO_API_KEY_SID && !e.TWILIO_API_KEY_SECRET;
  return e.CAPE_VOICE_DRIVER === "telnyx" && provider !== null && provider.source !== "env" && provider.credentials === null;
}

/** What the idle engine says at boot, and so what an operator reading its log does next. */
export function unconfiguredWords(e: Env): string {
  return e.CAPE_VOICE_DRIVER === "twilio"
    ? "no Twilio account yet. Dispatch stays closed and no call is taken until TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, " +
      "TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET are set in the environment and the engine is recreated (docker compose up -d)"
    : "no phone account yet. Dispatch stays closed until one is saved in Settings → Provider (this engine then restarts to bind it)";
}

/** Twilio's account never arrives while the engine runs (it is the environment's), so its idle engine polls nothing. */
export const noSavedAccount = async (): Promise<ProviderConfig> => ({ source: "none", credentials: null, accountSid: null, generation: null });

export const RENEW_MS = 1000, PROVIDER_POLL_MS = 5000;

export interface IdleEngine {
  server: Server;
  /** Settles when the engine should exit: with the reason a saved account now binds, or rejects on lost authority. */
  done: Promise<string>;
  stop(): Promise<void>;
}

export async function idleWithoutProvider(e: Env, opts: { renewMs?: number; pollMs?: number; load?: () => Promise<ProviderConfig> } = {}): Promise<IdleEngine> {
  configureOutbound(outboundSwitches(e, process.env.NODE_ENV)); // the scrub's own-B2B-sales rule, as the full engine reads it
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
    void load().then(config => { if (config.credentials) settle("provider_saved"); }, fail).finally(() => { polling = false; });
  }, opts.pollMs ?? PROVIDER_POLL_MS);
  // As the full engine's list pass (`main.ts`): every 2 s, one list a pass; a list mid-check goes back to `queued` on stop.
  const lists = backgroundPass(stopped => processLists({ storageDir: e.STORAGE_DIR, stopped }),
    error => console.error(`Cape list pass failed: ${logSafe(error)}`));
  const listTimer = setInterval(() => { lists.kick(); }, 2000);
  lists.kick();
  // As the full engine's Reports projector (`main.ts`): it writes only `report_*`, so it needs no phone line either.
  const reports = backgroundPass(stopped => projectReports({ stopped, alert: projectorAlerts(engine) }),
    error => console.error(`Cape reports projector pass failed: ${logSafe(error)}`));
  const reportsTimer = setInterval(() => { reports.kick(); }, 2000);
  reports.kick();
  // As the full engine's people fold (`main.ts`): on start, then every 5 minutes; nothing scheduled while Cape manages people.
  const people = peopleAdminUrl(e) ? backgroundPass(async () => {
    const r = await syncPeopleFromAdmin();
    if (r && (r.changed || r.refused || r.reactivated)) console.log(`Cape people from Codefox Admin: ${JSON.stringify(r)}`);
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
    await reports.stop(); // at most the one projector transaction in flight
    await people?.stop(); // at most the one fold in flight
    await gate.stop(engine);
    await stopEngine(engine);
  })() };
}
