-- Scoring (review H1): a crossing that points a tool added made (an agent's add_score_points, or anyone's through a
-- tool) is the tool's, so a live journey holds whoever it brings in while the hold is on, as it holds a tool's other
-- changes (round A's `held_by_tool`). A crossing from activity, fading or a person's click is nobody's tool.
ALTER TABLE score_crossings ADD COLUMN by_tool boolean NOT NULL DEFAULT false;
