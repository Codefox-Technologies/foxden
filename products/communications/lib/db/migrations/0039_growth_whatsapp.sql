-- 0039_growth_whatsapp: Growth's outreach sends approved WhatsApp templates from this product's number, and hears what
-- came back (packages/shared/src/contracts/growth-culpeo.ts).
--
-- A template a sequence asks for is a delivery like any other, in the same outbox and the same one-at-a-time order per
-- recipient, with no conversation yet (the person has not written) and no 24-hour window to wait for (a template is
-- exactly what Meta allows outside it). It carries the template (name, language, category, the variables) and Growth's
-- reference for the step, which every report about it names.
--
-- What Growth is told (the person wrote, opted out, a template went or failed, a template was paused, they agreed)
-- waits in growth_whatsapp_reports until it is delivered, signed, once per key: a report is never lost to Growth being
-- down, and never sent twice.
alter table whatsapp_deliveries alter column conversation_id drop not null;
alter table whatsapp_deliveries drop constraint whatsapp_deliveries_kind_check;
alter table whatsapp_deliveries add constraint whatsapp_deliveries_kind_check check (kind in ('text', 'read_receipt', 'template'));
alter table whatsapp_deliveries add column template jsonb;
alter table whatsapp_deliveries add column growth_ref text check (char_length(growth_ref) between 1 and 120);
alter table whatsapp_deliveries add column fennec_contact_id text check (char_length(fennec_contact_id) between 1 and 120);
alter table whatsapp_deliveries add constraint whatsapp_deliveries_template_check
  check ((kind = 'template') = (template is not null) and (kind = 'template' or conversation_id is not null));

create table growth_whatsapp_reports (
  id uuid primary key,
  dedupe_key text not null unique check (char_length(dedupe_key) between 1 and 200),
  kind text not null check (kind in ('wrote', 'opted_out', 'delivered', 'failed', 'template_paused', 'agreed')),
  growth_ref text check (char_length(growth_ref) between 1 and 120),
  fennec_contact_id text check (char_length(fennec_contact_id) between 1 and 120),
  code text check (code ~ '^[a-z0-9_]{1,40}$'),
  template text check (char_length(template) between 1 and 512),
  state text not null default 'pending' check (state in ('pending', 'sent', 'dead')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index growth_whatsapp_reports_due_idx on growth_whatsapp_reports (next_attempt_at) where state = 'pending';
