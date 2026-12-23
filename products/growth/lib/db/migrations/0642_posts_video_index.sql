-- Social video (review N6): the posts that carry a library video, found by its id without reading every post, for
-- get_video's and delete_video's "which posts still need it" and a video's change reaching each post that carries it.
CREATE INDEX posts_video_idx ON posts ((video->>'video_id')) WHERE video IS NOT NULL;
