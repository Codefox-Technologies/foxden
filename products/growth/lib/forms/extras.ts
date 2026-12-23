import type { DbOrTx } from "@/lib/db/client";
import { paidFormExtras } from "@/lib/paid/clicks";

/**
 * The ticks an area asks under a consent are never ticked for anyone. A guide request box draws them; Pampas, which
 * draws the sign-up forms, does not ask them.
 */

export interface FormExtra {
  name: string;
  value: string;
}

/** A tick a form asks under its consent: its name and value, its words, and hidden fields it posts beside it. */
export interface FormQuestion {
  name: string;
  value: string;
  label: string;
  hidden: FormExtra[];
}

export interface FormExtraHooks {
  extras?(params: URLSearchParams, now: Date): FormExtra[];
  questions?(dbx: DbOrTx, form: { asksAds: boolean }): Promise<FormQuestion[]>;
}

const AREA_FORM_EXTRAS: Readonly<Record<"paid", FormExtraHooks>> = {
  paid: paidFormExtras,
};

export function formExtras(params: URLSearchParams, now: Date = new Date()): FormExtra[] {
  return Object.values(AREA_FORM_EXTRAS).flatMap((h) => h.extras?.(params, now) ?? []);
}

export async function formQuestions(dbx: DbOrTx, form: { asksAds: boolean }): Promise<FormQuestion[]> {
  return (await Promise.all(Object.values(AREA_FORM_EXTRAS).map((h) => h.questions?.(dbx, form) ?? Promise.resolve([])))).flat();
}
