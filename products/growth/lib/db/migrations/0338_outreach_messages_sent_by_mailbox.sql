-- Outreach (round B, B6, the engine's review fixes, 7 Dec 2026): every claim reads its mailbox's last email out to keep
-- the gap between two sends (`lib/outbound/engine/send.ts`); this index answers it without reading the mailbox's history.
CREATE INDEX outreach_messages_out_by_mailbox ON outreach_messages (mailbox_id, at DESC) WHERE direction = 'out';
