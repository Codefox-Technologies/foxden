-- How a guide offers its newsletter (lib/guides): with the request, said beside the button and confirmed by the press
-- on the download page the guide's own email leads to (`with`, the default: the owner's ruling on defaults, G3), or
-- separately, with an unticked box and a confirmation button of its own in the email (`box`, the way before). 0288 is
-- search's.

ALTER TABLE guides ADD COLUMN newsletter_ask text NOT NULL DEFAULT 'with'
  CONSTRAINT guides_newsletter_ask_check CHECK (newsletter_ask IN ('with', 'box'));
