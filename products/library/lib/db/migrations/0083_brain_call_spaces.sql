-- Library, 0083: a space for a call's company (the hardening pass, H3b; docs/brain.md, "A space for a company with
-- none"). Additive: two nullable columns and three indexes. No row is rewritten and no setting is written, so an
-- install that existed before makes no space, moves no page and asks no call again until an admin switches call
-- notes' `makeSpaces` option on (it is off by default, on a fresh install and an upgraded one alike).
--
-- 1. `fennec_companies.brain_space_at`: when the brain first gave this company a space (made one, or linked the one
--    space of the linked type named like it), under the company's lock and in the transaction that did it. Set once
--    and never cleared, so the brain gives a company a space once, ever: a space a person later unlinks or deletes is
--    never made again by a call, and a person links one instead. It also bounds how many spaces the brain makes in a
--    day. NULL on every company already here, and on every company a Fennec event or an admin gave a space.
-- 2. `brain_call_loads.without_space`: what a count of past calls found of the calls it would send, as numbers only
--    ({"checked", "calls", "only", "companies"}, or {"unknown": "<why>"} where it could not ask): how many have
--    someone Fennec files under a company with no space here, how many of those have no company with a space at all,
--    and how many such companies there are. Never an address, a name or a call. NULL on every load already here.
-- 3. Indexes, each for one read: the hourly sweep's calls due to be asked again (`place_after`, a placed call's too);
--    the calls waiting on a company that has just been given a space (`waiting_on`'s companies, read on every link of
--    a company's space while `makeSpaces` is on); and whether a person ever unlinked a space from a company (the
--    `space.linked` audit row's `from`, which `makeSpaces` honours: the brain never gives that company a space again).

ALTER TABLE fennec_companies ADD COLUMN brain_space_at timestamptz;
CREATE INDEX fennec_companies_brain_space_idx ON fennec_companies (organisation_id, brain_space_at) WHERE brain_space_at IS NOT NULL;

ALTER TABLE brain_call_loads ADD COLUMN without_space jsonb CHECK (without_space IS NULL OR jsonb_typeof(without_space) = 'object');

CREATE INDEX brain_calls_place_after_idx ON brain_calls (place_after) WHERE place_after IS NOT NULL;
CREATE INDEX brain_calls_waiting_on_companies_idx ON brain_calls USING gin ((waiting_on -> 'companies') jsonb_path_ops) WHERE waiting_on IS NOT NULL;
CREATE INDEX audit_space_unlinked_idx ON audit (organisation_id, (detail ->> 'from')) WHERE action = 'space.linked';
