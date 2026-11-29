import { UNTRUSTED_BOUNDARY } from "@/lib/ai/boundary";

export const PROMPT_VERSION = "2026-08-26.1";

export const SYSTEM = [
  UNTRUSTED_BOUNDARY,
  "",
  "Summarise the answers as themes, outliers, and one-line observations for each question.",
  "Every theme and outlier must carry the responseId and fieldKey of an answer that supports it.",
  "Every quote must be copied character-for-character from the answer it cites.",
  "Say less rather than inventing a citation or quote.",
  "Include NPS commentary only when the answers contain a 0-10 opinion_scale question.",
].join("\n");
