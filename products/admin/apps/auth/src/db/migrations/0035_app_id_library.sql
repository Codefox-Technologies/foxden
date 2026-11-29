-- 0035_app_id_library: add the `library` label to the app_id enum.
--
-- Library (the wiki, versioned docs and rooms, `products/library`) joins `APP_IDS` in the shared
-- contract so it can pair with this console: sign-in through Admin, the access feed, the member
-- invitation (agents included) and the bug-report button. `db/schema/enums.ts` builds
-- `pgEnum("app_id", APP_IDS)` from that array by VALUE import, so the array growing is a migration,
-- as 0015 (pampas), 0018 (communications) and 0027 (cape) were.
--
-- The id is permanent: it stays `library` when the product's species is named.
--
-- Ordering matters: the integration suite compares `enumsortorder` with `APP_IDS` element for
-- element. A bare ADD VALUE appends, and `library` is last in the array, so the two line up.
--
-- ADD VALUE inside the runner's per-migration transaction is fine on Postgres 17 because nothing
-- here uses the new label. IF NOT EXISTS keeps a hand-applied hotfix from failing the
-- checksum-ledgered run later. Additive only: no backfill, no seed rows (Library calls no AI yet,
-- so it has no routing policy to seed).

ALTER TYPE app_id ADD VALUE IF NOT EXISTS 'library';
