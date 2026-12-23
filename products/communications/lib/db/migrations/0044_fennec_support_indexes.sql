-- 0044_fennec_support_indexes: Fennec asks which conversations a person, or a company's people, have here, by email
-- (packages/shared/src/contracts/culpeo-fennec.ts, the Support card on Fennec's records). Until now nothing read a
-- contact by address or a conversation by its contact, so neither had an index: the two below keep that read from
-- scanning every visitor and every conversation.
create index if not exists contacts_email_idx on contacts (email) where email is not null;
create index if not exists conversations_contact_idx on conversations (contact_id, updated_at desc);
