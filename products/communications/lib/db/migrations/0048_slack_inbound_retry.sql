-- Culpeo, 0048: a reply typed in Slack that could not be passed on is tried again (lib/slack/inbound.ts). Additive only.
alter table slack_inbound
  add column attempts integer not null default 0,
  add column next_attempt_at timestamptz not null default now();
