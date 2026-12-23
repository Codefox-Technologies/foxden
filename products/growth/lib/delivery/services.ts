import type { CheckOptions } from "@/lib/audit/write";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { mailServices, SUITE_SERVICE_ID, type MailServiceKind, type MailServiceSettings, type MailServiceUse } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { openServiceSecrets, sealServiceSecrets, type ServiceSecrets } from "./box";
import { domainCheckDeps } from "@/lib/mail/domains";
import { checkDomainsOn, copyToMain, domainsNotPassing } from "./domains";
import { MailHostBlockedError, MailHostUnresolvedError, mailPort, vetMailHost } from "./hosts";
import { restService, serviceBack } from "./failover";
import { practiceAllowed } from "./drivers/practice";
import type { CheckFound } from "./drivers/types";
import { driverFor, getServiceRow, openKey, type ServiceRow } from "./router";
import { SERVICE_REFUSE } from "./words";

/**
 * Adding a service, changing its connection and choosing the main or the fallback are a person's on the screen alone:
 * a key or a password never rides a tool, and routing every later email through another account is a person's
 * decision. Nothing is saved when the check does not pass.
 */

const NAMED: readonly MailServiceKind[] = ["ses", "postmark", "smtp"];

/** A person who can manage, never an agent. */
export function serviceManageRefusal(by: Pick<User, "role" | "kind">): string | null {
  if (by.kind === "agent") return SERVICE_REFUSE.agent;
  return canManage(by) ? null : SERVICE_REFUSE.manage;
}

export const serviceUseRefusal = (by: Pick<User, "role">): string | null => (canManage(by) ? null : SERVICE_REFUSE.manage);

export async function listServiceRows(dbx: DbOrTx): Promise<ServiceRow[]> {
  return dbx
    .select()
    .from(mailServices)
    .where(isNull(mailServices.archivedAt))
    .orderBy(sql`CASE ${mailServices.use} WHEN 'main' THEN 0 WHEN 'fallback' THEN 1 ELSE 2 END`, asc(mailServices.createdAt), asc(mailServices.id));
}

export interface ServiceInput {
  kind?: unknown;
  name?: unknown;
  region?: unknown;
  configurationSet?: unknown;
  accessKeyId?: unknown;
  secretAccessKey?: unknown;
  serverToken?: unknown;
  stream?: unknown;
  host?: unknown;
  port?: unknown;
  security?: unknown;
  user?: unknown;
  password?: unknown;
  practice?: unknown;
}

const text = (v: unknown, max = 255): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i;
const REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;
const SET_NAME = /^[A-Za-z0-9_-]{1,64}$/;

interface Parsed {
  kind: Exclude<MailServiceKind, "suite">;
  name: string;
  settings: MailServiceSettings;
  /** A field left blank on a change keeps the saved one. */
  secrets: ServiceSecrets;
  practice: boolean;
}

function parse(input: ServiceInput, kept: ServiceSecrets | null): Parsed | Refused {
  const kind = input.kind as Parsed["kind"];
  if (!(NAMED as readonly unknown[]).includes(kind)) return { error: SERVICE_REFUSE.kind };
  const name = text(input.name, 200);
  if (!name || name.length > 80) return { error: SERVICE_REFUSE.name };
  const practice = input.practice === true || input.practice === "on" || input.practice === "true";
  if (practice && !practiceAllowed()) return { error: SERVICE_REFUSE.practiceOff };
  const secret = (field: keyof ServiceSecrets, given: unknown) => text(given, 4096) || kept?.[field] || "";
  if (kind === "ses") {
    const region = text(input.region, 40);
    if (!REGION.test(region)) return { error: SERVICE_REFUSE.region };
    const configurationSet = text(input.configurationSet, 64);
    if (!SET_NAME.test(configurationSet)) return { error: SERVICE_REFUSE.configurationSet };
    const accessKeyId = secret("access_key_id", input.accessKeyId);
    const secretAccessKey = secret("secret_access_key", input.secretAccessKey);
    if (!practice && (!accessKeyId || !secretAccessKey)) return { error: SERVICE_REFUSE.sesKeys };
    return { kind, name, practice, settings: { region, configuration_set: configurationSet }, secrets: practice ? {} : { access_key_id: accessKeyId, secret_access_key: secretAccessKey } };
  }
  if (kind === "postmark") {
    const serverToken = secret("server_token", input.serverToken);
    if (!practice && !serverToken) return { error: SERVICE_REFUSE.postmarkToken };
    const stream = text(input.stream, 64);
    if (!/^[a-z0-9-]{1,64}$/i.test(stream)) return { error: SERVICE_REFUSE.stream };
    return { kind, name, practice, settings: { stream }, secrets: practice ? {} : { server_token: serverToken } };
  }
  const host = text(input.host, 253).toLowerCase();
  if (!HOST.test(host)) return { error: SERVICE_REFUSE.host };
  const port = Number(typeof input.port === "string" ? input.port.trim() : input.port);
  if (!Number.isInteger(port) || !mailPort("smtp", port)) return { error: SERVICE_REFUSE.port };
  const security = input.security;
  if (security !== "tls" && security !== "starttls") return { error: SERVICE_REFUSE.security };
  const user = text(input.user, 255);
  if (!user) return { error: SERVICE_REFUSE.user };
  const password = secret("password", input.password);
  if (!practice && !password) return { error: SERVICE_REFUSE.password };
  return { kind, name, practice, settings: { host, port, security, user }, secrets: practice ? {} : { password } };
}

async function checkParsed(id: string, parsed: Parsed): Promise<CheckFound & { blocked?: boolean }> {
  // A mail server's host goes through the outbound guard before anything is asked of it.
  if (parsed.kind === "smtp" && !parsed.practice) {
    try {
      await vetMailHost(parsed.settings.host ?? "");
    } catch (err) {
      if (err instanceof MailHostBlockedError) return { ok: false, blocked: true, cause: "setup", words: SERVICE_REFUSE.privateHost(err.host), maxRate: null, facts: {} };
      if (err instanceof MailHostUnresolvedError) return { ok: false, cause: "outage", words: err.message, maxRate: null, facts: {} };
      throw err;
    }
  }
  const service = { id, kind: parsed.kind, practice: parsed.practice, settings: parsed.settings, reports: "none" as const, reportsSettings: {} };
  return driverFor({ kind: parsed.kind, practice: parsed.practice }).check(service, parsed.secrets);
}

function checkedColumns(found: CheckFound, now: Date) {
  return { stateWords: found.words.slice(0, 300), checkedAt: now, lastCheck: found.facts, maxRate: found.maxRate && found.maxRate > 0 ? found.maxRate : null };
}

const withUnsubscribe = (settings: MailServiceSettings, found: CheckFound): MailServiceSettings =>
  typeof found.facts.unsubscribe === "string" ? { ...settings, unsubscribe: found.facts.unsubscribe } : settings;

/** Only a passing check is saved. Out of use until chosen. */
export async function addService(db: Db, by: User, input: ServiceInput, now: Date = new Date()): Promise<Refused | { id: string; found: CheckFound }> {
  const refused = serviceManageRefusal(by);
  if (refused) return { error: refused };
  const parsed = parse(input, null);
  if ("error" in parsed) return parsed;
  const id = newId("msv");
  const found = await checkParsed(id, parsed);
  if (!found.ok) return { error: found.blocked ? found.words : SERVICE_REFUSE.checkFailed(found.words) };
  try {
    await db.transaction(async (tx) => {
      await tx.insert(mailServices).values({
        id,
        kind: parsed.kind,
        name: parsed.name,
        settings: withUnsubscribe(parsed.settings, found),
        secretBox: parsed.practice ? null : sealServiceSecrets(id, parsed.secrets),
        reports: parsed.kind === "smtp" ? "none" : "own",
        state: "ready",
        practice: parsed.practice,
        createdBy: by.id,
        createdAt: now,
        updatedAt: now,
        ...checkedColumns(found, now),
      });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.service_added", targetType: "mail_service", targetId: id, meta: { kind: parsed.kind } });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: SERVICE_REFUSE.nameTaken(parsed.name) };
    throw err;
  }
  return { id, found };
}

/** A changed key is a new identity for what it sends next. */
export async function changeConnection(db: Db, by: User, id: string, input: ServiceInput, now: Date = new Date()): Promise<Refused | { found: CheckFound }> {
  const refused = serviceManageRefusal(by);
  if (refused) return { error: refused };
  const row = await getServiceRow(db, id);
  if (!row || row.archivedAt) return { error: SERVICE_REFUSE.notFound };
  if (row.kind === "suite") return { error: SERVICE_REFUSE.suite };
  const kept = row.secretBox ? openServiceSecrets(row.id, row.secretBox) : null;
  const parsed = parse({ ...input, kind: row.kind, practice: row.practice }, kept);
  if ("error" in parsed) return parsed;
  const found = await checkParsed(id, parsed);
  if (!found.ok) return { error: found.blocked ? found.words : SERVICE_REFUSE.checkFailed(found.words) };
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(mailServices)
        .set({
          name: parsed.name,
          settings: withUnsubscribe(parsed.settings, found),
          secretBox: parsed.practice ? null : sealServiceSecrets(id, parsed.secrets),
          state: row.state === "refused" ? "refused" : "ready",
          restCause: row.state === "refused" ? row.restCause : null,
          restingUntil: null,
          failuresInRow: 0,
          updatedAt: now,
          ...checkedColumns(found, now),
        })
        .where(eq(mailServices.id, id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.service_changed", targetType: "mail_service", targetId: id, meta: { kind: row.kind } });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: SERVICE_REFUSE.nameTaken(parsed.name) };
    throw err;
  }
  return { found };
}

/** Why a service may not carry Growth's mail as `use`, or null. */
export function useRefusal(row: ServiceRow, use: MailServiceUse): string | null {
  if (row.archivedAt) return SERVICE_REFUSE.notFound;
  if (use === "fallback" && row.use === "main") return SERVICE_REFUSE.mainIsNotFallback(row.name);
  if (row.state === "unreadable") return SERVICE_REFUSE.unreadable(row.name);
  if (row.kind === "suite") return null;
  if (row.state !== "ready") return SERVICE_REFUSE.notReady(row.name);
  if (row.kind === "ses" && row.lastCheck?.sandbox === true) return SERVICE_REFUSE.sandbox(row.name);
  if (row.kind === "postmark" && row.lastCheck?.stream_type !== "Broadcasts") return SERVICE_REFUSE.transactional(row.name, row.settings.stream ?? "");
  return null;
}

/**
 * The main it replaces becomes the fallback when that slot is empty, else goes out of use, as a fallback it replaces
 * does.
 */
export async function useService(db: Db, by: User, id: string, use: MailServiceUse, now: Date = new Date()): Promise<Refused | { replaced: { id: string; name: string; now: MailServiceUse | null } | null }> {
  const refused = serviceManageRefusal(by);
  if (refused) return { error: refused };
  return db.transaction(async (tx) => {
    // One choice at a time: two people choosing at once never leave two mains.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth.mail_services.use'))`);
    const row = await getServiceRow(tx, id);
    if (!row) return { error: SERVICE_REFUSE.notFound };
    const no = useRefusal(row, use);
    if (no) return { error: no };
    if (row.use === use) return { replaced: null };
    // Each live sender's domain must pass on it first.
    if (use === "main") {
      const failing = await domainsNotPassing(tx, id);
      if (failing.length) return { error: SERVICE_REFUSE.domainNotPassing(failing[0]!, row.name, failing.length) };
    }
    const live = await listServiceRows(tx);
    const holder = live.find((r) => r.use === use && r.id !== id) ?? null;
    const fallback = live.find((r) => r.use === "fallback" && r.id !== id) ?? null;
    await tx.update(mailServices).set({ use: null, updatedAt: now }).where(eq(mailServices.id, id));
    let replaced: { id: string; name: string; now: MailServiceUse | null } | null = null;
    if (holder) {
      const next: MailServiceUse | null = use === "main" && (!fallback || row.use === "fallback") ? "fallback" : null;
      await tx.update(mailServices).set({ use: next, updatedAt: now }).where(eq(mailServices.id, holder.id));
      replaced = { id: holder.id, name: holder.name, now: next };
    }
    await tx.update(mailServices).set({ use, updatedAt: now }).where(eq(mailServices.id, id));
    // In this transaction: readers of a domain's status read the main's.
    if (use === "main") await copyToMain(tx, id, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: use === "main" ? "mail.service_made_main" : "mail.service_made_fallback", targetType: "mail_service", targetId: id, meta: { kind: row.kind } });
    return { replaced };
  }).then(async (done) => {
    // A new fallback has every live domain checked on it at once.
    if (!("error" in done) && use === "fallback" && done.replaced !== undefined) await checkDomainsOn(db, id, domainCheckDeps(), now);
    return done;
  });
}

export function replacingWords(live: ServiceRow[], id: string, use: MailServiceUse): string | null {
  const row = live.find((r) => r.id === id);
  const holder = live.find((r) => r.use === use && r.id !== id);
  if (!row || !holder) return null;
  if (use === "fallback") return `${holder.name} stops being the fallback and goes out of use.`;
  const fallback = live.find((r) => r.use === "fallback" && r.id !== id);
  return !fallback || row.use === "fallback" ? `${holder.name} becomes the fallback.` : `${holder.name} goes out of use; ${fallback.name} stays the fallback.`;
}

/** Stopping is never held. With no fallback, every send pauses until a person chooses one. */
export async function stopUsingService(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { changed: boolean; main: { id: string; name: string } | null; why?: string }> {
  const refused = serviceUseRefusal(by);
  if (refused) return { error: refused };
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth.mail_services.use'))`);
    const row = await getServiceRow(tx, id);
    if (!row || row.archivedAt) return { error: SERVICE_REFUSE.notFound };
    const live = await listServiceRows(tx);
    const main = () => {
      const m = live.find((r) => r.use === "main" && r.id !== id);
      return m ? { id: m.id, name: m.name } : null;
    };
    if (!row.use) return { changed: false, main: main() };
    await tx.update(mailServices).set({ use: null, updatedAt: now }).where(eq(mailServices.id, id));
    let promoted: { id: string; name: string } | null = main();
    let why: string | undefined;
    if (row.use === "main") {
      const fallback = live.find((r) => r.use === "fallback");
      // The fallback becomes the main only where every live sender's domain passes on it; otherwise nothing is main and
      // sends pause until a person chooses.
      const failing = fallback ? await domainsNotPassing(tx, fallback.id) : [];
      if (fallback && failing.length === 0) {
        await tx.update(mailServices).set({ use: "main", updatedAt: now }).where(eq(mailServices.id, fallback.id));
        await copyToMain(tx, fallback.id, now);
        promoted = { id: fallback.id, name: fallback.name };
      } else {
        promoted = null;
        if (fallback) why = SERVICE_REFUSE.fallbackNotPromoted(failing[0]!, fallback.name, failing.length);
      }
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.service_stopped", targetType: "mail_service", targetId: id, meta: { kind: row.kind, was: row.use, fallback_now_main: row.use === "main" && promoted !== null } });
    return { changed: true, main: promoted, ...(why ? { why } : {}) };
  });
}

/** Its key and webhook password are cleared; its row stays, as messages name it. */
export async function removeService(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { removed: true; name: string }> {
  const refused = serviceUseRefusal(by);
  if (refused) return { error: refused };
  const row = await getServiceRow(db, id);
  if (!row || row.archivedAt) return { error: SERVICE_REFUSE.notFound };
  if (row.kind === "suite" || row.id === SUITE_SERVICE_ID) return { error: SERVICE_REFUSE.suite };
  if (row.use) return { error: SERVICE_REFUSE.inUse(row.name) };
  await db.transaction(async (tx) => {
    const [gone] = await tx
      .update(mailServices)
      .set({ archivedAt: now, secretBox: null, reportsBox: null, updatedAt: now })
      .where(and(eq(mailServices.id, id), isNull(mailServices.use), isNull(mailServices.archivedAt)))
      .returning({ id: mailServices.id });
    if (gone) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.service_removed", targetType: "mail_service", targetId: id, meta: { kind: row.kind } });
  });
  return { removed: true, name: row.name };
}

/**
 * It sends nothing. A provider that stopped the account makes it refused; any other failure leaves a ready service
 * not checked. A person's check writes an activity entry; the worker's does not.
 */
export async function checkService(db: Db, by: User | null, id: string, now: Date = new Date(), options: CheckOptions = {}): Promise<Refused | { found: CheckFound; row: ServiceRow }> {
  if (by) {
    const refused = serviceUseRefusal(by);
    if (refused) return { error: refused };
  }
  const row = await getServiceRow(db, id);
  if (!row || row.archivedAt) return { error: SERVICE_REFUSE.notFound };
  const found = await runCheck(db, row);
  if (options.reportTransient && !found.ok && (found.cause === "outage" || found.cause === "capacity" || found.facts.unreadable)) {
    return { error: found.words };
  }
  // The managers hear a rest's end once. A service in use that fails its check rests, as a send's refusal would rest
  // it.
  if (found.ok && row.state === "resting") await serviceBack(db, row, now);
  if (!found.ok && row.use && row.state === "ready" && found.cause && found.facts.unreadable !== true) {
    const live = await listServiceRows(db);
    const other = live.find((r) => r.use && r.id !== row.id && r.state === "ready");
    await restService(db, row, found.cause, found.words, now, { fallback: other?.name ?? null });
    const rested = (await getServiceRow(db, id))!;
    await db.update(mailServices).set({ ...checkedColumns(found, now), updatedAt: now }).where(eq(mailServices.id, id));
    if (by && !options.batch) await writeAudit(db, { actor: { type: "user", id: by.id }, action: "mail.service_checked", targetType: "mail_service", targetId: id, meta: { kind: row.kind, passed: false } });
    return { found, row: rested };
  }
  const next = nextState(found.ok && row.state === "resting" ? { ...row, state: "ready" } : row, found);
  await db.transaction(async (tx) => {
    await tx
      .update(mailServices)
      .set({
        ...checkedColumns(found, now),
        settings: withUnsubscribe(row.settings, found),
        ...next,
        updatedAt: now,
      })
      .where(eq(mailServices.id, id));
    if (by && !options.batch) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.service_checked", targetType: "mail_service", targetId: id, meta: { kind: row.kind, passed: found.ok } });
  });
  return { found, row: { ...row, ...next } };
}

export async function runCheck(dbx: DbOrTx, row: ServiceRow): Promise<CheckFound> {
  if (row.kind === "suite") return suiteCheck();
  const secrets = await openKey(dbx, row);
  if (!secrets) return { ok: false, cause: "key", words: SERVICE_REFUSE.unreadable(row.name), maxRate: null, facts: { unreadable: true } };
  return driverFor(row).check({ id: row.id, kind: row.kind, practice: row.practice, settings: row.settings, reports: row.reports, reportsSettings: row.reportsSettings }, secrets);
}

/** Resend's key was checked by Admin when it was saved, and a send-only key cannot be asked again. */
async function suiteCheck(): Promise<CheckFound> {
  const { mailService } = await import("@/lib/email/transport");
  const mail = mailService();
  if (!mail.on) return { ok: false, cause: "setup", words: "No mail service is set for this server.", maxRate: null, facts: { provider: mail.provider } };
  return { ok: true, words: mail.provider === "captured" ? "The test mailbox takes every message." : "Set up for every app on this server.", maxRate: null, facts: { provider: mail.provider } };
}

function nextState(row: ServiceRow, found: CheckFound): Pick<ServiceRow, "state" | "restCause" | "restingUntil" | "failuresInRow"> {
  if (found.ok) return { state: "ready", restCause: null, restingUntil: null, failuresInRow: 0 };
  if (found.facts.unreadable === true) return { state: "unreadable", restCause: null, restingUntil: null, failuresInRow: row.failuresInRow };
  if (found.cause === "reputation") return { state: "refused", restCause: "reputation", restingUntil: null, failuresInRow: row.failuresInRow };
  if (row.state === "resting" || row.state === "refused") return { state: row.state, restCause: row.restCause, restingUntil: row.restingUntil, failuresInRow: row.failuresInRow };
  if (row.kind === "suite") return { state: row.state, restCause: null, restingUntil: null, failuresInRow: row.failuresInRow };
  return { state: "unchecked", restCause: null, restingUntil: null, failuresInRow: row.failuresInRow };
}
