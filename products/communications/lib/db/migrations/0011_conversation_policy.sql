-- The configurable conversation policy: six per-inbox knobs for how the visitor agent
-- handles social messages, missing evidence and conversations waiting on a person.
-- Defaults reproduce today's behaviour bit for bit; existing rows are unchanged.
alter table ai_policies
  add column social_reply boolean not null default false,
  add column social_line text not null default 'Hi, I''m {agent}. Ask me a question and I''ll answer from the approved sources.',
  add column clarify_once boolean not null default false,
  add column answer_after_handoff boolean not null default false,
  add column still_waiting_line text not null default 'Someone from the team will reply here. Meanwhile I can answer questions from the approved sources.',
  add column closer_line text not null default '';

-- Per-conversation markers for the one-shot behaviours: the agent may clarify once
-- and sends the still-waiting line once. Columns, so they survive a worker restart.
alter table conversations
  add column agent_clarify_used_at timestamptz,
  add column still_waiting_sent_at timestamptz;

-- Validation maps the two new model decisions onto run states before dispatch.
alter table ai_runs drop constraint ai_runs_state_check;
alter table ai_runs add constraint ai_runs_state_check
  check (state in ('queued', 'running', 'ready', 'needs_review', 'failed', 'stale', 'dismissed', 'sent', 'social', 'clarify'));
