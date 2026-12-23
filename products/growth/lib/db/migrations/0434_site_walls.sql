-- Testimonial walls on the company's own website (round A, the small wins, step 11): at most five a site, each a key
-- Growth makes, a name the team reads, a heading, at most 12 testimonials by id and a layout. Part of the site's public
-- parts (a tool's change to a live site's walls waits for a person, as its forms and guides do); the configuration
-- answer draws only the testimonials that may be used at that moment.
ALTER TABLE sites ADD COLUMN walls jsonb NOT NULL DEFAULT '[]'
  CONSTRAINT sites_walls_check CHECK (jsonb_typeof(walls) = 'array' AND jsonb_array_length(walls) <= 5);
