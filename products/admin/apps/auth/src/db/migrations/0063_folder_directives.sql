-- A tool an owner took offline, or capped, stays so under the name that does its job now.
--
-- Forms, pages, posts, emails and templates are files in the gateway's shell, and the tools that wrote them are gone.
-- A rule names one tool, so a rule on one of those would hold nothing. Each rule in force is published again, as a new
-- directive on the folder's verb: the apps pick it up from the feed like any other, and an owner lifts it on the Rules
-- page. Where several old tools became one verb, one of them offline takes the verb offline, and the lowest cap stands.
CREATE TEMPORARY TABLE went ON COMMIT DROP AS
SELECT app, old, new FROM (VALUES
  ('pampas', 'create_form', 'files.forms.write'),
  ('pampas', 'generate_form', 'files.forms.write'),
  ('pampas', 'update_form_definition', 'files.forms.write'),
  ('pampas', 'rename_form', 'files.forms.write'),
  ('pampas', 'duplicate_form', 'files.forms.write'),
  ('pampas', 'delete_form', 'files.forms.remove'),
  ('pampas', 'get_form', 'files.forms.read'),
  ('pampas', 'save_theme_preset', 'files.themes.write'),
  ('pampas', 'delete_theme_preset', 'files.themes.remove'),
  ('pampas', 'list_theme_presets', 'files.themes.list'),
  ('pampas', 'list_theme_presets', 'files.themes.read'),
  ('pampas', 'list_templates', 'files.templates.list'),
  ('pampas', 'get_template', 'files.templates.read'),
  ('growth', 'create_form', 'files.forms.write'),
  ('growth', 'update_form', 'files.forms.write'),
  ('growth', 'get_form', 'files.forms.read'),
  ('growth', 'create_page', 'files.pages.write'),
  ('growth', 'update_page', 'files.pages.write'),
  ('growth', 'edit_page_blocks', 'files.pages.write'),
  ('growth', 'create_blog_post', 'files.blog.write'),
  ('growth', 'update_blog_post', 'files.blog.write'),
  ('growth', 'edit_blog_post_blocks', 'files.blog.write'),
  ('growth', 'update_campaign', 'files.emails.write'),
  ('growth', 'edit_campaign_blocks', 'files.emails.write'),
  ('growth', 'get_template', 'files.templates.read'),
  ('growth', 'create_template', 'files.templates.write'),
  ('growth', 'update_template', 'files.templates.write'),
  ('growth', 'edit_template_blocks', 'files.templates.write'),
  ('growth', 'duplicate_template', 'files.templates.write')
) AS t(app, old, new);

-- The gateway checks each call too, under its own name for the tool; and a batch it was not to run is a script now.
INSERT INTO went
SELECT 'management', app || '_' || old, app || '_' || new FROM went
UNION ALL SELECT 'management', 'foxden_batch', 'foxden_shell'
UNION ALL SELECT 'management', 'codefox_batch', 'foxden_shell';

CREATE TEMPORARY TABLE carried ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY kind, app, new) AS n, * FROM (
  SELECT 'tool.disable' AS kind, w.app, w.new, NULL::integer AS calls_per_day, min(w.old) AS old
  FROM went w JOIN mcp_disabled_tools d ON d.app::text = w.app AND d.tool = w.old
  GROUP BY w.app, w.new
  UNION ALL
  SELECT 'app.limit.set', w.app, w.new, min(l.calls_per_day), min(w.old)
  FROM went w JOIN mcp_tool_call_limits l ON l.app::text = w.app AND l.tool = w.old
  WHERE l.calls_per_day IS NOT NULL
  GROUP BY w.app, w.new
) c;

INSERT INTO mcp_directives (id, cursor, kind, app, tool, calls_per_day, reason)
SELECT
  'mcd_folder' || lpad(n::text, 6, '0'),
  lpad(((SELECT coalesce(max(cursor::bigint), 0) FROM mcp_directives) + n)::text, 20, '0'),
  kind, app::app_id, new, calls_per_day,
  'Carried over from ' || old || ', whose job this does now'
FROM carried;

INSERT INTO mcp_disabled_tools (app, tool, reason)
SELECT app::app_id, new, 'Carried over from ' || old || ', whose job this does now' FROM carried WHERE kind = 'tool.disable'
ON CONFLICT (app, tool) DO NOTHING;

INSERT INTO mcp_tool_call_limits (app, tool, calls_per_day)
SELECT app::app_id, new, calls_per_day FROM carried WHERE kind = 'app.limit.set'
ON CONFLICT (app, tool) DO NOTHING;
