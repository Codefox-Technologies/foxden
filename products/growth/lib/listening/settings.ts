import { eq, sql } from "drizzle-orm";
import { isRefused, type Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { listeningSettings, mentions, watchItems, type AnswerBy } from "@/lib/db/schema";
import { lockWatchList, watchUsage } from "./watch-limits";
import { DEFAULT_KEEP_DAYS, KEEP_DAYS, keepingDays, SETTINGS_REFUSE } from "./words";

export interface ListeningSettings {
  intents: string[];
  watchItemsLimit: number;
  watchWordsLimit: number;
  aiOn: boolean;
  aiMonthLimitMicro: number;
  aiDailyPerItem: number;
  keepDays: (typeof KEEP_DAYS)[number];
  answerBy: AnswerBy;
  replyLineMinutes: number;
  breachMinutes: number;
  fennecLeadSource: string;
  /** The mentions export leaves out what people wrote and who wrote it. */
  exportLeaveOutWho: boolean;
  /** No follower counts, no order by them. */
  authorsNameOnly: boolean;
  updatedBy: string | null;
  updatedAt: Date | null;
}

const DEFAULTS: ListeningSettings = {
  intents: [],
  watchItemsLimit: 30,
  watchWordsLimit: 100,
  aiOn: true,
  aiMonthLimitMicro: 5_000_000,
  aiDailyPerItem: 200,
  keepDays: DEFAULT_KEEP_DAYS,
  answerBy: "anyone",
  replyLineMinutes: 240,
  breachMinutes: 1440,
  fennecLeadSource: "",
  exportLeaveOutWho: false,
  authorsNameOnly: false,
  updatedBy: null,
  updatedAt: null,
};

export async function getListeningSettings(dbx: DbOrTx, opts: { forUpdate?: boolean } = {}): Promise<ListeningSettings> {
  const query = dbx.select().from(listeningSettings).where(eq(listeningSettings.id, "default")).limit(1);
  const [row] = opts.forUpdate ? await query.for("update") : await query;
  if (!row) return DEFAULTS;
  return {
    intents: row.intents,
    watchItemsLimit: row.watchItemsLimit,
    watchWordsLimit: row.watchWordsLimit,
    aiOn: row.aiOn,
    aiMonthLimitMicro: Number(row.aiMonthLimitMicro),
    aiDailyPerItem: row.aiDailyPerItem,
    keepDays: (KEEP_DAYS as readonly number[]).includes(row.keepDays) ? (row.keepDays as ListeningSettings["keepDays"]) : DEFAULT_KEEP_DAYS,
    answerBy: row.answerBy,
    replyLineMinutes: row.replyLineMinutes,
    breachMinutes: row.breachMinutes,
    fennecLeadSource: row.fennecLeadSource,
    exportLeaveOutWho: row.exportLeaveOutWho,
    authorsNameOnly: row.authorsNameOnly,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt,
  };
}

export interface ListeningSettingsInput {
  intents?: unknown;
  watch_items_limit?: unknown;
  watch_words_limit?: unknown;
  ai_on?: unknown;
  ai_month_limit_usd?: unknown;
  ai_daily_per_item?: unknown;
  keep_days?: unknown;
  answer_by?: unknown;
  reply_line_minutes?: unknown;
  breach_minutes?: unknown;
  fennec_lead_source?: unknown;
  export_leave_out_who?: unknown;
  authors_name_only?: unknown;
}

type Column = Exclude<keyof ListeningSettings, "updatedBy" | "updatedAt">;
const FIELD: Readonly<Record<keyof ListeningSettingsInput, Column>> = {
  intents: "intents",
  watch_items_limit: "watchItemsLimit",
  watch_words_limit: "watchWordsLimit",
  ai_on: "aiOn",
  ai_month_limit_usd: "aiMonthLimitMicro",
  ai_daily_per_item: "aiDailyPerItem",
  keep_days: "keepDays",
  answer_by: "answerBy",
  reply_line_minutes: "replyLineMinutes",
  breach_minutes: "breachMinutes",
  fennec_lead_source: "fennecLeadSource",
  export_leave_out_who: "exportLeaveOutWho",
  authors_name_only: "authorsNameOnly",
};

const int = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) ? n : null;
};

function watchLimit(value: unknown): number | null {
  const n = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

function read(input: ListeningSettingsInput, now: ListeningSettings): Refused | Partial<Record<Column, unknown>> {
  const out: Partial<Record<Column, unknown>> = {};
  if (input.intents !== undefined) {
    const list = input.intents;
    if (!Array.isArray(list) || list.length > 20 || list.some(i => typeof i !== "string" || !i.trim() || i.trim().length > 120 || /[\p{Cc}]/u.test(i))) {
      return { error: "Use up to 20 intents, each a single line of up to 120 characters." };
    }
    const names = list.map(i => i.trim());
    if (new Set(names.map(i => i.toLowerCase())).size !== names.length) return { error: "Give each intent a different name." };
    if (JSON.stringify(names) !== JSON.stringify(now.intents)) out.intents = names;
  }
  if (input.watch_items_limit !== undefined) {
    const n = watchLimit(input.watch_items_limit);
    if (n === null) return { error: SETTINGS_REFUSE.watchItemsLimit };
    out.watchItemsLimit = n;
  }
  if (input.watch_words_limit !== undefined) {
    const n = watchLimit(input.watch_words_limit);
    if (n === null) return { error: SETTINGS_REFUSE.watchWordsLimit };
    out.watchWordsLimit = n;
  }
  if (input.ai_on !== undefined) {
    if (typeof input.ai_on !== "boolean") return { error: SETTINGS_REFUSE.aiOn };
    out.aiOn = input.ai_on;
  }
  if (input.ai_month_limit_usd !== undefined) {
    const usd = typeof input.ai_month_limit_usd === "string" ? Number(input.ai_month_limit_usd.trim()) : input.ai_month_limit_usd;
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0 || usd > 1000) return { error: SETTINGS_REFUSE.aiLimit };
    out.aiMonthLimitMicro = Math.round(usd * 1_000_000);
  }
  if (input.ai_daily_per_item !== undefined) {
    const n = int(input.ai_daily_per_item);
    if (n === null || n < 1 || n > 10_000) return { error: SETTINGS_REFUSE.aiPerItem };
    out.aiDailyPerItem = n;
  }
  if (input.keep_days !== undefined) {
    const n = int(input.keep_days);
    if (n === null || !(KEEP_DAYS as readonly number[]).includes(n)) return { error: SETTINGS_REFUSE.keepDays };
    out.keepDays = n;
  }
  if (input.answer_by !== undefined) {
    if (input.answer_by !== "anyone" && input.answer_by !== "managers") return { error: SETTINGS_REFUSE.answerBy };
    out.answerBy = input.answer_by;
  }
  if (input.reply_line_minutes !== undefined) {
    const n = int(input.reply_line_minutes);
    if (n === null || n < 15 || n > 7 * 24 * 60) return { error: SETTINGS_REFUSE.replyLine };
    out.replyLineMinutes = n;
  }
  if (input.breach_minutes !== undefined) {
    const n = int(input.breach_minutes);
    if (n === null || n < 30 || n > 30 * 24 * 60) return { error: SETTINGS_REFUSE.breach };
    out.breachMinutes = n;
  }
  const line = (out.replyLineMinutes as number | undefined) ?? now.replyLineMinutes;
  const breach = (out.breachMinutes as number | undefined) ?? now.breachMinutes;
  if (breach <= line) return { error: SETTINGS_REFUSE.order };
  if (input.fennec_lead_source !== undefined) {
    if (typeof input.fennec_lead_source !== "string" || input.fennec_lead_source.trim().length > 80) return { error: SETTINGS_REFUSE.leadSource };
    out.fennecLeadSource = input.fennec_lead_source.trim();
  }
  if (input.export_leave_out_who !== undefined) {
    if (typeof input.export_leave_out_who !== "boolean") return { error: SETTINGS_REFUSE.exportLeaveOutWho };
    out.exportLeaveOutWho = input.export_leave_out_who;
  }
  if (input.authors_name_only !== undefined) {
    if (typeof input.authors_name_only !== "boolean") return { error: SETTINGS_REFUSE.authorsNameOnly };
    out.authorsNameOnly = input.authors_name_only;
  }
  return out;
}

/**
 * A manager's, never an agent's. The row is read FOR UPDATE, so two saves at once each see the other's values. A
 * shorter keeping period shortens what is held now, in the same change; a longer one lengthens nothing.
 */
export async function updateListeningSettings(db: Db, by: User, input: ListeningSettingsInput): Promise<Refused | { settings: ListeningSettings; changed: string[] }> {
  if (by.kind === "agent" || !canManage(by)) return { error: MANAGE_REFUSAL };
  return db.transaction((tx) => updateListeningSettingsIn(tx, by, input));
}

/** In the caller's transaction: Compliance's presets apply these beside others, all or nothing. */
export async function updateListeningSettingsIn(tx: Tx, by: User, input: ListeningSettingsInput): Promise<Refused | { settings: ListeningSettings; changed: string[] }> {
  if (by.kind === "agent" || !canManage(by)) return { error: MANAGE_REFUSAL };
  // A watch item cannot take up room or choose an intent while that room or intent is being removed.
  if (input.intents !== undefined || input.watch_items_limit !== undefined || input.watch_words_limit !== undefined) await lockWatchList(tx);
  const now = await getListeningSettings(tx, { forUpdate: true });
  const values = read(input, now);
  if (isRefused(values)) return values;
  const { watchItemsLimit, watchWordsLimit } = values;
  const fewerItems = typeof watchItemsLimit === "number" && watchItemsLimit < now.watchItemsLimit;
  const fewerWords = typeof watchWordsLimit === "number" && watchWordsLimit < now.watchWordsLimit;
  if (fewerItems || fewerWords) {
    const used = await watchUsage(tx);
    if (fewerItems && watchItemsLimit < used.items) return { error: SETTINGS_REFUSE.itemsInUse(used.items) };
    if (fewerWords && watchWordsLimit < used.words) return { error: SETTINGS_REFUSE.wordsInUse(used.words) };
  }
  if (Array.isArray(values.intents)) {
    const used = await tx.select({ selected: watchItems.inboxIntents }).from(watchItems).where(eq(watchItems.toInbox, "intents"));
    if (used.some(row => row.selected.some(name => !(values.intents as string[]).includes(name)))) {
      return { error: "An item on your watch list still uses an intent you removed. Change that item first." };
    }
  }
  const set = values;
  const changed = (Object.keys(FIELD) as Array<keyof ListeningSettingsInput>).filter((k) => set[FIELD[k]] !== undefined && set[FIELD[k]] !== now[FIELD[k]]);
  if (!changed.length) return { settings: now, changed };
  const write = { ...Object.fromEntries(changed.map((k) => [FIELD[k], set[FIELD[k]]])), updatedBy: by.id, updatedAt: new Date() };
  await tx.insert(listeningSettings).values({ id: "default", ...write }).onConflictDoUpdate({ target: listeningSettings.id, set: write });
  let clamped = 0;
  const keep = set.keepDays as number | undefined;
  if (keep !== undefined && keepingDays(keep) < keepingDays(now.keepDays)) {
    const until = sql`${mentions.heardAt} + make_interval(days => ${keepingDays(keep)})`;
    const done = await tx
      .update(mentions)
      .set({ wordsUntil: sql`LEAST(${mentions.wordsUntil}, ${until})`, nameUntil: sql`CASE WHEN ${mentions.nameUntil} IS NULL THEN NULL ELSE LEAST(${mentions.nameUntil}, ${until}) END` })
      .where(sql`${mentions.wordsUntil} > ${until} OR ${mentions.nameUntil} > ${until}`)
      .returning({ id: mentions.id });
    clamped = done.length;
  }
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.settings_changed", targetType: "settings", meta: { fields: changed.join(","), ...(clamped ? { clamped } : {}) } });
  return { settings: await getListeningSettings(tx), changed };
}

export const usdOf = (micro: number): string => (micro / 1_000_000).toFixed(2);
