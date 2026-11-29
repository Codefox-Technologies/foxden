-- An install paired with Codefox Admin serves every model call through its gateway, so the auto-mode gate reads an
-- evaluation recorded for provider 'admin'. Admin's routing policy picks the model, so the row also names the model
-- that served the evaluation's reply calls, and dispatch sends a reply only from that model. Rows recorded before
-- this migration have no model and gate by provider alone.
alter table ai_evaluations drop constraint ai_evaluations_provider_check;
alter table ai_evaluations add constraint ai_evaluations_provider_check check (provider in ('anthropic', 'openrouter', 'admin'));
alter table ai_evaluations add column model text check (length(model) between 1 and 200);
