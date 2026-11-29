/**
 * Anselm: the agent's rating of how a call sounded, filed at wrap-up (`POST /api/agent/call-rating`), and
 * read back by provider (`GET /api/reports/call-quality`) so days on Twilio and days on Telnyx can be compared.
 */
export const RATING_ISSUES = ["muffled", "delay", "echo", "cut-out", "noise", "quiet"] as const;
export type RatingIssue = (typeof RATING_ISSUES)[number];
/** The words the wrap-up and the report show for each issue. */
export const ISSUE_WORDS: Record<RatingIssue, string> = {
  muffled: "Muffled", delay: "Delay", echo: "Echo", "cut-out": "Cut out", noise: "Noise", quiet: "Too quiet",
};
/** The score's words, 1 to 5. */
export const SCORE_WORDS = ["Bad", "Poor", "Fair", "Good", "Clear"] as const;
