/** The line is at most 100 characters; the guide at most 1,500, starting with the area's name and a colon. */
export const JOURNEYS_LINE = "emails and actions, one contact at a time, when something happens";
export const JOURNEYS_GUIDE =
  "Journeys: emails sent one contact at a time when something happens (list_journey_kinds). create_journey and update_journey build a draft, check_journey says what stops it, start_journey and publish_journey ask while the hold is on. A journey's email meets a campaign's consent, limits and pauses. " +
  "Beyond email a step can tag, take people off topics or put them on as existing customers (never anyone who left; set_journey_topics_rule can forbid it), set a field, tell members, make a task in Fennec, or post to a webhook a manager added (list_destinations). " +
  "A split sends each person down path a or b by share, the same path every time; get_journey_results compares the paths and keep_journey_path drafts the one you keep. " +
  "The deal_stage trigger and the Fennec deal fields need the Fennec link and someone who may see revenue; list_fennec_stages names the stages. " +
  "meeting_booked (Arctic), call_wrapped (Cape) and release_signed (Corsac) start from the suite, each while linked. " +
  "The activity trigger starts on what someone does from now on (a match, list_activity_kinds); the score trigger when their score reaches or falls below a threshold of the live rules (get_scoring); wait_for waits until they do it, at most a while, and an activity condition reads what they did since they entered. " +
  "With set_frequency_cap on, a journey email waits until the person is under the cap and a campaign email is skipped; past_cap on an email, or past_frequency_cap on a campaign, lets it go.";
export const JOURNEYS_TITLE = "journeys (emails that go by themselves)";
