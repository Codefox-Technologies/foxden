-- A lost reason is stored as its option's key (DEAL-05, the configuration
-- plan's Day 6). Since 21 Oct the lost dialog's chips wrote an option's label
-- into deals.lost_reason as free text, so a rename split the losses and a
-- spelling made a second reason. From now on the service stores the key of the
-- option a text names (modules/deals/lost-reasons.ts); this does the same to
-- the rows already written: a reason equal to an option's key or label,
-- capitals and the spaces around it ignored, becomes that key. Every other
-- reason is left as written and still reads as it did.
--
-- Data only, and the same meaning on any instance, so no brand guard. On
-- Codefox's instance no lost deal has a reason yet. To undo on a test
-- database, nothing is lost: a key reads as its option's label.
SET LOCAL lock_timeout = '5s';

UPDATE deals d
SET lost_reason = o.key
FROM option_list_items o
WHERE o.list = 'lost_reason'
  AND d.lost_reason IS NOT NULL
  AND d.lost_reason <> o.key
  AND (lower(btrim(d.lost_reason)) = o.key OR lower(btrim(d.lost_reason)) = lower(o.label));
