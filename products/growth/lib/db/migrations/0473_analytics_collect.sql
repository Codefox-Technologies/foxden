-- Analytics (B2), what the site script collects (DESIGN 4.2, 14 A): six switches per site, every one on by default (the
-- owner's ruling on defaults: as Plausible collects them out of the box), each a manager's to turn off. Named actions,
-- the automatic events (outbound links, file downloads, form submissions, not-found pages), and time on page with
-- scroll depth; the file endings a download is told by. A tool turning a switch on while the hold is on is a raise and
-- waits in `asked_collect` (merged per key, the latest word on a key settling its ask); off applies at once.
ALTER TABLE tracked_sites
  ADD COLUMN collect_events boolean NOT NULL DEFAULT true,
  ADD COLUMN collect_auto text[] NOT NULL DEFAULT '{outbound,download,form,not_found}'
    CONSTRAINT tracked_sites_collect_auto_check CHECK (collect_auto <@ '{outbound,download,form,not_found}'::text[]),
  ADD COLUMN collect_engagement boolean NOT NULL DEFAULT true,
  ADD COLUMN file_endings text[] NOT NULL DEFAULT '{pdf,docx,xlsx,pptx,zip,csv,dwg,step}'
    CONSTRAINT tracked_sites_file_endings_check CHECK (cardinality(file_endings) <= 30),
  ADD COLUMN asked_collect jsonb,
  -- Traffic alerts (step 14): on, times, at least, destination; the day's two alerts.
  ADD COLUMN spike_alert jsonb,
  ADD COLUMN spike_alerted_at timestamptz[] NOT NULL DEFAULT '{}';

-- A waiting collection raise is an ask like the others: it has its time. Restates 0272's every part
-- (`lib/areas/migrations.ts`: a later file that redefines a check restates what any other block added).
ALTER TABLE tracked_sites DROP CONSTRAINT tracked_sites_ask_has_time;
ALTER TABLE tracked_sites ADD CONSTRAINT tracked_sites_ask_has_time
  CHECK ((asked_mode IS NULL AND cardinality(asked_hosts) = 0 AND asked_flags = '{}'::jsonb AND asked_collect IS NULL) = (asked_at IS NULL));
