import { sql, type SQL } from "drizzle-orm";

// Slack text never reaches a model (spec §9.4, [ruled]).
//
// The rule is that Slack-originated text must not train or evaluate the agent. This product goes further and keeps
// it out of a model call altogether, which is both easier to prove and easier to keep true: there is no prompt kind
// that sees it, so there is no prompt kind that has to remember not to.
//
// Enforced in SQL rather than in the code that builds each prompt. Two queries feed a model — the prompt's
// conversation context (`lib/ai/worker.ts`) and the retrieval query's source messages
// (`lib/knowledge/retrieval.ts`) — and a third would be easy to add. Replacing the body where it is *selected*
// means a new reader gets the rule for free, where a filter applied per prompt is one somebody will forget.
//
// The agent still learns that a person answered: the line below takes the message's place rather than the row
// disappearing, so after a Return to agent the conversation does not look like the visitor was ignored.

/** What the agent is shown in place of a staff reply that was written in Slack. */
export const SLACK_TEXT_WITHHELD = "A team member replied from Slack; the text is not shared with the agent.";

/**
 * `body`, with Slack-originated text replaced by the fixed line. Use in place of a bare `body` in any select whose
 * rows can reach a model.
 *
 * `messages.source` is constrained so only a staff reply or note can be `'slack'` (migration 0020), so this can
 * never blank a visitor's message or the agent's own words.
 */
export const bodyForModel: SQL = sql`case when source = 'slack' then ${SLACK_TEXT_WITHHELD} else body end`;
