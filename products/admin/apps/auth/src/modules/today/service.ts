import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  dayIn, readAgreedSubject, readTodayAnswer, readTodayDoneAnswer, TODAY_DONE_PRODUCTS, TODAY_PRODUCTS,
  type TodayLook, type TodayMarked, type TodayProduct, type TodayTick,
} from "@codefox/shared/contracts/today.ts";
import { todayRead, todayTick } from "@codefox/shared/suite/admin-messages.ts";
import { feedSecretFor } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { appGrants, appIdentities } from "@/db/schema";
import { productOrigin } from "@/modules/mirror/service";
import { askProduct } from "@/modules/suite-ask";
import { gatherToday, placeOfApp, type TodayRead } from "./gather";

/**
 * Asked as the page is opened and never kept. A product is asked only when the person has signed in to it
 * (`app_identities`) and holds a live grant to it now. One not on this server is not named; one that does not
 * answer is.
 */

const ASK_MS = 2_500;
/** Longer than a look: giving up on a tick the product then makes would show a row that is already done. */
const TICK_MS = 5_000;

interface Door {
  app: TodayProduct;
  user: string;
  origin: string;
  secret: string | null;
}

async function doorsOf(db: DbOrTx, identityId: string): Promise<Door[]> {
  const rows = await db
    .select({ app: appIdentities.app, user: appIdentities.externalUserId })
    .from(appIdentities)
    .innerJoin(appGrants, and(eq(appGrants.identityId, appIdentities.identityId), eq(appGrants.app, appIdentities.app), isNull(appGrants.revokedAt)))
    .where(and(eq(appIdentities.identityId, identityId), inArray(appIdentities.app, [...TODAY_PRODUCTS])));
  return rows.flatMap(({ app: id, user }) => {
    const app = id as TodayProduct;
    const origin = productOrigin(app)?.replace(/\/+$/, "");
    return origin ? [{ app, user, origin, secret: feedSecretFor(app) }] : [];
  });
}

/** The product whose Home draws a person's whole day. Without it on this server, or for them, the day is Admin's side panel. */
const DAY_AT: readonly TodayProduct[] = [
  "sechura",
];

/** The address of that Home for somebody who may open it, else null. */
export async function dayPageFor(db: DbOrTx, identityId: string): Promise<string | null> {
  for (const app of DAY_AT) {
    const origin = productOrigin(app);
    if (!origin) continue;
    const [grant] = await db.select({ id: appGrants.id }).from(appGrants)
      .where(and(eq(appGrants.identityId, identityId), eq(appGrants.app, app), isNull(appGrants.revokedAt))).limit(1);
    if (grant) return `${origin.replace(/\/+$/, "")}/`;
  }
  return null;
}

/** `without`: a product whose page draws the day beside its own items. */
export async function todayFor(db: DbOrTx, identityId: string, zone: string, without?: string | null): Promise<TodayLook> {
  const reads = await Promise.all((await doorsOf(db, identityId)).filter(({ app }) => app !== without).map(async (door): Promise<TodayRead> => ({ app: door.app, origin: door.origin, answer: await ask(door, zone) })));
  const { date, start } = dayIn(zone, new Date());
  return { ...gatherToday(reads, zone), day: { date, start: start.toISOString() } };
}

async function ask({ app, origin, secret, user }: Door, zone: string): Promise<TodayRead["answer"]> {
  if (!secret) return null;
  try {
    const response = await askProduct({ app, origin, secret }, todayRead, { user, zone }, ASK_MS);
    return response.ok ? readTodayAnswer(await response.json()) : null;
  } catch {
    return null;
  }
}

/**
 * Each in its own product, as who they are there, and only while they may open it; the product decides whether
 * the item is theirs. What a meeting agreed is ticked where the other product holds it too, or it would come
 * back on the next look.
 */
export async function markToday(db: DbOrTx, identityId: string, ids: readonly string[], done: boolean): Promise<TodayMarked> {
  const doors = (await doorsOf(db, identityId)).filter(({ app }) => TODAY_DONE_PRODUCTS.some((one) => one === app));
  const out: TodayMarked = { changed: [], refused: null, left: null };
  const noted = (app: string, changed: readonly string[]) => out.changed.push(...changed.map((id) => `${app}:${id}`));
  await Promise.all(
    ids.map(async (full) => {
      const at = full.indexOf(":");
      const app = full.slice(0, at);
      const door = doors.find((one) => one.app === app);
      const told = door ? await tick(door, { id: full.slice(at + 1), done }) : "gone";
      if (told === null || told === "gone") {
        out.refused ??= { place: placeOfApp(app), why: told ?? "silent" };
        return;
      }
      noted(app, told.changed);
      const { of } = told;
      if (!done || !of || !readAgreedSubject(of)) return;
      await Promise.all(
        doors.filter((one) => one !== door).map(async (other) => {
          const also = await tick(other, { of, done: true });
          if (also === null || also === "gone") out.left ??= placeOfApp(other.app);
          else noted(other.app, also.changed);
        }),
      );
    }),
  );
  return out;
}

async function tick({ app, origin, secret, user }: Door, what: { id: string; done: boolean } | { of: string; done: true }) {
  if (!secret) return null;
  try {
    const asked: TodayTick = { user, ...what };
    return await readTodayDoneAnswer(await askProduct({ app, origin, secret }, todayTick, asked, TICK_MS));
  } catch {
    return null;
  }
}
