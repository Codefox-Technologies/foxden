-- Shared inbox entries point to private conversations. The text and participants stay with the posting service.
ALTER TABLE mentions DROP CONSTRAINT mentions_kind_check,
  ADD CONSTRAINT mentions_kind_check CHECK (kind IN ('mention', 'comment', 'addressed', 'review', 'message')),
  ADD CONSTRAINT mentions_message_notice CHECK (kind <> 'message' OR (
    source = 'own' AND title IS NULL AND words IS NULL AND author_key IS NULL AND author_name IS NULL
    AND author_handle IS NULL AND author_url IS NULL AND outlet IS NULL AND parent IS NULL AND thread_root IS NULL
    AND post_id IS NULL AND url_key IS NULL AND reach IS NULL AND cardinality(watch_item_ids) = 0 AND matched = '[]'::jsonb
  ));
