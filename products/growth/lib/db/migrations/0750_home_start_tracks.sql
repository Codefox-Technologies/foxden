-- Home remembers the company's choices only. Progress comes from the work itself.
ALTER TABLE instance_settings ADD COLUMN start_tracks text[] NOT NULL DEFAULT '{}';
