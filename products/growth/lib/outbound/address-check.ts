import { eq } from "drizzle-orm";
import { isEmail, normalizeEmail } from "@/lib/audience/email";
import type { AddressVerdict } from "@/lib/db/schema";
import { contacts, instanceSettings, prospects } from "@/lib/db/schema";
import type { DbOrTx } from "@/lib/db/client";
import { nodeDns, receivesMail, type DnsPort } from "@/lib/mail/dns";
import { ADDRESS_CHECK_WORDS } from "./words";

/**
 * Growth never probes a mail server to ask whether a mailbox exists: it gets the server listed, and Microsoft 365 and
 * Yahoo answer every probe the same. DNS is the only thing the check touches outside Growth.
 */

export const THROWAWAY_DOMAINS: ReadonlySet<string> = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "10minutemail.com",
  "tempmail.com",
  "temp-mail.org",
  "throwawaymail.com",
  "yopmail.com",
  "sharklasers.com",
  "getnada.com",
  "dispostable.com",
  "trashmail.com",
  "fakeinbox.com",
]);

const domainOf = (address: string): string => address.slice(address.lastIndexOf("@") + 1).trim().toLowerCase().replace(/\.+$/, "");

/** The check's answer: a verdict, and the sentence that says it (null when all is well). */
export type AddressCheck = { verdict: "ok"; words: null } | { verdict: Exclude<AddressVerdict, "ok">; words: string };

const of = (verdict: Exclude<AddressVerdict, "ok">): AddressCheck => ({ verdict, words: ADDRESS_CHECK_WORDS[verdict] });

export function addressProblem(address: string, extraThrowaway: readonly string[] = []): AddressCheck | null {
  if (!isEmail(address)) return of("invalid");
  const domain = domainOf(address);
  if (THROWAWAY_DOMAINS.has(domain) || extraThrowaway.includes(domain)) return of("throwaway");
  return null;
}

const DAY_MS = 86_400_000;
const mxCache = new Map<string, { at: number; receives: boolean | null }>();

/**
 * The names DNS never answers for the world (RFC 2606 and 6761): the box's own resolver is never asked about one, and
 * the check passes.
 */
const RESERVED = /(^|\.)(example|test|invalid|localhost|local)$|(^|\.)example\.(com|net|org)$/;

/** One ask of DNS per domain per day. */
export async function mxReceives(domain: string, opts: { dns?: DnsPort; now?: Date } = {}): Promise<boolean | null> {
  const key = domainOf(domain);
  // Tests never ask a real DNS server: every name reads as DNS that cannot answer.
  if (!opts.dns && (RESERVED.test(key) || process.env.NODE_ENV === "test")) return null;
  const now = (opts.now ?? new Date()).getTime();
  const had = mxCache.get(key);
  if (had && now - had.at < DAY_MS) return had.receives;
  const receives = await receivesMail(key, opts.dns ?? nodeDns());
  mxCache.set(key, { at: now, receives });
  return receives;
}

/**
 * Never asks DNS; unknown passes. For a check made under a lock, where DNS is never waited on: the engine asks again
 * before anything goes.
 */
export function mxFromCache(address: string, now: Date = new Date()): boolean {
  const had = mxCache.get(domainOf(address));
  return !(had && now.getTime() - had.at < DAY_MS && had.receives === false);
}

/** Only its plain "invalid" fails. */
export function fennecSaysInvalid(status: string | null | undefined): boolean {
  return typeof status === "string" && status.trim().toLowerCase() === "invalid";
}

export function fennecEmailStatus(record: unknown): string | null {
  if (!record || typeof record !== "object") return null;
  const said = (record as { emailStatus?: unknown }).emailStatus;
  return typeof said === "string" ? said : null;
}

/**
 * When DNS cannot answer the check passes: a check that could not be made changes nothing, and the engine asks again
 * before anything goes. The verdict is kept on the prospect.
 */
export async function checkAddress(
  dbx: DbOrTx,
  address: string,
  opts: { fennecStatus?: string | null; now?: Date; prospectId?: string | null; dns?: DnsPort; mx?: boolean } = {},
): Promise<AddressCheck> {
  const held = await prospectOf(dbx, address, opts.prospectId ?? null);
  const check = await verdictFor(dbx, address, opts, held?.record);
  if (held) await keepOnProspect(dbx, held.id, check, opts.now);
  return check;
}

async function verdictFor(
  dbx: DbOrTx,
  address: string,
  opts: { fennecStatus?: string | null; now?: Date; dns?: DnsPort; mx?: boolean },
  record: unknown,
): Promise<AddressCheck> {
  const [settings] = await dbx.select({ extra: instanceSettings.outreachExtraThrowaway }).from(instanceSettings).where(eq(instanceSettings.id, "default"));
  const problem = addressProblem(address, settings?.extra ?? []);
  if (problem) return problem;
  const receives = opts.mx !== undefined ? opts.mx : await mxReceives(domainOf(address), { dns: opts.dns, now: opts.now });
  if (receives === false) return of("no_mx");
  const fennecStatus = opts.fennecStatus !== undefined ? opts.fennecStatus : fennecEmailStatus(record);
  if (fennecSaysInvalid(fennecStatus)) return of("fennec_invalid");
  return { verdict: "ok", words: null };
}

async function prospectOf(dbx: DbOrTx, address: string, prospectId: string | null): Promise<{ id: string; record: unknown } | null> {
  const select = dbx.select({ id: prospects.id, record: contacts.fennecRecord }).from(prospects).innerJoin(contacts, eq(contacts.id, prospects.contactId));
  if (prospectId) {
    const [row] = await select.where(eq(prospects.id, prospectId));
    return row ?? null;
  }
  if (!isEmail(address)) return null;
  const [row] = await select.where(eq(contacts.normalizedEmail, normalizeEmail(address))).limit(1);
  return row ?? null;
}

async function keepOnProspect(dbx: DbOrTx, prospectId: string, check: AddressCheck, now?: Date): Promise<void> {
  await dbx
    .update(prospects)
    .set({ addressCheck: { verdict: check.verdict, at: (now ?? new Date()).toISOString() }, updatedAt: new Date() })
    .where(eq(prospects.id, prospectId));
}
