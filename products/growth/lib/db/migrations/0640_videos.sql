-- Social video (6 Dec 2026): the video library. A video is one MP4 kept in Library's object store as its parts of 8 MiB
-- each (`videos/<id>/<n>`), in the order they were sent: a part sent twice replaces itself, a dropped upload carries on
-- from the parts it has, and the parts read in order are the file, so nothing is ever assembled on the box's disk or
-- held whole in memory. It is read for what it is when its last part arrives (lib/social/mp4.ts): an upload a network
-- could never take is refused there and its parts deleted. An upload not finished within a day is swept.
CREATE TABLE videos (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'uploading' CHECK (state IN ('uploading', 'ready')),
  bytes bigint NOT NULL CHECK (bytes > 0),
  part_bytes integer NOT NULL,
  parts integer NOT NULL CHECK (parts > 0),
  received integer[] NOT NULL DEFAULT '{}'::integer[],
  expires_at timestamptz,
  duration_ms integer,
  width integer,
  height integer,
  frame_rate numeric(7, 3),
  video_codec text,
  audio_codec text,
  faststart boolean,
  -- Its cover: a frame chosen from it (its time kept), or a picture uploaded for it, in the image library.
  cover_image_id text REFERENCES images(id) ON DELETE SET NULL,
  cover_at_ms integer,
  alt text NOT NULL DEFAULT '',
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX videos_created_idx ON videos (created_at DESC, id DESC) WHERE state = 'ready';
CREATE INDEX videos_open_idx ON videos (expires_at) WHERE state = 'uploading';

-- A post's one video (a post carries pictures or one video, never both): { "video_id": "vid_..." }; null: none.
ALTER TABLE posts ADD COLUMN video jsonb;
-- What a network does with a post beyond its words, where it offers a choice: { "instagram": { "as": "reel" | "story",
-- "in_feed": true }, "facebook": { "as": "post" | "reel" | "story" }, "youtube": { "privacy": "public" | "unlisted" |
-- "private" }, "tiktok": { "privacy": "everyone" | "friends" | "followers" | "only_me" } }.
ALTER TABLE posts ADD COLUMN network_options jsonb NOT NULL DEFAULT '{}'::jsonb;
