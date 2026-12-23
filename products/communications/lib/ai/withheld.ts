import { sql, type SQL } from "drizzle-orm";

// Slack text never reaches a model.
// Enforced in SQL, where the body is selected, rather than in the code that builds each prompt: a new reader then
// gets the rule for free. The queries that feed a model are in `lib/ai/worker.ts` and `lib/knowledge/retrieval.ts`.
// The line below takes the message's place, so after a return to the agent the conversation does not look like the
// visitor was ignored.

/** What the agent is shown in place of a staff reply that was written in Slack. */
export const SLACK_TEXT_WITHHELD = "A team member replied from Slack; the text is not shared with the agent.";

/**
 * Use in place of a bare `body` in any select whose rows can reach a model.
 * Only a staff reply or note can have source `'slack'` (a database check), so this never blanks a visitor's message
 * or the agent's own words.
 */
export const bodyForModel: SQL = sql`case when source = 'slack' then ${SLACK_TEXT_WITHHELD} else body end`;
