-- Slack, slice 5: the summary content level
-- (docs/superpowers/specs/2026-10-21-culpeo-slack-design.md §5.2, §6.8, §12).
--
-- Between full text and metadata there is a third thing a team can be shown: the agent's
-- own internal summary of the conversation, instead of what the visitor wrote. Two checks
-- have to widen for it.

-- The per-inbox content level. 0017 admitted only the two ends.
alter table slack_inbox_settings
  drop constraint slack_inbox_settings_content_check,
  add constraint slack_inbox_settings_content_check check (content in ('full', 'summary', 'metadata'));

-- A summary Culpeo asks for on Slack's behalf. It is neither a staff member's request nor
-- the agent answering a visitor, and the difference is load-bearing in three places: it
-- has no actor to authorise (so `ai_runs_actor_by_origin` must allow a null one), it is
-- never dispatched to the visitor (lib/ai/worker.ts calls dispatchAgentRun only for
-- 'agent'), and its validity does not depend on the conversation's version — a summary of
-- a conversation that has moved on is still a summary (lib/ai/policy.ts).
alter table ai_runs
  drop constraint ai_runs_origin_check,
  add constraint ai_runs_origin_check check (origin in ('staff', 'agent', 'system'));
alter table ai_runs
  drop constraint ai_runs_actor_by_origin,
  add constraint ai_runs_actor_by_origin
    check ((origin = 'staff' and actor_user_id is not null) or (origin in ('agent', 'system') and actor_user_id is null));
