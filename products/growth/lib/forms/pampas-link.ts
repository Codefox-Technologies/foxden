import { originFor } from "@codefox/shared/apps/registry.ts";
import { env, type Env } from "@/lib/config/env";

/** A leaf, so the pages' and blog's facts read it without the forms' modules. */

/** The practice Pampas's address: a name no server answers, since nothing is ever sent to it. */
export const PRACTICE_PAMPAS_ORIGIN = "https://practice-pampas.invalid";

/** The practice Pampas's folder (`PAMPAS_FAKE_DIR`), or null. */
export const practicePampasDir = (e: Pick<Env, "PAMPAS_FAKE_DIR"> = env()): string | null => e.PAMPAS_FAKE_DIR ?? null;

export function pampasOrigin(e: Pick<Env, "PAMPAS_FAKE_DIR"> = env(), raw: Record<string, string | undefined> = process.env): string | null {
  return practicePampasDir(e) ? PRACTICE_PAMPAS_ORIGIN : originFor("pampas", raw);
}

/** A Pampas form's key the practice Pampas made: every row it pairs carries one, so it is known for practice anywhere. */
export const PRACTICE_PAMPAS_KEY = /^pf_practice_/;
export const isPracticePampasKey = (key: string | null | undefined): boolean => Boolean(key && PRACTICE_PAMPAS_KEY.test(key));
