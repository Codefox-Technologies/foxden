import { desc, eq, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brandVoiceVersions, type VoiceExample } from "@/lib/db/schema";
import { HASHTAG_SHAPE, VOICE_LIMITS, VOICE_REFUSE } from "./words";

/** Kept as versions: every change is a new one, and a save that changes nothing writes nothing. */

export interface Voice {
  version: number;
  tone: string;
  useWords: string[];
  avoidWords: string[];
  signOff: string;
  examples: VoiceExample[];
  /** The only hashtags a post draft may carry besides its brief's, the person's and its series'. */
  hashtags: string[];
  createdBy: string;
  createdAt: Date;
}

/** Null while none was ever set. */
export async function getVoice(dbx: DbOrTx): Promise<Voice | null> {
  const [row] = await dbx.select().from(brandVoiceVersions).orderBy(desc(brandVoiceVersions.version)).limit(1);
  return row ?? null;
}

/** A field left out keeps the current version's value. */
export interface VoiceInput {
  tone?: unknown;
  useWords?: unknown;
  avoidWords?: unknown;
  signOff?: unknown;
  examples?: unknown;
  hashtags?: unknown;
}

type Values = Pick<Voice, "tone" | "useWords" | "avoidWords" | "signOff" | "examples" | "hashtags">;

const EMPTY: Values = { tone: "", useWords: [], avoidWords: [], signOff: "", examples: [], hashtags: [] };

export function hashtagList(raw: unknown): string[] | null {
  const list = typeof raw === "string" ? raw.split(/[\s,]+/) : Array.isArray(raw) ? raw : null;
  if (!list || list.some((w) => typeof w !== "string")) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of list as string[]) {
    const word = w.trim();
    if (!word) continue;
    const tag = word.startsWith("#") ? word : `#${word}`;
    if (!HASHTAG_SHAPE.test(tag)) return null;
    if (seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
  }
  return out;
}

function wordList(raw: unknown): string[] | null {
  const list = typeof raw === "string" ? raw.split(/[\n,]/) : Array.isArray(raw) ? raw : null;
  if (!list || list.some((w) => typeof w !== "string")) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of list as string[]) {
    const word = w.replace(/\s+/g, " ").trim();
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push(word);
  }
  return out;
}

function exampleList(raw: unknown): VoiceExample[] | null {
  if (!Array.isArray(raw)) return null;
  const out: VoiceExample[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") return null;
    const { label, text } = e as Record<string, unknown>;
    if ((label !== undefined && typeof label !== "string") || typeof text !== "string") return null;
    const words = text.trim();
    if (!words) continue;
    out.push({ label: (label ?? "").replace(/\s+/g, " ").trim(), text: words });
  }
  return out;
}

export function readVoice(current: Values, input: VoiceInput): Refused | Values {
  const next: Values = { tone: current.tone, useWords: current.useWords, avoidWords: current.avoidWords, signOff: current.signOff, examples: current.examples, hashtags: current.hashtags ?? [] };
  if (input.tone !== undefined) {
    if (typeof input.tone !== "string") return { error: VOICE_REFUSE.tone };
    next.tone = input.tone.trim();
    if (next.tone.length > VOICE_LIMITS.tone) return { error: VOICE_REFUSE.tone };
  }
  for (const key of ["useWords", "avoidWords"] as const) {
    if (input[key] === undefined) continue;
    const words = wordList(input[key]);
    if (!words || words.length > VOICE_LIMITS.words || words.some((w) => w.length > VOICE_LIMITS.word)) return { error: VOICE_REFUSE.words };
    next[key] = words;
  }
  if (input.signOff !== undefined) {
    if (typeof input.signOff !== "string") return { error: VOICE_REFUSE.signOff };
    next.signOff = input.signOff.trim();
    if (next.signOff.length > VOICE_LIMITS.signOff) return { error: VOICE_REFUSE.signOff };
  }
  if (input.examples !== undefined) {
    const examples = exampleList(input.examples);
    if (!examples || examples.length > VOICE_LIMITS.examples || examples.some((e) => e.text.length > VOICE_LIMITS.exampleText || e.label.length > VOICE_LIMITS.exampleLabel)) return { error: VOICE_REFUSE.examples };
    next.examples = examples;
  }
  if (input.hashtags !== undefined) {
    const tags = hashtagList(input.hashtags);
    if (!tags || tags.length > VOICE_LIMITS.hashtags) return { error: VOICE_REFUSE.hashtags };
    next.hashtags = tags;
  }
  const avoided = new Set(next.avoidWords.map((w) => w.toLowerCase()));
  const both = next.useWords.find((w) => avoided.has(w.toLowerCase()));
  if (both) return { error: VOICE_REFUSE.both(both) };
  return next;
}

// Examples compared label and text in that order: Postgres keeps a jsonb object's keys in its own order.
const valuesKey = (v: Values) => JSON.stringify([v.tone, v.useWords, v.avoidWords, v.signOff, v.examples.map((e) => [e.label, e.text]), v.hashtags ?? []]);
const sameValues = (a: Values, b: Values) => valuesKey(a) === valuesKey(b);

/** An activity entry names the fields, never their words. */
function changedFields(a: Values, b: Values): string[] {
  const named: Array<[string, (v: Values) => unknown]> = [
    ["tone", (v) => v.tone],
    ["words_to_use", (v) => v.useWords],
    ["words_to_avoid", (v) => v.avoidWords],
    ["sign_off", (v) => v.signOff],
    ["examples", (v) => v.examples.map((e) => [e.label, e.text])],
    ["hashtags", (v) => v.hashtags ?? []],
  ];
  return named.filter(([, f]) => JSON.stringify(f(a)) !== JSON.stringify(f(b))).map(([n]) => n);
}

async function writeVersion(db: Db, by: User, values: (current: Values) => Refused | Values, action: "studio.voice_changed" | "studio.voice_restored", meta: Record<string, number> = {}): Promise<Refused | { version: number | null; changed: boolean }> {
  if (by.kind === "agent" || !canManage(by)) return { error: VOICE_REFUSE.manage };
  return db.transaction(async (tx) => {
    // One writer at a time: two saves at once would otherwise both read version N and race for N + 1.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('growth:brand_voice'))`);
    const current = await getVoice(tx);
    const next = values(current ?? EMPTY);
    if ("error" in next) return next;
    if (sameValues(next, current ?? EMPTY)) return { version: current?.version ?? null, changed: false };
    const version = (current?.version ?? 0) + 1;
    await tx.insert(brandVoiceVersions).values({ version, tone: next.tone, useWords: next.useWords, avoidWords: next.avoidWords, signOff: next.signOff, examples: next.examples.map((e) => ({ label: e.label, text: e.text })), hashtags: next.hashtags, createdBy: by.id });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action, targetType: "brand_voice", targetId: String(version), meta: { version, fields: changedFields(current ?? EMPTY, next).join(","), ...meta } });
    return { version, changed: true };
  });
}

/** A manager's, never an agent's. */
export function setVoice(db: Db, by: User, input: VoiceInput): Promise<Refused | { version: number | null; changed: boolean }> {
  return writeVersion(db, by, (current) => readVoice(current, input), "studio.voice_changed");
}

export async function restoreVoice(db: Db, by: User, from: unknown): Promise<Refused | { version: number | null; changed: boolean }> {
  const version = typeof from === "number" ? from : typeof from === "string" && /^\d+$/.test(from) ? Number(from) : NaN;
  const [old] = Number.isInteger(version) ? await db.select().from(brandVoiceVersions).where(eq(brandVoiceVersions.version, version)).limit(1) : [];
  if (!old) return { error: VOICE_REFUSE.undo };
  return writeVersion(db, by, () => ({ tone: old.tone, useWords: old.useWords, avoidWords: old.avoidWords, signOff: old.signOff, examples: old.examples, hashtags: old.hashtags }), "studio.voice_restored", { from: old.version });
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function avoidedWordsIn(voice: Pick<Voice, "avoidWords"> | null, text: string): string[] {
  if (!voice) return [];
  return voice.avoidWords.filter((w) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(w).replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}])`, "iu").test(text));
}
