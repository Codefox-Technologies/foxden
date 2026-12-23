-- A rule an owner put on an app's own bell, bug report or update tool follows it to Admin's, as 0064 did for the other
-- apps: a tool taken offline, or capped, stays so under the name that does its job now. The rule on the old name stays as
-- it was. Admin's tool does the job for every app, so a carried rule holds back more than before; an owner can lift it.
CREATE TEMPORARY TABLE went ON COMMIT DROP AS
SELECT app, old, 'management' AS new_app, new FROM (VALUES
  ('cape', 'list_my_notifications', 'list_my_notifications'),
  ('cape', 'mark_my_notifications_read', 'mark_my_notifications_read'),
  ('cape', 'clear_my_notifications', 'clear_my_notifications'),
  ('cape', 'get_notification_choices', 'get_my_notification_preferences'),
  ('cape', 'set_notification_choices', 'set_my_notification_preferences'),
  ('cape', 'report_problem', 'report_bug'),
  ('cape', 'get_update_status', 'list_products'),
  ('cape', 'install_update', 'update_product'),
  ('growth', 'list_notifications', 'list_my_notifications'),
  ('growth', 'mark_notifications_read', 'mark_my_notifications_read'),
  ('growth', 'clear_notifications', 'clear_my_notifications'),
  ('growth', 'get_notification_preferences', 'get_my_notification_preferences'),
  ('growth', 'set_notification_preferences', 'set_my_notification_preferences'),
  ('growth', 'report_bug', 'report_bug'),
  ('growth', 'get_update_status', 'list_products'),
  ('growth', 'apply_update', 'update_product')
) AS to_admin(app, old, new);

-- The gateway checks each call too, as Admin's app and under its own name for the tool.
CREATE TEMPORARY TABLE pairs ON COMMIT DROP AS
WITH gateway(app, prefix) AS (VALUES ('cape', 'cape_'), ('growth', 'growth_'), ('management', 'admin_'))
SELECT w.app, w.old, w.new_app, w.new, g.prefix || w.old AS was FROM went w JOIN gateway g USING (app)
UNION ALL
SELECT 'management', g.prefix || w.old, 'management', n.prefix || w.new, g.prefix || w.old
FROM went w JOIN gateway g USING (app) JOIN gateway n ON n.app = w.new_app;

CREATE TEMPORARY TABLE carried ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY kind, app, tool) AS n, * FROM (
  (SELECT DISTINCT ON (p.new_app, p.new)
    'tool.disable' AS kind, p.new_app AS app, p.new AS tool, NULL::integer AS calls_per_day, p.was
  FROM pairs p JOIN mcp_disabled_tools d ON d.app::text = p.app AND d.tool = p.old
  WHERE NOT EXISTS (SELECT 1 FROM mcp_disabled_tools own WHERE own.app::text = p.new_app AND own.tool = p.new)
  ORDER BY p.new_app, p.new, p.was)
  UNION ALL
  (SELECT DISTINCT ON (p.new_app, p.new)
    'app.limit.set', p.new_app, p.new, l.calls_per_day, p.was
  FROM pairs p JOIN mcp_tool_call_limits l ON l.app::text = p.app AND l.tool = p.old
  WHERE l.calls_per_day IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM mcp_tool_call_limits own
      WHERE own.app::text = p.new_app AND own.tool = p.new AND own.calls_per_day <= l.calls_per_day
    )
  ORDER BY p.new_app, p.new, l.calls_per_day, p.was)
) c;

INSERT INTO mcp_directives (id, cursor, kind, app, tool, calls_per_day, reason)
SELECT
  'mcd_bell' || lpad(n::text, 6, '0'),
  lpad(((SELECT coalesce(max(cursor::bigint), 0) FROM mcp_directives) + n)::text, 20, '0'),
  kind, app::app_id, tool, calls_per_day,
  'Carried over from ' || was || ', whose job this does now'
FROM carried;

INSERT INTO mcp_disabled_tools (app, tool, reason)
SELECT app::app_id, tool, 'Carried over from ' || was || ', whose job this does now' FROM carried WHERE kind = 'tool.disable'
ON CONFLICT (app, tool) DO NOTHING;

INSERT INTO mcp_tool_call_limits (app, tool, calls_per_day)
SELECT app::app_id, tool, calls_per_day FROM carried WHERE kind = 'app.limit.set'
ON CONFLICT (app, tool) DO UPDATE SET calls_per_day = EXCLUDED.calls_per_day, applied_at = now();
