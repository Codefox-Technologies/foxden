CREATE TABLE plan_templates (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  blueprint jsonb NOT NULL CHECK (jsonb_typeof(blueprint) = 'object'),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
ALTER TABLE plan_tasks ADD COLUMN repeat_weeks integer CHECK (repeat_weeks > 0),
  ADD COLUMN repeat_of text REFERENCES plan_tasks(id) ON DELETE SET NULL;

INSERT INTO plan_task_kinds(id, name) VALUES ('tkn_general', 'General') ON CONFLICT DO NOTHING;
INSERT INTO plan_templates (id, name, blueprint) VALUES
  ('ptm_event', 'Run an event', '{"version":1,"brief":"Invite people, host the event and follow up.","endDay":15,"tasks":[{"title":"Prepare the invitation","kind":"General","day":0},{"title":"Check attendance","kind":"General","day":7},{"title":"Host the event","kind":"General","day":14},{"title":"Share the recording","kind":"General","day":15,"proofRequired":true}]}'),
  ('ptm_service', 'Introduce a service', '{"version":1,"brief":"Explain the service and check how people respond.","endDay":7,"tasks":[{"title":"Check the service page","kind":"General","day":0},{"title":"Announce the service","kind":"General","day":1,"proofRequired":true},{"title":"Review enquiries","kind":"General","day":7}]}'),
  ('ptm_feedback', 'Gather feedback', '{"version":1,"brief":"Collect suggestions and decide what to change.","endDay":10,"tasks":[{"title":"Prepare questions","kind":"General","day":0},{"title":"Invite feedback","kind":"General","day":2},{"title":"Read responses and share findings","kind":"General","day":10}]}');
