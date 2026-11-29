-- Cape Calls, 0091: the suite event feed (docs/agents/events.md) and Vulpes Library as a reader of a call's notes (H14).
--
-- 1. `suite_event_outbox`: Cape's outbox for the suite event feed, the shape Fennec's, Corsac's and Arctic's have
--    (`@codefox/shared/contracts/suite-events-client.ts`, `SuiteEventOutboxStore`). A row is written in the engine
--    decision that records what it reports (`decide`'s `event`, lib/engine/decide.ts): `cape.call.ended` with the
--    decision that closes a customer call, `cape.call.deleted` with the one retention deletes its recording in. The
--    engine's pass pushes unposted rows to Codefox Admin (`POST /api/events`, signed under Cape's feed secret) and
--    stamps `posted_at`. Rows are written only while Admin is connected, and posted rows are pruned after a day. Ids
--    and enum-like facts only: the contract refuses anything else at the producer.
-- 2. `access_log_app_known`: Vulpes Library joins the products a row may name instead of a user (0062 Fennec, 0087
--    Codefox Admin), for each read of a call's notes it makes (`library.call`, app/api/suite/library/calls). Every value
--    0087 listed is listed again: 'fennec', 'codefox-admin', and now 'library'. Nothing existing changes.
-- 3. `interactions.suite_org_id`: the organisation a customer call was told to the suite under, written once, in the
--    decision that writes its `cape.call.ended` (lib/suite-events/calls.ts). A call is announced only while its client's
--    Fennec link is on (`fennecLinkOnSql`); from then on this is whose call it is: Library's read serves it under this
--    organisation and its deletion is told under it, whatever the link does after. Null: never told, never served.
--    Nullable with no default, so adding it rewrites nothing.

CREATE TABLE IF NOT EXISTS suite_event_outbox (
  id          text PRIMARY KEY,
  event       jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  posted_at   timestamptz,
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text
);
-- The producer's only hot query: FIFO over unposted rows.
CREATE INDEX IF NOT EXISTS suite_event_outbox_pending_idx ON suite_event_outbox (created_at) WHERE posted_at IS NULL;

ALTER TABLE access_log DROP CONSTRAINT access_log_app_known;
ALTER TABLE access_log ADD CONSTRAINT access_log_app_known CHECK (app IS NULL OR app IN ('fennec', 'codefox-admin', 'library'));

ALTER TABLE interactions ADD COLUMN IF NOT EXISTS suite_org_id text;
