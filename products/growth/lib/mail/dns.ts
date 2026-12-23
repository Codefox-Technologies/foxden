import { Resolver } from "node:dns/promises";
import { practiceDns } from "@/lib/practice-guard/dns";
import { practiceGuardOn } from "@/lib/practice-guard/guard";
import type { ResendDomain } from "@codefox/shared/email/resend.ts";
import { HEAD } from "@/lib/brand/head";

/**
 * Whether a sending domain is set up for mail to arrive, with the exact record to add where one is missing.
 * - SPF says which servers may send. With Resend it is a TXT (and an MX) on the `send.` subdomain, the bounce
 * address; with a mail server of your own, a TXT on the domain itself.
 * - DKIM is the key mail is signed with: `resend._domainkey.`, or a mail server's own `<selector>._domainkey.`.
 * - DMARC is a TXT at `_dmarc.` on the domain or the company's domain above it, and only works when SPF or DKIM lines
 * up with the From address.
 * Resend's own answer for SPF and DKIM is preferred when the key may read domains; a send-only key cannot ask, so DNS
 * is read and the check says what it could not confirm.
 * The company's domain above a subdomain is its last two labels: a domain under a two-part suffix (`example.co.uk`)
 * only asks one name too many, which answers nothing.
 */

/**
 * DNS, as the checks read it. `txt` answers each TXT record whole, `[]` when there is none, and throws when DNS could
 * not answer. `cname` and `mx` are optional: without `cname` the check says what it could not confirm.
 */
export interface DnsPort {
  txt(name: string): Promise<string[]>;
  cname?(name: string): Promise<string[]>;
  mx?(name: string): Promise<Array<{ exchange: string; priority: number }>>;
}

/** No such name, or no TXT record at it: an answer, not a failure. */
const NO_RECORD = new Set(["ENODATA", "ENOTFOUND", "NXDOMAIN", "ENONAME"]);

/** A short timeout, so a slow DNS server cannot hold a page open. */
export function nodeDns(): DnsPort {
  if (practiceGuardOn()) return practiceDns();
  const resolver = new Resolver({ timeout: 4_000, tries: 2 });
  return {
    async txt(name) {
      try {
        return (await resolver.resolveTxt(name)).map((chunks) => chunks.join(""));
      } catch (err) {
        if (NO_RECORD.has((err as NodeJS.ErrnoException).code ?? "")) return [];
        throw err;
      }
    },
    async cname(name) {
      try {
        return await resolver.resolveCname(name);
      } catch (err) {
        if (NO_RECORD.has((err as NodeJS.ErrnoException).code ?? "")) return [];
        throw err;
      }
    },
    async mx(name) {
      try {
        return await resolver.resolveMx(name);
      } catch (err) {
        if (NO_RECORD.has((err as NodeJS.ErrnoException).code ?? "")) return [];
        throw err;
      }
    },
  };
}

export type RecordState = "pass" | "fail" | "unknown";

/** A DNS record a person adds at their DNS provider. `value` null: the provider of the mail service gives it. */
export interface RecordToAdd {
  type: "TXT" | "MX" | "CNAME";
  name: string;
  value: string | null;
  priority?: number;
}

export interface RecordCheck {
  state: RecordState;
  sentence: string;
  found: string | null;
  /** Empty when it passes or when nothing can be added from here. */
  add: RecordToAdd[];
  /** DNS did not answer (a timeout, a server failure): not known, which is never a failure. */
  unread?: boolean;
}

export interface DmarcCheck extends RecordCheck {
  policy: "none" | "quarantine" | "reject" | null;
  /** The domain's own `_dmarc.`, or the company's domain above it. */
  at: string | null;
  /** Whether SPF or DKIM lines up with the domain mail comes from; null when there is no record to judge by. */
  aligned: boolean | null;
}

export interface DomainCheck {
  via: "resend" | "ses" | "dns";
  spf: RecordCheck;
  dkim: RecordCheck;
  dmarc: DmarcCheck;
  /** About the check itself (a key that may only send, a domain Resend does not know). */
  note: string | null;
}

/** Resend's reader answers `send_only` for a key that may only send. */
export type CheckProvider =
  | { kind: "resend"; lookup: (domain: string) => Promise<ResendDomain | null | "send_only"> }
  | { kind: "smtp"; spfAt?: string | null }
  | { kind: "none" }
  | { kind: "ses"; region: string; identity: (domain: string) => Promise<SesIdentityRead | null> }
  | { kind: "postmark"; selector: string | null };

export interface SesIdentityRead {
  dkimStatus: string | null;
  dkimTokens: string[];
  signingHostedZone: string | null;
  mailFromDomain: string | null;
  mailFromStatus: string | null;
}

export interface CheckDeps {
  dns: DnsPort;
  provider: CheckProvider;
}

export const domainKey = (raw: string): string => raw.trim().toLowerCase().replace(/\.+$/, "");

/**
 * Whether a domain receives mail: a domain nobody can reply to is not an address to write to. No MX records, or only
 * the null MX, answers false; DNS itself not answering is null, never a failure: the caller keeps the last thing it
 * knew.
 */
export async function receivesMail(rawDomain: string, dns: DnsPort): Promise<boolean | null> {
  const domain = domainKey(rawDomain);
  // A port without `mx` reads no MX (the port's note): it never falls through to the box's own resolver.
  if (!dns.mx) return null;
  try {
    const records = await dns.mx(domain);
    // The null MX (RFC 7505, `0 .`, which Node reads as an empty exchange) says the domain takes no mail.
    return records.some((r) => r.exchange !== "" && r.exchange !== ".");
  } catch {
    return null;
  }
}

export function organisationOf(domain: string): string {
  return domain.split(".").slice(-2).join(".");
}

const COULD_NOT_READ = `${HEAD.name} could not read DNS for this just now. Check again in a minute.`;
const UNREAD: RecordCheck = { state: "unknown", sentence: COULD_NOT_READ, found: null, add: [], unread: true };

/** Each TXT record at `name` that starts with `prefix`, or null when DNS could not answer. */
async function recordsAt(dns: DnsPort, name: string, prefix: RegExp): Promise<string[] | null> {
  try {
    return (await dns.txt(name)).map((r) => r.trim()).filter((r) => prefix.test(r));
  } catch {
    return null;
  }
}

const SPF = /^v=spf1(\s|$)/i;
const DMARC = /^v=DMARC1\s*(;|$)/i;

/** One record on the domain, which does not let everyone send. */
async function spfOwnServer(domain: string, dns: DnsPort): Promise<RecordCheck> {
  const found = await recordsAt(dns, domain, SPF);
  if (found === null) return UNREAD;
  // The value names the mail server's own include (`v=spf1 include:<theirs> ~all`), which only its provider knows.
  const add: RecordToAdd[] = [{ type: "TXT", name: domain, value: null }];
  if (found.length === 0) {
    return {
      state: "fail",
      sentence: `${domain} has no SPF record, so mail servers cannot tell that your mail server may send for it. Add a TXT record that names your mail server: your mail provider gives the include to use.`,
      found: null,
      add,
    };
  }
  if (found.length > 1) {
    return {
      state: "fail",
      sentence: `${domain} has ${found.length} SPF records, and mail servers ignore them all when there is more than one. Merge them into one record.`,
      found: found.join("\n"),
      add: [],
    };
  }
  const record = found[0]!;
  if (/(^|\s)\+?all(\s|$)/i.test(record)) {
    return { state: "fail", sentence: `${domain}'s SPF record ends in +all, which lets anyone send as you. End it in ~all or -all.`, found: record, add: [] };
  }
  return {
    state: "pass",
    sentence: `${domain} has an SPF record. Check that it names the mail server ${HEAD.name} sends through: ${HEAD.name} cannot tell which servers that is.`,
    found: record,
    add: [],
  };
}

async function spfResendDns(domain: string, dns: DnsPort): Promise<RecordCheck> {
  const name = `send.${domain}`;
  const found = await recordsAt(dns, name, SPF);
  if (found === null) return UNREAD;
  const record = found.find((r) => /include:amazonses\.com/i.test(r)) ?? null;
  if (record) return { state: "pass", sentence: `${name} has the SPF record that lets Resend send for ${domain}.`, found: record, add: [] };
  return {
    state: "fail",
    sentence: `${name} has no SPF record that lets Resend send for ${domain}. Add the SPF records Resend shows for this domain (a TXT record and an MX record on ${name}).`,
    found: found[0] ?? null,
    add: [{ type: "TXT", name, value: "v=spf1 include:amazonses.com ~all" }],
  };
}

async function dkimDns(domain: string, dns: DnsPort, selector: string | null, by: "resend" | "own" | "postmark"): Promise<RecordCheck> {
  if (!selector) {
    return {
      state: "unknown",
      sentence:
        by === "postmark"
          ? `Name the DKIM selector Postmark signs with for ${domain} (its Sender Signatures page shows it, such as 20231201123456pm), so ${HEAD.name} can look the key up.`
          : `Name the DKIM selector your mail server signs with (its setup page says it), so ${HEAD.name} can look the key up.`,
      found: null,
      add: [],
    };
  }
  const name = `${selector}._domainkey.${domain}`;
  const found = await recordsAt(dns, name, /(^|;)\s*(v=DKIM1|k=|p=)/i);
  if (found === null) return UNREAD;
  const key = found.find((r) => /(^|;)\s*p=[^;\s]+/i.test(r)) ?? null;
  if (key) return { state: "pass", sentence: `${name} has the key mail from ${domain} is signed with.`, found: key, add: [] };
  const where = by === "resend" ? "Copy the DKIM record Resend shows for this domain" : by === "postmark" ? "Copy the DKIM record Postmark shows for this domain" : "Copy the DKIM record your mail server gives you";
  return {
    state: "fail",
    sentence:
      found.length > 0
        ? `${name} has a DKIM record with an empty key, which says the key was withdrawn. ${where}.`
        : `${name} has no DKIM key, so mail from ${domain} cannot be checked as yours. ${where}.`,
    found: found[0] ?? null,
    add: [{ type: "TXT", name, value: null }],
  };
}

/** Resend gives some record names relative to the domain. */
function whole(name: string, domain: string): string {
  const n = domainKey(name);
  if (!n || n === "@") return domain;
  return n === domain || n.endsWith(`.${domain}`) ? n : `${n}.${domain}`;
}

/** One of SPF or DKIM as Resend reports it: every record of that kind it has verified, or the ones still to add. */
function fromResend(domain: string, found: ResendDomain, kind: "SPF" | "DKIM"): RecordCheck {
  const records = found.records.filter((r) => r.record === kind && (kind === "DKIM" || r.type === "TXT" || r.type === "MX"));
  const missing = records.filter((r) => r.status !== "verified");
  const what = kind === "SPF" ? "the records that let it send" : "the key mail is signed with";
  if (records.length > 0 && missing.length === 0) {
    return { state: "pass", sentence: `Resend has verified ${what} for ${domain}.`, found: records.map((r) => `${whole(r.name, domain)} ${r.type}`).join("\n"), add: [] };
  }
  const checking = missing.some((r) => r.status === "pending");
  return {
    state: "fail",
    sentence: checking
      ? `Resend is still checking ${what} for ${domain}. If you have not added them yet, add these at your DNS provider.`
      : `Resend has not verified ${what} for ${domain} yet. Add these at your DNS provider; Resend checks them again by itself.`,
    found: null,
    add: missing.map((r) => ({
      type: (["TXT", "MX", "CNAME"].includes(r.type) ? r.type : "TXT") as RecordToAdd["type"],
      name: whole(r.name, domain),
      value: r.value.replace(/^"(.*)"$/, "$1"),
      ...(r.priority !== undefined ? { priority: r.priority } : {}),
    })),
  };
}

function dmarcTags(record: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const part of record.split(";")) {
    const at = part.indexOf("=");
    if (at > 0) tags[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim();
  }
  return tags;
}

const POLICIES = new Set(["none", "quarantine", "reject"]);

/**
 * DMARC: the record on the domain's own `_dmarc.`, else on the company's domain above it (whose `sp=`, else `p=`,
 * covers its subdomains), and whether SPF or DKIM lines up under the record's alignment rules (relaxed unless
 * `adkim=s` or `aspf=s`).
 */
async function dmarcDns(domain: string, dns: DnsPort, lined: { dkim: boolean; spf: boolean; spfAt: string }): Promise<DmarcCheck> {
  const add: RecordToAdd[] = [{ type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none" }];
  const none = (sentence: string, state: RecordState = "fail"): DmarcCheck => ({ state, sentence, found: null, add: state === "fail" ? add : [], policy: null, at: null, aligned: null });
  let at = domain;
  let found: string[] | null = [];
  for (;;) {
    found = await recordsAt(dns, `_dmarc.${at}`, DMARC);
    if (found === null) return { ...none(COULD_NOT_READ, "unknown"), unread: true };
    if (found.length > 0) break;
    const parent = at.split(".").slice(1);
    if (parent.length < 2) return none(`${domain} has no DMARC record, and neither has the domain above it. Mailbox providers now ask bulk senders for one: add this TXT record.`);
    at = parent.join(".");
  }
  const name = `_dmarc.${at}`;
  if (found.length > 1) {
    return { ...none(`${name} has ${found.length} DMARC records, and mail servers ignore them all when there is more than one. Keep one.`), found: found.join("\n"), add: [], at };
  }
  const record = found[0]!;
  const tags = dmarcTags(record);
  const raw = (at === domain ? tags.p : (tags.sp ?? tags.p))?.toLowerCase();
  const policy = raw && POLICIES.has(raw) ? (raw as DmarcCheck["policy"]) : null;
  if (!policy) {
    return { state: "fail", sentence: `${name} has a DMARC record with no policy that mail servers understand. It needs p=none, p=quarantine or p=reject.`, found: record, add, policy: null, at, aligned: null };
  }
  // DKIM is signed as the domain itself, so it lines up under either rule. SPF's address is on `spfAt`, which lines up
  // strictly only when it is the domain, and relaxed when it shares the company's domain.
  const spfLined = lined.spf && (tags.aspf?.toLowerCase() === "s" ? lined.spfAt === domain : organisationOf(lined.spfAt) === organisationOf(domain));
  const aligned = lined.dkim || spfLined;
  const where = at === domain ? name : `${name}, the company's domain above ${domain},`;
  if (!aligned) {
    return {
      state: "fail",
      sentence: `${where} has a DMARC record with the policy ${policy}, but neither SPF nor DKIM lines up with ${domain} yet, so mail would fail it. Fix those first.`,
      found: record,
      add: [],
      policy,
      at,
      aligned: false,
    };
  }
  return {
    state: "pass",
    sentence:
      policy === "none"
        ? `${where} has a DMARC record, and your mail lines up with it. Its policy is none: it watches and reports, and asks mail servers to change nothing. Move it to quarantine once your mail passes.`
        : `${where} has a DMARC record with the policy ${policy}, and your mail lines up with it.`,
    found: record,
    add: [],
    policy,
    at,
    aligned: true,
  };
}

/** DKIM as Amazon SES reports it: Easy DKIM's status, and the three CNAMEs into its signing zone. */
function dkimFromSes(domain: string, found: SesIdentityRead): RecordCheck {
  const zone = found.signingHostedZone ?? "dkim.amazonses.com";
  const add: RecordToAdd[] = found.dkimTokens.map((t) => ({ type: "CNAME", name: `${t}._domainkey.${domain}`, value: `${t}.${zone}` }));
  switch (found.dkimStatus) {
    case "SUCCESS":
      return { state: "pass", sentence: `Amazon SES has verified the key mail from ${domain} is signed with.`, found: add.map((r) => r.name).join("\n"), add: [] };
    case "PENDING":
      return { state: "fail", sentence: `Amazon SES is still looking for the DKIM records of ${domain}. If you have not added them yet, add these three CNAME records at your DNS provider.`, found: null, add };
    case "FAILED":
      return { state: "fail", sentence: `Amazon SES could not find the DKIM records of ${domain} and stopped looking. Add these three CNAME records, then start the check again in SES.`, found: null, add };
    case "TEMPORARY_FAILURE":
      return { state: "fail", sentence: `Amazon SES could not read the DKIM records of ${domain} just now, and keeps trying. Check that these three CNAME records are there.`, found: null, add };
    default:
      return { state: "fail", sentence: `Easy DKIM is not on for ${domain} in Amazon SES. Turn it on in SES (Identities), then add the three CNAME records it shows.`, found: null, add };
  }
}

/** The custom MAIL FROM domain lines SPF up with the domain the mail comes from. */
function spfFromSes(domain: string, region: string, found: SesIdentityRead): RecordCheck {
  const at = found.mailFromDomain;
  const records = (name: string): RecordToAdd[] => [
    { type: "MX", name, value: `feedback-smtp.${region}.amazonses.com`, priority: 10 },
    { type: "TXT", name, value: "v=spf1 include:amazonses.com ~all" },
  ];
  if (!at) {
    return {
      state: "fail",
      sentence: `${domain} has no custom MAIL FROM domain in Amazon SES, so SPF does not line up with it. Set one in SES, such as bounce.${domain}, and add its two records.`,
      found: null,
      add: records(`bounce.${domain}`),
    };
  }
  if (found.mailFromStatus === "SUCCESS") return { state: "pass", sentence: `Amazon SES has verified ${at} as the MAIL FROM domain, so SPF lines up with ${domain}.`, found: at, add: [] };
  return {
    state: "fail",
    sentence:
      found.mailFromStatus === "PENDING"
        ? `Amazon SES is still looking for the records of the MAIL FROM domain ${at}. If you have not added them yet, add these two.`
        : `Amazon SES could not find the records of the MAIL FROM domain ${at}. Add these two at your DNS provider.`,
    found: null,
    add: records(at),
  };
}

/** Postmark's Return-Path, `pm-bounces.<domain>`, a CNAME to Postmark: it lines SPF up with the domain. */
async function spfPostmark(domain: string, dns: DnsPort): Promise<RecordCheck> {
  const name = `pm-bounces.${domain}`;
  const add: RecordToAdd[] = [{ type: "CNAME", name, value: "pm.mtasv.net" }];
  if (!dns.cname) return { state: "unknown", sentence: `${HEAD.name} could not read the Return-Path record of ${domain} here.`, found: null, add: [], unread: true };
  let found: string[];
  try {
    found = (await dns.cname(name)).map((n) => domainKey(n));
  } catch {
    return UNREAD;
  }
  if (found.includes("pm.mtasv.net")) return { state: "pass", sentence: `${name} points at Postmark, so bounces come back to Postmark and SPF lines up with ${domain}.`, found: found.join("\n"), add: [] };
  return {
    state: "fail",
    sentence: `${name} does not point at Postmark, so SPF does not line up with ${domain}. Add this CNAME record, then verify the Return-Path in Postmark.`,
    found: found[0] ?? null,
    add,
  };
}

/**
 * Whether a domain takes mail (its MX records): an outreach domain must, since the people written to answer there. A
 * null MX (`.` alone, RFC 7505) says it takes none. DNS that could not answer is `unknown`, never a failure.
 */
export async function checkMx(rawDomain: string, deps: { dns: DnsPort }): Promise<RecordCheck> {
  const domain = domainKey(rawDomain);
  const add: RecordToAdd[] = [{ type: "MX", name: domain, value: null }];
  if (!deps.dns.mx) return { state: "unknown", sentence: `${HEAD.name} could not read the mail servers of ${domain} here.`, found: null, add: [], unread: true };
  let found: Array<{ exchange: string; priority: number }>;
  try {
    found = await deps.dns.mx(domain);
  } catch {
    return UNREAD;
  }
  const servers = found.filter((r) => domainKey(r.exchange) !== "").sort((a, b) => a.priority - b.priority);
  if (servers.length === 0) {
    return {
      state: "fail",
      sentence:
        found.length > 0
          ? `${domain} says it takes no mail (a null MX record), so nobody can answer mail sent from it. Point its MX records at your mail provider.`
          : `${domain} has no MX record, so nobody can answer mail sent from it. Add the MX records your mail provider gives for this domain.`,
      found: null,
      add,
    };
  }
  return {
    state: "pass",
    sentence: `${domain} takes mail: replies arrive at ${domainKey(servers[0]!.exchange)}.`,
    found: servers.map((r) => `${r.priority} ${domainKey(r.exchange)}`).join("\n"),
    add: [],
  };
}

/**
 * Check a domain: SPF, DKIM, then DMARC, which judges by the first two. Failing means a record answered and is wrong
 * or missing. A lookup that could not be made with nothing else wrong is `could_not_check`: never a failure, and the
 * domain keeps its last result.
 */
export async function checkDomain(
  rawDomain: string,
  deps: CheckDeps,
  opts: { dkimSelector?: string | null } = {},
): Promise<{ status: "passing" | "failing" | "could_not_check"; check: DomainCheck }> {
  const domain = domainKey(rawDomain);
  const { dns, provider } = deps;
  let spf: RecordCheck;
  let dkim: RecordCheck;
  let via: DomainCheck["via"] = "dns";
  let note: string | null = null;
  let spfAt = domain;

  if (provider.kind === "ses") {
    let found: SesIdentityRead | null | "unreachable";
    try {
      found = await provider.identity(domain);
    } catch {
      found = "unreachable";
    }
    if (found === "unreachable") {
      spf = UNREAD;
      dkim = { ...UNREAD, sentence: `Amazon SES could not be reached just now, so ${HEAD.name} could not read its record of ${domain}. Check again in a minute.` };
    } else if (found === null) {
      via = "ses";
      const sentence = `Amazon SES does not know ${domain} yet, and will not send from it. Add the domain in SES (Identities) with Easy DKIM and a custom MAIL FROM domain: SES then shows the records to add.`;
      spf = { state: "fail", sentence, found: null, add: [] };
      dkim = { state: "fail", sentence: "Amazon SES gives the DKIM records once the domain is added there.", found: null, add: [] };
    } else {
      via = "ses";
      dkim = dkimFromSes(domain, found);
      spf = spfFromSes(domain, provider.region, found);
      spfAt = found.mailFromDomain ?? `amazonses.com`;
    }
  } else if (provider.kind === "postmark") {
    spfAt = `pm-bounces.${domain}`;
    spf = await spfPostmark(domain, dns);
    dkim = await dkimDns(domain, dns, provider.selector?.trim() || null, "postmark");
  } else if (provider.kind === "resend") {
    spfAt = `send.${domain}`;
    let found: ResendDomain | null | "send_only" | "unreachable";
    try {
      found = await provider.lookup(domain);
    } catch {
      found = "unreachable";
    }
    if (found === "send_only" || found === "unreachable") {
      note =
        found === "send_only"
          ? `Your Resend key may only send, so ${HEAD.name} read DNS itself and could not ask Resend whether it has verified these records.`
          : `Resend could not be reached just now, so ${HEAD.name} read DNS itself.`;
      spf = await spfResendDns(domain, dns);
      dkim = await dkimDns(domain, dns, "resend", "resend");
    } else if (found === null) {
      via = "resend";
      const sentence = `Resend does not know ${domain} yet, and will not send from it. Add the domain in Resend (Domains): it then shows the records to add, and this check reads them.`;
      spf = { state: "fail", sentence, found: null, add: [] };
      dkim = { state: "fail", sentence: "Resend gives the DKIM record once the domain is added there.", found: null, add: [] };
    } else {
      via = "resend";
      spf = fromResend(domain, found, "SPF");
      dkim = fromResend(domain, found, "DKIM");
    }
  } else {
    // A mail server: SPF where its bounces go (the bounce mailbox's domain, when its reports come there), else the domain.
    const at = provider.kind === "smtp" && provider.spfAt ? domainKey(provider.spfAt) : domain;
    spfAt = at;
    spf = await spfOwnServer(at, dns);
    dkim = await dkimDns(domain, dns, opts.dkimSelector?.trim() || null, "own");
    if (provider.kind === "none") note = "No mail service is set up yet, so the records were checked as for a mail server of your own.";
  }

  const dmarc = await dmarcDns(domain, dns, { dkim: dkim.state === "pass", spf: spf.state === "pass", spfAt });
  const unread = Boolean(spf.unread || dkim.unread || dmarc.unread);
  // What answered and is wrong. DMARC's "neither lines up" is not known while SPF or DKIM could not be read.
  const wrong = [spf, dkim].some((r) => !r.unread && r.state !== "pass") || (!dmarc.unread && dmarc.state !== "pass" && !(unread && dmarc.aligned === false));
  const status = spf.state === "pass" && dkim.state === "pass" && dmarc.state === "pass" ? "passing" : wrong || !unread ? "failing" : "could_not_check";
  return { status, check: { via, spf, dkim, dmarc, note } };
}
