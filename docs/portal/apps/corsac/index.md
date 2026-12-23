---
title: Corsac, e-signatures
type: concept
order: 30
who: Everyone
mode: both
---

# Corsac, e-signatures

Corsac lets your company send a PDF for signature and get back a sealed copy that anyone can check later, without
an account. It runs on your own server, so your agreements and the evidence of how they were signed stay with you.

You upload a PDF, say who signs it, place the fields they fill, and send it. Corsac emails each person a link, walks
them through signing, and when everyone has finished it seals the document, adds a certificate of completion and
gives you a verify link.

## Who uses Corsac

- People who can use Corsac upload documents, send them, follow them and keep templates. They see their own
  documents, the ones shared with the members, and the ones shared with them by name.
- People who can manage Corsac also see documents shared with managers, and set Corsac up for the company: signing
  policy, the seal certificate, people, branding, API keys and webhooks. See [Set up Corsac for your team](/apps/corsac/set-up-for-your-team).
- The owner of a document is the person who uploaded it. Only the owner changes who can see it, names readers or
  turns on a view link.
- People outside the company take part through the links Corsac emails them. They never need an account:
  - a **Signer** fills their fields and signs;
  - an **Approver** approves or declines, with no fields;
  - a **Viewer** confirms they have read it, with no fields;
  - a **CC** gets the finished copy and takes no part in signing.

A signer's side of it is on [Sign a document](/apps/corsac/sign-a-document).

## What a sealed document proves

When a document reaches its end (completed, declined, voided or expired), Corsac seals it. The sealed copy is the
original PDF with the filled fields stamped on it and a digital seal over the whole file. A declined, voided or
expired copy carries a **DECLINED**, **VOIDED** or **EXPIRED** band on its first page, so it cannot pass for a signed
one.

Four pieces of evidence travel with every sealed document:

| Piece | What it is | What it proves |
|---|---|---|
| The seal | A digital signature over the PDF, made with your server's seal certificate | The file has not changed since Corsac sealed it |
| The trusted timestamp | A stamp from an outside timestamp authority, added on top of the seal | The sealed file existed at that time, by a clock that is not your server's |
| The audit trail | Every event in the document's life (sent, opened, code checked, signed, declined, voided) in a chain where each event's hash covers the one before | Nothing was removed or rewritten after the fact |
| The certificate of completion | A PDF with the parties, the event log and the fingerprints of the original and the result | A readable record you can file or hand to someone |

The **verify link** (on the document's page and in the completion email) opens a public page where anyone can see the
verdict, download the signed PDF, the certificate and the evidence chain, and check the seal's fingerprint. See
[Verify a signed document](/apps/corsac/verify-a-document).

## Limits

- It is not a qualified or advanced electronic signature service. Every certificate of completion says so: the
  seal is cryptographic tamper evidence, not an eIDAS advanced or qualified signature. The
  `/trust` page on your server says the same to the people you send documents to.
- The seal certificate is self-signed unless you import your own. Nothing outside your server vouches for it, so a
  PDF reader may warn about it, and the EU DSS validator reports `INDETERMINATE / NO_CERTIFICATE_CHAIN_FOUND`. That
  means "not qualified", not "not valid". To have the seal chain to a certificate authority, import a certificate from
  one (see [Set up Corsac for your team](/apps/corsac/set-up-for-your-team)).
- If no timestamp authority answers, the document is still sealed, but the sealing time is your server's own.
  The document page and the verify page say so.
- Corsac sends no email until email is set up on the server. A new install starts with mail off. Documents can
  still be sent, but you copy each signer's link and pass it on yourself, and email codes cannot arrive. See
  [Set up email](/self-host/email).
- The evidence chain carries each signer's IP address and browser. Anyone with the verify link can download it.
  The verify link only travels with the signed document.

## Pages in this section

- [Send your first document for signature](/apps/corsac/get-started): upload a PDF, sign it yourself and get the
  sealed copy.
- [Send a document for signature](/apps/corsac/send-a-document): recipients, fields, signing order, codes,
  reminders and deadlines.
- [Track and manage documents](/apps/corsac/track-and-manage): follow progress, resend, void, archive and delete.
- [Reuse documents with templates](/apps/corsac/templates-and-bulk-send): templates and sending one document to many
  people.
- [Set up Corsac for your team](/apps/corsac/set-up-for-your-team): signing policy, seal certificate, people,
  branding and keys.
- [Sign a document](/apps/corsac/sign-a-document): for the people you send documents to.
- [Verify a signed document](/apps/corsac/verify-a-document): for anyone checking a signed PDF.

Corsac in the sales path, from a website form to a signed agreement filed in Vulpes, is on
[From enquiry to signed agreement](/apps/across-the-apps/enquiry-to-signed-agreement).

Swift sends a customer's permission to use their words or picture for signature in Corsac, on your company's own template.

A document that everyone has signed can start an automation in Sechura.
