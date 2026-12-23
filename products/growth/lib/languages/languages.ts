import { inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { companyLanguages, footerWords } from "@/lib/db/schema";
import { codeOf, languageLabel, LANGUAGE_LIMITS } from "./codes";
import { forgetLanguages, readLanguages } from "./now";
import type { LanguagesOn } from "./pick";
import { LANGUAGES_COPY, LANGUAGES_REFUSE, RTL_LANGUAGES } from "./words";

/**
 * The company's languages: one default and the others it turned on, at most eight. Never held: nothing goes out.
 * Turning a language off is refused while anything is written in it, so nothing is left with a language nobody can
 * choose.
 */

export interface LanguageCounts {
  pages: number;
  posts: number;
  campaigns: number;
  journeys: number;
}
const NONE: LanguageCounts = { pages: 0, posts: 0, campaigns: 0, journeys: 0 };

const COUNTERS: ReadonlyArray<{ part: keyof LanguageCounts; query: ReturnType<typeof sql> }> = [
  { part: "pages", query: sql`SELECT language, count(*) AS n FROM pages WHERE archived_at IS NULL GROUP BY language` },
  { part: "posts", query: sql`SELECT language, count(*) AS n FROM blog_posts WHERE archived_at IS NULL GROUP BY language` },
  // Campaigns that may still go. A sent one's are frozen with it, and one cancelled before it started never goes:
  // neither holds a language on.
  { part: "campaigns", query: sql`SELECT t.language, count(*) AS n FROM campaign_translations t JOIN campaigns c ON c.id = t.campaign_id WHERE c.state IN ('draft', 'waiting', 'scheduled', 'paused') AND c.started_at IS NULL GROUP BY t.language` },
  // A version that may still change or send, each step once though its draft and live versions both hold it.
  {
    part: "journeys",
    query: sql`SELECT s.language, count(DISTINCT (v.journey_id, s.step_id)) AS n FROM journey_step_translations s JOIN journey_versions v ON v.id = s.journey_version_id JOIN journeys j ON j.id = v.journey_id WHERE v.state IN ('draft', 'waiting', 'live') AND j.state <> 'archived' GROUP BY s.language`,
  },
];

export async function languageCounts(dbx: DbOrTx): Promise<Map<string, LanguageCounts>> {
  const counts = new Map<string, LanguageCounts>();
  for (const { part, query } of COUNTERS) {
    const rows = (await dbx.execute(query)) as unknown as Array<{ language: string; n: number | string }>;
    for (const r of rows) counts.set(r.language, { ...(counts.get(r.language) ?? NONE), [part]: Number(r.n) });
  }
  return counts;
}

export interface LanguageRow {
  code: string;
  label: string;
  isDefault: boolean;
  counts: LanguageCounts;
}

export async function listLanguages(dbx: DbOrTx): Promise<{ languages: LanguagesOn; rows: LanguageRow[] }> {
  const [languages, counts] = await Promise.all([readLanguages(dbx), languageCounts(dbx)]);
  return {
    languages,
    rows: languages.on.map((code) => ({ code, label: languageLabel(code), isDefault: code === languages.default, counts: counts.get(code) ?? NONE })),
  };
}

function readCode(raw: unknown): string | Refused {
  const said = typeof raw === "string" ? raw.trim() : "";
  const primary = said.toLowerCase().split(/[-_]/)[0] ?? "";
  if (RTL_LANGUAGES[primary]) return { error: LANGUAGES_REFUSE.rtl(RTL_LANGUAGES[primary]!) };
  const code = codeOf(said);
  return code ? code : { error: LANGUAGES_REFUSE.unknown(said) };
}

export interface LanguagesInput {
  default?: unknown;
  on?: unknown;
  add?: unknown;
  remove?: unknown;
}

/** `on` replaces the whole set; `default` turns that language on if it was not. */
export async function setLanguages(db: Db, by: User, input: LanguagesInput): Promise<Refused | { languages: LanguagesOn; changed: string[] }> {
  if (by.kind === "agent" || !canManage(by)) return { error: MANAGE_REFUSAL };
  const now = await readLanguages(db);
  let on = [...now.on];
  if (input.on !== undefined) {
    if (!Array.isArray(input.on)) return { error: 'on is the whole set of languages turned on, such as ["en", "fr"].' };
    const codes: string[] = [];
    for (const raw of input.on) {
      const code = readCode(raw);
      if (typeof code !== "string") return code;
      if (!codes.includes(code)) codes.push(code);
    }
    on = codes;
  }
  if (input.add !== undefined) {
    const code = readCode(input.add);
    if (typeof code !== "string") return code;
    if (!on.includes(code)) on.push(code);
  }
  if (input.remove !== undefined) {
    const code = readCode(input.remove);
    if (typeof code !== "string") return code;
    on = on.filter((c) => c !== code);
  }
  let def = now.default;
  if (input.default !== undefined) {
    const code = readCode(input.default);
    if (typeof code !== "string") return code;
    def = code;
    if (!on.includes(def)) on.unshift(def);
  }
  if (!on.length) return { error: LANGUAGES_REFUSE.noneOn };
  if (!on.includes(def)) return { error: LANGUAGES_REFUSE.offDefault(languageLabel(def)) };
  if (on.length > LANGUAGE_LIMITS.on) return { error: LANGUAGES_REFUSE.tooMany };
  const off = now.on.filter((c) => !on.includes(c));
  const added = on.filter((c) => !now.on.includes(c));
  const changed = [...added.map((c) => `on:${c}`), ...off.map((c) => `off:${c}`), ...(def !== now.default ? [`default:${def}`] : [])];
  if (!changed.length) return { languages: now, changed };
  const refused = await db.transaction(async (tx): Promise<Refused | null> => {
    const newDefault = def !== now.default;
    if (off.length || newDefault) {
      // Locked for update before what is written in them is counted: a translation being made in one (`holdLanguage`)
      // finishes first and is counted, or finds it gone.
      await tx.select({ code: companyLanguages.code }).from(companyLanguages).where(inArray(companyLanguages.code, newDefault ? [...off, def] : off)).for("update");
      const counts = await languageCounts(tx);
      for (const code of off) {
        const c = counts.get(code);
        if (c && c.pages + c.posts + c.campaigns + c.journeys > 0) return { error: LANGUAGES_REFUSE.inUse(languageLabel(code), LANGUAGES_COPY.counts(c)) };
      }
      // A translation into the new default would be dropped at its start without a word, so it is refused first.
      const into = newDefault ? counts.get(def) : undefined;
      if (into && into.campaigns + into.journeys > 0) return { error: LANGUAGES_REFUSE.defaultInUse(languageLabel(def), LANGUAGES_COPY.counts({ pages: 0, posts: 0, campaigns: into.campaigns, journeys: into.journeys })) };
    }
    // A language turned off takes its footer words with it: nothing is left to read them.
    if (off.length) await tx.delete(companyLanguages).where(inArray(companyLanguages.code, off));
    if (off.length) await tx.delete(footerWords).where(inArray(footerWords.language, off));
    // The default's too, on a table nobody wrote yet.
    await tx.insert(companyLanguages).values(on.map((code) => ({ code, addedBy: added.includes(code) ? by.id : null }))).onConflictDoNothing();
    // One default at a time (a unique index): the old one stops being it before the new one starts.
    await tx.update(companyLanguages).set({ isDefault: false }).where(sql`is_default AND code <> ${def}`);
    await tx.update(companyLanguages).set({ isDefault: true }).where(sql`code = ${def} AND NOT is_default`);
    const actor = { type: "user" as const, id: by.id };
    for (const code of added) await writeAudit(tx, { actor, action: "language.turned_on", targetType: "language", targetId: code, meta: { language: code } });
    for (const code of off) await writeAudit(tx, { actor, action: "language.turned_off", targetType: "language", targetId: code, meta: { language: code } });
    if (def !== now.default) await writeAudit(tx, { actor, action: "language.default_changed", targetType: "language", targetId: def, meta: { language: def, from: now.default } });
    return null;
  });
  if (refused) return refused;
  forgetLanguages();
  return { languages: await readLanguages(db), changed };
}
