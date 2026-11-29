-- The conversational switch: the visitor agent may reply in its own words (no facts, no
-- citations) to keep a conversation going, and writes its cited answers in a warmer style.
-- Off by default, so existing inboxes behave exactly as before.
alter table ai_policies add column conversational boolean not null default false;

-- Conversational replies sent in a row; a cited answer or a return to the agent resets it.
-- At three the agent stops talking and hands off instead.
alter table conversations add column agent_converse_streak integer not null default 0;

alter table ai_runs drop constraint ai_runs_state_check;
alter table ai_runs add constraint ai_runs_state_check
  check (state in ('queued', 'running', 'ready', 'needs_review', 'failed', 'stale', 'dismissed', 'sent', 'social', 'clarify', 'converse'));
