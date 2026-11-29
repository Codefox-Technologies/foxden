-- Cape Calls — 0015: no recording notice (founder ruling, 28 Sep 2026).
--
-- Cape plays no recording notice: a spoken notice was judged unsuitable for
-- outbound calls. 0014's policy carried the notice text spoken before the queue;
-- nothing reads or writes it any more, so the column (and its bound) go rather
-- than linger as a setting that does nothing. `record_calls` and
-- `retention_days` are unchanged.

ALTER TABLE recording_policies DROP CONSTRAINT recording_policies_notice_bounded;
ALTER TABLE recording_policies DROP COLUMN notice_text;
