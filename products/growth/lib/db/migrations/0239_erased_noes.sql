-- A person's own noes that outlive their erase (seams-2's M1). An erase deletes the contact, and with it their no to
-- ads (ad_permissions) and their "stop connecting my visits" (visit_objections): a later import or sign-up of the same
-- address would then be sent to the ad platforms and joined again. When the erased contact held either, its address
-- leaves a key here: an HMAC of the address under the app's secret (lib/audience/erased-noes.ts, as the referral
-- friend key is), never the address, and nothing else of them. Paid's sync and revenue's join read it.

CREATE TABLE erased_noes (
  key text PRIMARY KEY CONSTRAINT erased_noes_key_check CHECK (key ~ '^[0-9a-f]{64}$'),
  ads_no boolean NOT NULL DEFAULT false,
  joins_stopped boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL DEFAULT now()
);
