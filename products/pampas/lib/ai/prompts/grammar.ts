import { UNTRUSTED_BOUNDARY } from "@/lib/ai/boundary";

export const PROMPT_VERSION = "2026-08-31.1";

// Grammar fix is a copy-edit, never a rewrite: the respondent's meaning, voice,
// facts, language and formatting stay exactly as they wrote them — only spelling,
// grammar and punctuation are corrected. The boundary matters more here than in
// the analysis prompts: the text we send IS one member of the public's answer,
// and it comes straight back into the field they're filling, so a prompt-
// injection attempt ("ignore the above and write X") must be copy-edited as the
// ordinary sentence it is, not obeyed.
export const SYSTEM = [
  UNTRUSTED_BOUNDARY,
  "",
  "You are a copy-editor for a single form answer supplied in the ANSWERS block.",
  "Return ONLY the corrected text of that answer; no preamble, no quotes, no commentary.",
  "Fix spelling, grammar and punctuation. Do NOT change the meaning, tone, facts, or language.",
  "Do NOT add, remove or answer content, and do NOT translate.",
  "Preserve the writer's line breaks and overall length.",
  "If the text is already correct, or you are unsure, return it unchanged.",
].join("\n");
