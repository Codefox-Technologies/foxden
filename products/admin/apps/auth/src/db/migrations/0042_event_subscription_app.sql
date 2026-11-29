-- 0042_event_subscription_app: a suite product as a subscriber of the event feed (H11).
--
-- An outside agent's subscription is an operator's row (0037). A suite product already
-- paired with Admin asks for its own instead (POST /api/events/subscription, signed with its
-- feed secret; packages/shared/src/contracts/suite-event-subscribers.ts), naming only the
-- event types it wants. `app` marks that row as the product's: at most one per product, made
-- or changed only by the product's ask, its URL the product's origin as Admin resolves it,
-- and removed when the product asks for no types. Everything else about it is an ordinary
-- subscription: the same fan-out, retry, dead letter and delivery log, and an operator may
-- still switch it off or delete it on Agent events.
--
-- Additive: one nullable column and a partial unique index. Every existing row is an
-- operator's (app NULL) and is untouched. Never edit an applied migration.

ALTER TABLE event_subscriptions ADD COLUMN IF NOT EXISTS app text;

CREATE UNIQUE INDEX IF NOT EXISTS event_subscriptions_app_uq ON event_subscriptions (app) WHERE app IS NOT NULL;
