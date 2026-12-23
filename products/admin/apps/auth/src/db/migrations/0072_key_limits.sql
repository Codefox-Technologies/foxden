-- 0072_key_limits: what an Owner may set on one agent's key when they make it.
--
-- Two limits, which only ever take away from what the agent holds: only these apps (by app id; null is every app the
-- agent has), and read only. And one mark, off unless an Owner ticks it for that key: what reaches somebody outside the
-- company goes at once, instead of waiting for a person. Every key made before this has none of the three.
ALTER TABLE mcp_api_keys
  ADD COLUMN only_apps text[],
  ADD COLUMN read_only boolean NOT NULL DEFAULT false,
  ADD COLUMN sends_alone boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT mcp_api_keys_only_apps_ck CHECK (only_apps IS NULL OR cardinality(only_apps) > 0);
