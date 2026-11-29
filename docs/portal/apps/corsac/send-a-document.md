---
title: Send a document for signature
type: task
order: 30
who: Can use
mode: both
---

# Send a document for signature

This page lets you prepare a PDF for one or more people and send it: who takes part, which fields each signer fills,
in what order, how signers prove who they are, and when Corsac reminds them.

## Before you start

- You can use Corsac.
- The PDF is up to 25 MB and not encrypted: no password of any kind, not even one that only limits printing or
  copying.
- For Corsac to email the invitations, email must be set up on the server. Without it you send the document and pass
  each link on yourself (see [Set up email](/self-host/email)).

## Upload the document

1. Open **Documents** and select **Upload document**.
2. Drop the PDF on the card, or select **Choose a PDF**.
3. Type the **Document name**. Signers see it in their invitation.
4. Select **Upload and open builder**.

The builder saves every change as you make it. A document stays a **Draft** until you send it, and you can leave
and come back to it: open the draft from **Documents**, then select **Edit in builder** on its page.

## Add the recipients

1. In the **Signers** panel, use the form titled **Who signs this?**, already open on a new document. For each person
   after the first, select **Add recipient**.
2. Type the person's **Name** and **Email**.
3. Choose a **Role**:
   - **Signer, fills and signs**: fills their fields and signs.
   - **Approver, approves or declines (no fields)**: reads the document and approves or declines it.
   - **Viewer, must confirm they have read it (no fields)**: confirms they have read it; the document cannot complete
     until they do.
   - **CC, gets the finished copy**: gets the completed document by email and nothing else.
4. Select **Add**.
5. Repeat for each person. To sign the document yourself, select **I sign too**.

People you have added before are listed under **Address book** in the panel, so you can add them again without
typing.

## Place the fields

Every field belongs to one signer. Approvers, viewers and CCs have no fields.

1. Under **Placing for**, choose the signer.
2. Select a field type: **Signature**, **Initials**, **Date**, **Name**, **Email**, **Text**, **Checkbox**,
   **Dropdown** or **Radio group**.
3. Click on the page where the field goes. Drag it to move it.
4. Select the field. Its toolbar on the page has **Required**, which decides whether the signer must fill it; every
   type except **Checkbox** starts as required. The inspector holds the rest:
   - **Assigned to** moves it to another signer.
   - **Label** is the text the signer sees for it.
   - **Options, one per line** sets the choices of a **Dropdown** or **Radio group** (1 to 50 options).

On a template, a **Text** or **Checkbox** field can also be **Read-only (sender-filled)**; see
[Reuse documents with templates](/apps/corsac/templates-and-bulk-send).

**Date** fills in the signing day, **Name** fills in the signer's name and **Email** their address.

### Let Corsac find the fields

Add at least one signer first, then select **Detect fields** at the top of the **Fields** panel. Corsac looks, in
order, for:

1. the PDF's own form fields;
2. text tags written in the PDF, such as `{{Signature;role=Buyer;type=signature}}` or
   `{{Date signed;type=date;optional}}`;
3. blanks with a label, such as a line under "Signature" or "Date:" at the end of a line, which it guesses. It
   only guesses on pages where it found nothing else, and a guessed field starts as optional.

A tag's `role=` matches a signer by name or email (on a template, by role name). A field it cannot match goes to the
first signer. Tags stay printed in the PDF, so write them in white text if you do not want them seen. Check every
detected field before you send. **Redetect** removes the detected fields and guesses again; fields you placed by hand
stay.

## Choose the signing order

With more than one recipient, **Signing order** shows in the builder. Choose:

- **In parallel**: everyone is invited at once.
- **In order**: each person is invited when the one before has finished. In **Review and send** you drag the people
  into the order you want.

## Review and send

1. Select **Send for signature**. The **Review and send** panel opens.
2. Check the **Signing order**.
3. Under **Email**, change the **Subject** if you want (it starts as `Please sign: <document name>`, and goes
   to everyone you invite, approvers and viewers too), and add a **Message** for the invitation. When AI is on in
   Foxden Admin, **Suggest** drafts both for you to edit.
4. Under **Security**, choose how signers prove who they are (see below).
5. Under **Reminders and expiry**, set the reminders and an optional **Signing deadline** (see below).
6. Select **Send**.

The document becomes **Out for signature** and Corsac emails each person whose turn it is. After that it cannot be
edited. To change it, void it and send a new one.

### Ask signers to prove who they are

- **Require a one-time email code**: each signer can read the document, but cannot accept, fill in or sign it until
  they ask for a 6-digit code by email and type it in. A code lasts 10 minutes. This needs email to be set up on the
  server.
- **Access code for** a signer: a code of 4 to 32 characters that you give the signer yourself, by phone or chat.
  Corsac shows nothing of the document until it is entered, never emails it and never shows it again. Leave it blank
  for none.
- **Signers may delegate**: a signer who has not started can hand their part to someone else, with a reason. You are
  told, and the certificate records it.

### Set reminders and a deadline

- **Days between reminders** and **Maximum reminders per signer**: Corsac reminds a signer who has not finished.
  Leave them blank to use your company's defaults (every 3 days, at most 5, unless someone who can manage Corsac
  changed them). Type `0` days to turn reminders off for this document.
- **Signing deadline**: the date and time the document expires. Leave it blank for no deadline. When it passes, the
  document becomes **Expired** and is sealed as expired.

## Troubleshooting

### Send is disabled or refused

In **Review and send**, **Send** stays disabled until the document has a signer and every signer has a required field.
**One signer has nothing to fill** (or the number of signers) lists them: select **Place fields** beside a name, and
place at least one required field for that person.

If the deadline is in the past when you send, pick a **Signing deadline** in the future, or clear it.

Through the API or an AI assistant, the same checks come back as refusals: **Add at least one signer before sending**,
`Recipient "<name>" has no fields` and `Recipient "<name>" has no required field, so they could finish without
signing`.

### The upload is refused

- **Over 25 MB**, after the file's name: make the file smaller, or split it.
- **Encrypted PDFs are not supported**: save a copy without a password and upload that.
- **File is not a readable PDF**: export the file to PDF again and retry.

### Mail is off: nobody will be emailed

Email is not set up on your server. If you send, the document opens for signature but nobody gets an invitation.
Copy each signer's link from the document's page and send it yourself (see
[Track and manage documents](/apps/corsac/track-and-manage)). A document that asks for a one-time email code cannot
be signed until mail is on, because the code cannot arrive. Ask whoever runs the server to
[set up email](/self-host/email).

### Detect fields finds nothing

The PDF has no form fields, tags or signature lines Corsac recognises. Place the fields yourself, or add `{{tags}}` to
the PDF and upload it again.
