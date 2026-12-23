-- Sechura Work, 0093: form logic and the options of public links (lane PAR-FORMS; gaps-spec §20 and §10).
--
-- Form logic itself (conditional questions, a form's own required questions, answers from the link,
-- hidden questions, the redirect, the closing date and the response limit) is view configuration and
-- lives in the form view's definition, like its words (lib/core/views/types.ts FormSettings). This
-- migration holds only what is not configuration:
--
-- 1. `form_tally`: how many responses a form view has taken, for its response limit and for the
--    count its editor shows. One row per form view, made by its first counted response and bumped in
--    the same transaction as the record it counts, so a refused submission counts nothing and two at
--    once can't both take the last place. Counting starts at deploy: responses before it were never
--    counted (`since` says when this one began). Ids and counts only: no record content.
-- 2. `form_link.embed_origins` / `embed_any`: the sites allowed to frame a form's public link
--    (`/f/<token>/embed`), or any site. Empty and false (every link today): framing stays refused.
--    `last_opened_at`: when the form's public page was last drawn (written at most every 10 minutes),
--    for the admin list of public links.
-- 3. `public_link.allow_csv`: visitors may download the view as CSV. Off on every link until its
--    sharer turns it on. `embed_any`: the link's embed page may be framed by any site; never with a
--    password, like the origin list (0033). `public_link_access.outcome` gains 'csv'.
-- 4. `workspace.form_redirect_origins`: the sites a form may send people on to after they send it
--    (an admin's list, https origins). Empty on every workspace: no form redirects until an admin
--    names a site.
--
-- Cost: one new, empty table; every new column is constant-default or nullable (catalogue only).
-- The outcome constraint is replaced NOT VALID and then validated, which reads public_link_access
-- once under a lock that doesn't block its writers.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

CREATE TABLE form_tally (
  view_id       uuid PRIMARY KEY REFERENCES board_view(id),
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  responses     integer NOT NULL DEFAULT 0 CHECK (responses >= 0),
  since         timestamptz NOT NULL DEFAULT now(),
  last_at       timestamptz
);

ALTER TABLE form_link ADD COLUMN embed_origins text[] NOT NULL DEFAULT '{}';
ALTER TABLE form_link ADD COLUMN embed_any boolean NOT NULL DEFAULT false;
ALTER TABLE form_link ADD COLUMN last_opened_at timestamptz;
ALTER TABLE form_link ADD CONSTRAINT form_link_embed_cap CHECK (cardinality(embed_origins) <= 10);

ALTER TABLE public_link ADD COLUMN allow_csv boolean NOT NULL DEFAULT false;
ALTER TABLE public_link ADD COLUMN embed_any boolean NOT NULL DEFAULT false;
ALTER TABLE public_link ADD CONSTRAINT public_link_embed_any_no_password CHECK (password_hash IS NULL OR NOT embed_any);

ALTER TABLE public_link_access DROP CONSTRAINT public_link_access_outcome_check;
ALTER TABLE public_link_access ADD CONSTRAINT public_link_access_outcome_check CHECK (outcome IN (
  'view', 'card', 'search', 'embed', 'csv',
  'password_ok', 'password_wrong', 'password_locked', 'password_needed',
  'paused', 'rate_limited', 'unavailable')) NOT VALID;
ALTER TABLE public_link_access VALIDATE CONSTRAINT public_link_access_outcome_check;

ALTER TABLE workspace ADD COLUMN form_redirect_origins text[] NOT NULL DEFAULT '{}';
ALTER TABLE workspace ADD CONSTRAINT workspace_form_redirect_cap CHECK (cardinality(form_redirect_origins) <= 20);
