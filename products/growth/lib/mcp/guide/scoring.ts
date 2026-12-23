/** The line is at most 100 characters; the guide at most 1,500, starting "Scoring: ". */
import { HEAD } from "@/lib/brand/head";

export const SCORING_LINE = "scores from what people do, thresholds, and each person's activity";

export const SCORING_GUIDE =
  `Scoring: activity is what a known person did that ${HEAD.name} saw (opens, clicks, sign-ups and answers, guides, survey answers, ` +
  "unsubscribes, pages a remembered, joined browser viewed); list_activity_kinds says each kind and its match, list_contact_activity " +
  "reads one person's. Lead scoring gives points for activity under rules a manager publishes: get_scoring reads the live version, " +
  "the draft and people per threshold; update_score_rules changes the draft (it changes nothing live); check_score_rules says what " +
  "stops a publish and previews what it would do; publish_score_rules publishes it (with the past days to score). While the hold is " +
  "on, a tool's publish waits for a person (list_waiting, kind score_rules), bound to the draft it read. Points " +
  "fade by half every so many days; get_contact_score explains every point, so never guess a score. list_scored_contacts ranks " +
  "people; add_score_points adds points by hand with a reason; stop_scoring_contact records a person's objection (never held, only " +
  "they undo it); turn_scoring_off clears every score (never held). A threshold acts only through a journey or a segment someone built (the score, score_band, top_interest and " +
  "activity rule fields); a score never sends anything by itself.";

export const SCORING_TITLE = "";
