import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, linkSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { env } from "@/lib/config/env";
import type { socialAccounts } from "@/lib/db/schema";
import { SocialError, type ErrorKind } from "../errors";
import { sendTimeLeft } from "../http";
import { NETWORKS } from "../networks";
import type { Audience, CommentCtx, Figures, Found, Identity, Outcome, Rendition, TargetCtx, VideoBytes } from "../networks/types";

/**
 * The practice network (`SOCIAL_FAKE_DIR`, the preview and the tests; never a deploy file): nothing leaves the box,
 * and without the folder a practice account refuses. Each post is one file, written only if it is not there, so a
 * second publish with the same key takes nothing new. The account's `config.fake` script says how it answers. Every
 * call is kept in `FAKE_CALLS`, for the proof that nothing went out.
 */

export type FakeAnswer = "ok" | "lost" | "dropped" | ErrorKind;
export interface FakeScript {
  identify?: "ok" | ErrorKind;
  /** The last repeated. */
  publish?: FakeAnswer[];
  /** By its number (from 1), in place of `publish`. */
  parts?: Record<number, FakeAnswer[]>;
  find?: "visible" | "hidden" | "cannot_tell";
  figures?: "ok" | ErrorKind;
  /** `none` answers no count. */
  audience?: "ok" | "none" | ErrorKind;
  /** In place of the network's own. */
  perDay?: number;
  /** One number, or one per attempt, the last repeated: the window a crash test kills in. */
  slowMs?: number | number[];
  /**
   * As the send starts (the default), or as it ends, as a network does with a long upload: a send cut by its deadline
   * before then takes nothing.
   */
  takesAt?: "start" | "end";
  /**
   * `key` (the default): one post per key, an exact answer (Bluesky). `text`: a second send is a second post, found by
   * its exact text (Facebook, LinkedIn pages). `blind`: the network keeps a key for `windowMs` (Mastodon's hour):
   * within it a second send is the same post; after it, a send makes a new post and nothing can tell.
   */
  findBy?: "key" | "text" | "blind";
  windowMs?: number;
  /** One answer per attempt, the last repeated (default "ok"); kept by the same findBy. */
  comment?: FakeAnswer[];
  /**
   * Each is heard once its time `at` has come. `post` is the Growth post it sits under, `parent` the practice id of
   * what it answers.
   */
  comments?: Array<{ at: string; author: string; words: string; parent?: string; kind?: "comment" | "addressed"; post?: string }>;
}

type AccountRow = typeof socialAccounts.$inferSelect;

/** The no-outward proof reads it. */
export const FAKE_CALLS: Array<{ op: "publish" | "find" | "figures" | "audience" | "identify" | "comment" | "find_comment" | "comments" | "reply"; accountId: string; key?: string; at: Date }> = [];

export const PRACTICE_OFF = "This is a practice account, and this server has no practice network: nothing was published.";

export const fakeDir = (): string | null => env().SOCIAL_FAKE_DIR ?? null;
const scriptOf = (account: Pick<AccountRow, "config">): FakeScript => ((account.config as { fake?: FakeScript }).fake ?? {});
const safe = (s: string) => s.replace(/[^\w.-]/g, "_");
const folderOf = (dir: string, accountId: string) => path.join(dir, safe(accountId));
const recordPath = (dir: string, accountId: string, key: string) => path.join(folderOf(dir, accountId), `${safe(key)}.json`);
/** Its log and the practice service's `_services` are not account folders. */
const accountFolders = (dir: string) => readdirSync(dir).filter((f) => !f.endsWith(".log") && !f.startsWith("_"));

/**
 * The bytes go to a file of their own first, then are linked to the record's name, which fails (EEXIST) when it is
 * taken: a worker killed while writing leaves no half-written record for a later "is it there?" to read.
 */
function writeOnce(file: string, body: string): void {
  const tmp = `${file}.${process.pid}.${randomUUID()}.part`;
  writeFileSync(tmp, body);
  try {
    linkSync(tmp, file);
  } finally {
    unlinkSync(tmp);
  }
}

export function identify(account: AccountRow): Identity {
  FAKE_CALLS.push({ op: "identify", accountId: account.id, at: new Date() });
  const said = scriptOf(account).identify ?? "ok";
  if (said !== "ok") throw new SocialError(said, `The practice network refused (${said}).`);
  return { remoteId: account.remoteId, handle: account.handle, displayName: account.displayName, profileUrl: account.profileUrl, server: account.server };
}

function attemptsOf(dir: string, accountId: string, key: string): number {
  const file = path.join(folderOf(dir, accountId), `${safe(key)}.attempts`);
  const n = existsSync(file) ? Number(readFileSync(file, "utf8")) || 0 : 0;
  mkdirSync(folderOf(dir, accountId), { recursive: true });
  writeFileSync(file, String(n + 1));
  return n;
}

const remoteIdOf = (accountId: string, key: string) => `fake:${accountId}:${key}`;
const urlOf = (account: AccountRow, key: string) => `https://practice.invalid/${account.network}/${encodeURIComponent(account.handle.replace(/^@/, ""))}/${encodeURIComponent(key)}`;

const slowOf = (script: FakeScript, n: number): number => (Array.isArray(script.slowMs) ? (script.slowMs[Math.min(n, script.slowMs.length - 1)] ?? 0) : (script.slowMs ?? 0));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const DEFAULT_WINDOW_MS = 3_600_000;

/** Under its key, or (a network that makes its own ids) under a fresh name. */
function placeFor(dir: string, account: AccountRow, script: FakeScript, key: string, now: Date): string | null {
  if ((script.findBy ?? "key") === "text") return path.join(folderOf(dir, account.id), `${randomUUID()}.json`);
  const file = recordPath(dir, account.id, key);
  if (script.findBy !== "blind" || !existsSync(file)) return file;
  // A blind network forgets a key after its window: the same key then makes a second post.
  const kept = JSON.parse(readFileSync(file, "utf8")) as { at: string };
  return now.getTime() - new Date(kept.at).getTime() < (script.windowMs ?? DEFAULT_WINDOW_MS) ? file : path.join(folderOf(dir, account.id), `${safe(key)}.${randomUUID()}.json`);
}

function take(dir: string, account: AccountRow, script: FakeScript, r: Rendition, t: TargetCtx, now: Date): void {
  const file = placeFor(dir, account, script, t.key, now)!;
  // A worker killed while it writes leaves only a part file (never read), so the network took the post whole or not at
  // all.
  try {
    writeOnce(file, JSON.stringify({ account: account.id, network: account.network, key: t.key, post: t.postId, text: r.text, ...(t.replyTo ? { under: t.replyTo.parent.id } : {}), images: r.images.map((i) => ({ image: i.imageId, alt: i.alt })), card: r.card, ...(r.document ? { document: { id: r.document.documentId, title: r.document.title, pages: r.document.pages } } : {}), ...(r.video ? { video: { id: r.video.videoId, bytes: r.video.bytes, as: r.video.way } } : {}), at: new Date().toISOString() }));
    logCall(dir, { op: "took", account: account.id, key: t.key });
  } catch (err) {
    // Already there under this key. A network without that guard would have shown it twice: the log keeps it, and the
    // exactly-once proof fails on any.
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    logCall(dir, { op: "again", account: account.id, key: t.key });
  }
}

export async function publish(account: AccountRow, r: Rendition, t: TargetCtx, now: Date = new Date(), videoOf?: VideoBytes): Promise<Outcome> {
  FAKE_CALLS.push({ op: "publish", accountId: account.id, key: t.key, at: now });
  const dir = fakeDir();
  if (!dir) return { kind: "refused", detail: PRACTICE_OFF };
  // Read through part by part and only counted: its id and size are kept, never its bytes. Once per target.
  if (r.video && t.stage.videoRead === undefined) {
    if (!videoOf) return { kind: "refused", detail: "The post's video could not be read." };
    const source = await videoOf.video(r.video.videoId);
    let read = 0;
    for await (const chunk of source.chunks()) read += chunk.length;
    if (read !== source.size) return { kind: "transient", detail: "The practice network read less of the video than it is." };
    await t.saveStage({ ...t.stage, videoRead: read });
  }
  if (r.document && t.stage.documentRead === undefined) {
    if (!videoOf?.document) return { kind: "refused", detail: "The post's PDF could not be read." };
    const source = await videoOf.document(r.document.documentId);
    let read = 0;
    for await (const chunk of source.chunks()) read += chunk.length;
    if (read !== source.size) return { kind: "transient", detail: "The practice network read less of the PDF than it is." };
    await t.saveStage({ ...t.stage, documentRead: read });
  }
  const script = scriptOf(account);
  const scripted = (t.part ? script.parts?.[t.part] : undefined) ?? script.publish;
  const answers = scripted?.length ? scripted : (["ok"] as FakeAnswer[]);
  const n = attemptsOf(dir, account.id, t.key);
  const answer = answers[Math.min(n, answers.length - 1)]!;
  const slow = slowOf(script, n);
  // A slow part that would outlast the send's own deadline is cut there, as a socket is.
  const left = sendTimeLeft();
  const cut = left !== null && slow > left;
  if (answer === "dropped") return { kind: "in_doubt", detail: "The practice network did not answer." };
  if (answer !== "ok" && answer !== "lost") {
    if (slow) await sleep(cut ? Math.max(0, left!) : slow);
    return { kind: answer, detail: `The practice network refused this (${answer}).`, ...(answer === "rate_limited" ? { retryAfter: new Date(now.getTime() + 60_000) } : {}) };
  }
  const takesAtEnd = script.takesAt === "end";
  if (!takesAtEnd) take(dir, account, script, r, t, now);
  if (slow) await sleep(cut ? Math.max(0, left!) : slow);
  if (cut) return { kind: "in_doubt", detail: "No answer within the send's time limit." };
  if (takesAtEnd) take(dir, account, script, r, t, now);
  if (answer === "lost") return { kind: "in_doubt", detail: "The practice network took it, and its answer was lost." };
  return { kind: "published", remoteId: remoteIdOf(account.id, t.key), url: urlOf(account, t.key), at: now };
}

export function find(account: AccountRow, t: Pick<TargetCtx, "key" | "firstAttemptAt">, r?: Rendition, now: Date = new Date()): Found {
  FAKE_CALLS.push({ op: "find", accountId: account.id, key: t.key, at: new Date() });
  const dir = fakeDir();
  if (!dir) return "cannot_tell";
  logCall(dir, { op: "find", account: account.id, key: t.key });
  const script = scriptOf(account);
  const seen = script.find ?? "visible";
  if (seen === "cannot_tell") return "cannot_tell";
  if (script.findBy === "blind") return now.getTime() - t.firstAttemptAt.getTime() < (script.windowMs ?? DEFAULT_WINDOW_MS) ? "absent" : "cannot_tell";
  if (script.findBy === "text") {
    if (seen === "hidden" || !r) return "absent";
    const since = t.firstAttemptAt.getTime() - 60_000;
    const hit = fakeRecords(dir).find((x) => x.account === account.id && x.text === r.text && new Date((x as { at?: string }).at ?? 0).getTime() >= since);
    return hit ? { found: { remoteId: remoteIdOf(account.id, hit.key), url: urlOf(account, hit.key), at: new Date((hit as { at?: string }).at ?? now) } } : "absent";
  }
  const file = recordPath(dir, account.id, t.key);
  if (seen === "hidden" || !existsSync(file)) return "absent";
  const rec = JSON.parse(readFileSync(file, "utf8")) as { at: string };
  return { found: { remoteId: remoteIdOf(account.id, t.key), url: urlOf(account, t.key), at: new Date(rec.at) } };
}

/** The same for the same account and day. */
export function practiceAudience(remoteId: string, at: Date, network?: string): Audience {
  const seed = createHash("sha256").update(remoteId).digest()[0]!;
  const day = Math.floor(at.getTime() / 86_400_000);
  const followers = Math.max(0, 120 + seed * 2 + Math.floor((day - 20_700) * (1 + seed / 100)) + ((day * 7 + seed) % 5));
  if (network === "linkedin" || network === "facebook") return { followers };
  return { followers, following: 40 + (seed % 60), posts: 30 + Math.max(0, Math.floor((day - 20_700) / 4)) };
}

export function audience(account: AccountRow, now: Date = new Date()): Audience {
  FAKE_CALLS.push({ op: "audience", accountId: account.id, at: now });
  const said = scriptOf(account).audience ?? "ok";
  if (said === "none") return { followers: null };
  if (said !== "ok") throw new SocialError(said, `The practice network refused (${said}).`);
  return practiceAudience(account.remoteId, now, account.network);
}

/** The same for the same post at the same time. */
export function figures(account: AccountRow, remoteIds: readonly string[], publishedAt: (remoteId: string) => Date | null, now: Date = new Date()): Map<string, Figures> {
  FAKE_CALLS.push({ op: "figures", accountId: account.id, at: now });
  const said = scriptOf(account).figures ?? "ok";
  if (said !== "ok") throw new SocialError(said, `The practice network refused (${said}).`);
  const out = new Map<string, Figures>();
  for (const id of remoteIds) {
    const at = publishedAt(id);
    const hours = at ? Math.max(0, (now.getTime() - at.getTime()) / 3_600_000) : 0;
    const seed = createHash("sha256").update(id).digest()[0]! / 255;
    const grow = (k: number) => Math.floor(k * (1 + seed) * Math.log1p(hours));
    const figs: Figures = {};
    for (const f of NETWORKS[account.network].limits.figures) {
      figs[f] = grow({ likes: 3, favourites: 3, reposts: 1, boosts: 1, replies: 0.5, quotes: 0.3, saves: 0.4, impressions: 60, members_reached: 40, reactions: 3, comments: 0.6, clicks: 2, views: 50, unique_views: 30, shares: 0.5, reach: 35 }[f] ?? 1);
    }
    out.set(id, figs);
  }
  return out;
}

/** Every process that publishes appends to it. */
function logCall(dir: string, line: { op: "took" | "again" | "find"; account: string; key: string }): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(path.join(dir, "calls.log"), `${JSON.stringify({ ...line, pid: process.pid })}\n`);
}

/**
 * A worker killed between linking a post's record and appending its line leaves a record with no "took" line: the
 * record is the proof that it took the post, so it is read as one.
 */
export function fakeLog(dir: string | null = fakeDir()): Array<{ op: "took" | "again" | "find"; account: string; key: string }> {
  if (!dir || !existsSync(dir)) return [];
  const file = path.join(dir, "calls.log");
  const lines: Array<{ op: "took" | "again" | "find"; account: string; key: string }> = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const logged = new Set(lines.filter((l) => l.op === "took").map((l) => `${l.account}|${l.key}`));
  const held = [...fakeRecords(dir).map((r) => ({ account: r.account, key: r.key })), ...fakeReplies(dir).map((r) => ({ account: r.account, key: `reply:${r.key}` }))];
  return [...lines, ...held.filter((r) => !logged.has(`${r.account}|${r.key}`)).map((r) => ({ op: "took" as const, ...r }))];
}

/** One record per post it took: the proof of "exactly once". */
export function fakeRecords(dir: string | null = fakeDir()): Array<{ account: string; key: string; post: string; text: string; under?: string }> {
  if (!dir || !existsSync(dir)) return [];
  const out = [];
  for (const account of accountFolders(dir)) {
    for (const file of readdirSync(path.join(dir, account)).filter((f) => f.endsWith(".json"))) {
      out.push(JSON.parse(readFileSync(path.join(dir, account, file), "utf8")));
    }
  }
  return out;
}

/** Under its key, in the account's comments folder. */
const commentFolder = (dir: string, accountId: string) => path.join(folderOf(dir, accountId), "comments");

/** One file per comment key, written only if it is not there. */
export function comment(account: AccountRow, text: string, c: CommentCtx, now: Date = new Date()): Outcome {
  FAKE_CALLS.push({ op: "comment", accountId: account.id, key: c.key, at: now });
  const dir = fakeDir();
  if (!dir) return { kind: "refused", detail: PRACTICE_OFF };
  const script = scriptOf(account);
  const answers = script.comment?.length ? script.comment : (["ok"] as FakeAnswer[]);
  const folder = commentFolder(dir, account.id);
  mkdirSync(folder, { recursive: true });
  const tries = path.join(folder, `${safe(c.key)}.attempts`);
  const n = existsSync(tries) ? Number(readFileSync(tries, "utf8")) || 0 : 0;
  writeFileSync(tries, String(n + 1));
  const answer = answers[Math.min(n, answers.length - 1)]!;
  if (answer === "dropped") return { kind: "in_doubt", detail: "The practice network did not answer." };
  if (answer !== "ok" && answer !== "lost") return { kind: answer, detail: "The practice network refused this comment." };
  const blindOld = script.findBy === "blind" && existsSync(path.join(folder, `${safe(c.key)}.json`)) && now.getTime() - new Date((JSON.parse(readFileSync(path.join(folder, `${safe(c.key)}.json`), "utf8")) as { at: string }).at).getTime() >= (script.windowMs ?? DEFAULT_WINDOW_MS);
  const file = script.findBy === "text" || blindOld ? path.join(folder, `${safe(c.key)}.${randomUUID()}.json`) : path.join(folder, `${safe(c.key)}.json`);
  try {
    writeFileSync(file, JSON.stringify({ account: account.id, key: c.key, post: c.postId, under: c.postRemoteId, text, at: now.toISOString() }), { flag: "wx" });
    logCall(dir, { op: "took", account: account.id, key: `comment:${c.key}` });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    logCall(dir, { op: "again", account: account.id, key: `comment:${c.key}` });
  }
  if (answer === "lost") return { kind: "in_doubt", detail: "The practice network took the comment, and its answer was lost." };
  return { kind: "published", remoteId: `fake:${account.id}:comment:${c.key}`, url: `${urlOf(account, c.key)}#comment`, at: now };
}

export function findComment(account: AccountRow, text: string, c: Pick<CommentCtx, "key" | "firstAttemptAt">, now: Date = new Date()): Found {
  FAKE_CALLS.push({ op: "find_comment", accountId: account.id, key: c.key, at: now });
  const dir = fakeDir();
  if (!dir) return "cannot_tell";
  const script = scriptOf(account);
  if ((script.find ?? "visible") === "cannot_tell") return "cannot_tell";
  if (script.findBy === "blind") return now.getTime() - c.firstAttemptAt.getTime() < (script.windowMs ?? DEFAULT_WINDOW_MS) ? "absent" : "cannot_tell";
  const kept = fakeComments(dir).filter((x) => x.account === account.id);
  const hit = script.findBy === "text" ? kept.find((x) => x.text === text && new Date(x.at).getTime() >= c.firstAttemptAt.getTime() - 60_000) : kept.find((x) => x.key === c.key);
  if (!hit || script.find === "hidden") return "absent";
  return { found: { remoteId: `fake:${account.id}:comment:${hit.key}`, url: `${urlOf(account, hit.key)}#comment`, at: new Date(hit.at) } };
}

export function fakeComments(dir: string | null = fakeDir()): Array<{ account: string; key: string; post: string; under: string; text: string; at: string }> {
  if (!dir || !existsSync(dir)) return [];
  const out = [];
  for (const account of accountFolders(dir)) {
    const folder = path.join(dir, account, "comments");
    if (!existsSync(folder)) continue;
    for (const file of readdirSync(folder).filter((f) => f.endsWith(".json"))) out.push(JSON.parse(readFileSync(path.join(folder, file), "utf8")));
  }
  return out;
}

/** One file per key, written only if it is not there. It follows the account's script as a post does. */
const replyPath = (dir: string, accountId: string, key: string) => path.join(folderOf(dir, accountId), "replies", `${safe(key)}.json`);
const replyUrl = (account: AccountRow, key: string) => `${urlOf(account, key)}?reply=1`;

export interface ReplyRecord {
  account: string;
  network: string;
  key: string;
  reply: string;
  to: string;
  text: string;
  at: string;
}

function takeReply(dir: string, account: AccountRow, script: FakeScript, rec: Omit<ReplyRecord, "account" | "network" | "at">, firstAttemptAt: Date, now: Date): void {
  let file = replyPath(dir, account.id, rec.key);
  mkdirSync(path.dirname(file), { recursive: true });
  // A blind network forgets a key after its window: the same key then makes a second answer.
  if (script.findBy === "blind" && existsSync(file) && now.getTime() - firstAttemptAt.getTime() >= (script.windowMs ?? DEFAULT_WINDOW_MS)) file = replyPath(dir, account.id, `${rec.key}.${randomUUID()}`);
  try {
    writeOnce(file, JSON.stringify({ account: account.id, network: account.network, ...rec, at: new Date().toISOString() } satisfies ReplyRecord));
    logCall(dir, { op: "took", account: account.id, key: `reply:${rec.key}` });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    logCall(dir, { op: "again", account: account.id, key: `reply:${rec.key}` });
  }
}

export async function publishReply(account: AccountRow, reply: { replyId: string; to: string; text: string }, t: { key: string; firstAttemptAt: Date }, now: Date = new Date()): Promise<Outcome> {
  FAKE_CALLS.push({ op: "reply", accountId: account.id, key: t.key, at: now });
  const dir = fakeDir();
  if (!dir) return { kind: "refused", detail: PRACTICE_OFF };
  const script = scriptOf(account);
  const answers = script.publish?.length ? script.publish : (["ok"] as FakeAnswer[]);
  const n = attemptsOf(dir, account.id, `reply-${t.key}`);
  const answer = answers[Math.min(n, answers.length - 1)]!;
  const slow = slowOf(script, n);
  const left = sendTimeLeft();
  const cut = left !== null && slow > left;
  if (answer === "dropped") return { kind: "in_doubt", detail: "The practice network did not answer." };
  if (answer !== "ok" && answer !== "lost") {
    if (slow) await sleep(cut ? Math.max(0, left!) : slow);
    return { kind: answer, detail: `The practice network refused this (${answer}).`, ...(answer === "rate_limited" ? { retryAfter: new Date(now.getTime() + 60_000) } : {}) };
  }
  const rec = { key: t.key, reply: reply.replyId, to: reply.to, text: reply.text };
  if (script.takesAt !== "end") takeReply(dir, account, script, rec, t.firstAttemptAt, now);
  if (slow) await sleep(cut ? Math.max(0, left!) : slow);
  if (cut) return { kind: "in_doubt", detail: "No answer within the send's time limit." };
  if (script.takesAt === "end") takeReply(dir, account, script, rec, t.firstAttemptAt, now);
  if (answer === "lost") return { kind: "in_doubt", detail: "The practice network took it, and its answer was lost." };
  return { kind: "published", remoteId: `${remoteIdOf(account.id, t.key)}:reply`, url: replyUrl(account, t.key), at: now };
}

/** Found, absent (send again under the key), or cannot tell. */
export function findReply(account: AccountRow, t: { key: string; firstAttemptAt: Date }, now: Date = new Date()): Found {
  FAKE_CALLS.push({ op: "find", accountId: account.id, key: t.key, at: now });
  const dir = fakeDir();
  if (!dir) return "cannot_tell";
  logCall(dir, { op: "find", account: account.id, key: `reply:${t.key}` });
  const script = scriptOf(account);
  const seen = script.find ?? "visible";
  if (seen === "cannot_tell") return "cannot_tell";
  if (script.findBy === "blind") return now.getTime() - t.firstAttemptAt.getTime() < (script.windowMs ?? DEFAULT_WINDOW_MS) ? "absent" : "cannot_tell";
  const file = replyPath(dir, account.id, t.key);
  if (seen === "hidden" || !existsSync(file)) return "absent";
  const rec = JSON.parse(readFileSync(file, "utf8")) as ReplyRecord;
  return { found: { remoteId: `${remoteIdOf(account.id, t.key)}:reply`, url: replyUrl(account, t.key), at: new Date(rec.at) } };
}

/** The proof of "exactly once", and of none. */
export function fakeReplies(dir: string | null = fakeDir()): ReplyRecord[] {
  if (!dir || !existsSync(dir)) return [];
  const out: ReplyRecord[] = [];
  for (const account of accountFolders(dir)) {
    const folder = path.join(dir, account, "replies");
    if (!existsSync(folder)) continue;
    for (const file of readdirSync(folder).filter((f) => f.endsWith(".json"))) out.push(JSON.parse(readFileSync(path.join(folder, file), "utf8")));
  }
  return out;
}
