/**
 * `GET /api/admin/activity`: a product's own activity log, read by Codefox Admin a page at a time, so an admin sees
 * what happened in every product in one place (product owner, an anomaly detector reads it next).
 *
 * The product's log stays the product's: its table, its writer, its page. Admin asks, on its own loop (never on a
 * product request's path), for the entries after the last one it holds, and keeps a copy. So a product needs no
 * outbox and no worker for this: the table is the queue, and a product that is down is read when it is back.
 *
 * An entry is who, what, to what and when, as ids and the product's own action key. It carries no body: no before
 * and after, no name, no address. What a row said stays in the product, where the people who may read it are
 * decided; Admin learns that it happened.
 *
 * Signed like the mirror (`contracts/mirror.ts`): the feed's secret, in the feed's scheme, over this path and
 * query. Web-standard `Request`/`Response` only, so it runs under Next and plain Node alike.
 */

import { z } from "zod";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "./feed-client.ts";
import { SIGNATURE_HEADER, signBody, verifySignature } from "./hmac.ts";
import type { AppId } from "./events.ts";

/**
 * The products that keep a log and answer for it. Pulse has no feed to Admin, so it is not asked: a product with no
 * route does not answer "nothing", it answers its sign-in page. Arctic (`recall`) keeps its own.
 */
export const ACTIVITY_PRODUCTS = ["recall", "fennec", "corsac", "pampas", "cape", "communications", "library"] as const satisfies readonly AppId[];

/** Where a product answers Admin about its activity. */
export const ACTIVITY_PATH = "/api/admin/activity";
/** The most entries one answer carries. */
export const ACTIVITY_PAGE_MAX = 200;

/**
 * Who acted: a signed-in person, an agent identity, the product itself (a sweep, a webhook), an API or MCP key,
 * or somebody outside the workspace (a signer, a form's respondent, a portal partner).
 */
export const ACTIVITY_ACTOR_KINDS = ["person", "agent", "system", "key", "outsider"] as const;
export type ActivityActorKind = (typeof ACTIVITY_ACTOR_KINDS)[number];

const short = z.string().min(1).max(200);

export const activityEntrySchema = z
  .object({
    /** The row's id in the product: unique there, and what makes a second read of it a no-op here. */
    id: short,
    /** When it happened. */
    at: z.string().datetime({ offset: true }),
    /** The product's own key for what happened (`lead.stage_changed`). Never a sentence. */
    action: short,
    actor: z
      .object({
        kind: z.enum(ACTIVITY_ACTOR_KINDS),
        /** The product's own id for the actor (its user id, for a person or an agent), or null when it has none. */
        ref: short.nullable(),
      })
      .strict(),
    /** What it was done to, by kind and the product's own id. */
    subject: z.object({ type: short.nullable(), id: short.nullable() }).strict(),
  })
  .strict();
export type ActivityEntry = z.infer<typeof activityEntrySchema>;

export const activityPageSchema = z
  .object({
    v: z.literal(1),
    app: z.string().min(1).max(40),
    /** Oldest first. */
    entries: z.array(activityEntrySchema).max(ACTIVITY_PAGE_MAX),
    /** The position after the last entry here, to pass as `after` next time; the position asked from when there are none. */
    next: z.string().max(400).nullable(),
  })
  .strict();
export type ActivityPage = z.infer<typeof activityPageSchema>;

/** What a product's reader answers: its entries after a position, oldest first, and the position after them. */
export interface ActivityRead {
  entries: ActivityEntry[];
  next: string | null;
}

export interface ActivityOptions {
  app: AppId;
  /** The feed secret, or null when Admin is not connected: then there is no route. */
  secret: string | null | undefined;
  /**
   * The product's log after `after` (null: from its first row), oldest first, at most `limit` rows. `after` is
   * whatever this reader returned as `next` before; it arrived signed, and is still the product's to refuse.
   */
  read: (after: string | null, limit: number) => Promise<ActivityRead>;
  now?: () => number;
}

/** Verify the console's signature and answer one page, or refuse in the mirror's error vocabulary. */
export async function answerActivity(request: Request, options: ActivityOptions): Promise<Response> {
  const noStore = { "cache-control": "no-store" };
  // A log of who did what is not a default: no secret, no endpoint.
  if (!options.secret) return Response.json({ error: "not_configured" }, { status: 404, headers: noStore });

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return Response.json({ error: "bad_timestamp" }, { status: 401, headers: noStore });
  const nowSeconds = Math.floor((options.now?.() ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > DEFAULT_MAX_SKEW_SECONDS) {
    return Response.json({ error: "stale_request" }, { status: 401, headers: noStore });
  }
  const url = new URL(request.url);
  if (!verifySignature(`${timestamp}.${url.pathname}${url.search}`, options.secret, request.headers.get(SIGNATURE_HEADER))) {
    return Response.json({ error: "bad_signature" }, { status: 401, headers: noStore });
  }

  const asked = Number(url.searchParams.get("limit"));
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, ACTIVITY_PAGE_MAX) : ACTIVITY_PAGE_MAX;
  const after = url.searchParams.get("after") || null;
  const page = await options.read(after, limit);
  const body: ActivityPage = { v: 1, app: options.app, entries: page.entries.slice(0, limit), next: page.next ?? after };
  return Response.json(body, { headers: noStore });
}

/** Admin's side: the address and headers for one read of a product's log. */
export function activityRequest(origin: string, secret: string, after: string | null, limit: number = ACTIVITY_PAGE_MAX, now: number = Date.now()): { url: string; headers: Record<string, string> } {
  const query = new URLSearchParams();
  if (after) query.set("after", after);
  query.set("limit", String(limit));
  const pathAndQuery = `${ACTIVITY_PATH}?${query.toString()}`;
  const timestamp = Math.floor(now / 1000).toString();
  return {
    url: `${origin.replace(/\/+$/, "")}${pathAndQuery}`,
    headers: { accept: "application/json", [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signBody(`${timestamp}.${pathAndQuery}`, secret) },
  };
}
