---
title: Track and manage documents
type: task
order: 40
who: Can use
mode: both
---

# Track and manage documents

This page lets you follow a document you sent, chase the people who have not signed, and close it: void it, archive
it or delete it.

## Before you start

- You can use Corsac.
- You can open the document. You see your own documents, documents shared with the members, documents shared with you
  by name, and, if you can manage Corsac, documents shared with managers. A document its owner keeps **Private** is
  seen only by its owner and the people named under **Shared with**.

## See where every document stands

Open **Documents**. The tabs above the list show one status at a time, each with its count; **Archived** is the
last one. People who can manage Corsac can narrow the list by **Owner**, and **Test documents** shows test documents,
which the list hides.

A document's status is one of:

| Status | Meaning |
|---|---|
| **Draft** | Not sent yet. You can still change it in the builder. |
| **Out for signature** | Sent, and at least one person has not finished. |
| **Completed** | Everyone has finished. The sealed copy follows once a background job has made it. |
| **Declined** | A signer or approver declined. The document is closed for everyone. |
| **Voided** | You, or someone who can act on it, voided it. Nobody can sign it any more. |
| **Expired** | Its signing deadline passed before everyone finished. |

## Follow one document

Open the document. Each recipient has a card with their role and where they are:

- **Not sent yet**: the document is still a draft.
- **Not yet their turn**: the document is signed in order and someone before them has not finished.
- **Waiting**: invited, not opened yet.
- **Not emailed**: their turn has come, but mail is off, so nobody emailed them.
- **Opened, not finished**: they opened the link.
- **Signed**, **Approved** or **Acknowledged**: they are done.
- **Declined**: they declined. The card shows their reason.

The **Activity** card lists every event on the document, newest first, with its hash. The bell tells you when someone
signs or declines, and when a document completes or expires.

If you are one of the signers, **Your signature is needed** at the top of the page has a **Sign now** button.

## Chase a signer

Open the menu on the signer's card:

- **Resend invite** emails them the invitation again. A resend counts toward the reminders they get.
- **Copy signing link** copies their personal link, so you can send it yourself by chat or another email.

Corsac also sends reminders by itself, on your company's schedule. A change on the **Signing** settings page
applies to documents already out, except one whose schedule was set through the API or an assistant. In a document signed in order, only the person whose turn it is is reminded, and
the owner's own signer card never is.

If the signer was given an access code and lost it, select **Reset access code** on their card and type a new one.
Select **Add access code** to add one to a signer who has none.

## Change a signer after sending

A sent document cannot be edited in the builder. To send it to a different person or address, void it, then send a
new document.

Two other ways keep the document: through the API, `PATCH /api/v1/recipients/{id}` changes the name or email of a
signer who has not opened their link yet, and sends them a new invitation (see
[Use the Corsac API](/connect/corsac-api)); and when the document lets signers delegate, a signer can hand their part
to someone else.

## Void a document

Void a document that is **Out for signature** when it should not be signed any more.

1. Open the document's menu and select **Void**.
2. Select **Void document** to confirm.

Every signer's link stops working. What was signed so far stays in the record, marked void, and Corsac seals the
document as voided. Everyone who was invited gets a notice by email that it was voided. This cannot be undone.

## Archive, restore or delete

A document that is not out for signature can be put away or removed. Void it first if it is.

- **Archive** takes it out of your lists. Find it again under **Archived** on **Documents**, and select
  **Restore** to put it back.
- **Delete** removes it from Corsac for good, after you confirm with **Delete permanently**. A completed document's
  signers keep their copy, and its verify link keeps working.

## Who can act on a document

Anyone who can open a document through its sharing level can work on it, not only its owner: edit a draft, send it,
resend invites, copy links and archive it. Voiding and deleting are kept to its owner and the people who can manage
Corsac: for anyone else **Void** and **Delete** are not shown, and the API and assistants refuse them. That means:

- a document at **Share with members** can be worked on by any member, and voided or deleted by its owner or a manager;
- a document at **Share with managers only** can be worked on, voided and deleted by anyone who can manage Corsac;
- a **Private** document only by its owner.

An API key acts only on the documents its own creator owns, whatever that person's level.

Only the owner changes the sharing level, on the document's **Sharing** card. Keep a document **Private** if nobody
else should act on it. A person the owner names under **Shared with** can read the document but not change it.

## Troubleshooting

### A signer says they never got the invitation

The card shows **Not emailed** while mail is off on the server. Use **Copy signing link** and send the link yourself.
Once mail is on, use **Resend invite** for anyone still marked **Not emailed**. If mail is on and the card shows
**Waiting**, ask them to check their spam folder, then resend.

If the card says the address **bounced before**, Corsac no longer emails it, on any document, and **Resend invite** is
refused. Once the address works, select **Allow this address again** on the card, then resend. An address whose reader
reported an email as spam cannot be allowed again: use **Copy signing link** instead.

### A signer cannot get past the email code

The code cannot arrive while mail is off, so a copied link stops at the code step. Ask whoever runs the server to
[set up email](/self-host/email). A signer who types a wrong code five times waits 15 minutes before trying again.

### Delete or Archive is refused

`Void this document before deleting it` (or archiving it): the document is out for signature and signers still
hold links. Void it first.

### The document says something did not finish

Corsac tried several times to send an email, seal the document or tell another system, and stopped. Select **Try
again** on the document's page. If it comes back, ask whoever runs the server to read its log.

### The sealed document says the timestamp failed

**Trusted timestamp failed** means no timestamp authority answered after about a day of retries. The seal is valid, but the
sealing time is your server's own. Ask whoever runs the server to check that it can reach the timestamp
authorities set on the **Signing** settings page.
