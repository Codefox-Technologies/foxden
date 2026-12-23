-- Reports (round C, C3), the second read's L11: a board deleted (the 25-month sweep of archived boards, or its owner's
-- user row going, which cascades) sets `results_shares.board_id` null (0722). A waiting or live link that showed that
-- board and nothing else would then show nothing, which 0722's `results_shares_shows_check` refuses, so the delete
-- failed, and the daily sweep with it. Before the board goes, such a link ends (`ended`, as a link past its end does):
-- it answers "ended", and nothing it showed is drawn. A link that shows more than the board goes on without it. A
-- cross-area edit on analytics' table, recorded in `lib/areas/migrations.ts` with 0722.

CREATE FUNCTION boards_end_their_links() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE results_shares SET state = 'ended'
   WHERE board_id = OLD.id AND state IN ('waiting', 'live')
     AND cardinality(sections) = 0 AND cardinality(report_ids) = 0;
  RETURN OLD;
END;
$$;

CREATE TRIGGER boards_end_their_links BEFORE DELETE ON boards
  FOR EACH ROW EXECUTE FUNCTION boards_end_their_links();
