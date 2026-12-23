-- 0040_growth_whatsapp_read: Growth hears that a template it asked for was read (packages/shared/src/contracts/
-- growth-culpeo.ts, kind `read`). Meta's read receipt already reached this product and moved the delivery's own state
-- (applyStatus); from now on it is also kept for Growth, like delivered and failed. A read is a fact only where the
-- person's WhatsApp sends receipts, so no read is never "not read".
alter table growth_whatsapp_reports drop constraint growth_whatsapp_reports_kind_check;
alter table growth_whatsapp_reports add constraint growth_whatsapp_reports_kind_check
  check (kind in ('wrote', 'opted_out', 'delivered', 'failed', 'template_paused', 'agreed', 'read'));
