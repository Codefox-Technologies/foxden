import { and, eq, inArray, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import type { Cause } from "@/lib/campaigns/classify";
import type { Db, DbOrTx } from "@/lib/db/client";
import { mailServices } from "@/lib/db/schema";
import { tellManagers } from "@/lib/notifications/tell";
import type { ServiceRow } from "./router";

/**
 * The managers hear a rest once.
 * - A refusal that fails over (`key`, `capacity`, `setup`) rests the service at once: a key or a setup until a check
 * passes, a quota until it renews.
 * - An outage rests it only after a run: three calls in a row that never reached it, or five with no answer.
 * - `reputation` makes it refused: the campaigns through it pause and nothing goes to another service.
 */

export const OUTAGE_REST_MS = 10 * 60_000;
export const CHECK_AGAIN_MS = 5 * 60_000;
export const QUOTA_REST_MS = 60 * 60_000;
export const NOT_SENT_RUN = 3;
export const UNKNOWN_RUN = 5;

export function restUntil(service: Pick<ServiceRow, "kind">, cause: Exclude<Cause, "reputation">, now: Date): Date {
  if (cause === "outage") return new Date(now.getTime() + OUTAGE_REST_MS);
  if (cause === "capacity") {
    if (service.kind === "suite") {
      const next = new Date(now);
      next.setUTCHours(24, 0, 0, 0);
      return next;
    }
    return new Date(now.getTime() + QUOTA_REST_MS);
  }
  return new Date(now.getTime() + CHECK_AGAIN_MS);
}

/** The notice's sentence for a rest, by cause; `fallback` is the service carrying the mail meanwhile, or null. */
export function restWords(name: string, cause: Exclude<Cause, "reputation">, words: string, fallback: string | null): string {
  const what =
    cause === "outage"
      ? `${name} could not be reached.`
      : cause === "key"
        ? `${name} refused its key ("${words}").`
        : cause === "capacity"
          ? `${name} has used up its quota for now ("${words}").`
          : `${name} is not set up for this mail ("${words}").`;
  return fallback ? `${what} Emails go through ${fallback} until it answers again.` : `${what} Emails through it wait until it answers again.`;
}

export const refusedWords = (name: string, words: string): string =>
  `${name} stopped your account ("${words}"). Emails through it are paused; nothing moved to another service. Look at your account with the provider before you resume them.`;

const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 300);

/** Once: a second worker that finds it already resting changes nothing and tells nobody again. */
export async function restService(
  dbx: DbOrTx,
  service: Pick<ServiceRow, "id" | "name" | "kind">,
  cause: Cause,
  words: string,
  now: Date,
  ctx: { campaignId?: string | null; fallback?: string | null; fallbackId?: string | null } = {},
): Promise<boolean> {
  if (cause === "reputation") {
    const [hit] = await dbx
      .update(mailServices)
      .set({ state: "refused", restCause: "reputation", restingUntil: null, stateWords: short(words), failuresInRow: 0, updatedAt: now })
      .where(and(eq(mailServices.id, service.id), sql`${mailServices.state} <> 'refused'`))
      .returning({ id: mailServices.id });
    if (!hit) return false;
    await tellManagers(dbx, { topic: "trouble", tone: "danger", title: refusedWords(service.name, short(words)), href: `/settings/sending/services/${service.id}`, groupKey: `mail_service:${service.id}` });
    await writeAudit(dbx, { actor: { type: "system" }, action: "mail.service_refused", targetType: "mail_service", targetId: service.id, meta: { kind: service.kind, ...(ctx.campaignId ? { campaign_id: ctx.campaignId } : {}) } });
    return true;
  }
  const until = restUntil(service, cause, now);
  const [hit] = await dbx
    .update(mailServices)
    .set({ state: "resting", restCause: cause, restingUntil: until, stateWords: short(words), failuresInRow: 0, updatedAt: now })
    .where(and(eq(mailServices.id, service.id), inArray(mailServices.state, ["ready", "unchecked"])))
    .returning({ id: mailServices.id });
  if (!hit) return false;
  await tellManagers(dbx, { topic: "trouble", tone: "warning", title: restWords(service.name, cause, short(words), ctx.fallback ?? null), href: `/settings/sending/services/${service.id}`, groupKey: `mail_service:${service.id}` });
  await writeAudit(dbx, {
    actor: { type: "system" },
    action: "mail.service_resting",
    targetType: "mail_service",
    targetId: service.id,
    meta: { kind: service.kind, cause, ...(ctx.campaignId ? { campaign_id: ctx.campaignId } : {}), ...(ctx.fallback ? { moved: true } : {}), ...(ctx.fallbackId ? { fallback_id: ctx.fallbackId } : {}) },
  });
  return true;
}

export async function serviceBack(dbx: DbOrTx, service: Pick<ServiceRow, "id" | "name" | "kind">, now: Date): Promise<boolean> {
  const [hit] = await dbx
    .update(mailServices)
    .set({ state: "ready", restCause: null, restingUntil: null, failuresInRow: 0, updatedAt: now })
    .where(and(eq(mailServices.id, service.id), eq(mailServices.state, "resting")))
    .returning({ id: mailServices.id });
  if (!hit) return false;
  await tellManagers(dbx, { topic: "trouble", tone: "success", title: `${service.name} is taking mail again.`, href: `/settings/sending/services/${service.id}`, groupKey: `mail_service:${service.id}` });
  await writeAudit(dbx, { actor: { type: "system" }, action: "mail.service_back", targetType: "mail_service", targetId: service.id, meta: { kind: service.kind } });
  return true;
}

/** A run of them rests the service. */
export async function noteFailure(db: Db, service: Pick<ServiceRow, "id" | "name" | "kind">, verdict: "not_sent" | "unknown", words: string, now: Date, ctx: { campaignId?: string | null; fallback?: string | null; fallbackId?: string | null; rest?: boolean } = {}): Promise<boolean> {
  const [row] = await db
    .update(mailServices)
    .set({ failuresInRow: sql`${mailServices.failuresInRow} + 1` })
    .where(eq(mailServices.id, service.id))
    .returning({ n: mailServices.failuresInRow });
  const n = row?.n ?? 0;
  // Resting only helps where the mail can go elsewhere: with no fallback the rows wait their own time.
  if (ctx.rest !== false && ((verdict === "not_sent" && n >= NOT_SENT_RUN) || n >= UNKNOWN_RUN)) return restService(db, service, "outage", words, now, ctx);
  return false;
}

/** A person resumed, so no notice. */
export async function serviceAnswersAgain(db: Db, serviceId: string): Promise<void> {
  const [hit] = await db
    .update(mailServices)
    .set({ state: "ready", restCause: null, stateWords: null, updatedAt: new Date() })
    .where(and(eq(mailServices.id, serviceId), eq(mailServices.state, "refused")))
    .returning({ kind: mailServices.kind });
  if (hit) await writeAudit(db, { actor: { type: "system" }, action: "mail.service_back", targetType: "mail_service", targetId: serviceId, meta: { kind: hit.kind } });
}

/** Written only when there was a run. */
export async function noteTaken(db: Db, serviceId: string): Promise<void> {
  await db.update(mailServices).set({ failuresInRow: 0 }).where(and(eq(mailServices.id, serviceId), sql`${mailServices.failuresInRow} > 0`));
}
