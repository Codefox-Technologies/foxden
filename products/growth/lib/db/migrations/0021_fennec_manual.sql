-- An address a person put on the do-not-mail list by hand now reaches Fennec's own "do not email" too, beside a
-- reader's unsubscribe from everything, a hard bounce and a complaint (lib/fennec/report.ts): the index of what is
-- still to tell Fennec covers it.

DROP INDEX suppressions_fennec_untold_idx;
CREATE INDEX suppressions_fennec_untold_idx ON suppressions (created_at)
  WHERE fennec_told_at IS NULL AND removed_at IS NULL AND reason IN ('unsubscribed', 'complained', 'bounced', 'manual');
