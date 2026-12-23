import { eq } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { adminConnected, env, type Env } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { studioSettings } from "@/lib/db/schema";
import { practiceLibraryDir } from "./material/practice-library";
import { SETTINGS_REFUSE, SOURCE_WORDS } from "./words";

/**
 * A switch decides whether the studio asks a product at all; what a person then reads is each product's own rule,
 * applied to that person.
 */

export type StudioSource = keyof typeof SOURCE_WORDS;
export const STUDIO_SOURCES = Object.keys(SOURCE_WORDS) as StudioSource[];

export const SOURCE_APP = { calls: "cape", meetings: "recall", pages: "library" } as const satisfies Record<StudioSource, string>;

export interface StudioSettings {
  read: Record<StudioSource, boolean>;
  sayAiPictures: boolean;
  /** Off: a person's tick is enough. */
  quotesNeedRelease: boolean;
  updatedAt: Date | null;
}

export async function getStudioSettings(dbx: DbOrTx): Promise<StudioSettings> {
  const [row] = await dbx.select().from(studioSettings).where(eq(studioSettings.id, "default")).limit(1);
  return {
    read: { calls: row?.readCalls ?? true, meetings: row?.readMeetings ?? true, pages: row?.readPages ?? true },
    sayAiPictures: row?.sayAiPictures ?? true,
    quotesNeedRelease: row?.quotesNeedRelease ?? false,
    updatedAt: row?.updatedAt ?? null,
  };
}

/**
 * Off, no source exists on this server: nothing is minted, read or subscribed to, no screen draws a source and no
 * tool offers one.
 */
export function materialOn(e: Pick<Env, "GROWTH_STUDIO_MATERIAL"> = env()): boolean {
  return e.GROWTH_STUDIO_MATERIAL !== "off";
}

export function sourceConnected(source: StudioSource, e: Env = env(), raw: Record<string, string | undefined> = process.env): boolean {
  // The practice Library of a preview needs no Admin.
  if (source === "pages" && practiceLibraryDir(e)) return materialOn(e);
  return materialOn(e) && adminConnected(e) && originFor(SOURCE_APP[source], raw) !== null;
}

export function sourceStates(settings: StudioSettings, e: Env = env(), raw: Record<string, string | undefined> = process.env) {
  if (!materialOn(e)) return [];
  return STUDIO_SOURCES.map((source) => ({ source, label: SOURCE_WORDS[source].label, connected: sourceConnected(source, e, raw), on: settings.read[source] }));
}

export function mayRead(settings: StudioSettings, source: StudioSource, e: Env = env(), raw: Record<string, string | undefined> = process.env): boolean {
  return settings.read[source] && sourceConnected(source, e, raw);
}

const COLUMN = { calls: "readCalls", meetings: "readMeetings", pages: "readPages" } as const;

/** A manager's, never an agent's. Unchanged writes nothing. */
export async function setStudioSettings(
  db: Db,
  by: User,
  input: Partial<Record<StudioSource, unknown>> & { sayAiPictures?: unknown; quotesNeedRelease?: unknown },
): Promise<Refused | { settings: StudioSettings; changed: Array<StudioSource | "say_ai_pictures" | "quotes_need_release"> }> {
  return db.transaction((tx) => setStudioSettingsIn(tx, by, input));
}

/** In the caller's transaction: Compliance's presets apply this switch beside others, all or nothing. */
export async function setStudioSettingsIn(
  tx: Tx,
  by: User,
  input: Partial<Record<StudioSource, unknown>> & { sayAiPictures?: unknown; quotesNeedRelease?: unknown },
): Promise<Refused | { settings: StudioSettings; changed: Array<StudioSource | "say_ai_pictures" | "quotes_need_release"> }> {
  const asked = STUDIO_SOURCES.filter((s) => input[s] !== undefined);
  const pictures = input.sayAiPictures !== undefined;
  const quotes = input.quotesNeedRelease !== undefined;
  if (by.kind === "agent" || !canManage(by)) return { error: asked.length || (!pictures && !quotes) ? SETTINGS_REFUSE.manage : pictures ? SETTINGS_REFUSE.pictures : SETTINGS_REFUSE.quotes };
  if (quotes && typeof input.quotesNeedRelease !== "boolean") return { error: SETTINGS_REFUSE.quotesShape };
  if (asked.length && !materialOn()) return { error: SETTINGS_REFUSE.materialOff };
  if (asked.some((s) => typeof input[s] !== "boolean")) return { error: SETTINGS_REFUSE.shape };
  if (pictures && typeof input.sayAiPictures !== "boolean") return { error: SETTINGS_REFUSE.picturesShape };
  const now = await getStudioSettings(tx);
  const changed: Array<StudioSource | "say_ai_pictures" | "quotes_need_release"> = asked.filter((s) => now.read[s] !== input[s]);
  if (pictures && now.sayAiPictures !== input.sayAiPictures) changed.push("say_ai_pictures");
  if (quotes && now.quotesNeedRelease !== input.quotesNeedRelease) changed.push("quotes_need_release");
  if (!changed.length) return { settings: now, changed };
  const set = {
    ...Object.fromEntries(asked.filter((s) => changed.includes(s)).map((s) => [COLUMN[s], input[s] as boolean])),
    ...(changed.includes("say_ai_pictures") ? { sayAiPictures: input.sayAiPictures as boolean } : {}),
    ...(changed.includes("quotes_need_release") ? { quotesNeedRelease: input.quotesNeedRelease as boolean } : {}),
    updatedBy: by.id,
    updatedAt: new Date(),
  };
  await tx.insert(studioSettings).values({ id: "default", ...set }).onConflictDoUpdate({ target: studioSettings.id, set });
  await writeAudit(tx, {
    actor: { type: "user", id: by.id },
    action: "studio.settings_changed",
    targetType: "settings",
    meta: Object.fromEntries(changed.map((s) => [s, s === "say_ai_pictures" ? (input.sayAiPictures as boolean) : s === "quotes_need_release" ? (input.quotesNeedRelease as boolean) : (input[s] as boolean)])),
  });
  return { settings: await getStudioSettings(tx), changed };
}
