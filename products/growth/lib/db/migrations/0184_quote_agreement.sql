-- A survey's quote box carries a whole agreement sentence of its own, the company's words, set per survey (the review's
-- finding 1; the owner's ruling 1): what a customer agrees to there is exactly that sentence as it was shown. Empty is the
-- sentence the app writes from the company's name (lib/feedback/words.ts, `quoteAgreementDefault`).
ALTER TABLE surveys ADD COLUMN quote_agreement text NOT NULL DEFAULT ''
  CONSTRAINT surveys_quote_agreement_check CHECK (length(quote_agreement) <= 600);
