-- Fennec, 0228: a contact says whether an assistant made it, and when an assistant last changed what Growth reads of it.
--
-- Growth (the marketing app) mirrors Fennec's contacts and may send them to an ad platform in a live audience. While
-- its owner holds what assistants do for a person's look, Growth holds a contact a tool made, or whose details a tool
-- changed, until a person lets it in: Growth's own tools mark that, and now so does Fennec's MCP rail, which an
-- assistant reaches through the suite gateway. Fennec's MCP write layer opens every write transaction with the local
-- setting fennec.via_tool = 'on' (src/db/tool-rail.ts); these triggers read it, whoever writes the row.
--
-- - made_by_tool: set on an insert made through the rail, and never changed after.
-- - tool_changed_at: on an insert through the rail, and on any change of the address or a name through it, the
--   moment of the write; a person's change of the address or a name sets it back to null (a person's edit is never
--   held). Any other change leaves it as it was.
-- - tool_fields_changed_at: the moment the rail last changed what else a segment reads (the company, the job title,
--   the lead source) or brought the contact back from the archive. A person's change leaves it as it was: Growth marks
--   a contact when this moves past what it last read, so a person's later edit is never taken for an assistant's.
--   A company the rail renames changes the company every one of its contacts shows Growth, so each is stamped too.
--
-- The contacts trigger fires before 0225's stamp (triggers fire in name order), so a mark the rail writes moves
-- updated_at and Growth's mirror reads the contact again.

ALTER TABLE contacts
  ADD COLUMN made_by_tool boolean NOT NULL DEFAULT false,
  ADD COLUMN tool_changed_at timestamptz,
  ADD COLUMN tool_fields_changed_at timestamptz;

CREATE FUNCTION contacts_mark_tool() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  via boolean := coalesce(current_setting('fennec.via_tool', true), '') = 'on';
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.made_by_tool := via;
    NEW.tool_changed_at := CASE WHEN via THEN clock_timestamp() ELSE NULL END;
    NEW.tool_fields_changed_at := NULL;
    RETURN NEW;
  END IF;
  NEW.made_by_tool := OLD.made_by_tool;
  IF NEW.email IS DISTINCT FROM OLD.email OR NEW.first_name IS DISTINCT FROM OLD.first_name OR NEW.last_name IS DISTINCT FROM OLD.last_name THEN
    NEW.tool_changed_at := CASE WHEN via THEN clock_timestamp() ELSE NULL END;
  ELSE
    NEW.tool_changed_at := OLD.tool_changed_at;
  END IF;
  IF via AND (NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.job_title IS DISTINCT FROM OLD.job_title
      OR NEW.lead_source IS DISTINCT FROM OLD.lead_source OR (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)) THEN
    NEW.tool_fields_changed_at := clock_timestamp();
  ELSIF NOT (via AND NEW.tool_fields_changed_at IS DISTINCT FROM OLD.tool_fields_changed_at) THEN
    -- Only the rail stamps it (the companies trigger below, on a rename); nothing else moves it.
    NEW.tool_fields_changed_at := OLD.tool_fields_changed_at;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER contacts_mark_tool
  BEFORE INSERT OR UPDATE ON contacts
  FOR EACH ROW EXECUTE FUNCTION contacts_mark_tool();

CREATE FUNCTION companies_mark_tool() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('fennec.via_tool', true), '') = 'on' AND NEW.name IS DISTINCT FROM OLD.name THEN
    UPDATE contacts SET tool_fields_changed_at = clock_timestamp() WHERE company_id = NEW.id;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER companies_mark_tool
  AFTER UPDATE OF name ON companies
  FOR EACH ROW EXECUTE FUNCTION companies_mark_tool();
