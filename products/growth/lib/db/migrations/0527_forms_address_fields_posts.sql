-- Round B's surveys and site capture (B4, DESIGN 8.5, 11 and 16 F; lib/forms/params.ts, lib/forms/posts.ts): a form keeps
-- up to five of the page address's parameters, each into a field of the person ([{ "param": "ref", "field": "Source" }],
-- set only when that field is empty), and posts its sign-ups to the company's own destinations (Slack, Teams, a
-- webhook), a minute's in one post, never who signed up. What a sign-up kept of the address is in its evidence
-- (`params`), no DDL.

ALTER TABLE forms
  ADD COLUMN address_fields jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT forms_address_fields_check CHECK (jsonb_typeof(address_fields) = 'array' AND jsonb_array_length(address_fields) <= 5),
  ADD COLUMN signup_destination_ids text[] NOT NULL DEFAULT '{}'
    CONSTRAINT forms_signup_destinations_check CHECK (cardinality(signup_destination_ids) <= 10);
