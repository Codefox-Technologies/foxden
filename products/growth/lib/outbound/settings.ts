import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { instanceSettings, type OutreachBouncePause, type OutreachWindow } from "@/lib/db/schema";
import { madeByTool, type Via } from "@/lib/outward/hold";
import { lowerToday } from "./allowance";
import { SETTINGS_REFUSE } from "./mail-words";
import { DEFAULT_STOP_WORDS } from "./words";

/** A tool may only tighten; a change that allows more, or a mix, is a person's, on screen. */

export type CompanyReply = "stop_others" | "ask" | "nothing";

export interface OutreachSettings {
  rampStart: number;
  rampStep: number;
  ceiling: number;
  gapMinSeconds: number;
  gapMaxSeconds: number;
  window: OutreachWindow;
  bouncePause: OutreachBouncePause;
  /** Null: reply text is kept with the contact. */
  replyKeepDays: number | null;
  companyReply: CompanyReply;
  oneAtATime: boolean;
  stopWords: string[];
  sourceWords: Record<string, string>;
  privacyUrl: string | null;
  aiSort: boolean;
  /** On unless turned off. */
  waitForSupport: boolean;
  dealStages: string[];
  extraThrowaway: string[];
}

export async function getOutreachSettings(dbx: DbOrTx): Promise<OutreachSettings> {
  const [row] = await dbx
    .select({
      rampStart: instanceSettings.outreachRampStart,
      rampStep: instanceSettings.outreachRampStep,
      ceiling: instanceSettings.outreachCeiling,
      gapMinSeconds: instanceSettings.outreachGapMinSeconds,
      gapMaxSeconds: instanceSettings.outreachGapMaxSeconds,
      window: instanceSettings.outreachWindow,
      bouncePause: instanceSettings.outreachBouncePause,
      replyKeepDays: instanceSettings.outreachReplyKeepDays,
      companyReply: instanceSettings.outreachCompanyReply,
      oneAtATime: instanceSettings.outreachOneAtATime,
      stopWords: instanceSettings.outreachStopWords,
      sourceWords: instanceSettings.outreachSourceWords,
      privacyUrl: instanceSettings.outreachPrivacyUrl,
      aiSort: instanceSettings.outreachAiSort,
      waitForSupport: instanceSettings.outreachWaitForSupport,
      dealStages: instanceSettings.outreachDealStages,
      extraThrowaway: instanceSettings.outreachExtraThrowaway,
    })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, "default"))
    .limit(1);
  return (
    row ?? {
      rampStart: 10,
      rampStep: 5,
      ceiling: 40,
      gapMinSeconds: 240,
      gapMaxSeconds: 540,
      window: { days: ["mon", "tue", "wed", "thu", "fri"], from: "08:00", to: "17:30" },
      bouncePause: { of_last: 50, hard: 3, per_day: 5 },
      replyKeepDays: null,
      companyReply: "stop_others",
      oneAtATime: true,
      stopWords: [...DEFAULT_STOP_WORDS],
      sourceWords: {},
      privacyUrl: null,
      aiSort: true,
      waitForSupport: true,
      dealStages: [],
      extraThrowaway: [],
    }
  );
}

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const SOURCES = ["fennec", "lusha", "acquisition", "listening", "scoring", "agent", "person", "import", "journey"] as const;
const COMPANY_REPLY: readonly CompanyReply[] = ["stop_others", "ask", "nothing"];

const int = (raw: unknown, min: number, max: number, what: string): number | Refused => {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : { error: `${what} is a whole number from ${min} to ${max}.` };
};
const isRefused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;
const list = (raw: unknown): string[] =>
  (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\n,]/) : [])
    .map((w) => (typeof w === "string" ? w.trim().toLowerCase() : ""))
    .filter(Boolean)
    .filter((w, i, all) => all.indexOf(w) === i);

function apply(was: OutreachSettings, patch: Record<string, unknown>): OutreachSettings | Refused {
  const next: OutreachSettings = { ...was, window: { ...was.window }, bouncePause: { ...was.bouncePause } };
  const num = (key: string, min: number, max: number, what: string, set: (n: number) => void): Refused | null => {
    if (patch[key] === undefined) return null;
    const n = int(patch[key], min, max, what);
    if (isRefused(n)) return n;
    set(n);
    return null;
  };
  const refusals = [
    num("ramp_start", 1, 100, "The first week's daily limit", (n) => (next.rampStart = n)),
    num("ramp_step", 0, 50, "The weekly rise", (n) => (next.rampStep = n)),
    num("ceiling", 1, 100, "The ceiling", (n) => (next.ceiling = n)),
    num("gap_min_seconds", 30, 3600, "The shortest gap, in seconds,", (n) => (next.gapMinSeconds = n)),
    num("gap_max_seconds", 30, 7200, "The longest gap, in seconds,", (n) => (next.gapMaxSeconds = n)),
  ].find(Boolean);
  if (refusals) return refusals;
  if (next.gapMaxSeconds < next.gapMinSeconds) return { error: "The longest gap cannot be shorter than the shortest." };
  if (patch.window !== undefined) {
    const w = patch.window as Partial<OutreachWindow> | null;
    const days = Array.isArray(w?.days) ? DAYS.filter((d) => (w!.days as string[]).includes(d)) : null;
    if (!days || days.length === 0 || !HHMM.test(String(w?.from ?? "")) || !HHMM.test(String(w?.to ?? "")) || String(w!.from) >= String(w!.to)) {
      return { error: "The window is some days of the week and a time from and to, such as 08:00 to 17:30." };
    }
    next.window = { days, from: String(w!.from), to: String(w!.to) };
  }
  if (patch.bounce_pause !== undefined) {
    const b = patch.bounce_pause as Partial<OutreachBouncePause> | null;
    const ofLast = int(b?.of_last, 10, 500, "The sends a bounce pause looks back over");
    const hard = int(b?.hard, 1, 50, "The hard bounces that pause a mailbox");
    const perDay = int(b?.per_day, 1, 50, "The hard bounces in a day that pause a mailbox");
    const bad = [ofLast, hard, perDay].find(isRefused);
    if (bad) return bad;
    next.bouncePause = { of_last: ofLast as number, hard: hard as number, per_day: perDay as number };
  }
  if (patch.reply_keep_days !== undefined) {
    if (patch.reply_keep_days === null || patch.reply_keep_days === "") next.replyKeepDays = null;
    else {
      const n = int(patch.reply_keep_days, 30, 730, "Keeping reply text");
      if (isRefused(n)) return { error: "Keep reply text with the contact (blank), or clear it after 30 to 730 days." };
      next.replyKeepDays = n;
    }
  }
  if (patch.company_reply !== undefined) {
    if (!COMPANY_REPLY.includes(patch.company_reply as CompanyReply)) return { error: "What a reply from a colleague does is stop_others, ask or nothing." };
    next.companyReply = patch.company_reply as CompanyReply;
  }
  if (patch.one_at_a_time !== undefined) next.oneAtATime = patch.one_at_a_time === true || patch.one_at_a_time === "true" || patch.one_at_a_time === "on";
  if (patch.ai_sort !== undefined) next.aiSort = patch.ai_sort === true || patch.ai_sort === "true" || patch.ai_sort === "on";
  if (patch.wait_for_support !== undefined) next.waitForSupport = patch.wait_for_support === true || patch.wait_for_support === "true" || patch.wait_for_support === "on";
  if (patch.stop_words !== undefined) {
    const words = list(patch.stop_words);
    if (words.length === 0) return { error: "Keep at least one stop word: a reply that holds one stops the person." };
    if (words.some((w) => w.length > 60)) return { error: "A stop word or phrase is at most 60 characters." };
    next.stopWords = words;
  }
  if (patch.extra_throwaway !== undefined) {
    const domains = list(patch.extra_throwaway).map((d) => d.replace(/^@/, ""));
    if (domains.some((d) => !/^([a-z0-9-]+\.)+[a-z]{2,63}$/.test(d))) return { error: "Name each throwaway domain as a domain, such as mailinator.com." };
    next.extraThrowaway = domains;
  }
  if (patch.deal_stages !== undefined) next.dealStages = list(patch.deal_stages).map((s) => s.slice(0, 120));
  if (patch.privacy_url !== undefined) {
    const url = typeof patch.privacy_url === "string" ? patch.privacy_url.trim() : "";
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) return { error: "The privacy notice's address starts with https://." };
    next.privacyUrl = url || null;
  }
  if (patch.source_words !== undefined) {
    const raw = (patch.source_words ?? {}) as Record<string, unknown>;
    const words: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!SOURCES.includes(k as (typeof SOURCES)[number])) return { error: `${k} is not a source: ${SOURCES.join(", ")}.` };
      const text = typeof v === "string" ? v.trim() : "";
      if (text.length > 200 || /https?:\/\//i.test(text)) return { error: "A source line is one sentence of at most 200 characters, with no link." };
      if (text) words[k] = text;
    }
    next.sourceWords = words;
  }
  return next;
}

const COMPANY_REPLY_STRICTNESS: Readonly<Record<CompanyReply, number>> = { nothing: 0, ask: 1, stop_others: 2 };
const subset = (a: readonly string[], b: readonly string[]) => a.every((x) => b.includes(x));
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** Every other part is tighter or only words: a changed foot waits for a person at the next send. Pure. */
export function loosenedParts(was: OutreachSettings, next: OutreachSettings): string[] {
  const out: string[] = [];
  if (next.rampStart > was.rampStart) out.push("ramp_start");
  if (next.rampStep > was.rampStep) out.push("ramp_step");
  if (next.ceiling > was.ceiling) out.push("ceiling");
  if (next.gapMinSeconds < was.gapMinSeconds) out.push("gap_min_seconds");
  if (next.gapMaxSeconds < was.gapMaxSeconds) out.push("gap_max_seconds");
  if (!subset(next.window.days, was.window.days) || minutes(next.window.from) < minutes(was.window.from) || minutes(next.window.to) > minutes(was.window.to)) out.push("window");
  if (next.bouncePause.hard > was.bouncePause.hard || next.bouncePause.per_day > was.bouncePause.per_day || next.bouncePause.of_last < was.bouncePause.of_last) out.push("bounce_pause");
  if (was.replyKeepDays !== null && (next.replyKeepDays === null || next.replyKeepDays > was.replyKeepDays)) out.push("reply_keep_days");
  if (COMPANY_REPLY_STRICTNESS[next.companyReply] < COMPANY_REPLY_STRICTNESS[was.companyReply]) out.push("company_reply");
  if (was.oneAtATime && !next.oneAtATime) out.push("one_at_a_time");
  if (!subset(was.stopWords, next.stopWords)) out.push("stop_words");
  if (!was.aiSort && next.aiSort) out.push("ai_sort");
  if (was.waitForSupport && !next.waitForSupport) out.push("wait_for_support");
  if (!subset(was.dealStages, next.dealStages)) out.push("deal_stages");
  if (!subset(was.extraThrowaway, next.extraThrowaway)) out.push("extra_throwaway");
  return out;
}

/** Keys only, never the words. */
function changedParts(was: OutreachSettings, next: OutreachSettings): string[] {
  return (Object.keys(next) as (keyof OutreachSettings)[]).filter((k) => JSON.stringify(was[k]) !== JSON.stringify(next[k]));
}

/** A manager; through a tool, only what tightens. */
export async function setOutreachSettings(db: Db, by: User, patch: Record<string, unknown>, via: Via): Promise<Refused | OutreachSettings> {
  if (!canManage(by)) return { error: SETTINGS_REFUSE.manage };
  return db.transaction(async (tx) => {
    await tx.select({ id: instanceSettings.id }).from(instanceSettings).where(eq(instanceSettings.id, "default")).for("update");
    const was = await getOutreachSettings(tx);
    const next = apply(was, patch);
    if (isRefused(next)) return next;
    if (madeByTool(by, via) && loosenedParts(was, next).length > 0) return { error: SETTINGS_REFUSE.loosenByTool };
    const parts = changedParts(was, next);
    if (parts.length === 0) return next;
    await tx
      .update(instanceSettings)
      .set({
        outreachRampStart: next.rampStart,
        outreachRampStep: next.rampStep,
        outreachCeiling: next.ceiling,
        outreachGapMinSeconds: next.gapMinSeconds,
        outreachGapMaxSeconds: next.gapMaxSeconds,
        outreachWindow: next.window,
        outreachBouncePause: next.bouncePause,
        outreachReplyKeepDays: next.replyKeepDays,
        outreachCompanyReply: next.companyReply,
        outreachOneAtATime: next.oneAtATime,
        outreachStopWords: next.stopWords,
        outreachSourceWords: next.sourceWords,
        outreachPrivacyUrl: next.privacyUrl,
        outreachAiSort: next.aiSort,
        outreachWaitForSupport: next.waitForSupport,
        outreachDealStages: next.dealStages,
        outreachExtraThrowaway: next.extraThrowaway,
        updatedAt: new Date(),
      })
      .where(eq(instanceSettings.id, "default"));
    if (next.ceiling < was.ceiling) await lowerToday(tx, "workspace", next.ceiling);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.settings_changed", targetType: "settings", meta: { parts: parts.join(","), via } });
    return next;
  });
}
