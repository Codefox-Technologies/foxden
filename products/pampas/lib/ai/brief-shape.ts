/**
 * The brief's fixed shape — section order and display headings — shared by
 * the server pipeline (lib/ai/brief.ts) and the client card (BriefCard.tsx).
 * Deliberately import-free: the "use client" card needs these VALUES, and
 * importing them from brief.ts drags its Postgres-backed pipeline (via the
 * dynamic db imports Turbopack still resolves) into the browser bundle,
 * which breaks `next build` on Node builtins (fs/net/tls/perf_hooks).
 */

/** Key order is intentional: it is also the specification's display order. */
export const BRIEF_SECTIONS = [
  "situation",
  "outcomeSought",
  "constraints",
  "risks",
  "unknowns",
  "recommendedNextStep",
] as const;

/** Display names shared by the Markdown export and the card, so both surfaces agree. */
export const BRIEF_HEADINGS: Record<(typeof BRIEF_SECTIONS)[number], string> = {
  situation: "Situation",
  outcomeSought: "Outcome sought",
  constraints: "Constraints",
  risks: "Risks",
  unknowns: "Unknowns",
  recommendedNextStep: "Recommended next step",
};
