-- Sechura Work, 0052: Sign in with Codefox (lane CZ, decisions O-11 and O-35).
--
-- 1. A session can now be minted by the Codefox leg (`/api/auth/codefox/callback`,
--    `completeCodefoxSignIn`): `codefox` joins the method list.
--
-- 2. member_invitation: Codefox Admin's signed member invitation
--    (`POST /api/admin/members`, `@codefox/shared/contracts/provision.ts`) for a
--    person this install does not know yet. It is a fact about an ADDRESS, never
--    a principal row (docs/access-model.md §5): an invited admin who has never
--    signed in does not count toward the last-admin rule, and nothing can be
--    assigned to them. The person's first sign-in claims it, in the same
--    transaction that makes their member principal, with the role Admin named;
--    after that the role is Sechura's own to change. One live invitation per
--    address: a newer one replaces it. An agent (`kind: "agent"`) never signs in,
--    so its invitation makes the principal directly and leaves no row here.
--    `identity_id` is Admin's `idn_*`, kept for the record only; nothing
--    resolves by it.

ALTER TABLE session DROP CONSTRAINT session_method_check;
ALTER TABLE session ADD CONSTRAINT session_method_check
  CHECK (method IN ('google','magic_link','oidc','entra','password','codefox'));

CREATE TABLE member_invitation (
  email        text PRIMARY KEY CHECK (email = lower(email)),
  role         text NOT NULL CHECK (role IN ('admin','member')),
  identity_id  text NOT NULL,
  invited_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
