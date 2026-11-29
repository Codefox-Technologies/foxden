-- 0005_llm_usage_request_id_scope: scope llm_usage's idempotency key per app,
-- not globally across the whole table.
--
-- 0004 made request_id UNIQUE across every app. Recall and Fennec each
-- generate their own request ids independently, with no coordination between
-- them, so a global unique index has two problems: two apps can legitimately
-- collide on the same id and wrongly 409 each other's calls, and — worse —
-- one app's credential could pre-register ids to deny another app's future
-- calls, a cross-tenant DoS across the exact boundary FEED_SECRET_* (one
-- secret per app, never a shared one) exists to prevent.
--
-- Never edit 0004 — it has already been applied to a live test database and
-- is treated as immutable. This file replaces its index instead.

DROP INDEX llm_usage_request_id_uq;

CREATE UNIQUE INDEX llm_usage_app_request_id_uq ON llm_usage(app, request_id);
