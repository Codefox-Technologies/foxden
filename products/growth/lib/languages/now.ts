import { eq } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { companyLanguages } from "@/lib/db/schema";
import type { LanguagesOn } from "./pick";

/**
 * The company's languages as a view or a send reads them, held for 30 seconds so neither waits on the table. A change
 * forgets it at once in this process (`forgetLanguages`).
 */
const HOLD_MS = 30_000;
let held: { at: number; value: LanguagesOn } | null = null;

export function forgetLanguages(): void {
  held = null;
}

export const ENGLISH_ONLY: LanguagesOn = { default: "en", on: ["en"] };

export async function readLanguages(dbx: DbOrTx): Promise<LanguagesOn> {
  const rows = await dbx.select({ code: companyLanguages.code, isDefault: companyLanguages.isDefault }).from(companyLanguages).orderBy(companyLanguages.addedAt, companyLanguages.code);
  const def = rows.find((r) => r.isDefault)?.code ?? rows[0]?.code;
  if (!def) return ENGLISH_ONLY;
  return { default: def, on: [def, ...rows.map((r) => r.code).filter((c) => c !== def)] };
}

/**
 * Hold a language on for the caller's transaction, as anything written in it is made: its row is read under a share
 * lock, so `setLanguages`, which locks it for update before counting, either waits for the write and counts it, or
 * goes first and the write finds it gone. False when it is off now, whatever this process held in memory.
 */
export async function holdLanguage(tx: DbOrTx, code: string): Promise<boolean> {
  const rows = await tx.select({ code: companyLanguages.code }).from(companyLanguages).where(eq(companyLanguages.code, code)).for("share").limit(1);
  return rows.length > 0;
}

export async function languagesNow(dbx: DbOrTx = getDb()): Promise<LanguagesOn> {
  if (held && Date.now() - held.at < HOLD_MS) return held.value;
  const value = await readLanguages(dbx);
  held = { at: Date.now(), value };
  return value;
}
