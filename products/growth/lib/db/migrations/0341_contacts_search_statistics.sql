-- The contacts search takes the trigram index for a rare word whatever ANALYZE's sample holds (round A's integration,
-- 6 Dec 2026; a fix made while round A builds, in its block). The list's search is `search_text LIKE '%word%'` ordered
-- newest first with a page's limit, and the planner chooses between walking the newest-first index until a page of
-- matches turns up and reading the matches from the trigram index. It decides by how many rows it expects to match,
-- read from the column's histogram: at the default target (100 buckets), one sampled value that happens to hold the
-- word makes it expect 1% of the book, and it walked most of 100,000 contacts for a word eleven of them hold. With 1,000
-- buckets the same chance hit counts a tenth as much, so a rare word reads the trigram index and a common one still
-- walks the newest first (and a book under 300,000 contacts is sampled whole, the same plan every time). The new
-- target counts from the next ANALYZE (autovacuum's, on a live box).

ALTER TABLE contacts ALTER COLUMN search_text SET STATISTICS 1000;
