-- 0014_fennec_role_admin: the console catches up with Fennec's role rename.
--
-- Fennec renamed its two roles `owner | member` -> `admin | member` on its own
-- side with `ALTER TYPE user_role RENAME VALUE 'owner' TO 'admin'`
-- (products/crm/src/db/migrations/0059_role_admin.sql). What did not move with
-- it was `APP_ROLE_VOCABULARY.fennec` in the shared package — the list this
-- console offers when somebody grants Fennec, and the list `isRoleValid`
-- refuses outside of. For the whole of that window the console could mint
-- exactly one Fennec role, `owner`, a word Fennec no longer understands, and
-- refused `admin`, the only word it does.
--
-- The code half of that is fixed in the same change as this file. This is the
-- data half: two places store a Fennec role string, and neither is revalidated
-- after it is written.
--
--  1. `app_grants.role` — free `text` (no enum, no CHECK), by design: each app
--     owns its own list and this table records the word verbatim.
--  2. `invitations.apps` — a `[{app, role}]` jsonb blob. This is the one that
--     bites: `applyInvitation` (src/modules/signin/policy.ts) grants each entry
--     inside a try/catch that writes an `invitation.grant_skipped` audit row and
--     lets the sign-in succeed. A pending invitation promising `fennec:owner`
--     would therefore be dropped SILENTLY the moment the vocabulary changes —
--     the invitee lands in the console with no Fennec access and nobody is told.
--
-- **Every row, not just the live ones.** Fennec's own fix was a catalogue
-- rename, which by definition rewrote history too: there is no `owner` left
-- anywhere in Fennec, past or present. Scoping this to `revoked_at IS NULL`
-- would leave revoked and accepted rows naming a role that, after 0059, never
-- existed under that name. The authority is unchanged; only its spelling is.
--
-- **`audit_log` is deliberately NOT touched.** It records the actions people
-- took and the words they used at the time — that is what an audit trail is
-- for, and Fennec's 0059 did not rewrite its audit JSON either.
--
-- **`access_events` needs nothing.** It carries no role column: the feed joins
-- `app_grants` at read time (src/modules/feed/service.ts), so correcting the
-- grants corrects both new pages and replays of old ones. No event is emitted
-- here on purpose — a revoked/granted pair is how a *role change* travels, and
-- emitting one for a spelling correction would tell every consumer that this
-- person's access was withdrawn and re-issued.
--
-- **Deploy this WITH the code, not before it.** The compose stack runs the
-- `migrate` service to completion before `app` starts, so the only window in
-- which a migrated row meets the old image is that restart. It is worth naming
-- because of what happens inside it: the old code's vocabulary still says
-- `owner`, so an invitation this migration rewrote to `admin` would be refused
-- by `grantApp` and dropped by `applyInvitation`'s catch — silently, with the
-- sign-in succeeding. Seconds long, and only for somebody accepting an
-- invitation in exactly that moment; re-issuing the invitation is the recovery.
--
-- Idempotent: both statements are no-ops once applied.

UPDATE app_grants
   SET role = 'admin'
 WHERE app = 'fennec'
   AND role = 'owner';

-- `jsonb_agg(... ORDER BY ord)` rather than a naive re-aggregate: the array is
-- rendered to the invitee in order (src/app/invite/[token]/page.tsx), and
-- `jsonb_array_elements` alone gives no ordering guarantee. The `@>` predicate
-- keeps rows without a stale entry untouched — and keeps `apps = '[]'` out,
-- where `jsonb_agg` would return NULL against a NOT NULL column.
UPDATE invitations AS i
   SET apps = (
         SELECT jsonb_agg(
                  CASE
                    WHEN entry->>'app' = 'fennec' AND entry->>'role' = 'owner'
                    THEN jsonb_set(entry, '{role}', '"admin"'::jsonb)
                    ELSE entry
                  END
                  ORDER BY ord
                )
           FROM jsonb_array_elements(i.apps) WITH ORDINALITY AS t(entry, ord)
       )
 WHERE i.apps @> '[{"app": "fennec", "role": "owner"}]'::jsonb;
