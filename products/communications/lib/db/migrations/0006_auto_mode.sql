-- Auto mode: the agent answers inside policy, hands off when it cannot, people take over and hand back.
alter table ai_policies drop constraint ai_policies_mode_check;
alter table ai_policies add constraint ai_policies_mode_check check (mode in ('off', 'draft', 'auto'));
alter table ai_policies add column agent_name text not null default 'Assistant' check (length(agent_name) between 1 and 60);
alter table ai_policies add column handoff_message text not null default 'Thanks. I am passing this to the team; someone will reply here.' check (length(handoff_message) between 1 and 500);
alter table ai_policies add column auto_daily_limit integer not null default 50 check (auto_daily_limit between 1 and 200);
alter table ai_policies add column auto_conversation_guard integer not null default 10 check (auto_conversation_guard between 1 and 50);

alter table conversations add column handled_by text not null default 'people' check (handled_by in ('agent', 'people'));

alter table ai_runs alter column actor_user_id drop not null;
alter table ai_runs add column origin text not null default 'staff' check (origin in ('staff', 'agent'));
alter table ai_runs add constraint ai_runs_actor_by_origin check ((origin = 'staff' and actor_user_id is not null) or (origin = 'agent' and actor_user_id is null));
alter table ai_runs drop constraint ai_runs_actor_user_id_request_id_key;
create unique index ai_runs_staff_request_idx on ai_runs(actor_user_id, request_id) where actor_user_id is not null;

alter table messages add column agent_authored boolean not null default false;
alter table messages drop constraint messages_check;
alter table messages add constraint messages_check check (
  (kind = 'incoming' and visitor_session_id is not null and author_user_id is null)
  or (kind in ('outgoing', 'note') and author_user_id is not null and visitor_session_id is null)
  or (kind = 'outgoing' and author_user_id is null and visitor_session_id is null and agent_authored)
);

create table ai_evaluations (
  id uuid primary key,
  ran_at timestamptz not null default now(),
  mode text not null check (mode in ('live')),
  provider text not null check (provider in ('anthropic', 'openrouter')),
  cases integer not null check (cases > 0),
  passed integer not null check (passed >= 0),
  provider_calls integer not null check (provider_calls >= 0),
  corpus_version integer not null,
  report_path text
);
create index ai_evaluations_recent_idx on ai_evaluations(ran_at desc);
