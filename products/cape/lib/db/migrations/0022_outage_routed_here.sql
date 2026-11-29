-- Cape Calls — 0022: whether an outage voicemail is provably this instance's (decision D23, founder, 8 Oct 2026).
--
-- Since the founder's ruling of 7 Oct the provider's copy of a recording is
-- deleted once ours is imported and verified (0020/0021), but review EB B4
-- kept outage voicemails out of it: outage recovery imports a fallback
-- recording because the call was to one of our numbers, and on a Telnyx
-- account shared with another instance that can be the other instance's only
-- copy. D23 deletes those too, where the provider's own records prove Telnyx
-- routed the call to this instance's TeXML app (`lib/driver/telnyx/outage.ts`).
-- TRUE = proven at import; FALSE = an outage import without that proof (its
-- provider copy is kept); NULL = not an outage import, or one imported before
-- this migration (kept: nothing was proven).

ALTER TABLE recording_segments ADD COLUMN outage_routed_here boolean;
