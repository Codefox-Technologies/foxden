-- A short link's clicks by part (round A, the small wins, step 3): per link and UTC day, how many came from each
-- referring site (its host, `none`, or `other` past 50 a day), from each kind of device (phone, tablet, computer,
-- unknown) and by scan or link (`qr`, `link`). The parts are counted apart: no row joins a referrer to a device, and
-- nothing about who clicked is kept. Kept as long as the link.
CREATE TABLE short_link_click_parts (
  link_id text NOT NULL REFERENCES short_links(id) ON DELETE CASCADE,
  day date NOT NULL,
  part text NOT NULL CONSTRAINT short_link_click_parts_part_check CHECK (part IN ('from', 'device', 'via')),
  value text NOT NULL CONSTRAINT short_link_click_parts_value_check CHECK (char_length(value) BETWEEN 1 AND 60),
  clicks integer NOT NULL DEFAULT 0 CONSTRAINT short_link_click_parts_clicks_check CHECK (clicks >= 0),
  PRIMARY KEY (link_id, day, part, value)
);
