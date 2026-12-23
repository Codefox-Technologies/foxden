-- Analytics (B2), the second read's L11: the funnel days' triggers (0486) take their rows in primary-key order, so two
-- writers of the same funnel (the digest, a build's batch, a rebuild) never lock the same days in opposite orders and
-- deadlock. The addition inserts in key order (its ON CONFLICT updates lock in that order); the removal locks the rows
-- it will change in key order first, then changes them. What each adds or takes away is unchanged.

CREATE OR REPLACE FUNCTION funnel_days_added() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO funnel_days AS f (funnel_id, fingerprint, day, part, source, medium, campaign, referrer_host, click_kind, device, country, entered, reached)
  SELECT n.funnel_id, n.fingerprint, (n.entered_at AT TIME ZONE 'UTC')::date,
         hashtextextended(n.source || E'\x1f' || n.medium || E'\x1f' || n.campaign || E'\x1f' || n.referrer_host || E'\x1f' || n.click_kind || E'\x1f' || n.device || E'\x1f' || n.country, 0),
         n.source, n.medium, n.campaign, n.referrer_host, n.click_kind, n.device, n.country, count(*),
         ARRAY[count(*) FILTER (WHERE n.reached >= 1), count(*) FILTER (WHERE n.reached >= 2), count(*) FILTER (WHERE n.reached >= 3), count(*) FILTER (WHERE n.reached >= 4),
               count(*) FILTER (WHERE n.reached >= 5), count(*) FILTER (WHERE n.reached >= 6), count(*) FILTER (WHERE n.reached >= 7), count(*) FILTER (WHERE n.reached >= 8)]::integer[]
  FROM new_entries n
  GROUP BY n.funnel_id, n.fingerprint, (n.entered_at AT TIME ZONE 'UTC')::date, n.source, n.medium, n.campaign, n.referrer_host, n.click_kind, n.device, n.country
  ORDER BY 1, 2, 3, 4
  ON CONFLICT (funnel_id, fingerprint, day, part) DO UPDATE SET entered = f.entered + EXCLUDED.entered,
    reached = ARRAY(SELECT a + b FROM unnest(f.reached, EXCLUDED.reached) WITH ORDINALITY AS u(a, b, i) ORDER BY i);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION funnel_days_removed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM funnel_days f
  WHERE (f.funnel_id, f.fingerprint, f.day, f.part) IN (
    SELECT n.funnel_id, n.fingerprint, (n.entered_at AT TIME ZONE 'UTC')::date,
           hashtextextended(n.source || E'\x1f' || n.medium || E'\x1f' || n.campaign || E'\x1f' || n.referrer_host || E'\x1f' || n.click_kind || E'\x1f' || n.device || E'\x1f' || n.country, 0)
    FROM old_entries n)
  ORDER BY f.funnel_id, f.fingerprint, f.day, f.part
  FOR UPDATE OF f;
  UPDATE funnel_days AS f SET entered = f.entered - o.entered, reached = ARRAY(SELECT a - b FROM unnest(f.reached, o.reached) WITH ORDINALITY AS u(a, b, i) ORDER BY i)
  FROM (
    SELECT n.funnel_id, n.fingerprint, (n.entered_at AT TIME ZONE 'UTC')::date AS day,
           hashtextextended(n.source || E'\x1f' || n.medium || E'\x1f' || n.campaign || E'\x1f' || n.referrer_host || E'\x1f' || n.click_kind || E'\x1f' || n.device || E'\x1f' || n.country, 0) AS part,
           count(*)::integer AS entered,
           ARRAY[count(*) FILTER (WHERE n.reached >= 1), count(*) FILTER (WHERE n.reached >= 2), count(*) FILTER (WHERE n.reached >= 3), count(*) FILTER (WHERE n.reached >= 4),
                 count(*) FILTER (WHERE n.reached >= 5), count(*) FILTER (WHERE n.reached >= 6), count(*) FILTER (WHERE n.reached >= 7), count(*) FILTER (WHERE n.reached >= 8)]::integer[] AS reached
    FROM old_entries n
    GROUP BY 1, 2, 3, 4
  ) o
  WHERE f.funnel_id = o.funnel_id AND f.fingerprint = o.fingerprint AND f.day = o.day AND f.part = o.part;
  RETURN NULL;
END $$;
