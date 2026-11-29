-- 0045_product_activity: every product's activity, in Admin's Activity log.
--
-- Product owner, 12 Nov 2026: an admin should see what happened in every product in one place, and an anomaly
-- detector will read it from there. Each product keeps its own log; Admin reads it a page at a time over a signed
-- route (`@codefox/shared/contracts/activity`, `GET /api/admin/activity`) on its own loop, never on a product's
-- request path, and keeps a copy here. Code: `src/modules/product-activity/`.
--
-- Schema of record: `src/db/schema/product-activity.ts`. The short version:
--
--  - `product_activity`: one row per entry read. Who (the product's own actor id and what kind of actor), what
--    (the product's action key), to what (a kind and the product's id) and when. No body: none is sent.
--    `(app, entry_id)` is unique, so reading a page twice changes nothing.
--  - `product_activity_cursor`: how far each product's log has been read, and why the last look failed if it did.
--
-- Additive only: two new tables, nothing existing touched. Never edit an applied migration; add a new file instead.

CREATE TABLE product_activity (
  id           text PRIMARY KEY,
  app          app_id NOT NULL,
  entry_id     text NOT NULL,
  at           timestamptz NOT NULL,
  action       text NOT NULL,
  actor_kind   text NOT NULL,
  actor_ref    text,
  subject_type text,
  subject_id   text,
  received_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX product_activity_app_entry_uq ON product_activity (app, entry_id);
CREATE INDEX product_activity_at_idx ON product_activity (at, id);
CREATE INDEX product_activity_app_at_idx ON product_activity (app, at);

CREATE TABLE product_activity_cursor (
  app        app_id PRIMARY KEY,
  position   text,
  read_at    timestamptz,
  last_error text
);

-- The Activity log reads Admin's own rows in the same order, beside the products'.
CREATE INDEX IF NOT EXISTS audit_log_created_id_idx ON audit_log (created_at, id);
