-- Sechura Work, 0038: the Phase 4 wave-0 seam (portal + templates).
--
-- Schema only, so the wave-1 lanes build against one shape without waiting on
-- each other (PRD §6.3, §10.5; rulings 78-80 are lane PJ's, on top of this):
--
--   client_account               first-class client accounts (§10.5), named by
--                                key like every configurable entity (§7.2);
--                                archived, never deleted.
--   principal.client_account_id  a client principal belongs to exactly one
--                                account (§3: a contact at two customers is two
--                                identities). Set iff kind = 'client'.
--   rec_*.client_account_id      now a real foreign key on every per-type table;
--                                the DDL manager creates new ones with it
--                                (lib/core/ddl/manager.ts, createTypeTable).
--   board_portal                 per board: enabled, the record exposure
--                                predicate, the exposed fields and the client
--                                actions (§10.5). Changing any of it is a
--                                machine-forbidden change-set operation (§9.3).
--
-- Already in place: board.is_reference (0001) is §10.5's `reference` flag. The
-- link-field option `sameAccount` lives in field.options (jsonb): no DDL.
--
-- Nothing here reads anything 0036 or 0037 adds (reserved for lanes MS and SP),
-- so this applies before or after them.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written
-- so it can never evaluate to NULL.

CREATE TABLE client_account (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  archived_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);

-- No principal is of kind 'client' before this migration: createPrincipal
-- refuses the kind and nothing else inserts one, so the CHECK holds on every
-- existing row.
ALTER TABLE principal ADD COLUMN client_account_id uuid REFERENCES client_account(id);
ALTER TABLE principal ADD CONSTRAINT principal_client_account_iff_client
  CHECK ((kind = 'client') = (client_account_id IS NOT NULL));
-- An account's contacts (client approvers, notifications, deactivation).
CREATE INDEX principal_client_account_idx ON principal (client_account_id) WHERE client_account_id IS NOT NULL;

-- Every existing per-type table gets the foreign key under the name Postgres
-- gives the inline REFERENCES that createTypeTable now writes, so old and new
-- tables look the same. Every value is NULL today (nothing sets one yet).
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT ot.table_name FROM object_type ot
    WHERE to_regclass(format('%I', ot.table_name)) IS NOT NULL
    ORDER BY ot.table_name
  LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (client_account_id) REFERENCES client_account(id)',
                   t, t || '_client_account_id_fkey');
  END LOOP;
END $$;

-- §10.5 per board. `exposure` is an access-context Condition in stored (id)
-- form whose inputs are account-invariant (ruling 79); NULL exposes no record
-- and {"all": []} exposes every one. `exposed_field_ids` are fields of the
-- board's type, per board (the same field can be exposed on one board and not
-- another). No row means the portal is off for that board.
CREATE TABLE board_portal (
  board_id           uuid PRIMARY KEY REFERENCES board(id),
  workspace_id       uuid NOT NULL REFERENCES workspace(id),
  enabled            boolean NOT NULL DEFAULT false,
  exposure           jsonb,
  exposed_field_ids  uuid[] NOT NULL DEFAULT '{}' CHECK (array_position(exposed_field_ids, NULL) IS NULL),
  client_actions     text[] NOT NULL DEFAULT '{}'
    CHECK (array_position(client_actions, NULL) IS NULL
           AND client_actions <@ ARRAY['comment','upload','approve','request']::text[]),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX board_portal_ws_idx ON board_portal (workspace_id) WHERE enabled;
