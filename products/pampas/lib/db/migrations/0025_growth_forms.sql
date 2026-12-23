-- Pampas, 0025: the sign-up forms Growth makes here, one Pampas form for each of its own.
--
-- Growth asks over a signed door (POST /api/integrations/growth/form) for a form to be made for one of its sign-up
-- forms, and again for the sites that may frame it. The primary key is the once-per-Growth-form guarantee: two
-- identical requests at the same moment make one form, because the second insert waits on the first and then finds
-- the key taken. `origins` is kept apart from forms.allowed_origins on purpose: a person edits that list and Growth
-- replaces this one, and neither may undo the other. The framing policy and the embed allow list read both.
--
-- Additive only: one new table. Deleting the form removes its row (the next ask makes a new form). The runtime
-- role's grants are re-asserted on every table after each migrate (runtime-role.mjs).
CREATE TABLE growth_forms (
  growth_form_key text PRIMARY KEY,
  form_id text NOT NULL UNIQUE REFERENCES forms(id) ON DELETE CASCADE,
  origins text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
