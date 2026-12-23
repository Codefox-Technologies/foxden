-- Cape, 0106: "Agents can call any number" (Settings → Calling rules). The owner dialled a number from the Dialer and was
-- refused because it had not called in and was not a recorded customer. With this on, a call an agent makes herself (the
-- Dialer, a contact, a past call, a follow-up) that is not a sales call needs no reason, no opening hours and no proof of a
-- relationship; do not call, the countries, the number's rate, the limits and the budget still apply, and call lists,
-- campaigns and sales calls keep every rule (`lib/outbound/admission.ts`).
--
-- On for every tenant, existing rows included: a manager who needs the strict rules (a regulated outsourcer) switches it
-- off and gets exactly the behaviour from before this column.
ALTER TABLE outbound_settings ADD COLUMN IF NOT EXISTS any_number boolean NOT NULL DEFAULT true;
