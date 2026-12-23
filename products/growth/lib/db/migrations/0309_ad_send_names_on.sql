-- LinkedIn audiences send first and last names by default (the defaults pass, 5 Dec 2026, row P6): LinkedIn's matched
-- audiences take names beside the hashed address and match more people by them. The per-audience switch stays, and
-- an audience made before keeps its own choice.
ALTER TABLE ad_audiences ALTER COLUMN send_names SET DEFAULT true;
