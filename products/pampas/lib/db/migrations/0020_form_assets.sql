-- Pampas, 0020: the theme and cover images an admin uploads in the builder, so the ones no definition uses can go.
--
-- `POST /api/admin/forms/[id]/assets` stores each image at `assets/<formId>/<name>` and, until now, nothing
-- remembered it: "Remove" in the builder only clears the setting, and the object store cannot list. One row per
-- stored object; the retention sweep (lib/forms/assets.ts, `sweepUnusedAssets`) deletes the object and the row once
-- it is a day old and neither the working definition nor any version names it, or its form is gone.
--
-- No foreign key to forms on purpose: a deleted form's images must still be found and removed. Objects stored before
-- this migration have no row and stay where they are.
--
-- Additive only. The runtime role's grants are re-asserted on every table after each migrate (runtime-role.mjs).
CREATE TABLE form_assets (
  id text PRIMARY KEY,
  form_id text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The sweep: rows past the grace day, oldest first.
CREATE INDEX form_assets_created_idx ON form_assets (created_at);
