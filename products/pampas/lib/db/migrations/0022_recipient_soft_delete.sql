-- Pampas, 0022: deleting a recipient withdraws the invitation instead of removing the row.
--
-- Until now a delete removed the recipients row. The responses FK set responses.recipient_id to NULL, so a draft in
-- progress turned into an anonymous draft that could still be saved and submitted, and a response already submitted
-- lost its sender (the admin list, the response detail, the export and the rights page all read it through that row).
-- The row now stays, stamped deleted_at: the invitation link, the draft and its resume link answer
-- `recipient_withdrawn`, the recipient leaves the lists, nothing is sent to it, and every submitted response keeps
-- its recipient.
--
-- Additive: one nullable column. Existing rows are live (NULL).

ALTER TABLE recipients
  ADD COLUMN deleted_at timestamptz;
