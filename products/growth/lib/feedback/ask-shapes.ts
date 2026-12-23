/**
 * Client-safe. A campaign freezes these when its send starts, and each reader's copy adds that reader's own addresses
 * (`urls`).
 */

export interface AskSurvey {
  kind: "recommend" | "rating";
  question: string;
  lowLabel: string;
  highLabel: string;
  scaleMin: number;
  scaleMax: number;
}

export type SiteKind = "google" | "trustpilot" | "g2" | "other" | "own_page";

export interface AskSite {
  name: string;
  kind: SiteKind;
  /** Null for the company's own page: each reader's own link. */
  url: string | null;
  buttonLabel: string;
}

export interface AskProgram {
  name: string;
  /** Its referrers may invite friends by email. */
  invite?: boolean;
}

export interface FrozenAsks {
  surveys: Record<string, AskSurvey>;
  sites: Record<string, AskSite>;
  programs: Record<string, AskProgram>;
}

export interface AskUrls {
  answer(surveyId: string, score?: number): string;
  testimonial(): string;
  referral(programId: string): string;
  /** Only in the copy that went to the referrer. */
  invite?(programId: string): string;
}

export interface AskContext extends FrozenAsks {
  urls?: AskUrls;
}
