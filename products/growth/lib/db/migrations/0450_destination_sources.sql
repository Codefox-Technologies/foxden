-- Round B's foundation: who posts through a destination, every round B area's at once. Outgoing events (B1) post
-- 'event'; analytics (B2) posts a results mail's channels as 'report' and a website's spike alerts as 'website_alert';
-- surveys and site capture (B4) post a survey's low scores as 'survey' and a form's sign-ups as 'signup'. Each is a user
-- of the destinations in `lib/destinations/users.ts`. Widened once here, so no round B area redefines this check: a
-- later file that must change it restates every value below (`lib/areas/migrations.ts`).
ALTER TABLE destination_posts DROP CONSTRAINT destination_posts_source_check;
ALTER TABLE destination_posts
  ADD CONSTRAINT destination_posts_source_check CHECK (source IN ('test', 'alert', 'journey', 'event', 'report', 'website_alert', 'survey', 'signup'));
