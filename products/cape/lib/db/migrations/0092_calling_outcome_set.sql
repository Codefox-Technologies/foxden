-- Cape Calls, 0092: the outcome set a call outside a campaign takes at wrap-up (Admin → Calling). Null: the built-in outbound set, as before.
-- A campaign's call keeps its campaign's set. The app checks the set is an outbound set of the tenant, or a built-in, and not
-- archived; an outcome set named here can't be archived while it is.
ALTER TABLE outbound_settings ADD COLUMN outcome_set_id text REFERENCES outcome_sets(id) ON DELETE RESTRICT;
