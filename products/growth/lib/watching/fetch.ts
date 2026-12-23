import { carriesKey } from "./key-query";
import { defaultLookup, hostIsPublic, type LookupFn } from "@codefox/shared/net/outbound.ts";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { practiceHostVerdict, practiceWebTransport } from "./practice-web";
import { redact } from "@/lib/social/errors";
import { socialRequest } from "@/lib/social/http";
import { PUBLIC_DOCS } from "@/packages/brand/react/den-v9";
import { parseRobots, ROBOTS_MAX_BYTES, robotsPath, robotsTokens, robotsVerdict, type Robots, type RobotsVerdict } from "./robots";

/**
 * How the watcher reads a public page: a plain GET through the suite's outbound guard, with one honest User-Agent, no
 * cookies, no login, no script. At most 2 MB, 15 seconds and five redirects, each one vetted again.
 * robots.txt is read from the same host and obeyed; a site with none (a 4xx) allows; one that cannot be read (a 5xx,
 * no answer) is not guessed at, and the page is not read. The guard's own rules run before a test's or the practice
 * web's transport too.
 */

const hostNotFound = (host: string): string => `No site answers at ${host} now: its name was not found. Check the address, or it is read again later.`;
const robotsRedirectRefusal = (host: string, path: string, tooLarge = false): string =>
  tooLarge
    ? `${host}'s robots.txt is larger than 500 KB, so it is taken as not allowing watching ${path}, where the page sends the watcher on.`
    : `${host}'s robots.txt does not allow watching ${path}, where the page sends the watcher on.`;
const robotsUnread = (words: string): string => `The site's robots.txt could not be read now (${words}), so the page was not read. Try again later.`;

export const PAGE_MAX_BYTES = 2_000_000;
export const PAGE_TIMEOUT_MS = 15_000;
export const MAX_REDIRECTS = 5;

export const PAGEWATCH_ABOUT = PUBLIC_DOCS;

/**
 * The watcher's User-Agent names the software, with a link to a public page about it, and the company's address only
 * when given. `PageWatch` leads: it is the product token robots.txt groups name.
 */
export const watcherAgent = (company: string | null = null): string => `PageWatch/1.0 (${HEAD.name}'s page watcher; +${PAGEWATCH_ABOUT}${company ? `; for ${company}` : ""})`;
const ROBOT_TOKENS = robotsTokens(HEAD.name);

export interface RawAnswer {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

/** No redirect followed. Throws when nothing came back. */
export type PageTransport = (req: { url: string; headers: Record<string, string>; maxBytes: number; truncate?: boolean }) => Promise<RawAnswer>;

const guardedTransport: PageTransport = async (req) => {
  const res = await socialRequest({ method: "GET", url: req.url, headers: req.headers, maxBytes: req.maxBytes, truncate: req.truncate, timeoutMs: PAGE_TIMEOUT_MS });
  return { status: res.status, headers: res.headers, body: res.body };
};

export type HostVerdict = "public" | "private" | "not_found";

/**
 * The guard's own check, with a name that does not resolve told apart from a private one, so a typo is never said as
 * an address that is not public.
 */
export async function hostVerdict(host: string, lookup: LookupFn = defaultLookup): Promise<HostVerdict> {
  let missing = false;
  const noting: LookupFn = async (name, opts) => {
    try {
      return await lookup(name, opts);
    } catch (err) {
      missing = true;
      throw err;
    }
  };
  if (await hostIsPublic(host, { lookup: noting })) return "public";
  return missing ? "not_found" : "private";
}

let forTests: { transport: PageTransport; hostCheck: (host: string) => Promise<HostVerdict> } | null = null;

function reader(): { transport: PageTransport; hostCheck: (host: string) => Promise<HostVerdict> } {
  if (forTests) return forTests;
  const dir = env().WATCHING_FAKE_DIR;
  if (dir) return { transport: practiceWebTransport(dir), hostCheck: practiceHostVerdict(dir) };
  return { transport: guardedTransport, hostCheck: (host) => hostVerdict(host) };
}
const transport: PageTransport = (req) => reader().transport(req);
export const hostCheck = (host: string): Promise<HostVerdict> => reader().hostCheck(host);

/** Tests only: answer from recorded pages, the guard's own host check pinned (`hostVerdict` with a test lookup). Null puts the real ones back. */
export function setPageTransportForTests(t: PageTransport | null, opts: { hostCheck?: (host: string) => Promise<HostVerdict> } = {}): void {
  forTests = t || opts.hostCheck ? { transport: t ?? guardedTransport, hostCheck: opts.hostCheck ?? ((host) => hostVerdict(host)) } : null;
}

/** Null when nothing is. Shape only: the guard comes after. */
export function addressProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "That is not a web address: paste the page's whole address, starting https://.";
  }
  if (url.protocol !== "https:") return "Only an https address can be watched.";
  if (url.username || url.password) return "That address carries a name or a password: watch the public page without them.";
  if (url.port && url.port !== "443") return "That address names a port: only a public page on the usual port can be watched.";
  if (raw.length > 2000) return "That address is longer than 2,000 characters.";
  for (const name of url.searchParams.keys()) if (carriesKey(name)) return "That address carries what looks like a key in its query: watch the public page without it.";
  return null;
}

/**
 * The guard's verdict on an address's host. Asked first for a new address, so a refused one is said as itself, never
 * as robots.txt that could not be read.
 */
export async function hostRefusal(url: string): Promise<string | null> {
  const shape = addressProblem(url);
  if (shape) return shape;
  const host = new URL(url).hostname;
  const verdict = await hostCheck(host);
  if (verdict === "public") return null;
  return verdict === "not_found" ? hostNotFound(host) : "That address cannot be read from here: it is not a public web address.";
}

export type PageFetch =
  | { kind: "ok"; url: string; status: number; html: string; etag: string | null; lastModified: string | null }
  | { kind: "not_modified" }
  | { kind: "refused"; words: string }
  /** The page sent the watcher on to an address its site's robots.txt does not allow. */
  | { kind: "robots"; words: string }
  | { kind: "status"; status: number; retryAfter: Date | null }
  | { kind: "unreachable"; words: string };

const TEXT_TYPES = /^(text\/html|application\/xhtml\+xml|text\/plain)\b/i;

function textOf(body: Uint8Array, contentType: string | undefined): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A Retry-After as an instant, never more than a day on. */
function retryAfterOf(headers: Record<string, string>, now: Date): Date | null {
  const raw = headers["retry-after"]?.trim();
  if (!raw) return null;
  const at = /^\d+$/.test(raw) ? now.getTime() + Number(raw) * 1000 : Date.parse(raw);
  if (!Number.isFinite(at) || at <= now.getTime()) return null;
  return new Date(Math.min(at, now.getTime() + 86_400_000));
}

/** Null to go on, or why not (robots.txt not allowing it, or not answering). */
type BeforeHop = (to: string) => Promise<{ robots: string } | { unreachable: string } | null>;

/** Each redirect is vetted again, and asked of `beforeHop` first. */
async function getFollowing(
  url: string,
  headers: Record<string, string>,
  maxBytes: number,
  truncate = false,
  beforeHop?: BeforeHop,
): Promise<{ url: string; answer: RawAnswer } | { refused: string } | { robots: string } | { unreachable: string }> {
  let at = url;
  let vetted: string | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (vetted !== at) {
      const refusal = await hostRefusal(at);
      if (refusal) return { refused: refusal };
    }
    let answer: RawAnswer;
    try {
      answer = await transport({ url: at, headers, maxBytes, truncate });
    } catch (err) {
      const words = err instanceof Error ? err.message : String(err);
      return { unreachable: redact(words).slice(0, 300) || "The site did not answer." };
    }
    const location = answer.headers.location;
    if (answer.status >= 300 && answer.status < 400 && answer.status !== 304 && location) {
      try {
        at = new URL(location, at).toString();
      } catch {
        return { unreachable: "The site sent the watcher on to an address that is not one." };
      }
      if (beforeHop && hop < MAX_REDIRECTS) {
        // So a private one is said as itself, never as a robots.txt that did not answer.
        const refusal = await hostRefusal(at);
        if (refusal) return { refused: refusal };
        vetted = at;
        const stop = await beforeHop(at);
        if (stop) return stop;
      }
      continue;
    }
    return { url: at, answer };
  }
  return { unreachable: `The site sent the watcher on more than ${MAX_REDIRECTS} times.` };
}

/**
 * Reads a watched page, sending back what the last read kept. Every address it is sent on to is asked of its own
 * site's robots.txt first; `robots` is the one already read for the page's site.
 */
export async function fetchPage(url: string, kept: { etag?: string | null; lastModified?: string | null } = {}, now: Date = new Date(), robots?: Robots, agent: string = watcherAgent()): Promise<PageFetch> {
  const headers: Record<string, string> = {
    "user-agent": agent,
    accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8",
    ...(kept.etag ? { "if-none-match": kept.etag } : {}),
    ...(kept.lastModified ? { "if-modified-since": kept.lastModified } : {}),
  };
  const known = new Map<string, Robots>(robots ? [[new URL(url).origin, robots]] : []);
  const beforeHop: BeforeHop = async (to) => {
    const target = new URL(to);
    let theirs = known.get(target.origin);
    if (!theirs) {
      const read = await readRobots(to, agent);
      if (read.kind === "unreadable") return { unreachable: robotsUnread(read.words) };
      theirs = read.robots;
      known.set(target.origin, theirs);
    }
    const verdict = verdictFor(theirs, to);
    return verdict.allowed ? null : { robots: robotsRedirectRefusal(target.hostname, robotsPath(to), verdict.tooLarge) };
  };
  const got = await getFollowing(url, headers, PAGE_MAX_BYTES, false, beforeHop);
  if ("refused" in got) return { kind: "refused", words: got.refused };
  if ("robots" in got) return { kind: "robots", words: got.robots };
  if ("unreachable" in got) return { kind: "unreachable", words: got.unreachable };
  const { answer } = got;
  if (answer.status === 304) return { kind: "not_modified" };
  if (answer.status < 200 || answer.status >= 300) return { kind: "status", status: answer.status, retryAfter: retryAfterOf(answer.headers, now) };
  const type = answer.headers["content-type"];
  if (type && !TEXT_TYPES.test(type)) return { kind: "unreachable", words: "That address is not a page of text: it answered with something else (a file, a picture)." };
  const text = textOf(answer.body, type);
  const html = type && /^text\/plain/i.test(type) ? `<pre>${escapeHtml(text).replace(/\n/g, "<br>")}</pre>` : text;
  return { kind: "ok", url: got.url, status: answer.status, html, etag: answer.headers.etag ?? null, lastModified: answer.headers["last-modified"] ?? null };
}

export type RobotsRead = { kind: "read"; robots: Robots } | { kind: "unreadable"; words: string };

export async function readRobots(url: string, agent: string = watcherAgent()): Promise<RobotsRead> {
  const u = new URL(url);
  // One byte past the cap is read, to know a file larger than it: such a file allows nothing.
  const got = await getFollowing(`${u.origin}/robots.txt`, { "user-agent": agent, accept: "text/plain" }, ROBOTS_MAX_BYTES + 1, true);
  if ("refused" in got) return { kind: "unreadable", words: got.refused };
  if ("robots" in got) return { kind: "unreadable", words: got.robots };
  if ("unreachable" in got) return { kind: "unreadable", words: got.unreachable };
  const { status, body } = got.answer;
  // A site with no robots.txt (any 4xx) allows; one that cannot answer it (5xx) is not guessed at.
  if (status >= 400 && status < 500) return { kind: "read", robots: { groups: [] } };
  if (status < 200 || status >= 300) return { kind: "unreadable", words: `The site's robots.txt did not answer (${status}).` };
  if (body.length > ROBOTS_MAX_BYTES) return { kind: "read", robots: { groups: [], tooLarge: true } };
  return { kind: "read", robots: parseRobots(new TextDecoder("utf-8").decode(body), ROBOT_TOKENS) };
}

export const verdictFor = (robots: Robots, url: string): RobotsVerdict => robotsVerdict(robots, ROBOT_TOKENS, robotsPath(url));
