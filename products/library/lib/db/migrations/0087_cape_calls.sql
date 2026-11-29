-- Library, 0087: phone calls from Cape (the hardening pass, H14; docs/moments.md). One CHECK widened, nothing written,
-- so nothing switches on by upgrading: "Phone calls filed" is a moment, off until a person switches it on.
--
-- `suite_event_inbox.product` takes `cape` beside the three 0084 listed: every value is listed again, 'fennec',
-- 'arctic', 'corsac', and now 'cape'. The inbox keeps events 30 days, so the table is small and the check is added
-- in this one transaction.
--
-- A Cape call needs no table of its own: it is kept in `brain_calls` beside Arctic's, as `cape:<Cape's call id>` (a
-- prefix no Arctic meeting id takes, which receive.ts refuses from Arctic), so it is placed, filed, waited on, forgotten
-- and redacted by the same rules (lib/brain/listen/). Held as not shared with the organisation (`shared` false), since
-- Cape has no such notion, so it never goes to the space for calls with no company.

ALTER TABLE suite_event_inbox DROP CONSTRAINT suite_event_inbox_product_check;
ALTER TABLE suite_event_inbox ADD CONSTRAINT suite_event_inbox_product_check CHECK (product IN ('fennec','arctic','corsac','cape'));
