-- Cape Calls — 0072: two reads that walked a whole table now walk an index (full review: database M5, M7).
--
-- M5: Fennec's deletion pass (`lib/fennec/deliver.ts`, every few seconds) looks for the last week's `recording.deleted`
-- events, which are kept for good. `call_events_type_idx` is (type, log_position), so the age bound was a filter over
-- every such event ever (1.9 s a pass at 2 M). This partial index serves the bound itself; the query now uses `now()`,
-- since a volatile `clock_timestamp()` bound can never be an index condition.
--
-- M7: each projector batch picked its calls by sorting the whole of `report_dirty` by (attempts, since_position) — a
-- top-N sort of every dirty call, 0.3 s at 2 M (a rebuild marks every call dirty). This index is that order, over the
-- rows the batch may take (measured: 0.2 ms).

CREATE INDEX call_events_recording_deleted_idx ON call_events (recorded_at) WHERE type = 'recording.deleted';
CREATE INDEX report_dirty_due_order_idx ON report_dirty (attempts, since_position) WHERE held_since IS NULL AND quarantined_at IS NULL;
