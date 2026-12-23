import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { analyticsSettings, users } from "@/lib/db/schema";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { ANALYTICS_FLAG_WORDS, ANALYTICS_REFUSE, COUNTING_PAGES } from "./words";

/**
 * Counting less applies at once; a tool's raise while the hold is on waits for a person who can manage Growth, bound
 * to the ask as they read it.
 */

export type AnalyticsSettingsRow = typeof analyticsSettings.$inferSelect;

export const COUNTING_ASK_ID = "counting";

/** Each a column and the value that counts more (a raise). */
export const ANALYTICS_FLAGS = {
  pages_views_only: { column: "pagesViewsOnly", raiseTo: false },
  blog_views_only: { column: "blogViewsOnly", raiseTo: false },
  pages_no_countries: { column: "pagesNoCountries", raiseTo: false },
  blog_no_countries: { column: "blogNoCountries", raiseTo: false },
} as const satisfies Record<string, { column: keyof AnalyticsSettingsRow; raiseTo: boolean }>;
export type AnalyticsFlag = keyof typeof ANALYTICS_FLAGS;
export const ANALYTICS_FLAG_KEYS = Object.keys(ANALYTICS_FLAGS) as AnalyticsFlag[];

const readFlag = (raw: unknown): boolean | null => (typeof raw === "boolean" ? raw : raw === "true" || raw === "on" ? true : raw === "false" || raw === "off" ? false : null);

/** Made again when a reset emptied the table, so no reader ever finds none. */
export async function getAnalyticsSettings(dbx: DbOrTx): Promise<AnalyticsSettingsRow> {
  const [row] = await dbx.select().from(analyticsSettings).where(eq(analyticsSettings.id, "default")).limit(1);
  if (row) return row;
  await dbx.insert(analyticsSettings).values({ id: "default" }).onConflictDoNothing();
  const [made] = await dbx.select().from(analyticsSettings).where(eq(analyticsSettings.id, "default")).limit(1);
  return made!;
}

/**
 * Held 30 seconds, so a visitor's view never waits on a read. On `globalThis`: a change made in the app must reach
 * every bundle's copy.
 */
const HELD: { at: number; row: Promise<AnalyticsSettingsRow> | null } = ((globalThis as { __growthAnalyticsSettings?: { at: number; row: Promise<AnalyticsSettingsRow> | null } }).__growthAnalyticsSettings ??= { at: 0, row: null });
export function analyticsSettingsNow(dbx: DbOrTx = getDb()): Promise<AnalyticsSettingsRow> {
  if (!HELD.row || Date.now() - HELD.at >= 30_000) {
    const row = getAnalyticsSettings(dbx);
    HELD.at = Date.now();
    HELD.row = row;
    row.catch(() => {
      HELD.row = null;
    });
  }
  return HELD.row;
}
export const forgetAnalyticsSettings = (): void => {
  HELD.row = null;
};

export function analyticsAskFingerprint(row: Pick<AnalyticsSettingsRow, "asked" | "askedAt">): string {
  return createHash("sha256")
    .update(stable({ asked: row.asked ?? {}, at: row.askedAt?.toISOString() ?? null }))
    .digest("hex")
    .slice(0, 16);
}

export function analyticsAskWords(row: Pick<AnalyticsSettingsRow, "asked">): string[] {
  return Object.entries(row.asked ?? {}).map(([k, v]) => `${ANALYTICS_FLAG_WORDS[k as AnalyticsFlag]?.label ?? k}: ${v ? "on" : "off"}`);
}

export type AnalyticsInput = Partial<Record<AnalyticsFlag, unknown>> & { note?: unknown };

export async function setAnalyticsSettings(db: Db, by: User, input: AnalyticsInput, via: Via): Promise<Refused | AnalyticsSettingsRow> {
  if (!canManage(by)) return { error: ANALYTICS_REFUSE.manage };
  const done = await db.transaction((tx) => setAnalyticsSettingsIn(tx, by, input, via));
  if (!("error" in done)) forgetAnalyticsSettings();
  return done;
}

/** The caller forgets the cached row once it committed (`forgetAnalyticsSettings`). */
export async function setAnalyticsSettingsIn(tx: Tx, by: User, input: AnalyticsInput, via: Via): Promise<Refused | AnalyticsSettingsRow> {
  if (!canManage(by)) return { error: ANALYTICS_REFUSE.manage };
  {
    await getAnalyticsSettings(tx);
    const [row] = await tx.select().from(analyticsSettings).where(eq(analyticsSettings.id, "default")).for("update").limit(1);
    const ask = await mustAsk(tx, by, via);
    const asked: Record<string, boolean> = { ...(row!.asked ?? {}) };
    const set: Partial<typeof analyticsSettings.$inferInsert> = {};
    const changed: string[] = [];
    const raised: string[] = [];
    for (const key of ANALYTICS_FLAG_KEYS) {
      if (input[key] === undefined) continue;
      const value = readFlag(input[key]);
      if (value === null) return { error: ANALYTICS_REFUSE.flag(ANALYTICS_FLAG_WORDS[key].label) };
      const { column, raiseTo } = ANALYTICS_FLAGS[key];
      delete asked[key];
      if (value === row![column]) continue;
      if (value === raiseTo && ask) (asked[key] = value), raised.push(key);
      else (set[column] = value), changed.push(key);
    }
    const now = new Date();
    const hasAsk = Object.keys(asked).length > 0;
    Object.assign(set, { asked: hasAsk ? asked : null });
    if (!hasAsk) Object.assign(set, { askedAt: null, askedBy: null, askNote: null });
    else if (raised.length) Object.assign(set, { askedAt: now, askedBy: by.id, askNote: typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 500) : null, sentBackNote: null });
    const [saved] = await tx.update(analyticsSettings).set({ ...set, updatedBy: by.id, updatedAt: now }).where(eq(analyticsSettings.id, "default")).returning();
    if (changed.length) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "analytics.counting_changed", targetType: "settings", meta: { fields: changed.join(",") } });
    if (raised.length) {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "analytics.counting_asked", targetType: "settings", meta: { fields: raised.join(",") } });
      const [who] = await tx.select({ name: users.name }).from(users).where(eq(users.id, by.id)).limit(1);
      await tellManagers(tx, {
        topic: "asks",
        tone: "warning",
        title: COUNTING_PAGES.asked(who?.name ?? "Someone"),
        body: `${analyticsAskWords(saved!).join(". ")}. It waits for you: release it, or send it back with a reason.`,
        href: "/settings/tracking#counting",
        groupKey: "analytics_settings",
      });
    }
    return saved!;
  }
}

/** Never an agent's. */
export async function answerAnalyticsAsk(db: Db, by: User, answer: { release: true; fingerprint?: unknown } | { sendBack: unknown }): Promise<Refused | AnalyticsSettingsRow> {
  if (by.kind === "agent") return { error: ANALYTICS_REFUSE.personOnly };
  if (!canManage(by)) return { error: ANALYTICS_REFUSE.manage };
  const reason = "sendBack" in answer ? (typeof answer.sendBack === "string" ? answer.sendBack.trim() : "") : null;
  if (reason !== null && !reason) return { error: ANALYTICS_REFUSE.sayWhy };
  const done = await db.transaction(async (tx): Promise<Refused | AnalyticsSettingsRow> => {
    await getAnalyticsSettings(tx);
    const [row] = await tx.select().from(analyticsSettings).where(eq(analyticsSettings.id, "default")).for("update").limit(1);
    if (!row!.asked || !row!.askedAt) return { error: ANALYTICS_REFUSE.noLongerWaiting };
    const now = new Date();
    const closed = { asked: null, askedAt: null, askedBy: null, askNote: null };
    if (reason === null) {
      if (!("release" in answer) || answer.fingerprint !== analyticsAskFingerprint(row!)) return { error: ANALYTICS_REFUSE.changed };
      const flags = Object.fromEntries(ANALYTICS_FLAG_KEYS.filter((k) => k in row!.asked!).map((k) => [ANALYTICS_FLAGS[k].column, row!.asked![k]]));
      const [saved] = await tx.update(analyticsSettings).set({ ...closed, ...flags, sentBackNote: null, updatedBy: by.id, updatedAt: now }).where(eq(analyticsSettings.id, "default")).returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "analytics.counting_released", targetType: "settings", meta: { asked_by: row!.askedBy } });
      await tellPerson(tx, row!.askedBy, { topic: "answers", tone: "success", title: COUNTING_PAGES.released, href: "/settings/tracking#counting", groupKey: "analytics_settings" }, by.id);
      return saved!;
    }
    const [saved] = await tx.update(analyticsSettings).set({ ...closed, sentBackNote: reason.slice(0, 300), updatedAt: now }).where(eq(analyticsSettings.id, "default")).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "analytics.counting_sent_back", targetType: "settings" });
    await tellPerson(tx, row!.askedBy, { topic: "answers", tone: "warning", title: COUNTING_PAGES.sentBack, body: reason.slice(0, 300), href: "/settings/tracking#counting", groupKey: "analytics_settings" }, by.id);
    return saved!;
  });
  if (!("error" in done)) forgetAnalyticsSettings();
  return done;
}
