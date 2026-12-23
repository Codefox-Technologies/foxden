"use server";

import { actionError } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { sourceCredit } from "@/lib/listening/source-policy";
import { tryWatchTerms } from "@/lib/listening/try";

export type TryState =
  | { error: string }
  | {
      sentence: string;
      found: number;
      ruledOut: Array<{ phrase: string; n: number }>;
      failed: string[];
      waited: string[];
      matches: Array<{ source: string; label: string; url: string; title: string | null; words: string | null; author: string | null; outlet: string | null; publishedAt: string | null; matched: string[]; credit?: import("@/lib/listening/sources/types").ListeningSource["credit"] }>;
    };

/** Nothing is kept. */
export async function tryWordsAction(input: { terms: string[]; ruleOut: string[]; languages: string[] }): Promise<TryState> {
  try {
    const done = await tryWatchTerms(getDb(), await requireActionUser(), { terms: input.terms, rule_out: input.ruleOut, languages: input.languages });
    if (isRefused(done)) return done;
    return {
      sentence: done.sentence,
      found: done.found,
      ruledOut: done.ruledOut,
      failed: done.sources.filter((s) => !s.answered).map((s) => s.label),
      waited: done.waited,
      matches: done.matches.map((m) => ({ ...m, credit: sourceCredit(m.source), publishedAt: m.publishedAt ? m.publishedAt.toISOString() : null })),
    };
  } catch (err) {
    return actionError(err, "The words could not be tried. Try again.");
  }
}
