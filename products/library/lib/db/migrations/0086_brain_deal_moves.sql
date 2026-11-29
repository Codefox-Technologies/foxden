-- Library, 0086: the deal-stage moment keeps the client page (the hardening pass, H12; docs/moments.md). Additive: one
-- new table, and the moment switched off wherever it was on, so nothing it now does starts by upgrading.
--
-- 1. `brain_deal_moves`: for each deal, the newest stage change the brain heard (`fennec.deal.stage_changed`, by
--    Fennec's own time, the event's id breaking a tie) and what Fennec said of the deal when the brain read it then:
--    open, won or lost, and the company it is for. Ids, a status and times only, never a name. An older change that
--    arrives after a newer one never replaces it. The overview page reads which deals moved for a space from here (by
--    the company its space is linked to, or the deal a deal's space is), and asks Fennec about each again before it
--    writes a line, so what this row says is never what the page says. Written only while the moment is on.
-- 2. Until now `fennec-stage` only recorded a change, and an admin (or an agent: `set_brain` took it then) may have
--    switched it on on those terms. It now refreshes client pages and starts a Delivery section on them, so it is
--    switched off wherever it was on, and its `brain_moment_on` mark goes with it: switching it on again, on screen,
--    is a person's choice made with the new words in front of them. Library asks Admin for what is on at its next
--    start, so the event stops being delivered; one that comes meanwhile is answered and kept nowhere.

CREATE TABLE brain_deal_moves (
  organisation_id  text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  deal_id          text NOT NULL CHECK (length(deal_id) BETWEEN 1 AND 120),
  company_id       text CHECK (company_id IS NULL OR length(company_id) BETWEEN 1 AND 120),
  -- The newest change heard: the producer's id for it, when Fennec says it happened, and the stage it went to.
  event_id         text NOT NULL CHECK (event_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  occurred_at      timestamptz NOT NULL,
  to_stage_id      text NOT NULL CHECK (length(to_stage_id) BETWEEN 1 AND 120),
  -- What Fennec said of the deal when the brain read it on hearing that change.
  status           text NOT NULL CHECK (status IN ('open','won','lost')),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, deal_id)
);
CREATE INDEX brain_deal_moves_company_idx ON brain_deal_moves (organisation_id, company_id, occurred_at DESC);

UPDATE brain_settings
   SET options = options || '{"fennec-stage": false}'::jsonb
 WHERE capability = 'moments' AND options -> 'fennec-stage' = 'true'::jsonb;
DELETE FROM brain_moment_on WHERE moment = 'fennec-stage';
