import { and, asc, desc, eq, gt, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { destinationPosts, destinations, users, type DestinationKind, type DestinationPostState, type DestinationSource, type DestinationState } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { addressHint, checkAddress, cleanName, secretHint } from "./checks";
import { renderBody, type PostMessage } from "./messages";
import { postOnce, tryPost, wakeWaiting, type Tried } from "./posts";
import { newSigningSecret, sealAddress, sealSecret } from "./seal";
import { destinationTransport, practiceOn } from "./transport";
import { removeRefusalOf, usesOf, type DestinationUse } from "./users";
import { DESTINATION_COPY, DESTINATION_REFUSE } from "./words";
import { isEventType, type EventType } from "@/lib/outgoing-events/catalogue";
import { sampleMessage, sampleRefusal, sampleSummary } from "@/lib/outgoing-events/sample";

/**
 * The places Growth posts to outside itself. Anyone who can use Growth sees each destination (never its address or
 * secret), sends a test and turns one off. Only a person who can manage Growth adds one, turns one on, replaces a
 * webhook's secret or removes one; an agent never does.
 * Adding one, and a new secret, are a screen's alone: the address is itself a credential that posts into the
 * company's channel, so no tool may carry it or the secret, and a steered assistant cannot send the company's alerts
 * somewhere new.
 */

const TEST_EVERY_MS = 60_000;
const RECENT_POSTS = 50;

export interface DestinationView {
  id: string;
  kind: DestinationKind;
  name: string;
  addressHint: string;
  /** Never in a tool's answer. */
  secretHint: string | null;
  state: DestinationState;
  lastPostedAt: Date | null;
  lastError: string | null;
  failingSince: Date | null;
  createdAt: Date;
  createdByName: string | null;
  usedBy: DestinationUse[];
}

export interface DestinationPostView {
  id: string;
  source: DestinationSource;
  summary: string;
  state: DestinationPostState;
  attempts: number;
  status: number | null;
  reason: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

/** Never an agent. */
export function manageRefusal(by: Pick<User, "role" | "kind">): string | null {
  if (by.kind === "agent") return DESTINATION_REFUSE.agent;
  return canManage(by) ? null : DESTINATION_REFUSE.manage;
}

const KINDS: readonly DestinationKind[] = ["slack", "teams", "webhook"];
const isKind = (v: unknown): v is DestinationKind => typeof v === "string" && (KINDS as readonly string[]).includes(v);

const viewRows = (dbx: DbOrTx) =>
  dbx
    .select({
      id: destinations.id,
      kind: destinations.kind,
      name: destinations.name,
      addressHint: destinations.addressHint,
      secretHint: destinations.secretHint,
      state: destinations.state,
      lastPostedAt: destinations.lastPostedAt,
      lastError: destinations.lastError,
      failingSince: destinations.failingSince,
      createdAt: destinations.createdAt,
      createdByName: users.name,
    })
    .from(destinations)
    .leftJoin(users, eq(users.id, destinations.createdBy));

export async function listDestinations(dbx: DbOrTx): Promise<DestinationView[]> {
  const rows = await viewRows(dbx).orderBy(asc(destinations.createdAt), asc(destinations.id));
  const uses = await usesOf(dbx, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, usedBy: uses.get(r.id) ?? [] }));
}

/** One destination with its last 50 posts, or null. */
export async function getDestination(dbx: DbOrTx, id: string): Promise<(DestinationView & { posts: DestinationPostView[] }) | null> {
  const [row] = await viewRows(dbx).where(eq(destinations.id, id)).limit(1);
  if (!row) return null;
  const uses = await usesOf(dbx, [row.id]);
  const posts = await dbx
    .select({
      id: destinationPosts.id,
      source: destinationPosts.source,
      summary: destinationPosts.summary,
      state: destinationPosts.state,
      attempts: destinationPosts.attempts,
      status: destinationPosts.status,
      reason: destinationPosts.reason,
      createdAt: destinationPosts.createdAt,
      finishedAt: destinationPosts.finishedAt,
    })
    .from(destinationPosts)
    .where(eq(destinationPosts.destinationId, id))
    .orderBy(desc(destinationPosts.createdAt), desc(destinationPosts.id))
    .limit(RECENT_POSTS);
  return { ...row, usedBy: uses.get(row.id) ?? [], posts };
}

async function testMessage(dbx: DbOrTx, d: { id: string; name: string }): Promise<PostMessage> {
  return {
    lines: [DESTINATION_COPY.testLine(d.name)],
    link: { label: DESTINATION_COPY.seeIt, url: `${env().BASE_URL}/settings/connections/${d.id}` },
    footer: await companyName(dbx),
    data: { test: true, destination: { destination_id: d.id, name: d.name } },
  };
}
const TEST_TYPE = "growth.destination.test";

export interface AddInput {
  kind: unknown;
  name: unknown;
  address: unknown;
}

/**
 * Adds a destination, on Settings only: its shape, the guard (a public https address), then a test post; kept only if
 * the test arrives. A webhook's signing secret is answered here, once, and never again.
 */
export async function addDestination(db: Db, by: User, input: AddInput): Promise<Refused | { destination: DestinationView; secret: string | null; warning: string | null }> {
  const refused = manageRefusal(by);
  if (refused) return { error: refused };
  if (!isKind(input.kind)) return { error: DESTINATION_REFUSE.kind };
  const kind = input.kind;
  const name = cleanName(input.name);
  if (!name) return { error: DESTINATION_REFUSE.name };
  const shape = checkAddress(kind, input.address, { practice: practiceOn() });
  if (!shape.ok) return { error: shape.error };
  const url = shape.url.toString();
  const vetted = await destinationTransport().vet(url, kind === "webhook");
  if (vetted) return { error: vetted === "unresolved" ? DESTINATION_REFUSE.unresolved : DESTINATION_REFUSE.notPublic };

  const id = newId("dst");
  const secret = kind === "webhook" ? newSigningSecret() : null;
  const postId = newId("dpo");
  const now = new Date();
  const body = renderBody(kind, await testMessage(db, { id, name }), { id: postId, type: TEST_TYPE, at: now });
  const tried = await postOnce({ kind, url, secret }, { id: postId, eventType: TEST_TYPE, body }, now);
  if (!tried.answer || tried.answer.status < 200 || tried.answer.status >= 300) return { error: DESTINATION_REFUSE.testFailed(tried.said) };

  await db.transaction(async (tx) => {
    await tx.insert(destinations).values({
      id,
      kind,
      name,
      addressSealed: sealAddress(id, url),
      addressHint: addressHint(shape.url),
      secretSealed: secret ? sealSecret(id, secret) : null,
      secretHint: secret ? secretHint(secret) : null,
      state: "on",
      lastPostedAt: now,
      createdBy: by.id,
      updatedBy: by.id,
      createdAt: now,
      updatedAt: now,
    });
    await recordTest(tx, id, postId, tried, by, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "destination.added", targetType: "destination", targetId: id, meta: { kind } });
  });
  const destination = (await listDestinations(db)).find((d) => d.id === id)!;
  return { destination, secret, warning: shape.warning };
}

/** Its body is never kept. */
async function recordTest(tx: DbOrTx, destinationId: string, postId: string, tried: Tried, by: User, at: Date, sample?: { eventType: string; summary: string }): Promise<void> {
  const ok = Boolean(tried.answer && tried.answer.status >= 200 && tried.answer.status < 300);
  await tx.insert(destinationPosts).values({
    id: postId,
    destinationId,
    source: "test",
    eventType: sample?.eventType ?? TEST_TYPE,
    summary: sample?.summary ?? "A test",
    body: null,
    state: ok ? "posted" : "failed",
    attempts: 1,
    status: tried.answer?.status ?? null,
    reason: ok ? null : tried.said.slice(0, 300),
    createdBy: by.id,
    createdAt: at,
    finishedAt: at,
  });
}

const rowOf = async (dbx: DbOrTx, id: string) => (await dbx.select().from(destinations).where(eq(destinations.id, id)).limit(1))[0] ?? null;

export interface TestAnswer {
  arrived: boolean;
  status: number | null;
  said: string;
}

/**
 * Sends the fixed test post now, for anyone: one a minute per destination. Never changes its state. With an event
 * type it chose, the post is that event's sample, marked `"test": true`.
 */
export async function testDestination(db: Db, by: User, id: string, opts: { eventType?: unknown } = {}): Promise<Refused | TestAnswer> {
  const dest = await rowOf(db, id);
  if (!dest) return { error: DESTINATION_REFUSE.notFound };
  if (opts.eventType !== undefined && opts.eventType !== null && opts.eventType !== "") {
    const refused = await sampleRefusal(db, dest, opts.eventType);
    if (refused) return { error: refused };
  }
  const sample = isEventType(opts.eventType) ? opts.eventType : null;
  const now = new Date();
  const [recent] = await db
    .select({ id: destinationPosts.id })
    .from(destinationPosts)
    .where(and(eq(destinationPosts.destinationId, id), eq(destinationPosts.source, "test"), gt(destinationPosts.createdAt, new Date(now.getTime() - TEST_EVERY_MS))))
    .limit(1);
  if (recent) return { error: DESTINATION_REFUSE.tooSoon(dest.name) };
  const tried = await sendTest(db, dest, now, sample);
  await db.transaction(async (tx) => {
    await recordTest(tx, id, tried.postId, tried, by, now, sample ? { eventType: sample, summary: sampleSummary(sample) } : undefined);
    if (tried.arrived) await tx.update(destinations).set({ lastPostedAt: now }).where(eq(destinations.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "destination.tested", targetType: "destination", targetId: id, meta: { arrived: tried.arrived, status: tried.answer?.status ?? null } });
  });
  return { arrived: tried.arrived, status: tried.answer?.status ?? null, said: tried.arrived ? DESTINATION_COPY.arrived(dest.name) : tried.said };
}

async function sendTest(db: Db, dest: typeof destinations.$inferSelect, now: Date, sample: EventType | null = null): Promise<Tried & { postId: string; arrived: boolean }> {
  const postId = newId("dpo");
  const type = sample ?? TEST_TYPE;
  const body = renderBody(dest.kind, sample ? await sampleMessage(db, dest, sample) : await testMessage(db, dest), { id: postId, type, at: now });
  const tried = await tryPost(dest, { id: postId, eventType: type, body }, now);
  return { ...tried, postId, arrived: Boolean(tried.answer && tried.answer.status >= 200 && tried.answer.status < 300) };
}

/** Stops posting there, for anyone, at once: its waiting posts are dropped. Never held. */
export async function turnOffDestination(db: Db, by: User, id: string): Promise<Refused | { changed: boolean }> {
  const dest = await rowOf(db, id);
  if (!dest) return { error: DESTINATION_REFUSE.notFound };
  if (dest.state === "off") return { changed: false };
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(destinations).set({ state: "off", failingSince: null, updatedBy: by.id, updatedAt: now }).where(eq(destinations.id, id));
    await tx
      .update(destinationPosts)
      .set({ state: "dropped", body: null, reason: "Not sent: its destination was turned off.", finishedAt: now, leaseUntil: null })
      .where(and(eq(destinationPosts.destinationId, id), eq(destinationPosts.state, "queued")));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "destination.turned_off", targetType: "destination", targetId: id, meta: { kind: dest.kind } });
  });
  return { changed: true };
}

/**
 * Turns one on, for a person who can manage. A failing one gets a test post first, and is on only if the test
 * arrives; then the posts that waited go. While the hold is on, a tool is refused for one that something posts
 * through or that has posts waiting: turning it on sends people's names and words out again.
 */
export async function turnOnDestination(db: Db, by: User, id: string, opts: { via?: Via } = {}): Promise<Refused | { changed: boolean; tested: TestAnswer | null }> {
  const refused = manageRefusal(by);
  if (refused) return { error: refused };
  const dest = await rowOf(db, id);
  if (!dest) return { error: DESTINATION_REFUSE.notFound };
  if (dest.state === "on") return { changed: false, tested: null };
  if (await mustAsk(db, by, opts.via ?? "screen")) {
    const [waiting] = await db.select({ id: destinationPosts.id }).from(destinationPosts).where(and(eq(destinationPosts.destinationId, id), inArray(destinationPosts.state, ["queued", "sending"]))).limit(1);
    if (waiting || ((await usesOf(db, [id])).get(id) ?? []).length) return { error: DESTINATION_REFUSE.turnOnHeld(dest.name) };
  }
  const now = new Date();
  let tested: TestAnswer | null = null;
  if (dest.state === "failing") {
    const tried = await sendTest(db, dest, now);
    tested = { arrived: tried.arrived, status: tried.answer?.status ?? null, said: tried.arrived ? DESTINATION_COPY.arrived(dest.name) : tried.said };
    if (!tried.arrived) {
      await db.transaction(async (tx) => {
        await recordTest(tx, id, tried.postId, tried, by, now);
        await tx.update(destinations).set({ lastError: tried.said.slice(0, 300), updatedAt: now }).where(eq(destinations.id, id));
      });
      return { error: `${DESTINATION_REFUSE.testFailed(tried.said).replace(" Nothing was added.", "")} It stays failing.` };
    }
    await db.transaction(async (tx) => recordTest(tx, id, tried.postId, tried, by, now));
  }
  await db.transaction(async (tx) => {
    await tx
      .update(destinations)
      .set({ state: "on", failingSince: null, lastError: null, ...(tested ? { lastPostedAt: now } : {}), updatedBy: by.id, updatedAt: now })
      .where(eq(destinations.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "destination.turned_on", targetType: "destination", targetId: id, meta: { kind: dest.kind, tried_again: Boolean(tested) } });
    await wakeWaiting(tx, id, now);
  });
  return { changed: true, tested };
}

/** A new signing secret for a webhook, on Settings only, for a person who can manage: answered here once. */
export async function replaceSecret(db: Db, by: User, id: string): Promise<Refused | { secret: string }> {
  const refused = manageRefusal(by);
  if (refused) return { error: refused };
  const dest = await rowOf(db, id);
  if (!dest) return { error: DESTINATION_REFUSE.notFound };
  if (dest.kind !== "webhook") return { error: DESTINATION_REFUSE.notWebhook };
  const secret = newSigningSecret();
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(destinations).set({ secretSealed: sealSecret(id, secret), secretHint: secretHint(secret), updatedBy: by.id, updatedAt: now }).where(eq(destinations.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "destination.secret_replaced", targetType: "destination", targetId: id, meta: { kind: dest.kind } });
  });
  return { secret };
}

/** Removes one, for a person who can manage: its address is deleted, and its posts with it. Refused while something must keep it. */
export async function removeDestination(db: Db, by: User, id: string): Promise<Refused | { removed: true; name: string }> {
  const refused = manageRefusal(by);
  if (refused) return { error: refused };
  const dest = await rowOf(db, id);
  if (!dest) return { error: DESTINATION_REFUSE.notFound };
  const kept = await removeRefusalOf(db, id);
  if (kept) return { error: kept };
  await db.transaction(async (tx) => {
    await tx.delete(destinations).where(eq(destinations.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "destination.removed", targetType: "destination", targetId: id, meta: { kind: dest.kind } });
  });
  return { removed: true, name: dest.name };
}

