import { lintEmail } from "@codefox/shared/email/lint.ts";
import { MERGE_FIELDS, NEEDS_FALLBACK, SEQUENCE_LIMITS, mergeFieldsIn, type DefinitionProblem, type SequenceDefinition } from "./definition";
import { CHECK_WORDS } from "./words";

/**
 * Read from the definition alone; `checkSequence` (`./check.ts`) adds what the mailboxes and the other products say.
 * Client-safe.
 */

const KNOWN: ReadonlySet<string> = new Set(MERGE_FIELDS);
const LINK = /\bhttps?:\/\/[^\s<>"]+|\bwww\.[^\s<>"]+/gi;
const PICTURE = /<img\b|!\[[^\]]*]\([^)]*\)|<\/?(html|body|table|div)\b/i;
const PRICE = /[$£€]\s?\d|\b\d+(?:[.,]\d+)?\s?(?:usd|gbp|eur|zar|dollars?|pounds?|euros?)\b|\b\d+\s?%\s?off\b/i;

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

function fieldProblems(stepId: string, place: string, text: string, out: DefinitionProblem[]): void {
  for (const { field, fallback } of mergeFieldsIn(text)) {
    if (!KNOWN.has(field)) out.push({ stepId, block: true, sentence: CHECK_WORDS.unknownField(place, field) });
    else if (NEEDS_FALLBACK.has(field) && !fallback) out.push({ stepId, block: true, sentence: CHECK_WORDS.noFallback(place, field) });
  }
}

export function definitionProblems(def: SequenceDefinition): DefinitionProblem[] {
  const out: DefinitionProblem[] = [];
  let firstEmail = true;
  for (const [i, step] of def.steps.entries()) {
    const place = `Step ${i + 1}`;
    if (step.kind === "email") {
      const versions = [{ subject: step.subject, body: step.body }, ...(step.variants ?? [])];
      for (const v of versions) {
        if (step.thread === "new" && !v.subject?.trim()) out.push({ stepId: step.id, block: true, sentence: CHECK_WORDS.noSubject(place) });
        if (step.thread === "new" && v.subject && /^\s*(re|fwd?|aw|wg|tr)\s*:/i.test(v.subject)) out.push({ stepId: step.id, block: true, sentence: CHECK_WORDS.fakeReply(place) });
        if (PICTURE.test(v.body)) out.push({ stepId: step.id, block: true, sentence: CHECK_WORDS.plainText(place) });
        fieldProblems(step.id, place, `${v.subject ?? ""}\n${v.body}`, out);
        for (const issue of lintEmail({ subject: v.subject ?? "", html: "", text: v.body })) {
          if (issue.rule === "copy.scored-phrase") out.push({ stepId: step.id, block: false, sentence: CHECK_WORDS.spamPhrase(place, issue.detail) });
        }
      }
      if (firstEmail) {
        const links = (step.body.match(LINK) ?? []).length;
        if (links > 1) out.push({ stepId: step.id, block: false, sentence: CHECK_WORDS.manyLinks(links) });
        const count = words(step.body);
        if (count > SEQUENCE_LIMITS.firstEmailWords) out.push({ stepId: step.id, block: false, sentence: CHECK_WORDS.longFirst(count) });
        firstEmail = false;
      }
    } else if (step.kind === "linkedin") {
      if (!step.text.trim()) out.push({ stepId: step.id, block: true, sentence: CHECK_WORDS.noNote(place) });
      fieldProblems(step.id, place, step.text, out);
      if (step.action === "connect" && ((step.text.match(LINK) ?? []).length > 0 || PRICE.test(step.text))) out.push({ stepId: step.id, block: false, sentence: CHECK_WORDS.promoNote(place) });
    } else if (step.kind === "whatsapp") {
      for (const value of Object.values(step.variables)) fieldProblems(step.id, place, value, out);
    } else if (step.kind === "call") {
      fieldProblems(step.id, place, step.note, out);
    }
  }
  if (def.tracking.opens || def.tracking.clicks) out.push({ stepId: null, block: false, sentence: CHECK_WORDS.tracking });
  return out;
}
