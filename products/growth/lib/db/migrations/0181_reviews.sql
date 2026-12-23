-- Review requests and testimonials (the feedback area, lib/feedback/): where a company asks for reviews, and a
-- customer's words with their agreement to their use. Testimonials are the one home of a customer's words in Growth: a
-- quote in any email (the studio's too) names one, and the email check lets it go only while it is agreed.

CREATE TABLE review_sites (
  id text PRIMARY KEY,
  kind text NOT NULL CONSTRAINT review_sites_kind_check CHECK (kind IN ('google', 'trustpilot', 'g2', 'other', 'own_page')),
  name text NOT NULL CONSTRAINT review_sites_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  url text CONSTRAINT review_sites_url_check CHECK (length(url) <= 2000),
  button_label text NOT NULL CONSTRAINT review_sites_button_check CHECK (length(btrim(button_label)) BETWEEN 1 AND 60),
  -- The company's own page: the question on it, and the words a customer agrees to.
  prompt text CONSTRAINT review_sites_prompt_check CHECK (length(prompt) <= 300),
  agreement text CONSTRAINT review_sites_agreement_check CHECK (length(agreement) <= 600),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  CONSTRAINT review_sites_shape CHECK (
    (kind = 'own_page' AND url IS NULL AND prompt IS NOT NULL AND agreement IS NOT NULL)
    OR (kind <> 'own_page' AND url IS NOT NULL))
);
CREATE UNIQUE INDEX review_sites_one_own_page ON review_sites (kind) WHERE kind = 'own_page' AND removed_at IS NULL;

-- A survey's thank-you page may ask every answerer alike for a review on one site.
ALTER TABLE surveys ADD COLUMN review_site_id text REFERENCES review_sites(id) ON DELETE SET NULL;

CREATE TABLE testimonials (
  id text PRIMARY KEY,
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  -- Where the words came from: the company's own page, a survey's quote box, a person adding them, or (the studio's) a
  -- call or a meeting.
  source text NOT NULL CONSTRAINT testimonials_source_check CHECK (source IN ('review_page', 'survey', 'added', 'call', 'meeting')),
  campaign_id text REFERENCES campaigns(id),
  survey_answer_id text REFERENCES survey_answers(id) ON DELETE SET NULL,
  text text NOT NULL CONSTRAINT testimonials_text_check CHECK (length(btrim(text)) BETWEEN 1 AND 1000),
  -- The words as the email check matches them: lower case, the letters and digits of each word, one space between.
  words_key text NOT NULL,
  -- The name as typed or as their contact holds it, what it reads as ("Nina H."), and the detail line.
  author_name text NOT NULL CONSTRAINT testimonials_author_check CHECK (length(author_name) <= 120),
  shown_as text NOT NULL DEFAULT '' CONSTRAINT testimonials_shown_check CHECK (length(shown_as) <= 120),
  author_detail text NOT NULL DEFAULT '' CONSTRAINT testimonials_detail_check CHECK (length(author_detail) <= 120),
  name_as text NOT NULL DEFAULT 'full' CONSTRAINT testimonials_name_as_check CHECK (name_as IN ('full', 'initial', 'none')),
  state text NOT NULL CONSTRAINT testimonials_state_check CHECK (state IN ('waiting', 'agreed', 'withdrawn')),
  featured boolean NOT NULL DEFAULT false,
  -- The evidence of agreement, kind by kind (lib/db/schema/feedback.ts, `TestimonialAgreement`): today a customer's click
  -- on the company's page, with the wording, the time and the request; a later kind (a signed release) is another member
  -- of the same union. Null while waiting. Never in a tool's answer but its wording and time.
  agreement jsonb,
  -- How it was withdrawn: { at, via: page | member, by?, note? }.
  withdrawal jsonb,
  -- The studio's material the words came from (a call, a meeting), the line in it, and the speaker's address.
  material_id text,
  material_title text CONSTRAINT testimonials_material_title_check CHECK (length(material_title) <= 300),
  material_at timestamptz,
  line_t integer,
  speaker_email text CONSTRAINT testimonials_speaker_check CHECK (length(speaker_email) <= 320),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  agreed_at timestamptz,
  withdrawn_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT testimonials_featured_agreed CHECK (NOT featured OR state = 'agreed')
);
CREATE UNIQUE INDEX testimonials_one_per_request ON testimonials (contact_id, campaign_id) WHERE source = 'review_page';
CREATE UNIQUE INDEX testimonials_one_per_answer ON testimonials (survey_answer_id) WHERE survey_answer_id IS NOT NULL;
CREATE INDEX testimonials_list_idx ON testimonials (state, updated_at DESC, id DESC);
CREATE INDEX testimonials_contact_idx ON testimonials (contact_id);
CREATE INDEX testimonials_speaker_idx ON testimonials (lower(speaker_email)) WHERE speaker_email IS NOT NULL;

-- Erasing a contact removes their testimonials: by the contact (the foreign key's cascade) and by their address, for
-- words a speaker said on a call before they were a contact (this trigger, in the erase's own transaction).
CREATE FUNCTION testimonials_forget_speaker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM testimonials WHERE speaker_email IS NOT NULL AND lower(btrim(speaker_email)) = OLD.normalized_email;
  RETURN OLD;
END
$$;
CREATE TRIGGER contacts_forget_speaker AFTER DELETE ON contacts FOR EACH ROW EXECUTE FUNCTION testimonials_forget_speaker();
