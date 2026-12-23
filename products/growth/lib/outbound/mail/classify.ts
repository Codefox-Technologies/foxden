import PostalMime from "postal-mime";
import { getDomain } from "tldts";
import { classifyMailboxMessage } from "@/lib/delivery/mailbox/classify";
import type { OutreachMailboxProvider, OutreachMessageKind } from "@/lib/db/schema";

/**
 * Pure: no AI decides a kind here. A hard bounce whose status or words name a policy or an authentication refusal is
 * `blocked` (the mailbox pauses), not the person's; a complaint is the person's no. Nothing automatic is ever
 * answered automatically. A person's own words holding a stop word is `stop_request`: Growth errs on the side of the
 * person.
 */

export type ClassifiedKind = Extract<OutreachMessageKind, "reply" | "auto_reply" | "out_of_office" | "bounce_hard" | "bounce_soft" | "blocked" | "stop_request">;

export interface OutreachClassified {
  kind: ClassifiedKind;
  from: string | null;
  to: string | null;
  subject: string;
  messageId: string | null;
  inReplyTo: string | null;
  /** `In-Reply-To`, `References`, and a report's returned headers. */
  refs: string[];
  /** Without what they quoted. */
  ownText: string;
  /** It has effect only when it returns a message the mailbox sent. */
  report: boolean;
  /** The receiving provider's own Authentication-Results (`senderAuthenticated`). */
  authenticated: boolean;
  /** For a bounce. */
  recipient: string | null;
  status: string | null;
  /** The one it names, else five business days on. */
  returnsOn: Date | null;
  /** False: the five business days. */
  returnRead: boolean;
}

const MESSAGE_ID = /<[^<>\s]+>/g;
const idsIn = (value: string | undefined | null): string[] => [...(value ?? "").matchAll(MESSAGE_ID)].map((m) => m[0]);

/** A block notice, never one person's address (5.7.x, or words that say so). */
const BLOCK_STATUS = /^5\.7\.\d+$/;
const BLOCK_WORDS = /\b(blocked|blacklist|block ?list|spamhaus|policy|reputation|not authori[sz]ed|authentication|unauthenticated|dmarc|spf|dkim|rejected for spam|message rejected as spam)\b/i;

const AWAY_SUBJECT = /^\s*(automatic reply|automatische antwort|réponse automatique|respuesta automática|resposta automática|outomatiese antwoord|out of (the )?office|abwesen|absence|ausente|ausência|afwesig|on (annual )?leave|vacation|holiday)/i;
const AWAY_WORDS = /\b(out of (the )?office|on (annual |parental |maternity )?leave|away (from|until)|on holiday|on vacation|back (in the office )?on|returning (on )?|I return on|I will be back|nicht im büro|abwesend|en congé|absent jusqu|de vacaciones|fora do escritório)/i;
const AUTO_SUBJECT = /^\s*(automatic reply|automatische antwort|réponse automatique|respuesta automática|resposta automática|auto(matic)?[- ]?(reply|response)|out of (the )?office|abwesenheit|absence)\b/i;

const QUOTE_STARTS = [
  /^>/,
  /^On .{4,200}wrote:\s*$/i,
  /^Am .{4,200}schrieb.{0,60}:\s*$/i,
  /^Le .{4,200}a écrit\s*:\s*$/i,
  /^El .{4,200}escribió:\s*$/i,
  /^Em .{4,200}escreveu:\s*$/i,
  /^Op .{4,200}geskryf:\s*$/i,
  /^-{2,}\s*(Original Message|Ursprüngliche Nachricht|Message d'origine|Mensaje original|Mensagem original)\s*-{2,}/i,
  /^_{10,}\s*$/,
  /^From:\s.+/i,
  /^Von:\s.+/i,
  /^De\s*:\s.+/i,
];

/** Any `>` lines are dropped too. */
export function ownTextOf(text: string): string {
  const out: string[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const t = line.trim();
    if (QUOTE_STARTS.some((re) => re.test(t))) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole words, case aside. */
export function holdsStopWord(ownText: string, stopWords: readonly string[]): boolean {
  const text = ownText.normalize("NFC").toLowerCase().replace(/[’`]/g, "'");
  return stopWords.some((w) => {
    const word = w.trim().normalize("NFC").toLowerCase().replace(/[’`]/g, "'");
    return word !== "" && new RegExp(`(?<![\\p{L}\\p{N}])${escape(word).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "u").test(text);
  });
}

const DAY_MS = 86_400_000;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_ALT = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const RETURN_CUE = "(?:back|return(?:ing|s)?|in the office|available|reachable|until|till|from)";

const utcMidnight = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const startOfDay = (at: Date) => utcMidnight(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());

/** At the start of that day. */
export function fiveBusinessDaysFrom(now: Date): Date {
  let at = startOfDay(now);
  for (let left = 5; left > 0; ) {
    at = new Date(at.getTime() + DAY_MS);
    const wd = at.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return at;
}

/** This year's, or next year's when that day has passed. */
function nextOf(month: number, day: number, now: Date): Date | null {
  if (day < 1 || day > 31) return null;
  const today = startOfDay(now);
  const thisYear = utcMidnight(now.getUTCFullYear(), month, day);
  if (thisYear.getUTCMonth() !== month) return null;
  return thisYear.getTime() > today.getTime() ? thisYear : utcMidnight(now.getUTCFullYear() + 1, month, day);
}

/** Null when it names none, or only one already past. */
export function returnDateOf(text: string, now: Date): Date | null {
  const t = text.replace(/\s+/g, " ");
  const today = startOfDay(now).getTime();
  const iso = /\b(20\d\d)-(\d\d)-(\d\d)\b/.exec(t);
  if (iso) {
    const at = utcMidnight(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    if (at.getTime() > today) return at;
  }
  const cue = new RegExp(`${RETURN_CUE}\\b[^.\\n]{0,30}?`, "i");
  const dayMonth = new RegExp(`${cue.source}\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTH_ALT})\\b`, "i").exec(t);
  if (dayMonth) {
    const month = MONTHS.findIndex((m) => m.startsWith(dayMonth[2]!.toLowerCase().slice(0, 3)));
    const at = nextOf(month, Number(dayMonth[1]), now);
    if (at) return at;
  }
  const monthDay = new RegExp(`${cue.source}\\b(${MONTH_ALT}) (\\d{1,2})(?:st|nd|rd|th)?\\b`, "i").exec(t);
  if (monthDay) {
    const month = MONTHS.findIndex((m) => m.startsWith(monthDay[1]!.toLowerCase().slice(0, 3)));
    const at = nextOf(month, Number(monthDay[2]), now);
    if (at) return at;
  }
  const weekday = new RegExp(`${cue.source}\\b(?:on |next )?(${DAYS.join("|")})\\b`, "i").exec(t);
  if (weekday) {
    const want = DAYS.indexOf(weekday[1]!.toLowerCase());
    let at = startOfDay(now);
    do at = new Date(at.getTime() + DAY_MS);
    while (at.getUTCDay() !== want);
    return at;
  }
  return null;
}

const headerOf = (headers: ReadonlyArray<{ key: string; value: string }>, name: string): string => headers.find((h) => h.key === name)?.value ?? "";

const registrable = (host: string): string => {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  return getDomain(h, { allowPrivateDomains: true }) ?? h;
};

/**
 * As the receiving provider's topmost `Authentication-Results` says it (RFC 8601): DMARC passing, or SPF or DKIM
 * passing for a domain aligned with the From domain (RFC 7489's relaxed alignment). Anyone can write any From
 * address; this is how a message matched only by it is trusted.
 */
export function senderAuthenticated(headers: ReadonlyArray<{ key: string; value: string }>, from: string | null, ownServers: readonly string[] | null = null): boolean {
  const domain = from?.split("@")[1]?.toLowerCase();
  const results = headers.find((h) => h.key.toLowerCase() === "authentication-results")?.value;
  if (!domain || !results) return false;
  // Another mail service may add no header of its own, and then the topmost is whatever the sender wrote: it counts
  // only when its authserv-id is the mailbox's own server.
  if (ownServers !== null) {
    const authserv = results.replace(/\([^)]*\)/g, " ").trim().split(/[\s;]+/)[0] ?? "";
    if (!authserv || !ownServers.map(registrable).includes(registrable(authserv))) return false;
  }
  const aligned = (d: string | undefined) => {
    const other = d?.toLowerCase().replace(/^@/, "").split("@").pop()?.replace(/[>.]+$/, "");
    return !!other && (other === domain || domain.endsWith(`.${other}`) || other.endsWith(`.${domain}`));
  };
  return results
    .replace(/\r?\n[ \t]*/g, " ")
    .split(";")
    .some((part) => {
      const m = /^\s*(dmarc|spf|dkim)\s*=\s*([a-z]+)/i.exec(part);
      if (!m || m[2]!.toLowerCase() !== "pass") return false;
      const method = m[1]!.toLowerCase();
      if (method === "dmarc") return aligned(/header\.from=([^\s;]+)/i.exec(part)?.[1] ?? domain);
      if (method === "spf") return aligned(/smtp\.mailfrom=([^\s;]+)/i.exec(part)?.[1]);
      return aligned(/header\.(?:d|i)=([^\s;]+)/i.exec(part)?.[1]);
    });
}

/** The last ones: the newest ancestors. */
export const REFS_READ = 50;

/** Postgres refuses U+0000 in text, so a stranger's encoded NUL would stop the mailbox being read. */
const noNul = <T extends string | null>(s: T): T => (s === null ? s : (s.replace(/\u0000/g, "") as T));

/**
 * Google and Microsoft always add their own `Authentication-Results` on top; another mail service (`smtp`) is trusted
 * only under its own server's names (`servers`).
 */
export interface ClassifyOpts {
  stopWords: readonly string[];
  now: Date;
  provider?: OutreachMailboxProvider;
  servers?: readonly string[];
}

export async function classifyOutreachMessage(raw: string, opts: ClassifyOpts): Promise<OutreachClassified> {
  const c = await classifyRaw(raw, opts);
  return {
    ...c,
    from: noNul(c.from),
    to: noNul(c.to),
    subject: noNul(c.subject),
    messageId: noNul(c.messageId),
    inReplyTo: noNul(c.inReplyTo),
    refs: [...new Set(c.refs.map(noNul).filter((r) => r !== "" && r !== "<>"))],
    ownText: noNul(c.ownText),
    recipient: noNul(c.recipient),
    status: noNul(c.status),
  };
}

async function classifyRaw(raw: string, opts: ClassifyOpts): Promise<OutreachClassified> {
  const email = await PostalMime.parse(raw);
  const headers = email.headers;
  const subject = email.subject ?? "";
  const text = email.text ?? (email.html ? email.html.replace(/<[^>]+>/g, " ") : "");
  const own = ownTextOf(text);
  const inReplyTo = idsIn(email.inReplyTo)[0] ?? null;
  const from = email.from?.address?.toLowerCase() ?? null;
  const base = {
    from,
    authenticated: senderAuthenticated(headers, from, opts.provider === "smtp" ? (opts.servers ?? []) : null),
    to: email.to?.[0]?.address?.toLowerCase() ?? null,
    subject,
    messageId: idsIn(email.messageId)[0] ?? null,
    inReplyTo,
    refs: [...new Set([...(inReplyTo ? [inReplyTo] : []), ...idsIn(email.references).slice(-REFS_READ)])],
    ownText: own,
    report: false,
    recipient: null,
    status: null,
    returnsOn: null,
    returnRead: false,
  };

  const report = await classifyMailboxMessage(raw);
  if (report.report) {
    const item = report.items[0]!;
    const refs = [...new Set([...base.refs, ...report.items.flatMap((i) => i.refs.flatMap((r) => (r.startsWith("<") ? [r] : []))).slice(-REFS_READ)])];
    const on = { ...base, refs, report: true, recipient: item.recipient?.toLowerCase() ?? null, status: item.status };
    if (item.kind === "complaint") return { ...on, kind: "stop_request" };
    if (item.kind === "hard") {
      const blocked = (item.status !== null && BLOCK_STATUS.test(item.status)) || BLOCK_WORDS.test(item.detail ?? "");
      return { ...on, kind: blocked ? "blocked" : "bounce_hard" };
    }
    return { ...on, kind: "bounce_soft" };
  }

  const auto = headerOf(headers, "auto-submitted").toLowerCase();
  const precedence = headerOf(headers, "precedence").toLowerCase();
  const microsoftAway = headers.some((h) => h.key === "x-ms-exchange-inbox-rules-loop" || h.key === "x-auto-response-suppress") && AUTO_SUBJECT.test(subject);
  const automatic =
    report.why === "auto_reply" ||
    (auto !== "" && auto !== "no") ||
    headers.some((h) => h.key === "x-autoreply" || h.key === "x-autorespond") ||
    precedence === "auto_reply" ||
    microsoftAway ||
    AUTO_SUBJECT.test(subject);
  if (automatic) {
    if (AWAY_SUBJECT.test(subject) || AWAY_WORDS.test(own || text)) {
      const read = returnDateOf(own || text, opts.now);
      return { ...base, kind: "out_of_office", returnsOn: read ?? fiveBusinessDaysFrom(opts.now), returnRead: read !== null };
    }
    return { ...base, kind: "auto_reply" };
  }

  if (holdsStopWord(own, opts.stopWords)) return { ...base, kind: "stop_request" };
  return { ...base, kind: "reply" };
}
