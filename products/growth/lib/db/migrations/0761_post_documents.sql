-- A post may carry one PDF, which LinkedIn shows as a swipeable document. The file is kept whole in Library's object
-- store (`social-documents/<id>`), read once for its pages, and never changed: another upload is another row. A post
-- carries pictures, one video or one PDF, never a mix. A row no post names is swept after a day.
CREATE TABLE social_documents (
  id text PRIMARY KEY,
  name text NOT NULL,
  bytes integer NOT NULL CHECK (bytes > 0),
  pages integer NOT NULL CHECK (pages > 0),
  sha256 text NOT NULL,
  object_key text NOT NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE posts ADD COLUMN document jsonb;
CREATE INDEX posts_document_idx ON posts ((document->>'document_id')) WHERE document IS NOT NULL;
