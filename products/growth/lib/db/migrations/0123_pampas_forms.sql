-- Pages (step 8): a Pampas form as a source of subscribers (lib/forms/pampas.ts).
--
-- A Growth form of kind `pampas` has no page of its own: a Pampas form's Growth destination posts each response to it,
-- signed (@codefox/shared/contracts/pampas-growth.ts), and it records a sign-up through the one sign-up path
-- (`recordSignup`), with the words the person agreed to and the response's id as the sign-up's `external_ref` in its
-- evidence. One response is recorded once: the index below holds it, whatever two deliveries race.

ALTER TABLE forms ADD COLUMN kind text NOT NULL DEFAULT 'growth' CONSTRAINT forms_kind_check CHECK (kind IN ('growth', 'pampas'));
-- The Pampas form that last delivered to it ({ key, title, version }), and when: what its page says.
ALTER TABLE forms ADD COLUMN pampas_form jsonb;
ALTER TABLE forms ADD COLUMN pampas_last_at timestamptz;

CREATE UNIQUE INDEX form_signups_external_key ON form_signups (form_id, (evidence->>'external_ref')) WHERE evidence ? 'external_ref';
