-- Pages (review): a form fed by Pampas always confirms by email. A public Pampas form lets anyone type any address, so
-- Growth never subscribes one outright: a form that was connected with confirmation off is turned to confirm (its page in
-- Growth says so), and the table holds it there.

UPDATE forms SET confirm = true WHERE kind = 'pampas' AND NOT confirm;
ALTER TABLE forms ADD CONSTRAINT forms_pampas_confirms CHECK (kind <> 'pampas' OR confirm);
