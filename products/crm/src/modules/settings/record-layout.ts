import { eq } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import type { DbOrTx } from "@/db/client";
import { users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import {
  RECORD_CARDS,
  RECORD_OBJECTS,
  checkRecordLayout,
  layoutFor,
  parseRecordLayout,
  withoutRecordLayout,
  writeRecordLayout,
  type RecordLayout,
  type RecordObject,
} from "./record-cards";
import { SettingsError, getSettings, setSetting } from "./registry";

/**
 * The team's is the `record_layout` setting; a person's own is `users.record_layout`, in the same entries
 * and only for the record types they changed.
 */

/** [] when they keep the team's everywhere. */
export async function ownRecordLayout(db: DbOrTx, userId: string): Promise<string[]> {
  const [row] = await db.select({ layout: users.recordLayout }).from(users).where(eq(users.id, userId)).limit(1);
  return parseRecordLayout(row?.layout ?? []);
}

export async function recordLayoutsFor(db: DbOrTx, userId: string) {
  const [{ recordLayout }, mine] = await Promise.all([getSettings(db), ownRecordLayout(db, userId)]);
  return Object.fromEntries(RECORD_OBJECTS.map((object) => [object, layoutFor(recordLayout, mine, object)])) as {
    [O in RecordObject]: RecordLayout<O> & { own: boolean };
  };
}

type RecordLayoutInput = {
  object: string;
  /** "me" (the default) or "team", an admin's. */
  scope?: string;
  /** Card keys; one left out goes after them. */
  order?: unknown;
  off?: unknown;
  /** Side-column card key to its tab; a blank name takes it out. */
  tabs?: unknown;
  /** Drops the person's own layout of the type (scope me), or the team's (scope team). */
  reset?: boolean;
};

/**
 * For the caller, or for the team as an admin. `order`, `off` and `tabs` each replace that part of what
 * the caller reads now. Refuses a card the type does not have, switching off the card with the Edit
 * button, or a tab on a main-column card.
 */
export async function setRecordLayout(db: DbOrTx, viewer: { id: string; role: Role }, input: RecordLayoutInput) {
  const refuse = (message: string): never => { throw new SettingsError(message); };
  const object = input.object as RecordObject;
  if (!RECORD_OBJECTS.includes(object)) refuse(`“${input.object}” has no record page layout: send one of ${RECORD_OBJECTS.join(", ")}.`);
  const scope = input.scope ?? "me";
  if (scope !== "me" && scope !== "team") refuse("scope is me (your own) or team (everyone's, a manager's).");
  if (scope === "team" && viewer.role !== "admin") refuse("Only a manager lays a page out for the team. Save it for yourself with scope me.");
  const keys: readonly string[] = RECORD_CARDS[object].map((c) => c.key);
  const cardKeys = (raw: unknown, half: string): string[] => {
    if (!Array.isArray(raw) || raw.some((k) => typeof k !== "string")) refuse(`${half} is a list of card keys.`);
    const wrong = (raw as string[]).filter((k) => !keys.includes(k));
    if (wrong.length) refuse(`${wrong.join(", ")} is not a card on a ${object} page: send some of ${keys.join(", ")}.`);
    return [...new Set(raw as string[])];
  };
  const [{ recordLayout: team }, mine] = await Promise.all([getSettings(db), ownRecordLayout(db, viewer.id)]);
  const now = layoutFor(team, scope === "me" ? mine : [], object);
  const tabs = input.tabs === undefined ? now.tabs : (() => {
    if (!input.tabs || typeof input.tabs !== "object" || Array.isArray(input.tabs)) refuse("tabs is an object of card key to tab name.");
    const entries = Object.entries(input.tabs as Record<string, unknown>);
    cardKeys(entries.map(([k]) => k), "tabs");
    return Object.fromEntries(entries.flatMap(([k, v]) => (typeof v === "string" && v.trim() ? [[k, v.trim()]] : [])));
  })();
  const layout = {
    order: input.order === undefined ? now.order : cardKeys(input.order, "order"),
    off: input.off === undefined ? now.off : cardKeys(input.off, "off"),
    tabs,
  };
  if (scope === "team") {
    const next = input.reset ? withoutRecordLayout(team, object) : writeRecordLayout(team, object, layout);
    checkRecordLayout(next, refuse);
    await setSetting(db, "record_layout", next, viewer.id);
    return layoutFor(next, [], object);
  }
  const next = input.reset ? withoutRecordLayout(mine, object) : writeRecordLayout(mine, object, layout, true);
  checkRecordLayout(next, refuse);
  await db.update(users).set({ recordLayout: next.length ? next : null }).where(eq(users.id, viewer.id));
  await writeAudit(db, {
    actorUserId: viewer.id,
    action: "record_layout.set",
    entityType: "user",
    entityId: viewer.id,
    before: { object, layout: now.own ? { order: now.order, off: now.off, tabs: now.tabs } : null },
    after: { object, layout: input.reset ? null : layout },
  });
  return layoutFor(team, next, object);
}
