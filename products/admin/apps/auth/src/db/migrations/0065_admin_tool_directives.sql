-- A tool of Admin's own that an owner took offline, or capped, stays so under the name that does its job now.
--
-- As 0063 did for forms and pages: a rule names one tool, so a rule on a tool that went would hold nothing. Each rule in
-- force is published again on the tool that replaced it, and an owner lifts it on Assistants. Where several old tools
-- became one, one of them offline takes the new one offline, and the lowest cap stands. A tool 0064 already carried a
-- rule to is left alone: an owner may have lifted that rule since.
CREATE TEMPORARY TABLE admin_went ON COMMIT DROP AS
SELECT old, new FROM (VALUES
  ('get_admin_updates', 'list_products'),
  ('update_admin', 'update_product'),
  ('set_sign_in_providers', 'set_sign_in_settings'),
  ('preview_directory_sync', 'sync_directory'),
  ('set_connection_paused', 'set_assistant_hold'),
  ('set_person_assistant_paused', 'set_assistant_hold'),
  ('set_tool_offline', 'set_assistant_hold'),
  ('set_tool_daily_cap', 'set_assistant_hold'),
  ('suspend_people', 'set_person_status'),
  ('list_assistant_failures', 'list_assistant_calls'),
  ('get_assistant_call', 'list_assistant_calls'),
  ('list_event_deliveries', 'list_event_subscriptions'),
  ('read_audit', 'read_activity_log'),
  ('list_grants', 'list_people'),
  ('suite_overview', 'get_home'),
  ('get_my_access', 'get_my_profile')
) AS t(old, new);

-- The gateway checks each call too, under its own name for the tool.
INSERT INTO admin_went SELECT 'admin_' || old, 'admin_' || new FROM admin_went;

CREATE TEMPORARY TABLE admin_carried ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY kind, new) AS n, * FROM (
  SELECT 'tool.disable' AS kind, w.new, NULL::integer AS calls_per_day, min(w.old) AS old
  FROM admin_went w JOIN mcp_disabled_tools d ON d.app = 'management' AND d.tool = w.old
  WHERE NOT EXISTS (SELECT 1 FROM mcp_disabled_tools h WHERE h.app = 'management' AND h.tool = w.new)
    AND NOT EXISTS (SELECT 1 FROM mcp_directives f WHERE f.id LIKE 'mcd\_follow%' AND f.kind = 'tool.disable' AND f.app = 'management' AND f.tool = w.new)
  GROUP BY w.new
  UNION ALL
  SELECT 'app.limit.set', w.new, min(l.calls_per_day), min(w.old)
  FROM admin_went w JOIN mcp_tool_call_limits l ON l.app = 'management' AND l.tool = w.old
  WHERE l.calls_per_day IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM mcp_tool_call_limits h WHERE h.app = 'management' AND h.tool = w.new AND h.calls_per_day <= l.calls_per_day)
    AND NOT EXISTS (SELECT 1 FROM mcp_directives f WHERE f.id LIKE 'mcd\_follow%' AND f.kind = 'app.limit.set' AND f.app = 'management' AND f.tool = w.new)
  GROUP BY w.new
) c;

INSERT INTO mcp_directives (id, cursor, kind, app, tool, calls_per_day, reason)
SELECT
  'mcd_admin' || lpad(n::text, 6, '0'),
  lpad(((SELECT coalesce(max(cursor::bigint), 0) FROM mcp_directives) + n)::text, 20, '0'),
  kind, 'management', new, calls_per_day,
  'Carried over from ' || old || ', whose job this does now'
FROM admin_carried;

INSERT INTO mcp_disabled_tools (app, tool, reason)
SELECT 'management', new, 'Carried over from ' || old || ', whose job this does now' FROM admin_carried WHERE kind = 'tool.disable';

INSERT INTO mcp_tool_call_limits (app, tool, calls_per_day)
SELECT 'management', new, calls_per_day FROM admin_carried WHERE kind = 'app.limit.set'
ON CONFLICT (app, tool) DO UPDATE SET calls_per_day = excluded.calls_per_day;
