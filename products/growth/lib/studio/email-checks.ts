import type { EmailCheck } from "@/lib/design/checks";
import { placeholdersIn, placeholdersInDocument } from "./placeholders";
import { documentWords } from "./text";
import { avoidedWordsIn, getVoice } from "./voice";
import { avoidedAdvice, PLACEHOLDER_WORDS } from "./words";

/** Advice only: it never stops a send. */
const voiceAdvice: EmailCheck = async (dbx, { document, subject }) => {
  const voice = await getVoice(dbx);
  if (!voice?.avoidWords.length) return { blocking: [], advice: [] };
  const places: Array<{ where: string; text: string }> = [
    { where: "the subject line", text: subject },
    { where: "the preview line", text: document.settings.preheader ?? "" },
    ...documentWords(document).map((text, i) => ({ where: `block ${i + 1}`, text })),
  ];
  const advice: string[] = [];
  for (const word of voice.avoidWords) {
    const first = places.find((p) => avoidedWordsIn({ avoidWords: [word] }, p.text).length > 0);
    if (first) advice.push(avoidedAdvice(word, first.where));
  }
  return { blocking: [], advice };
};

/** A square-bracket placeholder left in the subject, the preview line or the words stops the send, whoever wrote it. */
const placeholderStop: EmailCheck = async (_dbx, { document, subject }) => {
  const found = [...new Set([...placeholdersIn(subject), ...placeholdersInDocument(document)])];
  return { blocking: found.length ? [PLACEHOLDER_WORDS.email(found)] : [], advice: [] };
};

export const studioEmailChecks: readonly EmailCheck[] = [placeholderStop, voiceAdvice];
