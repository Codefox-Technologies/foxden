import { Chip } from "@/packages/brand/react/controls";
import { aiMode } from "@/lib/ai/client";

export const PRACTICE_AI_WORDS = {
  chip: "Practice AI",
  line: "This demo's words and pictures are made in code from what is asked: no model reads anything, and nothing leaves this server.",
  short: "No model reads anything and nothing leaves this server.",
  state: "Practice",
  wrote: "Written by the practice AI",
} as const;

export function aiByline(): string {
  return aiMode() === "practice" ? PRACTICE_AI_WORDS.wrote : "Written by the model";
}

/**
 * Drawn only while the practice AI answers (`AI_FAKE_DIR` with no gateway), so a demo is never mistaken
 * for a model.
 */
export function PracticeAiNote() {
  if (aiMode() !== "practice") return null;
  return (
    <p className="growth-muted" data-practice-ai="">
      <Chip size="sm" tone="neutral">
        {PRACTICE_AI_WORDS.chip}
      </Chip>{" "}
      {PRACTICE_AI_WORDS.short}
    </p>
  );
}

export function aiStateWords(): string {
  const mode = aiMode();
  return mode === "practice" ? PRACTICE_AI_WORDS.state : mode === "gateway" ? "Through Foxden Admin" : "Off";
}
