-- Swift's sign-up forms are Pampas forms (docs/2026-12-21-swift-forms-on-pampas.md; lib/forms/showing.ts).
--
-- One row for each time a form was shown (`GET /api/public/forms/<key>/show`): where it was shown and what the areas'
-- sign-up hooks need of that showing when Pampas delivers the response, a day or so later at the latest. The token
-- Pampas carries holds this row's id and nothing else about the visitor. It expires a day after it is made and is swept
-- two days after that (the forms' hourly sweep), since a delivery that fails is retried for hours and reads the row as
-- it stood when the person submitted. A contact's erase takes the rows that name them.
CREATE TABLE form_showings (
  id text PRIMARY KEY CONSTRAINT form_showings_id_check CHECK (id ~ '^[A-Za-z0-9]{22}$'),
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  -- The evidence's `page` values this door can give: where the form was shown.
  place text NOT NULL CONSTRAINT form_showings_place_check CHECK (place IN ('hosted', 'embed', 'page', 'post', 'script', 'popup')),
  page_id text,
  post_id text,
  site_id text,
  block_id text,
  -- The company's own website a script or pop-up showing came through (its host).
  host text,
  -- A referrer's link, kept only when it verified for an open programme on this form.
  referral text,
  -- The remembered browser (`_gv`), only where revenue's rule keeps it, and never for a browser whose privacy signal is a no.
  visitor_id text,
  gpc boolean NOT NULL DEFAULT false,
  -- The hidden fields the page's address filled: ad click ids (never beside a privacy signal), the form's address
  -- fields, the page test's variant.
  extras jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The person an email link of ours named (`gk`), the one proof a sign-up may carry of who is signing up.
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX form_showings_expiry_idx ON form_showings (expires_at);
CREATE INDEX form_showings_contact_idx ON form_showings (contact_id) WHERE contact_id IS NOT NULL;

-- What origins were last sent to the form's Pampas form (a digest), so a change in the places that show it is sent once.
ALTER TABLE forms ADD COLUMN pampas_origins_sent text;
