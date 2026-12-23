-- The social collector owns the readings and removes them on disconnect or expiry.
-- Resolve its optional table only when installed, under the caller's permissions.
CREATE FUNCTION plan_follower_days() RETURNS SETOF plan_number_days
LANGUAGE plpgsql STABLE SECURITY INVOKER AS $$
BEGIN
  IF to_regclass('public.social_account_days') IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT n.id, d.day, d.followers::double precision, d.read_at, NULL::text, NULL::timestamptz
    FROM public.plan_numbers n
    JOIN public.social_accounts a ON a.id = n.config->>'accountId'
    JOIN public.social_account_days d ON d.account_id = a.id
    WHERE n.reader = 'builtin' AND n.config->>'metric' = 'followers' AND n.archived_at IS NULL
      AND a.owner_id IS NULL AND a.state <> 'disconnected' AND d.followers IS NOT NULL;
END;
$$;

CREATE VIEW plan_number_readings WITH (security_invoker = true) AS
  SELECT * FROM plan_number_days
  UNION ALL
  SELECT * FROM plan_follower_days();
